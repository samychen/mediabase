// Supervised multi-input FFmpeg vision mixer composite push to MediaMTX RTMP.
// Accepts 1..4 MediaMTX stream paths (resolved via active RTSP endpoint) plus a
// filter_complex graph producing [vout], and encodes H.264 baseline zerolatency FLV.

import { existsSync } from 'node:fs'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { RpcCode, RpcError } from '@mediabase/rpc'

export type VisionCompositePhase = 'idle' | 'running' | 'stopped' | 'error'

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
}

export interface BuildCompositeArgsOptions {
  inputUrls: string[]
  filterComplex: string
  rtmpUrl: string
  fps?: number
  videoBitrateKbps?: number
  includeAudio?: boolean
}

function resolveFfmpegBinary(): string {
  const candidates = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return 'ffmpeg'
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

  private killChild(child: ChildProcess): Promise<void> {
    return new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve()
        return
      }
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        clearTimeout(t)
        resolve()
      }
      child.once('exit', done)
      try { child.kill('SIGTERM') } catch { done(); return }
      const t = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        done()
      }, 2000)
    })
  }

  async stop(): Promise<VisionCompositeStatus> {
    const cur = this.child
    this.child = null
    if (cur) {
      await this.killChild(cur)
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
