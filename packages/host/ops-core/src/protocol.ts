// @mediabase/ops-core — clean-room binary framing & bidirectional stream multiplexer.
//
// Wire layout (12-byte big-endian header + payload):
//   [0..1]  magic:    0x4D 0x42 ("MB")
//   [2]     version:  0x01
//   [3]     type:     FrameType
//   [4..7]  streamId: uint32 BE (0 for control frames; odd=agent-initiated, even=core-initiated)
//   [8..11] length:   uint32 BE payload byte length
//   [12..]  payload:  UTF-8 JSON (control frames) or raw bytes (STREAM_DATA)

import { EventEmitter } from 'node:events'
import type { Duplex } from 'node:stream'

export const PROTOCOL_MAGIC_0 = 0x4d // 'M'
export const PROTOCOL_MAGIC_1 = 0x42 // 'B'
export const PROTOCOL_VERSION = 1
export const FRAME_HEADER_BYTES = 12
export const DEFAULT_MAX_FRAME_BYTES = 4 * 1024 * 1024 // 4 MiB

export const FrameType = {
  AUTH: 0x01,
  AUTH_OK: 0x02,
  AUTH_ERR: 0x03,
  PING: 0x04,
  PONG: 0x05,
  STREAM_OPEN: 0x10,
  STREAM_DATA: 0x11,
  STREAM_CLOSE: 0x12,
} as const

export type FrameTypeValue = (typeof FrameType)[keyof typeof FrameType]

export interface WireFrame {
  type: FrameTypeValue
  streamId: number
  payload: Buffer
}

export interface AuthPayload {
  nodeId: string
  token?: string
  hostname: string
  platform: string
  arch: string
  version: string
  labels?: Record<string, string>
  capabilities?: string[]
}

export interface AuthOkPayload {
  accepted: true
  sessionId: string
  serverTime: number
  heartbeatIntervalMs: number
}

export interface AuthErrPayload {
  accepted: false
  code: string
  message: string
}

export interface PingPayload {
  seq: number
  ts: number
}

export interface PongPayload {
  seq: number
  ts: number
  echoTs: number
}

export interface StreamOpenPayload {
  channel: string
  metadata?: Record<string, unknown>
}

export function encodeFrame(type: FrameTypeValue, streamId: number, payload?: Buffer | Uint8Array | string): Buffer {
  const body =
    payload === undefined
      ? Buffer.alloc(0)
      : Buffer.isBuffer(payload)
        ? payload
        : typeof payload === 'string'
          ? Buffer.from(payload, 'utf8')
          : Buffer.from(payload)
  const out = Buffer.allocUnsafe(FRAME_HEADER_BYTES + body.length)
  out[0] = PROTOCOL_MAGIC_0
  out[1] = PROTOCOL_MAGIC_1
  out[2] = PROTOCOL_VERSION
  out[3] = type
  out.writeUInt32BE(streamId >>> 0, 4)
  out.writeUInt32BE(body.length >>> 0, 8)
  if (body.length > 0) body.copy(out, FRAME_HEADER_BYTES)
  return out
}

export function encodeJsonFrame(type: FrameTypeValue, streamId: number, value: unknown): Buffer {
  return encodeFrame(type, streamId, Buffer.from(JSON.stringify(value), 'utf8'))
}

export function decodeJsonPayload<T>(payload: Buffer): T {
  return JSON.parse(payload.toString('utf8')) as T
}

/**
 * Incremental streaming decoder for length-prefixed MB frames.
 * Guards against malformed magic bytes, unsupported versions, and oversized frames.
 */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0)
  private readonly maxFrameBytes: number

  constructor(maxFrameBytes = DEFAULT_MAX_FRAME_BYTES) {
    this.maxFrameBytes = maxFrameBytes
  }

  push(chunk: Buffer): WireFrame[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk])
    const frames: WireFrame[] = []

    while (this.buf.length >= FRAME_HEADER_BYTES) {
      if (this.buf[0] !== PROTOCOL_MAGIC_0 || this.buf[1] !== PROTOCOL_MAGIC_1) {
        throw new Error(`ops-protocol: invalid frame magic 0x${this.buf[0]?.toString(16)}${this.buf[1]?.toString(16)}`)
      }
      const version = this.buf[2]
      if (version !== PROTOCOL_VERSION) {
        throw new Error(`ops-protocol: unsupported protocol version ${String(version)}`)
      }
      const type = this.buf[3] as FrameTypeValue
      const streamId = this.buf.readUInt32BE(4)
      const length = this.buf.readUInt32BE(8)
      if (length > this.maxFrameBytes) {
        throw new Error(`ops-protocol: frame payload ${length} exceeds max ${this.maxFrameBytes}`)
      }
      const total = FRAME_HEADER_BYTES + length
      if (this.buf.length < total) break

      const payload = Buffer.from(this.buf.subarray(FRAME_HEADER_BYTES, total))
      this.buf = this.buf.subarray(total)
      frames.push({ type, streamId, payload })
    }

    return frames
  }
}

/**
 * A single logical bidirectional stream multiplexed over a MuxSession.
 */
export class MuxStream extends EventEmitter {
  readonly id: number
  readonly channel: string
  readonly metadata: Record<string, unknown>
  private closed = false
  private readonly sendFrame: (frame: Buffer) => void
  private readonly onDispose: () => void

  constructor(
    id: number,
    channel: string,
    metadata: Record<string, unknown>,
    sendFrame: (frame: Buffer) => void,
    onDispose: () => void,
  ) {
    super()
    this.id = id
    this.channel = channel
    this.metadata = metadata
    this.sendFrame = sendFrame
    this.onDispose = onDispose
  }

  get isClosed(): boolean {
    return this.closed
  }

  send(data: Buffer | Uint8Array | string): void {
    if (this.closed) throw new Error(`ops-mux: stream ${this.id} (${this.channel}) is closed`)
    this.sendFrame(encodeFrame(FrameType.STREAM_DATA, this.id, data))
  }

  sendJson(value: unknown): void {
    this.send(Buffer.from(JSON.stringify(value), 'utf8'))
  }

  close(notifyPeer = true): void {
    if (this.closed) return
    this.closed = true
    if (notifyPeer) {
      try {
        this.sendFrame(encodeFrame(FrameType.STREAM_CLOSE, this.id))
      } catch {
        // underlying socket may already be closed
      }
    }
    this.onDispose()
    this.emit('close')
  }

  /** @internal */
  _deliverData(payload: Buffer): void {
    if (!this.closed) this.emit('data', payload)
  }

  /** @internal */
  _deliverRemoteClose(): void {
    this.close(false)
  }
}

interface PendingPing {
  sentAt: number
  resolve: (rttMs: number) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface MuxSessionOptions {
  /** 'server' allocates even stream IDs (2,4,...); 'client' allocates odd IDs (1,3,...). */
  role: 'server' | 'client'
  maxFrameBytes?: number
}

/**
 * Bidirectional multiplexed session running over an already-authenticated socket.
 * Emits:
 *  - 'stream' (stream: MuxStream)
 *  - 'heartbeat' (rttMs: number | null)
 *  - 'frame' (frame: WireFrame)
 *  - 'error' (err: Error)
 *  - 'close' ()
 */
export class MuxSession extends EventEmitter {
  private readonly socket: Duplex
  private readonly decoder: FrameDecoder
  private readonly streams = new Map<number, MuxStream>()
  private readonly pendingPings = new Map<number, PendingPing>()
  private nextStreamId: number
  private nextPingSeq = 1
  private closed = false

  constructor(socket: Duplex, options: MuxSessionOptions) {
    super()
    this.socket = socket
    this.decoder = new FrameDecoder(options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES)
    this.nextStreamId = options.role === 'server' ? 2 : 1

    this.socket.on('data', (chunk: Buffer) => this.handleChunk(chunk))
    this.socket.on('error', (err: Error) => this.emit('error', err))
    this.socket.on('close', () => this.cleanup())
  }

  get isClosed(): boolean {
    return this.closed
  }

  get activeStreamCount(): number {
    return this.streams.size
  }

  writeRaw(frame: Buffer): void {
    if (this.closed) throw new Error('ops-mux: session is closed')
    this.socket.write(frame)
  }

  /**
   * Open a new multiplexed logical stream on the named channel (e.g. 'metrics', 'pty', 'portfwd').
   */
  openStream(channel: string, metadata: Record<string, unknown> = {}): MuxStream {
    if (this.closed) throw new Error('ops-mux: session is closed')
    const id = this.nextStreamId
    this.nextStreamId += 2
    const stream = new MuxStream(
      id,
      channel,
      metadata,
      (frame) => this.writeRaw(frame),
      () => {
        this.streams.delete(id)
      },
    )
    this.streams.set(id, stream)
    this.writeRaw(encodeJsonFrame(FrameType.STREAM_OPEN, id, { channel, metadata } satisfies StreamOpenPayload))
    return stream
  }

  /**
   * Send a PING control frame and resolve with round-trip latency in ms.
   */
  ping(timeoutMs = 5000): Promise<number> {
    if (this.closed) return Promise.reject(new Error('ops-mux: session is closed'))
    const seq = this.nextPingSeq++
    const sentAt = Date.now()
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingPings.delete(seq)
        reject(new Error(`ops-mux: ping #${seq} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pendingPings.set(seq, { sentAt, resolve, reject, timer })
      try {
        this.writeRaw(encodeJsonFrame(FrameType.PING, 0, { seq, ts: sentAt } satisfies PingPayload))
      } catch (err) {
        clearTimeout(timer)
        this.pendingPings.delete(seq)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  close(): void {
    if (this.closed) return
    this.cleanup()
    try {
      this.socket.end()
      this.socket.destroy()
    } catch {
      // ignore socket teardown error
    }
  }

  private handleChunk(chunk: Buffer): void {
    let frames: WireFrame[]
    try {
      frames = this.decoder.push(chunk)
    } catch (err) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)))
      this.close()
      return
    }
    for (const frame of frames) {
      this.handleFrame(frame)
    }
  }

  private handleFrame(frame: WireFrame): void {
    switch (frame.type) {
      case FrameType.PING: {
        try {
          const ping = decodeJsonPayload<PingPayload>(frame.payload)
          this.writeRaw(
            encodeJsonFrame(FrameType.PONG, 0, {
              seq: ping.seq,
              ts: Date.now(),
              echoTs: ping.ts,
            } satisfies PongPayload),
          )
          this.emit('heartbeat', null)
        } catch {
          // ignore malformed ping
        }
        return
      }
      case FrameType.PONG: {
        try {
          const pong = decodeJsonPayload<PongPayload>(frame.payload)
          const pending = this.pendingPings.get(pong.seq)
          if (pending) {
            clearTimeout(pending.timer)
            this.pendingPings.delete(pong.seq)
            const rttMs = Math.max(0, Date.now() - pending.sentAt)
            this.emit('heartbeat', rttMs)
            pending.resolve(rttMs)
          }
        } catch {
          // ignore malformed pong
        }
        return
      }
      case FrameType.STREAM_OPEN: {
        let info: StreamOpenPayload
        try {
          info = decodeJsonPayload<StreamOpenPayload>(frame.payload)
        } catch {
          return
        }
        const stream = new MuxStream(
          frame.streamId,
          info.channel,
          info.metadata ?? {},
          (f) => this.writeRaw(f),
          () => {
            this.streams.delete(frame.streamId)
          },
        )
        this.streams.set(frame.streamId, stream)
        this.emit('stream', stream)
        return
      }
      case FrameType.STREAM_DATA: {
        const stream = this.streams.get(frame.streamId)
        if (stream) stream._deliverData(frame.payload)
        return
      }
      case FrameType.STREAM_CLOSE: {
        const stream = this.streams.get(frame.streamId)
        if (stream) stream._deliverRemoteClose()
        return
      }
      default:
        this.emit('frame', frame)
    }
  }

  private cleanup(): void {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pendingPings.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('ops-mux: session closed'))
    }
    this.pendingPings.clear()
    for (const stream of [...this.streams.values()]) {
      stream._deliverRemoteClose()
    }
    this.streams.clear()
    this.emit('close')
  }
}
