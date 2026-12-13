// @mediabase/ops-agent — lightweight outbound multiplexed daemon & SDK.
//
// Connects outbound to @mediabase/ops-core over TLS/mTLS or TCP, authenticates
// with token / client certificate, keeps the connection alive with periodic
// heartbeats, dispatches multiplexed logical streams to registered channel
// handlers, and reconnects automatically with bounded exponential backoff.

import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import tls from 'node:tls'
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
} from '../../ops-core/src/protocol.js'
import { MetricsCollector, type OpsMetricProbe } from './metrics.js'

export {
  createProcessProbe,
  MetricsCollector,
  parseDarwinNetstatIbn,
  parseDarwinVmStat,
  parseDfOutput,
  parseDockerPs,
  parseLinuxDiskStats,
  parseLinuxProcNetDev,
  parseListeningPorts,
  parseNvidiaSmiCsv,
  parseServicesOutput,
  parseTcpStates,
  parseTopProcesses,
  type MetricsCollectorOptions,
  type OpsMetricProbe,
} from './metrics.js'
export {
  createLogsChannelHandler,
  executeLogTail,
  validateLogFilePath,
  type LogsHandlerOptions,
  type LogSourceKind,
  type LogTailRequest,
  type LogTailResponse,
} from './logs.js'
export {
  createFsChannelHandler,
  executeFsRequest,
  validateFsPath,
  type FsEntry,
  type FsHandlerOptions,
  type FsListRequest,
  type FsListResponse,
  type FsReadRequest,
  type FsReadResponse,
  type FsRequest,
  type FsResponse,
} from './fs.js'
export {
  applyOtaUpdate,
  computeSha256File,
  createOtaChannelHandler,
  type OtaChannelMessage,
  type OtaUpdateRequest,
  type OtaUpdateResult,
} from './ota.js'
export {
  createTerminalChannelHandler,
  type TerminalHandlerOptions,
  type TerminalRequestMessage,
  type TerminalResponseMessage,
} from './terminal.js'
export {
  createPortForwardChannelHandler,
  type PortForwardHandlerOptions,
} from './portfwd.js'
export {
  renderEnvTemplate,
  renderLaunchdPlist,
  renderSystemdUnit,
  writeServiceFiles,
  type OpsServiceOptions,
  type WrittenServiceFiles,
} from './service.js'

export interface OpsAgentTlsOptions {
  enabled?: boolean
  caPath?: string
  certPath?: string
  keyPath?: string
  ca?: string | Buffer
  cert?: string | Buffer
  key?: string | Buffer
  servername?: string
  rejectUnauthorized?: boolean
}

export interface OpsAgentMetricsOptions {
  enabled?: boolean
  intervalMs?: number
  mounts?: string[]
  probes?: OpsMetricProbe[]
}

export interface OpsAgentOptions {
  host: string
  port: number
  nodeId?: string
  token?: string
  version?: string
  labels?: Record<string, string>
  capabilities?: string[]
  tls?: OpsAgentTlsOptions
  metrics?: OpsAgentMetricsOptions
  handshakeTimeoutMs?: number
  heartbeatIntervalMs?: number
  reconnectMinMs?: number
  reconnectMaxMs?: number
  connectTransport?: () => Promise<net.Socket | tls.TLSSocket>
}

export type ChannelStreamHandler = (stream: MuxStream) => void

export class OpsAgent extends EventEmitter {
  private readonly host: string
  private readonly port: number
  private readonly nodeId: string
  private readonly token: string | undefined
  private readonly version: string
  private readonly labels: Record<string, string>
  private readonly capabilities: string[]
  private readonly tlsOpts: OpsAgentTlsOptions | undefined
  private readonly handshakeTimeoutMs: number
  private readonly requestedHeartbeatMs: number
  private readonly reconnectMinMs: number
  private readonly reconnectMaxMs: number
  private readonly connectTransport: (() => Promise<net.Socket | tls.TLSSocket>) | undefined
  private readonly metricsEnabled: boolean
  private readonly metricsIntervalMs: number
  private readonly metricsCollector: MetricsCollector

  private readonly channelHandlers = new Map<string, ChannelStreamHandler>()
  private session: MuxSession | null = null
  private sessionId: string | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private metricsTimer: ReturnType<typeof setInterval> | null = null
  private metricsStream: MuxStream | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempt = 0
  private stopped = true

  constructor(options: OpsAgentOptions) {
    super()
    this.host = options.host
    this.port = options.port
    this.nodeId = options.nodeId?.trim() || os.hostname()
    this.token = options.token
    this.version = options.version ?? '0.1.6'
    this.labels = options.labels ?? {}
    this.capabilities = options.capabilities ?? ['heartbeat', 'mux']
    this.tlsOpts = options.tls
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000
    this.requestedHeartbeatMs = options.heartbeatIntervalMs ?? 15_000
    this.reconnectMinMs = options.reconnectMinMs ?? 1_000
    this.reconnectMaxMs = options.reconnectMaxMs ?? 30_000
    this.connectTransport = options.connectTransport
    this.metricsEnabled = options.metrics?.enabled ?? false
    this.metricsIntervalMs = Math.max(200, options.metrics?.intervalMs ?? 5_000)
    this.metricsCollector = new MetricsCollector({
      nodeId: this.nodeId,
      ...(options.metrics?.mounts ? { mounts: options.metrics.mounts } : {}),
      ...(options.metrics?.probes ? { probes: options.metrics.probes } : {}),
    })
  }

  get id(): string {
    return this.nodeId
  }

  get currentSessionId(): string | null {
    return this.sessionId
  }

  get isConnected(): boolean {
    return this.session !== null && !this.session.isClosed
  }

  registerProbe(probe: OpsMetricProbe): () => void {
    return this.metricsCollector.registerProbe(probe)
  }

  registerChannelHandler(channel: string, handler: ChannelStreamHandler): () => void {
    this.channelHandlers.set(channel, handler)
    return () => {
      if (this.channelHandlers.get(channel) === handler) {
        this.channelHandlers.delete(channel)
      }
    }
  }

  openStream(channel: string, metadata: Record<string, unknown> = {}): MuxStream {
    if (!this.session || this.session.isClosed) {
      throw new Error('ops-agent: not connected to ops-core')
    }
    return this.session.openStream(channel, metadata)
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.reconnectAttempt = 0
    void this.connectOnce()
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.clearHeartbeat()
    this.clearMetrics()
    if (this.session) {
      this.session.close()
      this.session = null
    }
    this.sessionId = null
  }

  /**
   * Compute bounded exponential backoff delay (exposed for deterministic testing).
   */
  computeBackoffMs(attempt: number, jitterRatio = Math.random()): number {
    const exp = Math.min(this.reconnectMaxMs, this.reconnectMinMs * Math.pow(2, Math.max(0, attempt)))
    const jitter = exp * 0.2 * Math.max(0, Math.min(1, jitterRatio))
    return Math.round(exp + jitter)
  }

  private async connectOnce(): Promise<void> {
    if (this.stopped) return

    let socket: net.Socket | tls.TLSSocket
    try {
      socket = await this.openSocket()
    } catch (err) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)))
      this.scheduleReconnect()
      return
    }

    let authResult: AuthOkPayload
    try {
      authResult = await this.performHandshake(socket)
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      socket.destroy()
      this.emit('auth-error', error)
      // Do not loop aggressively on explicit auth rejection; let caller decide or retry slowly.
      if (!this.stopped && !error.message.includes('INVALID_TOKEN') && !error.message.includes('MTLS_UNAUTHORIZED')) {
        this.scheduleReconnect()
      }
      return
    }

    this.reconnectAttempt = 0
    this.sessionId = authResult.sessionId
    const session = new MuxSession(socket, { role: 'client' })
    this.session = session

    session.on('stream', (stream: MuxStream) => {
      const handler = this.channelHandlers.get(stream.channel)
      if (handler) {
        handler(stream)
      } else {
        this.emit('stream', stream)
      }
    })

    session.on('error', (err: Error) => {
      this.emit('error', err)
    })

    session.on('close', () => {
      this.clearHeartbeat()
      this.clearMetrics()
      if (this.session === session) {
        this.session = null
        this.sessionId = null
      }
      this.emit('disconnected')
      if (!this.stopped) {
        this.scheduleReconnect()
      }
    })

    const intervalMs = Math.max(500, Math.min(this.requestedHeartbeatMs, authResult.heartbeatIntervalMs))
    this.startHeartbeat(session, intervalMs)
    if (this.metricsEnabled) {
      this.startMetricsReporter(session)
    }
    this.emit('connected', { sessionId: authResult.sessionId, heartbeatIntervalMs: intervalMs })
  }

  private openSocket(): Promise<net.Socket | tls.TLSSocket> {
    if (this.connectTransport) {
      return this.connectTransport()
    }
    return new Promise((resolve, reject) => {
      const useTls = Boolean(this.tlsOpts?.enabled)
      let socket: net.Socket | tls.TLSSocket

      if (useTls && this.tlsOpts) {
        const ca = this.tlsOpts.ca ?? (this.tlsOpts.caPath ? readFileSync(this.tlsOpts.caPath) : undefined)
        const cert = this.tlsOpts.cert ?? (this.tlsOpts.certPath ? readFileSync(this.tlsOpts.certPath) : undefined)
        const key = this.tlsOpts.key ?? (this.tlsOpts.keyPath ? readFileSync(this.tlsOpts.keyPath) : undefined)
        socket = tls.connect(
          {
            host: this.host,
            port: this.port,
            ...(ca !== undefined ? { ca } : {}),
            ...(cert !== undefined ? { cert } : {}),
            ...(key !== undefined ? { key } : {}),
            ...(this.tlsOpts.servername !== undefined ? { servername: this.tlsOpts.servername } : {}),
            rejectUnauthorized: this.tlsOpts.rejectUnauthorized ?? true,
          },
          () => {
            socket.off('error', onErr)
            resolve(socket)
          },
        )
      } else {
        socket = net.createConnection({ host: this.host, port: this.port }, () => {
          socket.off('error', onErr)
          resolve(socket)
        })
      }

      const onErr = (err: Error) => {
        socket.destroy()
        reject(err)
      }
      socket.once('error', onErr)
    })
  }

  private performHandshake(socket: net.Socket | tls.TLSSocket): Promise<AuthOkPayload> {
    return new Promise((resolve, reject) => {
      const decoder = new FrameDecoder()
      let settled = false

      const cleanup = () => {
        clearTimeout(timer)
        socket.off('data', onData)
        socket.off('error', onError)
        socket.off('close', onClose)
      }

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error('ops-agent: auth handshake timed out'))
      }, this.handshakeTimeoutMs)

      const onError = (err: Error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      }

      const onClose = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error('ops-agent: socket closed before auth completed'))
      }

      const onData = (chunk: Buffer) => {
        let frames
        try {
          frames = decoder.push(chunk)
        } catch (err) {
          if (!settled) {
            settled = true
            cleanup()
            reject(err instanceof Error ? err : new Error(String(err)))
          }
          return
        }
        if (frames.length === 0) return

        const frame = frames[0]!
        settled = true
        cleanup()

        if (frame.type === FrameType.AUTH_OK) {
          try {
            resolve(decodeJsonPayload<AuthOkPayload>(frame.payload))
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)))
          }
          return
        }

        if (frame.type === FrameType.AUTH_ERR) {
          try {
            const errPayload = decodeJsonPayload<AuthErrPayload>(frame.payload)
            reject(new Error(`ops-agent: auth rejected [${errPayload.code}]: ${errPayload.message}`))
          } catch {
            reject(new Error('ops-agent: auth rejected'))
          }
          return
        }

        reject(new Error(`ops-agent: unexpected frame type 0x${frame.type.toString(16)} during handshake`))
      }

      socket.on('data', onData)
      socket.once('error', onError)
      socket.once('close', onClose)

      const payload: AuthPayload = {
        nodeId: this.nodeId,
        ...(this.token !== undefined ? { token: this.token } : {}),
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        version: this.version,
        labels: this.labels,
        capabilities: this.capabilities,
      }
      socket.write(encodeJsonFrame(FrameType.AUTH, 0, payload))
    })
  }

  private startHeartbeat(session: MuxSession, intervalMs: number): void {
    this.clearHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (session.isClosed) return
      void session
        .ping(Math.min(5000, intervalMs))
        .then((rttMs) => {
          this.emit('heartbeat', rttMs)
        })
        .catch(() => {
          session.close()
        })
    }, intervalMs)
    this.heartbeatTimer.unref()
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private startMetricsReporter(session: MuxSession): void {
    this.clearMetrics()
    const stream = session.openStream('metrics')
    this.metricsStream = stream
    const pushOnce = () => {
      if (session.isClosed || stream.isClosed) return
      void this.metricsCollector
        .collect()
        .then((sample) => {
          if (!session.isClosed && !stream.isClosed) {
            stream.sendJson(sample)
            this.emit('metrics-sent', sample)
          }
        })
        .catch(() => {
          // ignore transient probe errors
        })
    }
    pushOnce()
    this.metricsTimer = setInterval(pushOnce, this.metricsIntervalMs)
    this.metricsTimer.unref()
  }

  private clearMetrics(): void {
    if (this.metricsTimer) {
      clearInterval(this.metricsTimer)
      this.metricsTimer = null
    }
    if (this.metricsStream) {
      this.metricsStream.close(false)
      this.metricsStream = null
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return
    const delayMs = this.computeBackoffMs(this.reconnectAttempt++)
    this.emit('reconnecting', { attempt: this.reconnectAttempt, delayMs })
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connectOnce()
    }, delayMs)
    this.reconnectTimer.unref()
  }
}
