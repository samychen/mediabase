// @mediabase/ops-core — TLS/TCP long-connection node gateway with handshake auth,
// live node registry, heartbeat supervision, synthetic checks, log tailing,
// persistent rules/channels, and multiplexed stream dispatch.

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs, { readFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import {
  AlertEngine,
  buildDiagnosticContext,
  type AlertEngineOptions,
  type AlertNotificationChannel,
  type OpsAlert,
  type OpsAlertRule,
  type OpsDiagnosticBundle,
} from './alerts.js'
import { verifyClientCertificate, verifyToken } from './auth.js'
import { MetricsRingBuffer, type NodeMetricSample } from './metrics.js'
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
  /** Optional JSON file path to persist alert rules, notification channels & synthetic targets. */
  statePath?: string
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
  status: 'online' | 'stale'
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
  syntheticTargets?: SyntheticTarget[]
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

  private server: net.Server | tls.Server | null = null
  private boundAddress: OpsGatewayAddress | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private readonly nodes = new Map<string, ActiveNodeRecord>()
  readonly metrics: MetricsRingBuffer
  readonly commandPolicy: CommandPolicy
  readonly audit: OpsAuditLog
  readonly alerts: AlertEngine
  readonly synthetic: SyntheticMonitor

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
    this.alerts.on('alert', (alert: OpsAlert) => this.emit('alert', alert))
    this.alerts.on('alert-resolved', (alert: OpsAlert) => this.emit('alert-resolved', alert))
    this.synthetic.on('result', (res: SyntheticCheckResult) => {
      this.alerts.evaluateSyntheticResult(res)
      this.emit('synthetic-result', res)
    })

    if (this.statePath) {
      this.loadState()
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
      const payload: PersistedOpsState = {
        version: 1,
        rules: alertState.rules,
        channels: alertState.channels,
        syntheticTargets: this.synthetic.exportState(),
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
      })
      if (Array.isArray(parsed.syntheticTargets)) {
        this.synthetic.importState(parsed.syntheticTargets)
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

    return this.boundAddress
  }

  async stop(): Promise<void> {
    this.synthetic.stop()
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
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
    return [...this.nodes.values()].map((r) => ({ ...r.snapshot }))
  }

  getNode(nodeId: string): OpsNodeSnapshot | undefined {
    const rec = this.nodes.get(nodeId)
    return rec ? { ...rec.snapshot } : undefined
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
    rec.session.close()
    this.nodes.delete(nodeId)
    this.audit.record({
      actor,
      nodeId,
      action: 'node.disconnect',
      target: nodeId,
      allowed: true,
    })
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
      const snapshot: OpsNodeSnapshot = {
        nodeId: auth.nodeId,
        sessionId,
        hostname: auth.hostname || auth.nodeId,
        platform: auth.platform || 'unknown',
        arch: auth.arch || 'unknown',
        version: auth.version || '0.0.0',
        labels: auth.labels ?? {},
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
          this.nodes.delete(auth.nodeId)
          this.emit('node-disconnected', { nodeId: auth.nodeId, sessionId })
        }
      })

      this.alerts.clearHeartbeatTimeout(auth.nodeId)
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
        rec.session.close()
        this.nodes.delete(nodeId)
        this.alerts.recordHeartbeatTimeout(nodeId)
        this.emit('node-timeout', { nodeId, sessionId: rec.snapshot.sessionId })
      } else if (elapsed > this.heartbeatIntervalMs * 1.5) {
        rec.snapshot.status = 'stale'
      }
    }
  }
}
