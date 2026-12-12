import { startWhep, type WhepSession } from '../../whep.js'
import { MsePlayer, isSafariWebKit } from './mse.js'
import { startHls, type HlsHandle } from './hls.js'
import { chainLocate, chainTotalMs } from './chain.js'
import { attachPanZoom, type PanZoomHandle } from './replay-tools.js'
import { fmtTimecode, type PlaybackEntry } from './sync-math.js'

export { fmtTimecode }

export interface EndpointsWire {
  hls: string | null
  webrtc: string | null
  playback: string | null
}

type RtpReceiverWithDelay = RTCRtpReceiver & {
  playoutDelayHint?: number
  jitterBufferTarget?: number
}

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { presentedFrames: number }) => void) => number
  cancelVideoFrameCallback?: (id: number) => void
}

/** Tune WebRTC receiver for low-latency live sync across multiple browser tabs. */
export function tuneWhepLowLatency(pc: RTCPeerConnection, delaySec = 0.04): void {
  try {
    for (const rx of pc.getReceivers() as RtpReceiverWithDelay[]) {
      if (rx.track?.kind !== 'video') continue
      if ('playoutDelayHint' in rx) rx.playoutDelayHint = delaySec
      if ('jitterBufferTarget' in rx) rx.jitterBufferTarget = Math.round(delaySec * 1000)
    }
  } catch { /* best-effort */ }
}

/** Measure real presented video FPS via requestVideoFrameCallback (or playbackQuality fallback). */
export function attachFpsMonitor(video: HTMLVideoElement, onFps: (fps: number) => void): () => void {
  let stopped = false
  const v = video as VideoWithRvfc
  if (typeof v.requestVideoFrameCallback === 'function') {
    let lastTs = 0
    let lastFrames = 0
    let handle = 0
    const tick = (now: number, meta: { presentedFrames: number }): void => {
      if (stopped) return
      if (lastTs > 0 && now - lastTs >= 600) {
        const dt = (now - lastTs) / 1000
        const df = Math.max(0, meta.presentedFrames - lastFrames)
        if (dt > 0) onFps(Math.round((df / dt) * 10) / 10)
        lastTs = now
        lastFrames = meta.presentedFrames
      } else if (lastTs === 0) {
        lastTs = now
        lastFrames = meta.presentedFrames
      }
      handle = v.requestVideoFrameCallback!(tick)
    }
    handle = v.requestVideoFrameCallback(tick)
    return () => {
      stopped = true
      if (typeof v.cancelVideoFrameCallback === 'function') v.cancelVideoFrameCallback(handle)
    }
  }
  let prevFrames = 0
  let prevTime = performance.now()
  const timer = setInterval(() => {
    if (stopped) return
    const q = video.getVideoPlaybackQuality?.()
    if (!q) return
    const now = performance.now()
    const dt = (now - prevTime) / 1000
    const df = Math.max(0, q.totalVideoFrames - prevFrames)
    if (dt > 0) onFps(Math.round((df / dt) * 10) / 10)
    prevFrames = q.totalVideoFrames
    prevTime = now
  }, 1000)
  return () => { stopped = true; clearInterval(timer) }
}

/**
 * Single reusable media channel controller shared across Replay PVW/PGM/Multiviewer,
 * Vision Mixer, and Multi-camera Playback walls.
 * Guarantees deterministic async cancellation via generation counter and zero
 * leaked WebRTC/HLS/MSE/RAF handles.
 */
export class MediaSlot {
  video: HTMLVideoElement | null = null
  isLive = false
  transport: 'MSE' | 'WHEP' | 'HLS' = 'MSE'
  fps = 0
  speed = 1.0
  chainIndex = 0
  loadedItemId: string | null = null
  private mse: MsePlayer | null = null
  private hls: HlsHandle | null = null
  private whep: WhepSession | null = null
  private fpsDispose: (() => void) | null = null
  private panZoom: PanZoomHandle | null = null
  private gen = 0

  teardown(): void {
    this.gen += 1
    if (this.fpsDispose) { this.fpsDispose(); this.fpsDispose = null }
    if (this.whep) { void this.whep.close(); this.whep = null }
    if (this.mse) { this.mse.dispose(); this.mse = null }
    if (this.hls) { this.hls.dispose(); this.hls = null }
    if (this.panZoom) { this.panZoom.dispose(); this.panZoom = null }
    if (this.video) {
      this.video.srcObject = null
      this.video.removeAttribute('src')
      this.video.load()
      this.video.remove()
      this.video = null
    }
    this.isLive = false
    this.fps = 0
    this.loadedItemId = null
    this.chainIndex = 0
  }

  resetZoom(): void {
    this.panZoom?.reset()
  }

  private mountVideo(
    container: HTMLElement,
    insertBefore: Node | null,
    opts: { autoplay: boolean; enablePanZoom?: boolean; onScale?: (s: number) => void; onFps?: (fps: number) => void; onTime?: () => void },
  ): { video: HTMLVideoElement; gen: number } {
    const gen = this.gen
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.autoplay = opts.autoplay
    if (insertBefore) container.insertBefore(video, insertBefore)
    else container.appendChild(video)
    this.video = video

    if (opts.enablePanZoom) {
      this.panZoom = attachPanZoom(container, video, opts.onScale)
    }
    if (opts.onFps) {
      this.fpsDispose = attachFpsMonitor(video, (fps) => {
        if (this.gen !== gen) return
        this.fps = fps
        opts.onFps!(fps)
      })
    }
    if (opts.onTime) {
      video.addEventListener('timeupdate', opts.onTime)
    }
    video.addEventListener('playing', () => {
      if (this.gen !== gen) return
      video.playbackRate = this.isLive ? 1.0 : (this.speed > 0 ? this.speed : 1.0)
    })
    return { video, gen }
  }

  attachLive(
    container: HTMLElement,
    insertBefore: Node | null,
    path: string,
    endpoints: EndpointsWire,
    opts: {
      enablePanZoom?: boolean
      onScale?: (s: number) => void
      onFps?: (fps: number) => void
      onTransport?: (proto: 'WHEP' | 'HLS') => void
      onError?: (msg: string) => void
    } = {},
  ): void {
    this.teardown()
    this.isLive = true
    this.speed = 1.0
    this.transport = endpoints.webrtc ? 'WHEP' : 'HLS'
    const { video, gen } = this.mountVideo(container, insertBefore, {
      autoplay: true,
      ...(opts.enablePanZoom !== undefined ? { enablePanZoom: opts.enablePanZoom } : {}),
      ...(opts.onScale ? { onScale: opts.onScale } : {}),
      ...(opts.onFps ? { onFps: opts.onFps } : {}),
    })
    video.playbackRate = 1.0

    const run = async (): Promise<void> => {
      if (endpoints.webrtc) {
        const whepUrl = `${endpoints.webrtc.replace(/\/+$/, '')}/${encodeURIComponent(path)}/whep`
        try {
          const session = await startWhep(whepUrl, video, { audio: false })
          if (this.gen !== gen) { void session.close(); return }
          tuneWhepLowLatency(session.pc)
          video.playbackRate = 1.0
          this.whep = session
          this.transport = 'WHEP'
          opts.onTransport?.('WHEP')
          return
        } catch (err) {
          if (this.gen !== gen) return
          if (!endpoints.hls) {
            opts.onError?.(err instanceof Error ? err.message : String(err))
            return
          }
        }
      }
      if (endpoints.hls) {
        const hlsUrl = `${endpoints.hls.replace(/\/+$/, '')}/${encodeURIComponent(path)}/index.m3u8`
        video.playbackRate = 1.0
        const handle = startHls(hlsUrl, video, (m) => opts.onError?.(m))
        if (handle) {
          this.hls = handle
          this.transport = 'HLS'
          opts.onTransport?.('HLS')
        }
        return
      }
      opts.onError?.('WebRTC (WHEP) 与 HLS 均未启用')
    }
    void run()
  }

  attachRecorded(
    container: HTMLElement,
    insertBefore: Node | null,
    entries: PlaybackEntry[],
    startMs: number,
    speed: number,
    opts: {
      autoplay: boolean
      itemId?: string
      enablePanZoom?: boolean
      onScale?: (s: number) => void
      onFps?: (fps: number) => void
      onTime?: () => void
      onSafariAdvance?: (nextIndex: number) => void
    },
  ): void {
    this.teardown()
    this.isLive = false
    this.transport = 'MSE'
    this.speed = speed > 0 ? speed : 1.0
    this.loadedItemId = opts.itemId ?? null

    const { video, gen } = this.mountVideo(container, insertBefore, {
      autoplay: opts.autoplay,
      ...(opts.enablePanZoom !== undefined ? { enablePanZoom: opts.enablePanZoom } : {}),
      ...(opts.onScale ? { onScale: opts.onScale } : {}),
      ...(opts.onFps ? { onFps: opts.onFps } : {}),
      ...(opts.onTime ? { onTime: opts.onTime } : {}),
    })
    video.playbackRate = this.speed

    const total = chainTotalMs(entries)
    const clamped = Math.max(0, Math.min(total, startMs))
    const loc = chainLocate(entries, clamped)
    this.chainIndex = loc.index
    let pendingSeekSec: number | null = loc.relMs > 200 ? loc.relMs / 1000 : null

    const applySeekIfReady = (): void => {
      if (this.gen !== gen) return
      if (pendingSeekSec !== null && video.buffered.length > 0) {
        const t = pendingSeekSec
        pendingSeekSec = null
        video.currentTime = t
      }
      if (!opts.autoplay && !video.paused) {
        video.pause()
      }
    }
    video.addEventListener('progress', applySeekIfReady)
    video.addEventListener('loadeddata', applySeekIfReady, { once: true })

    const single = isSafariWebKit()
    const urls = single
      ? (entries[this.chainIndex]?.url ? [entries[this.chainIndex]!.url] : [])
      : entries.slice(this.chainIndex).map((e) => e.url).filter(Boolean)
    if (urls.length > 0) {
      this.mse = new MsePlayer(video, (st) => {
        if (this.gen !== gen) return
        if (st === 'ended' && single && this.chainIndex + 1 < entries.length) {
          opts.onSafariAdvance?.(this.chainIndex + 1)
        }
      })
      void this.mse.playChain(urls)
    }
  }

  attachDirectUrl(
    container: HTMLElement,
    insertBefore: Node | null,
    url: string,
    speed: number,
    opts: { autoplay: boolean; itemId?: string; onFps?: (fps: number) => void; onTime?: () => void },
  ): void {
    this.teardown()
    this.isLive = false
    this.transport = 'MSE'
    this.speed = speed > 0 ? speed : 1.0
    this.loadedItemId = opts.itemId ?? null
    const { video, gen } = this.mountVideo(container, insertBefore, {
      autoplay: opts.autoplay,
      ...(opts.onFps ? { onFps: opts.onFps } : {}),
      ...(opts.onTime ? { onTime: opts.onTime } : {}),
    })
    video.playbackRate = this.speed
    if (!opts.autoplay) {
      video.addEventListener('loadeddata', () => {
        if (this.gen === gen && !video.paused) video.pause()
      }, { once: true })
    }
    this.mse = new MsePlayer(video, () => {})
    void this.mse.playChain([url])
  }

  resumeAt(speed: number): void {
    if (!this.video) return
    if (this.isLive) {
      this.video.playbackRate = 1.0
      if (this.video.paused) this.video.play().catch(() => {})
      return
    }
    this.speed = speed
    if (speed <= 0) {
      this.video.pause()
    } else {
      this.video.playbackRate = speed
      if (this.video.paused) this.video.play().catch(() => {})
    }
  }
}
