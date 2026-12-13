// Multi-input vision mixer composite push to MediaMTX RTMP.
// Routes through the native C++20 xmedia-kit engine (xmedia-bridge's
// MultiInputCompositeRunner via publish.start + multiInput/extraInputs) when
// the engine is online, with automatic transparent fallback to a supervised
// FFmpeg CLI subprocess when the native engine is unavailable.

import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { RpcCode, RpcError } from '@mediabase/rpc'
import { killChildGracefully, resolveFfmpegBinary } from './ffmpeg-proc.js'

export type VisionCompositePhase = 'idle' | 'running' | 'stopped' | 'error'
export type VisionCompositeEngine = 'xmedia-kit' | 'ffmpeg-cli'

export interface VisionCompositeStatus {
  jobId: string | null
  phase: VisionCompositePhase
  outputPath: string
  rtmpUrl: string
  inputs: string[]
  pid: number | null
  startedAt: string | null
  endedAt: string | null
  error: string | null
  engine: VisionCompositeEngine | null
}

export interface BuildCompositeArgsOptions {
  inputUrls: string[]
  filterComplex: string
  rtmpUrl: string
  fps?: number
  videoBitrateKbps?: number
  includeAudio?: boolean
}

export interface XmediaMixerPublishResult {
  jobId: string
  running: boolean
  done: boolean
  ok: boolean
  error: string
}

/** Minimal slice of XmediaService consumed by VisionCompositeRouter. */
export interface XmediaMixerEngine {
  engineState(): { running: boolean; pid: number | null }
  publishStart(
    input: string,
    options?: {
      jobId?: string | undefined
      path?: string | undefined
      output?: string | undefined
      format?: string | undefined
      videoCodec?: string | undefined
      audioCodec?: string | undefined
      videoBitrate?: number | undefined
      realtime?: boolean | undefined
      fps?: number | undefined
      filterComplex?: string | undefined
      extraInputs?: string[] | undefined
      multiInput?: boolean | undefined
    },
  ): Promise<XmediaMixerPublishResult>
  publishStatus(options?: { jobId?: string | undefined }): Promise<XmediaMixerPublishResult>
  publishStop(options?: { jobId?: string | undefined }): Promise<XmediaMixerPublishResult>
}

export function buildVisionCompositeArgs(opts: BuildCompositeArgsOptions): string[] {
  if (opts.inputUrls.length === 0) {
    throw new RpcError(RpcCode.INVALID_PARAMS, '导播台合成推流至少需要 1 路输入源')
  }
  const fps = Math.max(15, Math.min(60, Math.round(opts.fps ?? 30)))
  const bitrateKbps = Math.max(500, Math.min(20000, Math.round(opts.videoBitrateKbps ?? 4000)))

  const args: string[] = ['-hide_banner', '-loglevel', 'warning', '-nostdin']
  for (const url of opts.inputUrls) {
    if (/^rtsp:\/\//i.test(url)) {
      args.push('-rtsp_transport', 'tcp')
    }
    args.push('-i', url)
  }

  args.push(
    '-filter_complex', opts.filterComplex,
    '-map', '[vout]',
    ...(opts.includeAudio
      ? ['-map', '0:a?', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2']
      : ['-an']),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-profile:v', 'baseline',
    '-pix_fmt', 'yuv420p',
    '-r', String(fps),
    '-g', String(fps),
    '-keyint_min', String(fps),
    '-sc_threshold', '0',
    '-b:v', `${bitrateKbps}k`,
    '-maxrate', `${Math.round(bitrateKbps * 1.15)}k`,
    '-bufsize', `${Math.round(bitrateKbps * 1.5)}k`,
    '-f', 'flv',
    opts.rtmpUrl,
  )
  return args
}

function idleStatus(): VisionCompositeStatus {
  return {
    jobId: null,
    phase: 'idle',
    outputPath: 'pgm-live',
    rtmpUrl: '',
    inputs: [],
    pid: null,
    startedAt: null,
    endedAt: null,
    error: null,
    engine: null,
  }
}

export class VisionCompositeManager {
  private child: ChildProcess | null = null
  private status: VisionCompositeStatus = idleStatus()
  private readonly ffmpegBin: string
  private readonly onStatus: ((s: VisionCompositeStatus) => void) | undefined

  constructor(onStatus?: (s: VisionCompositeStatus) => void, ffmpegBin?: string) {
    this.onStatus = onStatus
    this.ffmpegBin = ffmpegBin ?? resolveFfmpegBinary()
  }

  getStatus(): VisionCompositeStatus {
    return { ...this.status, inputs: [...this.status.inputs] }
  }

  private emit(next: VisionCompositeStatus): VisionCompositeStatus {
    this.status = next
    const snap = this.getStatus()
    this.onStatus?.(snap)
    return snap
  }

  async stop(): Promise<VisionCompositeStatus> {
    const cur = this.child
    this.child = null
    if (cur) {
      await killChildGracefully(cur)
      return this.emit({
        ...this.status,
        phase: 'stopped',
        pid: null,
        endedAt: new Date().toISOString(),
      })
    }
    return this.getStatus()
  }

  async start(opts: BuildCompositeArgsOptions & { outputPath: string }): Promise<VisionCompositeStatus> {
    const args = buildVisionCompositeArgs(opts)
    if (this.child) await this.stop()

    const jobId = `mixer-${randomUUID().slice(0, 8)}`
    const startedAt = new Date().toISOString()
    let lastStderr = ''

    const child = spawn(this.ffmpegBin, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    this.child = child

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = String(chunk).trim()
      if (text !== '') lastStderr = text.split('\n').pop()?.trim() ?? lastStderr
    })

    child.on('error', (err) => {
      if (this.child === child) this.child = null
      this.emit({
        ...this.status,
        phase: 'error',
        pid: null,
        endedAt: new Date().toISOString(),
        error: `FFmpeg 启动失败 (${this.ffmpegBin}): ${err.message}`,
      })
    })

    child.on('exit', (code, signal) => {
      if (this.child !== child) return
      this.child = null
      this.emit({
        ...this.status,
        phase: code === 0 ? 'stopped' : 'error',
        pid: null,
        endedAt: new Date().toISOString(),
        error: code === 0
          ? null
          : `FFmpeg 合成推流退出 (code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''})${lastStderr ? `：${lastStderr}` : ''}`,
      })
    })

    return this.emit({
      jobId,
      phase: 'running',
      outputPath: opts.outputPath,
      rtmpUrl: opts.rtmpUrl,
      inputs: [...opts.inputUrls],
      pid: child.pid ?? null,
      startedAt,
      endedAt: null,
      error: null,
      engine: 'ffmpeg-cli',
    })
  }

  dispose(): void {
    const cur = this.child
    this.child = null
    if (cur && cur.exitCode === null && cur.signalCode === null) {
      try { cur.kill('SIGTERM') } catch { /* ignore */ }
    }
  }
}

export interface VisionCompositeRouterOptions {
  getXmedia: () => XmediaMixerEngine | undefined
  onStatus?: (s: VisionCompositeStatus) => void
  fallback?: VisionCompositeManager
}

/**
 * Prefers the native C++20 xmedia-kit MultiInputCompositeRunner when the engine
 * process is running; falls back transparently to VisionCompositeManager (FFmpeg CLI)
 * when xmedia-kit is unavailable.
 */
export class VisionCompositeRouter {
  private readonly getXmedia: () => XmediaMixerEngine | undefined
  private readonly onStatus: ((s: VisionCompositeStatus) => void) | undefined
  private readonly fallback: VisionCompositeManager
  private mode: VisionCompositeEngine | null = null
  private activeNativeJobId: string | null = null
  private nativeStatus: VisionCompositeStatus = idleStatus()

  constructor(opts: VisionCompositeRouterOptions) {
    this.getXmedia = opts.getXmedia
    this.onStatus = opts.onStatus
    this.fallback = opts.fallback ?? new VisionCompositeManager((s) => {
      if (this.mode === 'ffmpeg-cli') this.onStatus?.(s)
    })
  }

  private emitNative(next: VisionCompositeStatus): VisionCompositeStatus {
    this.nativeStatus = next
    const snap = { ...next, inputs: [...next.inputs] }
    this.onStatus?.(snap)
    return snap
  }

  getStatus(): VisionCompositeStatus {
    if (this.mode === 'xmedia-kit') {
      return { ...this.nativeStatus, inputs: [...this.nativeStatus.inputs] }
    }
    if (this.mode === 'ffmpeg-cli') {
      return this.fallback.getStatus()
    }
    return idleStatus()
  }

  async syncStatus(): Promise<VisionCompositeStatus> {
    if (this.mode === 'xmedia-kit' && this.activeNativeJobId && this.nativeStatus.phase === 'running') {
      const xmedia = this.getXmedia()
      if (xmedia) {
        try {
          const st = await xmedia.publishStatus({ jobId: this.activeNativeJobId })
          if (st.done && !st.running) {
            this.activeNativeJobId = null
            return this.emitNative({
              ...this.nativeStatus,
              phase: st.ok ? 'stopped' : 'error',
              pid: null,
              endedAt: new Date().toISOString(),
              error: st.ok ? null : (st.error || 'xmedia-kit 合成推流异常退出'),
            })
          }
        } catch (err) {
          this.activeNativeJobId = null
          return this.emitNative({
            ...this.nativeStatus,
            phase: 'error',
            pid: null,
            endedAt: new Date().toISOString(),
            error: `xmedia-kit 状态查询失败：${err instanceof Error ? err.message : String(err)}`,
          })
        }
      }
    }
    return this.getStatus()
  }

  handlePublishEvent(ev: Record<string, unknown>): void {
    if (this.mode !== 'xmedia-kit' || !this.activeNativeJobId) return
    const jobId = typeof ev.jobId === 'string' ? ev.jobId : ''
    if (jobId !== this.activeNativeJobId) return
    const type = typeof ev.type === 'string' ? ev.type : ''
    const phase = typeof ev.phase === 'string' ? ev.phase : ''
    if (type === 'PublishDone' || phase === 'stop') {
      const ok = ev.ok === true || phase === 'stop'
      const errText = typeof ev.error === 'string' && ev.error ? ev.error : null
      this.activeNativeJobId = null
      this.emitNative({
        ...this.nativeStatus,
        phase: ok ? 'stopped' : 'error',
        pid: null,
        endedAt: new Date().toISOString(),
        error: ok ? null : (errText ?? 'xmedia-kit 合成推流异常退出'),
      })
    }
  }

  async start(opts: BuildCompositeArgsOptions & { outputPath: string }): Promise<VisionCompositeStatus> {
    if (opts.inputUrls.length === 0) {
      throw new RpcError(RpcCode.INVALID_PARAMS, '导播台合成推流至少需要 1 路输入源')
    }
    await this.stop()

    const xmedia = this.getXmedia()
    const engState = xmedia?.engineState()
    if (xmedia && engState?.running) {
      const fps = Math.max(15, Math.min(60, Math.round(opts.fps ?? 30)))
      const bitrateKbps = Math.max(500, Math.min(20000, Math.round(opts.videoBitrateKbps ?? 4000)))
      const jobId = `mixer-${randomUUID().slice(0, 8)}`
      const startedAt = new Date().toISOString()

      const res = await xmedia.publishStart(opts.inputUrls[0]!, {
        jobId,
        path: opts.outputPath,
        output: opts.rtmpUrl,
        format: 'flv',
        videoCodec: 'libx264',
        audioCodec: opts.includeAudio ? 'aac' : '',
        videoBitrate: bitrateKbps,
        realtime: true,
        fps,
        filterComplex: opts.filterComplex,
        extraInputs: opts.inputUrls.slice(1),
        multiInput: true,
      })

      this.mode = 'xmedia-kit'
      const running = res.running && !res.done
      this.activeNativeJobId = running ? res.jobId : null
      return this.emitNative({
        jobId: res.jobId,
        phase: running ? 'running' : (res.ok ? 'stopped' : 'error'),
        outputPath: opts.outputPath,
        rtmpUrl: opts.rtmpUrl,
        inputs: [...opts.inputUrls],
        pid: running ? (engState.pid ?? null) : null,
        startedAt,
        endedAt: running ? null : new Date().toISOString(),
        error: running || res.ok ? null : (res.error || 'xmedia-kit 合成推流启动失败'),
        engine: 'xmedia-kit',
      })
    }

    this.mode = 'ffmpeg-cli'
    return this.fallback.start(opts)
  }

  async stop(): Promise<VisionCompositeStatus> {
    if (this.mode === 'xmedia-kit' && this.activeNativeJobId) {
      const jobId = this.activeNativeJobId
      this.activeNativeJobId = null
      const xmedia = this.getXmedia()
      if (xmedia) {
        await xmedia.publishStop({ jobId }).catch(() => undefined)
      }
      return this.emitNative({
        ...this.nativeStatus,
        phase: 'stopped',
        pid: null,
        endedAt: new Date().toISOString(),
        error: null,
      })
    }
    if (this.mode === 'ffmpeg-cli') {
      return this.fallback.stop()
    }
    return this.getStatus()
  }

  dispose(): void {
    if (this.activeNativeJobId) {
      const jobId = this.activeNativeJobId
      this.activeNativeJobId = null
      const xmedia = this.getXmedia()
      if (xmedia) {
        void xmedia.publishStop({ jobId }).catch(() => undefined)
      }
    }
    this.fallback.dispose()
  }
}
