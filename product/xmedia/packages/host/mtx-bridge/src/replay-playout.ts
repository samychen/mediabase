import { existsSync } from 'node:fs'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { RpcCode, RpcError } from '@mediabase/rpc'
import type { ReplayPlaylistItem } from './replay-playlist.js'

export type ReplayPlayoutPhase = 'idle' | 'running' | 'done' | 'stopped' | 'error'

export interface ReplayPlayoutStatus {
  jobId: string | null
  phase: ReplayPlayoutPhase
  targetPath: string
  rtmpUrl: string
  itemCount: number
  totalDurationSec: number
  pid: number | null
  startedAt: string | null
  endedAt: string | null
  error: string | null
}

export interface BuildPlayoutArgsOptions {
  playbackBase: string | null
  rtmpUrl: string
  width?: number
  height?: number
  fps?: number
  videoBitrateKbps?: number
}

export interface BuiltPlayoutPlan {
  args: string[]
  resolvedInputs: string[]
  totalDurationSec: number
}

const fmtSec = (v: number): string => Number(Math.max(0.01, v).toFixed(3)).toString()

/**
 * Resolve a playlist item's playable MediaMTX playback URL (or direct URL).
 * Returns null if the item lacks both a direct URL and a valid startIso/playbackBase.
 */
export function resolvePlayoutItemInput(
  item: Pick<ReplayPlaylistItem, 'path' | 'startIso' | 'durationSec' | 'url'>,
  playbackBase: string | null,
): string | null {
  const direct = item.url.trim()
  if (direct !== '') return direct
  const startIso = item.startIso.trim()
  if (startIso === '' || !playbackBase) return null
  const cleanPath = item.path.replace(/^\/+/, '').trim()
  if (cleanPath === '') return null
  const qs = new URLSearchParams({
    path: cleanPath,
    start: startIso,
    duration: fmtSec(Math.max(0.5, item.durationSec)),
    format: 'fmp4',
  })
  return `${playbackBase.replace(/\/+$/, '')}/get?${qs.toString()}`
}

/**
 * Build deterministic FFmpeg CLI arguments for continuous playlist playout:
 * - Normalizes every clip to a uniform broadcast raster, FPS, pixel format, and
 *   constant timebase (`settb=1/<fps>`) so cross-angle `xfade` / `concat` never
 *   fails on heterogeneous camera inputs.
 * - Applies `setpts=(PTS-STARTPTS)/speed` for smooth slow-motion / fast-motion.
 * - Chains clips with `xfade=transition=fade` for `'dissolve'` items and
 *   frame-accurate `concat=n=2:v=1:a=0` for `'cut'` items.
 * - Paces the final composed stream at 1× wall-clock via the `realtime` filter
 *   and encodes H.264 baseline zerolatency FLV (no audio track for MediaMTX WHEP
 *   WebRTC compatibility).
 */
export function buildReplayPlayoutPlan(
  items: readonly ReplayPlaylistItem[],
  opts: BuildPlayoutArgsOptions,
): BuiltPlayoutPlan {
  const width = Math.max(320, Math.min(3840, Math.round(opts.width ?? 1280)))
  const height = Math.max(180, Math.min(2160, Math.round(opts.height ?? 720)))
  const fps = Math.max(15, Math.min(60, Math.round(opts.fps ?? 30)))
  const bitrateKbps = Math.max(500, Math.min(20000, Math.round(opts.videoBitrateKbps ?? 4000)))

  const resolved: Array<{ item: ReplayPlaylistItem; input: string; outDurSec: number }> = []
  for (const item of items) {
    const input = resolvePlayoutItemInput(item, opts.playbackBase)
    if (!input) continue
    const speed = Math.max(0.1, Math.min(4, item.speed))
    const outDurSec = Math.max(0.5, item.durationSec / speed)
    resolved.push({ item, input, outDurSec })
  }

  if (resolved.length === 0) {
    throw new RpcError(
      RpcCode.INVALID_PARAMS,
      '播单中没有可推播的录像片段（需要包含有效 startIso 或 playback URL，且 MediaMTX playback 服务已开启）',
    )
  }

  const args: string[] = ['-hide_banner', '-loglevel', 'warning', '-nostdin']
  for (const entry of resolved) {
    args.push('-i', entry.input)
  }

  const filterParts: string[] = []
  for (let i = 0; i < resolved.length; i++) {
    const entry = resolved[i]!
    const speed = Math.max(0.1, Math.min(4, entry.item.speed))
    const ptsExpr = Math.abs(speed - 1) < 0.005 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${fmtSec(speed)}`
    filterParts.push(
      `[${i}:v]` +
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,` +
      `setsar=1,setpts=${ptsExpr},trim=duration=${fmtSec(entry.outDurSec)},` +
      `setpts=PTS-STARTPTS,fps=${fps},settb=1/${fps},format=yuv420p[v${i}]`,
    )
  }

  let currentLabel = 'v0'
  let accDuration = resolved[0]!.outDurSec

  for (let i = 1; i < resolved.length; i++) {
    const next = resolved[i]!
    const outLabel = `m${i}`
    const requestedTransSec = next.item.transition === 'dissolve' ? next.item.transitionMs / 1000 : 0
    // Clamp transition duration to <45% of the shorter adjacent clip so xfade never errors.
    const maxSafeTrans = Math.min(accDuration, next.outDurSec) * 0.45
    const transSec = requestedTransSec > 0.04 ? Math.min(requestedTransSec, maxSafeTrans) : 0

    if (transSec > 0.04) {
      const offset = Math.max(0.01, accDuration - transSec)
      filterParts.push(
        `[${currentLabel}][v${i}]xfade=transition=fade:duration=${fmtSec(transSec)}:offset=${fmtSec(offset)}[${outLabel}]`,
      )
      accDuration = offset + next.outDurSec
    } else {
      filterParts.push(`[${currentLabel}][v${i}]concat=n=2:v=1:a=0[${outLabel}]`)
      accDuration += next.outDurSec
    }
    currentLabel = outLabel
  }

  // Pace final output at 1× wall clock so MediaMTX RTMP receives steady real-time frames.
  filterParts.push(`[${currentLabel}]realtime[vout]`)

  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '[vout]',
    '-an',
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

  return {
    args,
    resolvedInputs: resolved.map((r) => r.input),
    totalDurationSec: Number(accDuration.toFixed(2)),
  }
}

function resolveFfmpegBinary(): string {
  const candidates = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return 'ffmpeg'
}

function idleStatus(): ReplayPlayoutStatus {
  return {
    jobId: null,
    phase: 'idle',
    targetPath: 'pgm-replay',
    rtmpUrl: '',
    itemCount: 0,
    totalDurationSec: 0,
    pid: null,
    startedAt: null,
    endedAt: null,
    error: null,
  }
}

/**
 * Supervises a single active FFmpeg playlist-to-RTMP playout process.
 * Guarantees clean teardown on restart, explicit stop, or host disposal.
 */
export class ReplayPlayoutManager {
  private child: ChildProcess | null = null
  private status: ReplayPlayoutStatus = idleStatus()
  private readonly ffmpegBin: string
  private readonly onStatus: ((status: ReplayPlayoutStatus) => void) | undefined

  constructor(onStatus?: (status: ReplayPlayoutStatus) => void, ffmpegBin?: string) {
    this.onStatus = onStatus
    this.ffmpegBin = ffmpegBin ?? resolveFfmpegBinary()
  }

  getStatus(): ReplayPlayoutStatus {
    return { ...this.status }
  }

  private emitStatus(next: ReplayPlayoutStatus): ReplayPlayoutStatus {
    this.status = next
    const snapshot = { ...next }
    this.onStatus?.(snapshot)
    return snapshot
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
        clearTimeout(killTimer)
        resolve()
      }
      child.once('exit', done)
      try { child.kill('SIGTERM') } catch { done(); return }
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        done()
      }, 2000)
    })
  }

  async stop(): Promise<ReplayPlayoutStatus> {
    const cur = this.child
    this.child = null
    if (cur) {
      await this.killChild(cur)
      return this.emitStatus({
        ...this.status,
        phase: 'stopped',
        pid: null,
        endedAt: new Date().toISOString(),
      })
    }
    return this.getStatus()
  }

  async start(
    items: readonly ReplayPlaylistItem[],
    opts: BuildPlayoutArgsOptions & { targetPath: string },
  ): Promise<ReplayPlayoutStatus> {
    const plan = buildReplayPlayoutPlan(items, opts)
    // Stop any previous playout before starting a new one on the same MediaMTX path.
    if (this.child) {
      await this.stop()
    }

    const jobId = `playout-${randomUUID().slice(0, 8)}`
    const startedAt = new Date().toISOString()
    let lastStderr = ''

    const child = spawn(this.ffmpegBin, plan.args, {
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    this.child = child

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = String(chunk).trim()
      if (text !== '') {
        lastStderr = text.split('\n').pop()?.trim() ?? lastStderr
      }
    })

    child.on('error', (err) => {
      if (this.child === child) this.child = null
      this.emitStatus({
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
      if (code === 0) {
        this.emitStatus({
          ...this.status,
          phase: 'done',
          pid: null,
          endedAt: new Date().toISOString(),
          error: null,
        })
      } else {
        const detail = lastStderr !== '' ? `：${lastStderr}` : ''
        this.emitStatus({
          ...this.status,
          phase: 'error',
          pid: null,
          endedAt: new Date().toISOString(),
          error: `FFmpeg 推播退出 (code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''})${detail}`,
        })
      }
    })

    return this.emitStatus({
      jobId,
      phase: 'running',
      targetPath: opts.targetPath,
      rtmpUrl: opts.rtmpUrl,
      itemCount: plan.resolvedInputs.length,
      totalDurationSec: plan.totalDurationSec,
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
