// @mediabase/ops-core — TLS/TCP long-connection node gateway with handshake auth,
// live & offline node registry, heartbeat supervision, synthetic checks, log tailing,
// remote FS browser, OTA trigger, batch & scheduled jobs, metrics snapshots,
// Prometheus export, fleet inspection, and multiplexed stream dispatch.

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs, { readFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import {
  AlertEngine,
  buildDiagnosticContext,
  buildFleetInspectionReport,
  type AlertEngineOptions,
  type AlertNotificationChannel,
  type FleetInspectionReport,
  type OpsAlert,
  type OpsAlertRule,
  type OpsDiagnosticBundle,
  type OpsSilence,
} from './alerts.js'
import { verifyClientCertificate, verifyToken } from './auth.js'
import {
  OpsJobScheduler,
  toBatchNodeResult,
  type OpsBatchNodeResult,
  type OpsJobRunRecord,
  type OpsScheduledJob,
} from './jobs.js'
import { MetricsRingBuffer, renderPrometheusMetrics, type NodeMetricSample } from './metrics.js'
import {
  decodeJsonPayload,
  encodeJsonFrame,
  FrameDecoder,
  FrameType,
  MuxSession,
  type AuthErrPayload,
  type AuthOkPayload,
  type AuthPayload,
  type MuxStream,
} from './protocol.js'
import {
  CommandPolicy,
  OpsAuditLog,
  type CommandPolicyOptions,
} from './security.js'
import {
  SyntheticMonitor,
  type SyntheticCheckResult,
  type SyntheticMonitorOptions,
  type SyntheticTarget,
} from './synthetic.js'

export interface OpsGatewayTlsOptions {
  certPath?: string
  keyPath?: string
  caPath?: string
  cert?: string | Buffer
  key?: string | Buffer
  ca?: string | Buffer
  requireMtls?: boolean
  allowedFingerprints?: string[]
}

export interface OpsGatewayOptions {
  host?: string
  port?: number
  tokens?: string[]
  tls?: OpsGatewayTlsOptions
  handshakeTimeoutMs?: number
  heartbeatIntervalMs?: number
  heartbeatTimeoutMs?: number
  maxMetricSamplesPerNode?: number
  commandPolicy?: CommandPolicyOptions
  auditLogPath?: string
  /** Optional JSON file path to persist alert rules, notification channels, silences, jobs, known nodes & synthetic targets. */
  statePath?: string
  /** Optional JSON file path to persist rolling metric snapshots across restarts. */
  metricsSnapshotPath?: string
  alerts?: AlertEngineOptions
  synthetic?: SyntheticMonitorOptions
}

export interface ExecCommandOptions {
  actor?: string
  cwd?: string
  timeoutMs?: number
}

export interface ExecCommandResult {
  allowed: boolean
  stdout: string
  stderr: string
  exitCode: number | null
  deniedReason?: string
  matchedRule?: string
}

export interface TailLogsOptions {
  source: 'file' | 'journald' | 'system'
  target?: string
  lines?: number
  filter?: string
  timeoutMs?: number
  actor?: string
}

export interface TailLogsResult {
  ok: boolean
  source: 'file' | 'journald' | 'system'
  target: string
  lines: string[]
  truncated?: boolean
  error?: string
}

export interface FsEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  mtimeMs: number
}

export interface FsListOptions {
  type: 'list'
  dirPath?: string
  timeoutMs?: number
  actor?: string
}

export interface FsReadOptions {
  type: 'read'
  filePath: string
  encoding?: 'utf8' | 'base64'
  maxBytes?: number
  timeoutMs?: number
  actor?: string
}

export type BrowseFsOptions = FsListOptions | FsReadOptions

export interface FsListResult {
  ok: boolean
  type: 'list'
  dirPath: string
  parentPath: string | null
  entries: FsEntry[]
  error?: string
}

export interface FsReadResult {
  ok: boolean
  type: 'read'
  filePath: string
  encoding: 'utf8' | 'base64'
  size: number
  truncated: boolean
  content: string
  error?: string
}

export type BrowseFsResult = FsListResult | FsReadResult

export interface TriggerOtaOptions {
  targetPath: string
  candidatePath: string
  expectedSha256: string
  targetVersion: string
  timeoutMs?: number
  actor?: string
}

export interface TriggerOtaResult {
  ok: boolean
  targetVersion: string
  sha256: string
  backupPath?: string
  rolledBack: boolean
  error?: string
}

export interface OpsNodeSnapshot {
  nodeId: string
  sessionId: string
  hostname: string
  platform: string
  arch: string
  version: string
  labels: Record<string, string>
  capabilities: string[]
  remoteAddress: string
  connectedAt: number
  lastHeartbeatAt: number
  rttMs: number | null
  status: 'online' | 'stale' | 'offline'
  disconnectedAt?: number
  tlsSubjectCn?: string
}

export interface OpsGatewayAddress {
  host: string
  port: number
  tls: boolean
}

interface ActiveNodeRecord {
  snapshot: OpsNodeSnapshot
  session: MuxSession
}

interface PersistedOpsState {
  version: 1
  rules?: OpsAlertRule[]
  channels?: AlertNotificationChannel[]
  silences?: OpsSilence[]
  syntheticTargets?: SyntheticTarget[]
  jobs?: OpsScheduledJob[]
  knownNodes?: OpsNodeSnapshot[]
}

export class OpsGateway extends EventEmitter {
  private readonly host: string
  private readonly requestedPort: number
  private readonly tokens: string[]
  private readonly tlsOpts: OpsGatewayTlsOptions | undefined
  private readonly handshakeTimeoutMs: number
  private readonly heartbeatIntervalMs: number
  private readonly heartbeatTimeoutMs: number
  private readonly statePath: string | undefined
  private readonly metricsSnapshotPath: string | undefined

  private server: net.Server | tls.Server | null = null
  private boundAddress: OpsGatewayAddress | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private snapshotTimer: ReturnType<typeof setInterval> | null = null
  private readonly nodes = new Map<string, ActiveNodeRecord>()
  private readonly knownNodes = new Map<string, OpsNodeSnapshot>()
  readonly metrics: MetricsRingBuffer
  readonly commandPolicy: CommandPolicy
  readonly audit: OpsAuditLog
  readonly alerts: AlertEngine
  readonly synthetic: SyntheticMonitor
  readonly jobs: OpsJobScheduler

  constructor(options: OpsGatewayOptions = {}) {
    super()
    this.host = options.host ?? '127.0.0.1'
    this.requestedPort = options.port ?? 9443
    this.tokens = (options.tokens ?? []).filter((t) => t.length > 0)
    this.tlsOpts = options.tls
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 45_000
    this.statePath = options.statePath
    this.metricsSnapshotPath =
      options.metricsSnapshotPath ??
      (options.statePath ? path.join(path.dirname(options.statePath), 'ops-metrics-snapshot.json') : undefined)
    this.metrics = new MetricsRingBuffer(
      options.maxMetricSamplesPerNode !== undefined
        ? { maxSamplesPerNode: options.maxMetricSamplesPerNode }
        : {},
    )
    this.commandPolicy = new CommandPolicy(options.commandPolicy)
    this.audit = new OpsAuditLog(
      options.auditLogPath !== undefined ? { filePath: options.auditLogPath } : {},
    )
    this.alerts = new AlertEngine(options.alerts)
    this.synthetic = new SyntheticMonitor(options.synthetic)
    this.jobs = new OpsJobScheduler({
      execBatch: (command, targetNodes, opts) => this.execBatchCommand(command, targetNodes, opts),
    })
    this.alerts.on('alert', (alert: OpsAlert) => this.emit('alert', alert))
    this.alerts.on('alert-resolved', (alert: OpsAlert) => this.emit('alert-resolved', alert))
    this.synthetic.on('result', (res: SyntheticCheckResult) => {
      this.alerts.evaluateSyntheticResult(res)
      this.emit('synthetic-result', res)
    })
    this.jobs.on('job-run', ({ job, record }: { job: OpsScheduledJob; record: OpsJobRunRecord }) => {
      if (job.alertOnFailure !== false) {
        const failed = record.results.filter((r) => !r.ok).map((r) => r.nodeId)
        this.alerts.evaluateJobRun(job.id, job.name, record.ok, failed)
      }
      this.saveState()
      this.emit('job-run', record)
    })

    if (this.statePath) {
      this.loadState()
    }
    if (this.metricsSnapshotPath) {
      this.metrics.loadSnapshot(this.metricsSnapshotPath)
    }
  }

  get address(): OpsGatewayAddress | null {
    return this.boundAddress
  }

  get isListening(): boolean {
    return this.boundAddress !== null
  }

  saveState(): void {
    if (!this.statePath) return
    try {
      const dir = path.dirname(this.statePath)
      fs.mkdirSync(dir, { recursive: true })
      const alertState = this.alerts.exportState()
      const knownList: OpsNodeSnapshot[] = []
      for (const [nodeId, snap] of this.knownNodes.entries()) {
        const active = this.nodes.get(nodeId)
        knownList.push(active ? { ...active.snapshot } : { ...snap, status: 'offline' })
      }
      const payload: PersistedOpsState = {
        version: 1,
        rules: alertState.rules,
        channels: alertState.channels,
        silences: alertState.silences,
        syntheticTargets: this.synthetic.exportState(),
        jobs: this.jobs.exportState(),
        knownNodes: knownList,
      }
      fs.writeFileSync(this.statePath, JSON.stringify(payload, null, 2), 'utf8')
    } catch {
      // ignore persistence write failure on read-only filesystem
    }
  }

  loadState(): void {
    if (!this.statePath) return
    try {
      if (!fs.existsSync(this.statePath)) return
      const raw = fs.readFileSync(this.statePath, 'utf8')
      const parsed = JSON.parse(raw) as PersistedOpsState
      this.alerts.importState({
        ...(parsed.rules ? { rules: parsed.rules } : {}),
        ...(parsed.channels ? { channels: parsed.channels } : {}),
        ...(parsed.silences ? { silences: parsed.silences } : {}),
      })
      if (Array.isArray(parsed.syntheticTargets)) {
        this.synthetic.importState(parsed.syntheticTargets)
      }
      if (Array.isArray(parsed.jobs)) {
        this.jobs.importState(parsed.jobs)
      }
      if (Array.isArray(parsed.knownNodes)) {
        this.knownNodes.clear()
        for (const n of parsed.knownNodes) {
          if (n && n.nodeId) {
            this.knownNodes.set(n.nodeId, {
              ...n,
              labels: n.labels ?? {},
              capabilities: n.capabilities ?? [],
              status: 'offline',
            })
          }
        }
      }
    } catch {
      // ignore corrupted state file
    }
  }

  async start(): Promise<OpsGatewayAddress> {
    if (this.server) {
      return this.boundAddress!
    }

    const useTls = Boolean(this.tlsOpts && (this.tlsOpts.cert || this.tlsOpts.certPath))
    if (useTls && this.tlsOpts) {
      const cert = this.tlsOpts.cert ?? (this.tlsOpts.certPath ? readFileSync(this.tlsOpts.certPath) : undefined)
      const key = this.tlsOpts.key ?? (this.tlsOpts.keyPath ? readFileSync(this.tlsOpts.keyPath) : undefined)
      const ca = this.tlsOpts.ca ?? (this.tlsOpts.caPath ? readFileSync(this.tlsOpts.caPath) : undefined)
      if (!cert || !key) {
        throw new Error('ops-core: TLS enabled but cert or key is missing')
      }
      const tlsServer = tls.createServer(
        {
          cert,
          key,
          ...(ca !== undefined ? { ca } : {}),
          requestCert: Boolean(this.tlsOpts.requireMtls),
          rejectUnauthorized: Boolean(this.tlsOpts.requireMtls),
        },
        (socket) => this.handleIncomingSocket(socket, true),
      )
      this.server = tlsServer
    } else {
      const tcpServer = net.createServer((socket) => this.handleIncomingSocket(socket, false))
      this.server = tcpServer
    }

    await new Promise<void>((resolve, reject) => {
      const srv = this.server!
      const onErr = (err: Error) => {
        srv.off('listening', onListening)
        reject(err)
      }
      const onListening = () => {
        srv.off('error', onErr)
        resolve()
      }
      srv.once('error', onErr)
      srv.once('listening', onListening)
      srv.listen(this.requestedPort, this.host)
    })

    const rawAddr = this.server.address()
    const port = typeof rawAddr === 'object' && rawAddr ? rawAddr.port : this.requestedPort
    this.boundAddress = { host: this.host, port, tls: useTls }

    const sweepInterval = Math.max(1000, Math.min(this.heartbeatIntervalMs, 10_000))
    this.sweepTimer = setInterval(() => this.sweepStaleNodes(), sweepInterval)
    this.sweepTimer.unref()
    this.synthetic.start()
    this.jobs.start()

    if (this.metricsSnapshotPath) {
      const snapPath = this.metricsSnapshotPath
      this.snapshotTimer = setInterval(() => {
        this.metrics.saveSnapshot(snapPath)
      }, 60_000)
      this.snapshotTimer.unref()
    }

    return this.boundAddress
  }

  async stop(): Promise<void> {
    this.synthetic.stop()
    this.jobs.stop()
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
    if (this.snapshotTimer) {
      clearInterval(this.snapshotTimer)
      this.snapshotTimer = null
    }
    if (this.metricsSnapshotPath) {
      this.metrics.saveSnapshot(this.metricsSnapshotPath)
    }
    this.saveState()

    for (const record of [...this.nodes.values()]) {
      record.session.close()
    }
    this.nodes.clear()

    const srv = this.server
    this.server = null
    this.boundAddress = null
    if (!srv) return

    await new Promise<void>((resolve) => {
      srv.close(() => resolve())
    })
  }

  listNodes(): OpsNodeSnapshot[] {
    const out: OpsNodeSnapshot[] = []
    const seen = new Set<string>()
    for (const [nodeId, rec] of this.nodes.entries()) {
      seen.add(nodeId)
      out.push({ ...rec.snapshot, labels: { ...rec.snapshot.labels } })
    }
    for (const [nodeId, snap] of this.knownNodes.entries()) {
      if (seen.has(nodeId)) continue
      out.push({ ...snap, labels: { ...snap.labels }, status: 'offline' })
    }
    return out
  }

  getNode(nodeId: string): OpsNodeSnapshot | undefined {
    const rec = this.nodes.get(nodeId)
    if (rec) return { ...rec.snapshot, labels: { ...rec.snapshot.labels } }
    const known = this.knownNodes.get(nodeId)
    return known ? { ...known, labels: { ...known.labels }, status: 'offline' } : undefined
  }

  setNodeLabels(nodeId: string, labels: Record<string, string>): OpsNodeSnapshot | undefined {
    const clean: Record<string, string> = {}
    for (const [k, v] of Object.entries(labels)) {
      const key = k.trim()
      const val = String(v).trim()
      if (key && val) clean[key] = val
    }
    const active = this.nodes.get(nodeId)
    if (active) {
      active.snapshot.labels = clean
      this.knownNodes.set(nodeId, { ...active.snapshot, labels: { ...clean } })
      this.saveState()
      return { ...active.snapshot, labels: { ...clean } }
    }
    const known = this.knownNodes.get(nodeId)
    if (known) {
      known.labels = clean
      this.saveState()
      return { ...known, labels: { ...clean } }
    }
    return undefined
  }

  forgetNode(nodeId: string, actor = 'api'): boolean {
    const active = this.nodes.get(nodeId)
    if (active) {
      active.session.close()
      this.nodes.delete(nodeId)
    }
    const existed = Boolean(active) || this.knownNodes.delete(nodeId)
    if (existed) {
      this.knownNodes.delete(nodeId)
      this.metrics.clearNode(nodeId)
      this.audit.record({
        actor,
        nodeId,
        action: 'node.disconnect',
        target: `forget:${nodeId}`,
        allowed: true,
      })
      this.saveState()
    }
    return existed
  }

  async pingNode(nodeId: string, timeoutMs = 5000): Promise<number> {
    const rec = this.nodes.get(nodeId)
    if (!rec) throw new Error(`ops-core: node "${nodeId}" is not connected`)
    const rttMs = await rec.session.ping(timeoutMs)
    rec.snapshot.rttMs = rttMs
    rec.snapshot.lastHeartbeatAt = Date.now()
    rec.snapshot.status = 'online'
    return rttMs
  }

  openNodeStream(nodeId: string, channel: string, metadata: Record<string, unknown> = {}): MuxStream {
    const rec = this.nodes.get(nodeId)
    if (!rec) throw new Error(`ops-core: node "${nodeId}" is not connected`)
    return rec.session.openStream(channel, metadata)
  }

  disconnectNode(nodeId: string, actor = 'system'): boolean {
    const rec = this.nodes.get(nodeId)
    if (!rec) return false
    const now = Date.now()
    this.knownNodes.set(nodeId, {
      ...rec.snapshot,
      labels: { ...rec.snapshot.labels },
      status: 'offline',
      disconnectedAt: now,
    })
    rec.session.close()
    this.nodes.delete(nodeId)
    this.audit.record({
      actor,
      nodeId,
      action: 'node.disconnect',
      target: nodeId,
      allowed: true,
    })
    this.saveState()
    return true
  }

  /**
   * Tail logs on a connected ops-agent over the multiplexed 'logs' channel.
   */
  async tailNodeLogs(nodeId: string, options: TailLogsOptions): Promise<TailLogsResult> {
    const actor = options.actor ?? 'api'
    const stream = this.openNodeStream(nodeId, 'logs')
    this.audit.record({
      actor,
      nodeId,
      action: 'logs.tail',
      target: `${options.source}:${options.target ?? 'default'}`,
      allowed: true,
    })

    const timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? 10_000, 30_000))
    const reqId = randomUUID()

    return new Promise<TailLogsResult>((resolve, reject) => {
      let settled = false
      const finish = (result: TailLogsResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        stream.close()
        resolve(result)
      }

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        stream.close()
        reject(new Error(`ops-core: logs.tail timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      stream.on('data', (chunk: Buffer) => {
        try {
          const msg = JSON.parse(chunk.toString('utf8')) as TailLogsResult
          finish(msg)
        } catch {
          finish({
            ok: false,
            source: options.source,
            target: options.target ?? '',
            lines: [],
            error: 'malformed log tail response JSON',
          })
        }
      })

      stream.once('close', () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve({
            ok: false,
            source: options.source,
            target: options.target ?? '',
            lines: [],
            error: 'logs stream closed before response',
          })
        }
      })

      stream.sendJson({
        type: 'tail',
        id: reqId,
        source: options.source,
        ...(options.target !== undefined ? { target: options.target } : {}),
        ...(options.lines !== undefined ? { lines: options.lines } : {}),
        ...(options.filter !== undefined ? { filter: options.filter } : {}),
      })
    })
  }

  /**
   * Browse or read files on a connected ops-agent over the guarded 'fs' channel.
   */
  async browseNodeFs(nodeId: string, options: BrowseFsOptions): Promise<BrowseFsResult> {
    const actor = options.actor ?? 'api'
    const stream = this.openNodeStream(nodeId, 'fs')
    this.audit.record({
      actor,
      nodeId,
      action: options.type === 'list' ? 'fs.list' : 'fs.read',
      target: options.type === 'list' ? (options.dirPath ?? '~') : options.filePath,
      allowed: true,
    })

    const timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? 15_000, 30_000))
    const reqId = randomUUID()

    return new Promise<BrowseFsResult>((resolve, reject) => {
      let settled = false
      const finish = (result: BrowseFsResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        stream.close()
        resolve(result)
      }

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        stream.close()
        reject(new Error(`ops-core: fs.${options.type} timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      stream.on('data', (chunk: Buffer) => {
        try {
          const msg = JSON.parse(chunk.toString('utf8')) as BrowseFsResult
          finish(msg)
        } catch {
          finish(
            options.type === 'list'
              ? {
                  ok: false,
                  type: 'list',
                  dirPath: options.dirPath ?? '',
                  parentPath: null,
                  entries: [],
                  error: 'malformed fs response JSON',
                }
              : {
                  ok: false,
                  type: 'read',
                  filePath: options.filePath,
                  encoding: options.encoding ?? 'utf8',
                  size: 0,
                  truncated: false,
                  content: '',
                  error: 'malformed fs response JSON',
                },
          )
        }
      })

      stream.once('close', () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve(
            options.type === 'list'
              ? {
                  ok: false,
                  type: 'list',
                  dirPath: options.dirPath ?? '',
                  parentPath: null,
                  entries: [],
                  error: 'fs stream closed before response',
                }
              : {
                  ok: false,
                  type: 'read',
                  filePath: options.filePath,
                  encoding: options.encoding ?? 'utf8',
                  size: 0,
                  truncated: false,
                  content: '',
                  error: 'fs stream closed before response',
                },
          )
        }
      })

      if (options.type === 'list') {
        stream.sendJson({
          type: 'list',
          id: reqId,
          ...(options.dirPath !== undefined ? { dirPath: options.dirPath } : {}),
        })
      } else {
        stream.sendJson({
          type: 'read',
          id: reqId,
          filePath: options.filePath,
          ...(options.encoding !== undefined ? { encoding: options.encoding } : {}),
          ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
        })
      }
    })
  }

  /**
   * Trigger an audited atomic OTA update on a connected ops-agent over the 'ota' channel.
   */
  async triggerNodeOta(nodeId: string, options: TriggerOtaOptions): Promise<TriggerOtaResult> {
    const actor = options.actor ?? 'api'
    const stream = this.openNodeStream(nodeId, 'ota')
    this.audit.record({
      actor,
      nodeId,
      action: 'ota.update',
      target: `${options.targetVersion} -> ${options.targetPath}`,
      allowed: true,
    })

    const timeoutMs = Math.max(2000, Math.min(options.timeoutMs ?? 30_000, 120_000))
    const reqId = randomUUID()

    return new Promise<TriggerOtaResult>((resolve, reject) => {
      let settled = false
      const finish = (result: TriggerOtaResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        stream.close()
        resolve(result)
      }

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        stream.close()
        reject(new Error(`ops-core: ota.update timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      stream.on('data', (chunk: Buffer) => {
        try {
          const msg = JSON.parse(chunk.toString('utf8')) as TriggerOtaResult
          finish(msg)
        } catch {
          finish({
            ok: false,
            targetVersion: options.targetVersion,
            sha256: '',
            rolledBack: false,
            error: 'malformed OTA response JSON',
          })
        }
      })

      stream.once('close', () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve({
            ok: false,
            targetVersion: options.targetVersion,
            sha256: '',
            rolledBack: false,
            error: 'ota stream closed before response',
          })
        }
      })

      stream.sendJson({
        type: 'apply',
        id: reqId,
        targetPath: options.targetPath,
        candidatePath: options.candidatePath,
        expectedSha256: options.expectedSha256,
        targetVersion: options.targetVersion,
      })
    })
  }

  /**
   * Execute a guarded command across multiple nodes concurrently.
   * Empty `targetNodes` targets all currently connected nodes.
   */
  async execBatchCommand(
    command: string,
    targetNodes: string[] = [],
    options: ExecCommandOptions = {},
  ): Promise<OpsBatchNodeResult[]> {
    const actor = options.actor ?? 'api'
    const targets =
      targetNodes.length > 0 ? [...new Set(targetNodes)] : [...this.nodes.keys()]

    this.audit.record({
      actor,
      nodeId: targets.length === 1 ? targets[0]! : `fleet(${targets.length})`,
      action: 'job.run',
      target: command,
      allowed: true,
    })

    return Promise.all(
      targets.map(async (nodeId): Promise<OpsBatchNodeResult> => {
        const started = Date.now()
        if (!this.nodes.has(nodeId)) {
          return {
            nodeId,
            ok: false,
            allowed: true,
            exitCode: null,
            stdout: '',
            stderr: '',
            durationMs: 0,
            error: `node "${nodeId}" is offline`,
          }
        }
        try {
          const res = await this.execNodeCommand(nodeId, command, options)
          return toBatchNodeResult(nodeId, res, Date.now() - started)
        } catch (err) {
          return {
            nodeId,
            ok: false,
            allowed: true,
            exitCode: null,
            stdout: '',
            stderr: '',
            durationMs: Date.now() - started,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      }),
    )
  }

  /**
   * Execute a guarded command on a connected ops-agent over the multiplexed 'terminal' channel.
   */
  async execNodeCommand(
    nodeId: string,
    command: string,
    options: ExecCommandOptions = {},
  ): Promise<ExecCommandResult> {
    const actor = options.actor ?? 'api'
    const verdict = this.commandPolicy.evaluate(command)
    if (!verdict.allowed) {
      this.audit.record({
        actor,
        nodeId,
        action: 'terminal.denied',
        target: command,
        allowed: false,
        ...(verdict.reason !== undefined ? { detail: verdict.reason } : {}),
      })
      return {
        allowed: false,
        stdout: '',
        stderr: '',
        exitCode: -1,
        ...(verdict.reason !== undefined ? { deniedReason: verdict.reason } : {}),
        ...(verdict.matchedRule !== undefined ? { matchedRule: verdict.matchedRule } : {}),
      }
    }

    const stream = this.openNodeStream(nodeId, 'terminal')
    this.audit.record({
      actor,
      nodeId,
      action: 'terminal.exec',
      target: command,
      allowed: true,
    })

    const timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? 30_000, 120_000))
    const reqId = randomUUID()

    return new Promise<ExecCommandResult>((resolve, reject) => {
      let stdout = ''
      let stderr = ''
      let settled = false

      const finish = (result: ExecCommandResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        stream.close()
        resolve(result)
      }

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        stream.close()
        reject(new Error(`ops-core: terminal command timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      stream.on('data', (chunk: Buffer) => {
        let msg: {
          type?: string
          data?: string
          code?: number | null
          reason?: string
          matchedRule?: string
          message?: string
        }
        try {
          msg = JSON.parse(chunk.toString('utf8')) as typeof msg
        } catch {
          return
        }
        switch (msg.type) {
          case 'stdout':
            stdout += msg.data ?? ''
            break
          case 'stderr':
            stderr += msg.data ?? ''
            break
          case 'denied':
            finish({
              allowed: false,
              stdout,
              stderr,
              exitCode: -1,
              ...(msg.reason !== undefined ? { deniedReason: msg.reason } : {}),
              ...(msg.matchedRule !== undefined ? { matchedRule: msg.matchedRule } : {}),
            })
            break
          case 'exit':
            finish({ allowed: true, stdout, stderr, exitCode: msg.code ?? 0 })
            break
          case 'error':
            finish({
              allowed: true,
              stdout,
              stderr: stderr + (msg.message ? `${msg.message}\n` : ''),
              exitCode: 1,
            })
            break
        }
      })

      stream.once('close', () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve({ allowed: true, stdout, stderr, exitCode: null })
        }
      })

      stream.sendJson({
        type: 'exec',
        id: reqId,
        command,
        ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
        timeoutMs,
      })
    })
  }

  /**
   * Open an audited multiplexed port-forward stream to a connected ops-agent.
   */
  openPortForward(
    nodeId: string,
    targetHost: string,
    targetPort: number,
    options: { actor?: string } = {},
  ): MuxStream {
    this.audit.record({
      actor: options.actor ?? 'api',
      nodeId,
      action: 'portfwd.open',
      target: `${targetHost}:${targetPort}`,
      allowed: true,
    })
    return this.openNodeStream(nodeId, 'portfwd', { targetHost, targetPort })
  }

  /**
   * Assemble a structured diagnostic bundle (node status, alerts, metrics trend, audit, logs)
   * for AI Agent root-cause analysis.
   */
  buildDiagnosticBundle(nodeId: string, recentLogs?: string[]): OpsDiagnosticBundle {
    return buildDiagnosticContext({
      nodeId,
      node: this.getNode(nodeId) ?? null,
      latestMetrics: this.metrics.latest(nodeId) ?? null,
      recentMetrics: this.metrics.history(nodeId, 20),
      activeAlerts: this.alerts.activeForNode(nodeId),
      recentAudit: this.audit.list({ nodeId, limit: 20 }),
      ...(recentLogs !== undefined ? { recentLogs } : {}),
    })
  }

  /**
   * Generate a global fleet health inspection report across all nodes, alerts & synthetic checks.
   */
  buildFleetInspectionReport(): FleetInspectionReport {
    return buildFleetInspectionReport({
      nodes: this.listNodes(),
      latestByNode: this.metrics.latestAll(),
      firingAlerts: this.alerts.list({ status: 'firing', limit: 200 }),
      syntheticResults: this.synthetic.listResults(),
    })
  }

  /**
   * Render Prometheus text exposition metrics for the entire fleet.
   */
  renderPrometheusMetrics(): string {
    return renderPrometheusMetrics({
      latestByNode: this.metrics.latestAll(),
      firingAlertsCount: this.alerts.list({ status: 'firing', limit: 500 }).length,
      syntheticResults: this.synthetic.listResults(),
    })
  }

  /**
   * Attach an already-connected transport stream (e.g. Unix socket, custom tunnel,
   * or in-memory Duplex pair in unit tests) to the gateway handshake & mux pipeline.
   */
  attachSocket(socket: net.Socket | tls.TLSSocket, isTls = false): void {
    this.handleIncomingSocket(socket, isTls)
  }

  private handleIncomingSocket(socket: net.Socket | tls.TLSSocket, isTls: boolean): void {
    const decoder = new FrameDecoder()
    let settled = false

    const rejectHandshake = (code: string, message: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.off('data', onHandshakeData)
      try {
        socket.write(encodeJsonFrame(FrameType.AUTH_ERR, 0, { accepted: false, code, message } satisfies AuthErrPayload))
      } catch {
        // ignore write errors on broken sockets
      }
      socket.end()
      socket.destroy()
    }

    const timer = setTimeout(() => {
      rejectHandshake('HANDSHAKE_TIMEOUT', 'authentication handshake timed out')
    }, this.handshakeTimeoutMs)

    const onHandshakeData = (chunk: Buffer) => {
      let frames
      try {
        frames = decoder.push(chunk)
      } catch (err) {
        rejectHandshake('PROTOCOL_ERROR', err instanceof Error ? err.message : String(err))
        return
      }
      if (frames.length === 0) return

      const first = frames[0]!
      if (first.type !== FrameType.AUTH) {
        rejectHandshake('AUTH_REQUIRED', 'first frame must be AUTH')
        return
      }

      let auth: AuthPayload
      try {
        auth = decodeJsonPayload<AuthPayload>(first.payload)
      } catch {
        rejectHandshake('INVALID_AUTH_PAYLOAD', 'malformed JSON in AUTH frame')
        return
      }

      if (!auth.nodeId || typeof auth.nodeId !== 'string') {
        rejectHandshake('INVALID_NODE_ID', 'nodeId is required')
        return
      }

      let tlsSubjectCn: string | undefined
      if (isTls && this.tlsOpts?.requireMtls) {
        const certResult = verifyClientCertificate(socket as tls.TLSSocket, this.tlsOpts.allowedFingerprints)
        if (!certResult.authorized) {
          rejectHandshake('MTLS_UNAUTHORIZED', certResult.reason ?? 'client certificate rejected')
          return
        }
        tlsSubjectCn = certResult.subjectCn
      }

      if (this.tokens.length > 0 && !verifyToken(auth.token, this.tokens)) {
        rejectHandshake('INVALID_TOKEN', 'invalid registration token')
        return
      }

      // Handshake accepted!
      settled = true
      clearTimeout(timer)
      socket.off('data', onHandshakeData)

      const sessionId = randomUUID()
      const now = Date.now()
      const prevKnown = this.knownNodes.get(auth.nodeId)
      const mergedLabels: Record<string, string> = {
        ...(auth.labels ?? {}),
        ...(prevKnown?.labels ?? {}),
      }
      const snapshot: OpsNodeSnapshot = {
        nodeId: auth.nodeId,
        sessionId,
        hostname: auth.hostname || auth.nodeId,
        platform: auth.platform || 'unknown',
        arch: auth.arch || 'unknown',
        version: auth.version || '0.0.0',
        labels: mergedLabels,
        capabilities: auth.capabilities ?? [],
        remoteAddress: socket.remoteAddress ?? 'unknown',
        connectedAt: now,
        lastHeartbeatAt: now,
        rttMs: null,
        status: 'online',
        ...(tlsSubjectCn !== undefined ? { tlsSubjectCn } : {}),
      }

      const existing = this.nodes.get(auth.nodeId)
      if (existing) {
        existing.session.close()
        this.nodes.delete(auth.nodeId)
      }

      socket.write(
        encodeJsonFrame(FrameType.AUTH_OK, 0, {
          accepted: true,
          sessionId,
          serverTime: now,
          heartbeatIntervalMs: this.heartbeatIntervalMs,
        } satisfies AuthOkPayload),
      )

      const session = new MuxSession(socket, { role: 'server' })
      const record: ActiveNodeRecord = { snapshot, session }
      this.nodes.set(auth.nodeId, record)
      this.knownNodes.set(auth.nodeId, { ...snapshot, labels: { ...mergedLabels } })

      session.on('heartbeat', (rttMs: number | null) => {
        record.snapshot.lastHeartbeatAt = Date.now()
        record.snapshot.status = 'online'
        if (rttMs !== null) record.snapshot.rttMs = rttMs
      })

      session.on('stream', (stream: MuxStream) => {
        if (stream.channel === 'metrics') {
          stream.on('data', (chunk: Buffer) => {
            try {
              const parsed = JSON.parse(chunk.toString('utf8')) as NodeMetricSample
              const sample: NodeMetricSample = { ...parsed, nodeId: auth.nodeId }
              this.metrics.push(sample)
              this.alerts.evaluateMetrics(sample)
              this.emit('metrics', sample)
            } catch {
              // ignore malformed metric frames
            }
          })
        }
        this.emit('stream', { nodeId: auth.nodeId, sessionId, stream })
      })

      session.on('close', () => {
        const current = this.nodes.get(auth.nodeId)
        if (current && current.snapshot.sessionId === sessionId) {
          this.knownNodes.set(auth.nodeId, {
            ...current.snapshot,
            labels: { ...current.snapshot.labels },
            status: 'offline',
            disconnectedAt: Date.now(),
          })
          this.nodes.delete(auth.nodeId)
          this.saveState()
          this.emit('node-disconnected', { nodeId: auth.nodeId, sessionId })
        }
      })

      this.alerts.clearHeartbeatTimeout(auth.nodeId)
      this.saveState()
      this.emit('node-connected', { ...snapshot })
    }

    socket.on('data', onHandshakeData)
    socket.once('error', () => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
      }
    })
  }

  private sweepStaleNodes(): void {
    const now = Date.now()
    for (const [nodeId, rec] of this.nodes.entries()) {
      const elapsed = now - rec.snapshot.lastHeartbeatAt
      if (elapsed > this.heartbeatTimeoutMs) {
        rec.snapshot.status = 'stale'
        this.knownNodes.set(nodeId, {
          ...rec.snapshot,
          labels: { ...rec.snapshot.labels },
          status: 'offline',
          disconnectedAt: now,
        })
        rec.session.close()
        this.nodes.delete(nodeId)
        this.alerts.recordHeartbeatTimeout(nodeId)
        this.saveState()
        this.emit('node-timeout', { nodeId, sessionId: rec.snapshot.sessionId })
      } else if (elapsed > this.heartbeatIntervalMs * 1.5) {
        rec.snapshot.status = 'stale'
      }
    }
  }
}
