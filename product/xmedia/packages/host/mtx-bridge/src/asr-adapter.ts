// Host-side open-source ASR adapter for whisper.cpp CLI and FunASR WebSocket.
// Routes 16 kHz mono WAV extraction and real-time 16 kHz mono s16le PCM
// streaming to the native xmedia-kit C++20 engine (`AudioExtractRunner`) when
// running, and falls back transparently to host FFmpeg CLI when offline.

import { randomUUID } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { killChildGracefully, resolveFfmpegBinary } from './ffmpeg-proc.js'

export type OfflineAsrEngine = 'whisper.cpp' | 'funasr'
export type AsrAudioEngine = 'xmedia-kit' | 'ffmpeg-cli'

/** Minimal structural contract satisfied by `@xmedia/host-engine`'s `ctx.xmedia` service. */
export interface XmediaAsrEngine {
  engineState(): { running: boolean; pid: number | null }
  publishStart(
    input: string,
    options?: {
      jobId?: string | undefined
      output?: string | undefined
      format?: string | undefined
      videoCodec?: string | undefined
      audioCodec?: string | undefined
      realtime?: boolean | undefined
      audioExtract?: boolean | undefined
      audioSampleRate?: number | undefined
      audioChannels?: number | undefined
      pcmStream?: boolean | undefined
    },
  ): Promise<{ jobId: string; running: boolean; done: boolean; ok: boolean; error: string }>
  publishStop(options?: { jobId?: string | undefined }): Promise<unknown>
  publishStatus(options?: { jobId?: string | undefined }): Promise<{
    running: boolean
    done: boolean
    ok: boolean
    error: string
  }>
}

export interface WhisperCliOptions {
  binaryPath?: string
  modelPath: string
  language?: string
  threads?: number
  outputFormat?: 'srt' | 'vtt' | 'json'
  outputPrefix?: string
  /** Optional native xmedia-kit engine; preferred over FFmpeg CLI when running. */
  xmedia?: XmediaAsrEngine | undefined
}

export interface FunAsrServerConfig {
  wsUrl: string
  mode: '2pass' | 'online' | 'offline'
  chunkSize: [number, number, number]
  itn: boolean
}

export interface TranscribedCue {
  startSec: number
  endSec: number
  text: string
}

export interface AsrCapabilities {
  ffmpegBinary: string | null
  whisperBinary: string | null
  defaultFunAsrWsUrl: string
}

export const DEFAULT_FUNASR_CONFIG: FunAsrServerConfig = {
  wsUrl: 'ws://127.0.0.1:10095',
  mode: '2pass',
  chunkSize: [5, 10, 5],
  itn: true,
}

function findFirstExisting(candidates: readonly string[]): string | null {
  for (const c of candidates) {
    if (c && existsSync(c)) return c
  }
  return null
}

export function probeAsrCapabilities(): AsrCapabilities {
  const resolvedFfmpeg = resolveFfmpegBinary()
  const ffmpegBinary = existsSync(resolvedFfmpeg) ? resolvedFfmpeg : null
  const whisperBinary = findFirstExisting([
    process.env.WHISPER_CLI_BIN ?? '',
    '/opt/homebrew/bin/whisper-cli',
    '/usr/local/bin/whisper-cli',
    '/usr/bin/whisper-cli',
    '/opt/homebrew/bin/whisper-cpp',
  ])
  return {
    ffmpegBinary,
    whisperBinary,
    defaultFunAsrWsUrl: process.env.FUNASR_WS_URL || DEFAULT_FUNASR_CONFIG.wsUrl,
  }
}

/**
 * Builds deterministic CLI arguments for offline `whisper.cpp` (`whisper-cli`)
 * so the host engine can transcribe recorded MediaMTX segments into SRT/VTT/JSON.
 */
export function buildWhisperCliArgs(
  inputAudioPath: string,
  opts: WhisperCliOptions,
): { command: string; args: string[] } {
  const command = (opts.binaryPath ?? 'whisper-cli').trim() || 'whisper-cli'
  const args: string[] = ['-m', opts.modelPath, '-f', inputAudioPath]
  if (opts.language) args.push('-l', opts.language)
  if (typeof opts.threads === 'number' && opts.threads > 0) {
    args.push('-t', String(Math.floor(opts.threads)))
  }
  const fmt = opts.outputFormat ?? 'json'
  if (fmt === 'srt') args.push('-osrt')
  else if (fmt === 'vtt') args.push('-ovtt')
  else args.push('-oj')
  if (opts.outputPrefix) args.push('-of', opts.outputPrefix)
  return { command, args }
}

/**
 * Builds the standard FFmpeg command arguments to extract 16 kHz mono PCM WAV
 * required by both whisper.cpp and FunASR offline models.
 */
export function buildAsrAudioExtractArgs(
  inputMediaPath: string,
  outputWavPath: string,
): string[] {
  return [
    '-y',
    '-i',
    inputMediaPath,
    '-vn',
    '-acodec',
    'pcm_s16le',
    '-ar',
    '16000',
    '-ac',
    '1',
    outputWavPath,
  ]
}

/**
 * Parses `whisper-cli -oj` JSON output (`transcription: [{ offsets: { from, to }, text }]`
 * or `segments: [{ start, end, text }]`) into normalized cues.
 */
export function parseWhisperCliJson(raw: unknown): TranscribedCue[] {
  if (!raw || typeof raw !== 'object') return []
  const rec = raw as {
    transcription?: Array<{
      offsets?: { from?: number; to?: number }
      text?: string
    }>
    segments?: Array<{ start?: number; end?: number; text?: string }>
  }
  if (Array.isArray(rec.transcription)) {
    const out: TranscribedCue[] = []
    for (const seg of rec.transcription) {
      const text = (seg.text ?? '').trim()
      if (!text) continue
      const fromMs = Number(seg.offsets?.from ?? 0)
      const toMs = Number(seg.offsets?.to ?? fromMs + 2000)
      out.push({
        startSec: Number((Math.max(0, fromMs) / 1000).toFixed(2)),
        endSec: Number((Math.max(fromMs + 200, toMs) / 1000).toFixed(2)),
        text,
      })
    }
    return out
  }
  if (Array.isArray(rec.segments)) {
    const out: TranscribedCue[] = []
    for (const seg of rec.segments) {
      const text = (seg.text ?? '').trim()
      if (!text) continue
      const startSec = Math.max(0, Number(seg.start) || 0)
      const endSec = Math.max(startSec + 0.2, Number(seg.end) || startSec + 2)
      out.push({
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        text,
      })
    }
    return out
  }
  return []
}

function runExecFile(cmd: string, args: string[], timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message || err).trim().slice(0, 400)
        reject(new Error(`${cmd} failed: ${detail}`))
        return
      }
      resolve(String(stdout))
    })
  })
}

async function extractWavWithXmedia(
  xmedia: XmediaAsrEngine,
  inputMediaPath: string,
  wavPath: string,
  timeoutMs = 120_000,
): Promise<void> {
  const jobId = `asr-wav-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const started = await xmedia.publishStart(inputMediaPath, {
    jobId,
    output: wavPath,
    format: 'wav',
    videoCodec: 'none',
    audioCodec: 'pcm_s16le',
    realtime: false,
    audioExtract: true,
    audioSampleRate: 16000,
    audioChannels: 1,
    pcmStream: false,
  })
  if (started.done && !started.running) {
    if (!started.ok) throw new Error(started.error || 'xmedia-kit audio extract failed')
    return
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 80))
    const st = await xmedia.publishStatus({ jobId })
    if (st.done && !st.running) {
      if (!st.ok) throw new Error(st.error || 'xmedia-kit audio extract failed')
      return
    }
  }
  await xmedia.publishStop({ jobId }).catch(() => undefined)
  throw new Error('xmedia-kit audio extract timed out')
}

/**
 * Extracts 16 kHz mono WAV from `inputMediaPath` (preferring native xmedia-kit
 * C++20 `AudioExtractRunner`, falling back to FFmpeg CLI when offline) and runs
 * local `whisper-cli` offline transcription, returning normalized timestamped cues.
 */
export async function transcribeWithWhisperCli(
  inputMediaPath: string,
  opts: WhisperCliOptions,
): Promise<{ cues: TranscribedCue[]; elapsedMs: number; engine: AsrAudioEngine }> {
  const startedAt = Date.now()
  const caps = probeAsrCapabilities()
  const ffmpegBin = caps.ffmpegBinary ?? 'ffmpeg'
  const whisperBin = (opts.binaryPath ?? '').trim() || caps.whisperBinary || 'whisper-cli'
  const workDir = await mkdtemp(join(tmpdir(), 'xmedia-asr-'))
  try {
    const wavPath = join(workDir, 'audio-16k.wav')
    const outPrefix = join(workDir, 'transcript')
    let engine: AsrAudioEngine = 'ffmpeg-cli'
    const nativeReady = opts.xmedia?.engineState()?.running === true
    if (nativeReady && opts.xmedia) {
      await extractWavWithXmedia(opts.xmedia, inputMediaPath, wavPath)
      engine = 'xmedia-kit'
    } else {
      await runExecFile(ffmpegBin, buildAsrAudioExtractArgs(inputMediaPath, wavPath))
    }
    const { command, args } = buildWhisperCliArgs(wavPath, {
      ...opts,
      binaryPath: whisperBin,
      outputFormat: 'json',
      outputPrefix: outPrefix,
    })
    await runExecFile(command, args)
    const jsonText = await readFile(`${outPrefix}.json`, 'utf8')
    const cues = parseWhisperCliJson(JSON.parse(jsonText))
    return { cues, elapsedMs: Date.now() - startedAt, engine }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export interface FunAsrBridgeStatus {
  running: boolean
  sourcePath: string
  wsUrl: string
  pid: number | null
  error: string | null
  engine: AsrAudioEngine | null
}

export interface FunAsrBridgeStartOptions {
  inputUrl: string
  sourcePath: string
  wsUrl?: string
}

export interface FunAsrResultEvent {
  sourcePath: string
  raw: string
}

/**
 * Builds FFmpeg arguments to demux a live MediaMTX RTSP/RTMP stream and output
 * raw 16 kHz mono signed 16-bit little-endian PCM to stdout (`pipe:1`) for FunASR 2pass.
 */
export function buildFunAsrPcmPipeArgs(inputUrl: string): string[] {
  const args: string[] = ['-hide_banner', '-loglevel', 'error']
  if (/^rtsps?:\/\//i.test(inputUrl)) {
    args.push('-rtsp_transport', 'tcp')
  }
  args.push(
    '-i', inputUrl,
    '-vn',
    '-acodec', 'pcm_s16le',
    '-f', 's16le',
    '-ar', '16000',
    '-ac', '1',
    'pipe:1',
  )
  return args
}

/**
 * Host-side real-time FunASR bridge: pulls a live MediaMTX stream (preferring
 * native xmedia-kit C++20 `AudioExtractRunner` over a local AF_UNIX PCM socket,
 * with automatic fallback to FFmpeg CLI when the native engine is offline),
 * pipes 16 kHz mono s16le PCM frames over WebSocket to a FunASR 2pass server,
 * and relays recognition messages back to the host event bus.
 */
export class FunAsrBridgeManager {
  private child: ChildProcess | null = null
  private ws: WebSocket | null = null
  private pcmServer: Server | null = null
  private pcmSockets = new Set<Socket>()
  private pcmSockPath: string | null = null
  private activeJobId: string | null = null
  private status: FunAsrBridgeStatus = {
    running: false,
    sourcePath: '',
    wsUrl: DEFAULT_FUNASR_CONFIG.wsUrl,
    pid: null,
    error: null,
    engine: null,
  }

  constructor(
    private readonly onResult: (ev: FunAsrResultEvent) => void,
    private readonly getXmedia?: () => XmediaAsrEngine | undefined,
  ) {}

  getStatus(): FunAsrBridgeStatus {
    return { ...this.status }
  }

  /** Called by the host plugin when `xmedia.event` / `xmedia.publish` fires. */
  handlePublishEvent(ev: Record<string, unknown>): void {
    const jobId = typeof ev.jobId === 'string' ? ev.jobId : ''
    if (!this.activeJobId || jobId !== this.activeJobId) return
    if (ev.type === 'PublishDone' || ev.phase === 'stop') {
      const ok = ev.ok === true
      const err = typeof ev.error === 'string' && ev.error ? ev.error : null
      this.activeJobId = null
      this.cleanupPcmServer()
      const ws = this.ws
      this.ws = null
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ is_speaking: false }))
          ws.close()
        } catch { /* ignore */ }
      }
      this.status = {
        ...this.status,
        running: false,
        pid: null,
        error: ok ? this.status.error : (err ?? 'xmedia-kit audio extract stopped'),
      }
    }
  }

  private cleanupPcmServer(): void {
    for (const sock of this.pcmSockets) {
      try { sock.destroy() } catch { /* ignore */ }
    }
    this.pcmSockets.clear()
    if (this.pcmServer) {
      try { this.pcmServer.close() } catch { /* ignore */ }
      this.pcmServer = null
    }
    if (this.pcmSockPath) {
      try { unlinkSync(this.pcmSockPath) } catch { /* ignore */ }
      this.pcmSockPath = null
    }
  }

  private async tryStartNativePcm(
    xmedia: XmediaAsrEngine,
    inputUrl: string,
    ws: WebSocket,
  ): Promise<{ jobId: string; pid: number | null } | null> {
    const sockPath = join(tmpdir(), `xmedia-asr-${randomUUID().slice(0, 12)}.sock`)
    const MAX_WS_BUFFERED_BYTES = 512 * 1024
    const server = createServer((sock) => {
      this.pcmSockets.add(sock)
      sock.on('data', (chunk: Buffer) => {
        if (this.ws === ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < MAX_WS_BUFFERED_BYTES) {
          ws.send(chunk)
        }
      })
      sock.on('close', () => {
        this.pcmSockets.delete(sock)
      })
      sock.on('error', () => {
        this.pcmSockets.delete(sock)
      })
    })

    const listened = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(sockPath, () => resolve(true))
    })
    if (!listened) {
      try { server.close() } catch { /* ignore */ }
      return null
    }

    this.pcmServer = server
    this.pcmSockPath = sockPath
    const jobId = `asr-pcm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    try {
      await xmedia.publishStart(inputUrl, {
        jobId,
        output: sockPath,
        format: 's16le',
        videoCodec: 'none',
        audioCodec: 'pcm_s16le',
        realtime: true,
        audioExtract: true,
        audioSampleRate: 16000,
        audioChannels: 1,
        pcmStream: true,
      })
      this.activeJobId = jobId
      return { jobId, pid: xmedia.engineState().pid }
    } catch {
      this.cleanupPcmServer()
      return null
    }
  }

  async start(opts: FunAsrBridgeStartOptions): Promise<FunAsrBridgeStatus> {
    await this.stop()
    if (typeof WebSocket !== 'function') {
      throw new Error('当前 Node 运行时不支持原生 WebSocket')
    }
    const caps = probeAsrCapabilities()
    const ffmpegBin = caps.ffmpegBinary ?? 'ffmpeg'
    const wsUrl = (opts.wsUrl ?? '').trim() || caps.defaultFunAsrWsUrl
    const sourcePath = opts.sourcePath.trim()

    const ws = await new Promise<WebSocket>((resolve, reject) => {
      let settled = false
      const socket = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { socket.close() } catch { /* ignore */ }
        reject(new Error(`连接 FunASR 超时 (${wsUrl})`))
      }, 5000)
      socket.addEventListener('open', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(socket)
      })
      socket.addEventListener('error', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(`无法连接 FunASR WebSocket (${wsUrl})`))
      })
    })

    this.ws = ws
    ws.send(JSON.stringify({
      mode: DEFAULT_FUNASR_CONFIG.mode,
      chunk_size: DEFAULT_FUNASR_CONFIG.chunkSize,
      wav_name: sourcePath || 'xmedia-live',
      is_speaking: true,
      wav_format: 'pcm',
      audio_fs: 16000,
      itn: DEFAULT_FUNASR_CONFIG.itn,
    }))

    ws.addEventListener('message', (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '')
      if (raw !== '') {
        this.onResult({ sourcePath, raw })
      }
    })

    // Prefer native xmedia-kit C++20 AudioExtractRunner over AF_UNIX socket.
    const xmedia = this.getXmedia?.()
    if (xmedia?.engineState()?.running) {
      const native = await this.tryStartNativePcm(xmedia, opts.inputUrl, ws)
      if (native) {
        this.status = {
          running: true,
          sourcePath,
          wsUrl,
          pid: native.pid,
          error: null,
          engine: 'xmedia-kit',
        }
        ws.addEventListener('close', () => {
          if (this.ws === ws) this.ws = null
          const jobId = this.activeJobId
          this.activeJobId = null
          this.cleanupPcmServer()
          if (jobId) {
            void xmedia.publishStop({ jobId }).catch(() => undefined)
          }
          this.status = { ...this.status, running: false, pid: null }
        })
        return this.getStatus()
      }
    }

    // Fallback: host FFmpeg CLI piping 16 kHz mono s16le PCM to stdout.
    const child = spawn(ffmpegBin, buildFunAsrPcmPipeArgs(opts.inputUrl), {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.child = child
    this.status = {
      running: true,
      sourcePath,
      wsUrl,
      pid: child.pid ?? null,
      error: null,
      engine: 'ffmpeg-cli',
    }

    const MAX_WS_BUFFERED_BYTES = 512 * 1024
    child.stdout?.on('data', (chunk: Buffer) => {
      if (this.ws === ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < MAX_WS_BUFFERED_BYTES) {
        ws.send(chunk)
      }
    })

    let lastErr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      const line = String(chunk).trim()
      if (line) lastErr = line.slice(-240)
    })

    child.on('error', (err) => {
      if (this.child === child) this.child = null
      this.status = { ...this.status, running: false, pid: null, error: err.message }
      if (this.ws === ws) {
        try { ws.close() } catch { /* ignore */ }
        this.ws = null
      }
    })

    child.on('exit', (code) => {
      if (this.child === child) this.child = null
      const errMsg = code && code !== 0 ? (lastErr || `ffmpeg exited with code ${code}`) : this.status.error
      this.status = { ...this.status, running: false, pid: null, error: errMsg }
      if (this.ws === ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ is_speaking: false }))
          ws.close()
        } catch { /* ignore */ }
        this.ws = null
      }
    })

    ws.addEventListener('close', () => {
      if (this.ws === ws) this.ws = null
      if (this.child === child) {
        this.child = null
        void killChildGracefully(child)
      }
      this.status = { ...this.status, running: false, pid: null }
    })

    return this.getStatus()
  }

  async stop(): Promise<FunAsrBridgeStatus> {
    const ws = this.ws
    this.ws = null
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ is_speaking: false }))
        }
        ws.close()
      } catch { /* ignore */ }
    }
    const jobId = this.activeJobId
    this.activeJobId = null
    if (jobId) {
      await this.getXmedia?.()?.publishStop({ jobId }).catch(() => undefined)
    }
    this.cleanupPcmServer()
    const child = this.child
    this.child = null
    if (child) {
      await killChildGracefully(child)
    }
    this.status = { ...this.status, running: false, pid: null }
    return this.getStatus()
  }

  dispose(): void {
    void this.stop()
  }
}
