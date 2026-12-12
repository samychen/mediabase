import { startWhep, type WhepSession } from '../whep.js'
import { MsePlayer, isSafariWebKit } from './lib/mse.js'
import { startHls, type HlsHandle } from './lib/hls.js'
import { chainLocate, chainOffsetMs, chainTotalMs } from './lib/chain.js'
import { fmtDur } from './lib/_lib.js'
import {
  attachPanZoom,
  escHtml,
  isTypingTarget,
  runClipExportFlow,
  type ClipExportPreset,
  type ClipMarker,
  type PanZoomHandle,
} from './lib/replay-tools.js'
import {
  chainPosToEpochMs,
  epochMsToChainPos,
  instantReplayTargetMs,
  type PlaybackEntry,
} from './lib/sync-math.js'
import type { UiPanelDef } from '../types.ts'

type ReplayTransition = 'cut' | 'dissolve'
type ReplayItemStatus = 'QUEUED' | 'ON_AIR_LOCKED' | 'PLAYED'
type OperatorRole = 'operator-a' | 'operator-b'
type ReplayPlayoutPhase = 'idle' | 'running' | 'done' | 'stopped' | 'error'

interface ReplayPlaylistItem {
  id: string
  title: string
  path: string
  angleLabel: string
  startIso?: string
  startMs: number
  durationSec: number
  speed: number
  transition: ReplayTransition
  transitionMs: number
  tag: string
  url?: string
  status: ReplayItemStatus
  addedBy: string
  updatedAt: string
}

interface ReplayPlaylistState {
  revision: number
  playing: boolean
  activeItemId: string | null
  loopPlaylist: boolean
  items: ReplayPlaylistItem[]
  updatedAt: string
}

interface ReplayPlayoutStatus {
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

interface CameraAngle {
  path: string
  label: string
  ready: boolean
  record: boolean
  hasRecordings: boolean
  entries: PlaybackEntry[]
}

interface EndpointsWire {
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

const ROLE_STORAGE_KEY = 'xmedia:replay:operatorRole:v1'
const MULTIVIEW_STORAGE_KEY = 'xmedia:replay:multiview:v1'

const STYLE_CSS = `
.rp-shell { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.rp-topbar {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: 10px; padding: 10px 14px; border-radius: var(--xm-radius);
  background: var(--xm-panel); border: 1px solid var(--xm-border); box-shadow: var(--xm-shadow);
}
.rp-topbar-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0; }
.rp-title { font-size: 16px; font-weight: 700; margin: 0; letter-spacing: .01em; }
.rp-role-group {
  display: inline-flex; padding: 2px; border-radius: 8px;
  background: var(--xm-panel-soft); border: 1px solid var(--xm-border);
}
.rp-role-btn {
  border: none; background: transparent; color: var(--xm-muted);
  padding: 5px 10px; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer;
}
.rp-role-btn.active { background: var(--xm-accent); color: #fff; }
.rp-tally-pill {
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
  border-radius: 999px; font-size: 12px; font-weight: 700; font-family: var(--xm-mono);
  background: var(--xm-ok-soft); color: var(--xm-ok); border: 1px solid color-mix(in srgb, var(--xm-ok) 40%, transparent);
}
.rp-tally-pill.on-air {
  background: var(--xm-danger-soft); color: var(--xm-danger); border-color: color-mix(in srgb, var(--xm-danger) 55%, transparent);
  animation: rp-pulse 1.4s ease-in-out infinite;
}
@keyframes rp-pulse { 0%,100% { opacity: 1; } 50% { opacity: .68; } }
.rp-grid {
  display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(300px, 1fr); gap: 12px; align-items: start;
}
@media (max-width: 1120px) { .rp-grid { grid-template-columns: 1fr; } }
.rp-left { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.rp-monitors { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 760px) { .rp-monitors { grid-template-columns: 1fr; } }
/* 禁用监看卡片毛玻璃滤镜，避免 <video> 退化到软件合成导致帧率下降 */
.rp-mon-card {
  border-radius: var(--xm-radius); background: var(--xm-panel); border: 1.5px solid var(--xm-border);
  box-shadow: var(--xm-shadow); overflow: hidden; display: flex; flex-direction: column; min-width: 0;
  backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
}
.rp-mon-card.pvw { border-color: color-mix(in srgb, var(--xm-ok) 60%, var(--xm-border)); }
.rp-mon-card.pgm { border-color: color-mix(in srgb, var(--xm-danger) 42%, var(--xm-border)); }
.rp-mon-card.pgm.on-air { border-color: var(--xm-danger); box-shadow: 0 0 0 2px color-mix(in srgb, var(--xm-danger) 22%, transparent); }
.rp-mon-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 7px 10px; font-size: 12px; font-weight: 700; flex-wrap: wrap;
  border-bottom: 1px solid var(--xm-border); background: var(--xm-panel-soft);
}
.rp-mon-tag-pvw { color: var(--xm-ok); }
.rp-mon-tag-pgm { color: var(--xm-danger); }
.rp-mon-stage {
  position: relative; aspect-ratio: 16/9; max-height: clamp(190px, 38vh, 420px); background: #05070b;
  display: grid; place-items: center; overflow: hidden; color: var(--xm-faint); font-size: 12px;
  contain: layout paint; isolation: isolate; transform: translateZ(0);
}
.rp-mon-stage video {
  width: 100%; height: 100%; object-fit: contain; background: #000; display: block;
  transform: translateZ(0); will-change: transform;
}
/* PGM A/B 双通道层：真叠化无黑场 */
.rp-pgm-layer {
  position: absolute; inset: 0; background: #000; opacity: 0; pointer-events: none;
  z-index: 1; will-change: opacity;
}
.rp-pgm-layer video { width: 100%; height: 100%; object-fit: contain; display: block; }
.rp-mon-hud {
  position: absolute; left: 8px; right: 8px; bottom: 8px; pointer-events: none; z-index: 5;
  display: flex; justify-content: space-between; align-items: center; gap: 6px;
}
.rp-hud-chip {
  background: rgba(0,0,0,.76); color: #f8fafc; padding: 2px 7px; border-radius: 5px;
  font-family: var(--xm-mono); font-size: 11px; font-weight: 600;
}
.rp-mon-foot {
  padding: 8px 10px; display: flex; flex-direction: column; gap: 6px;
  border-top: 1px solid var(--xm-border);
}
.rp-deck {
  padding: 12px 14px; border-radius: var(--xm-radius); background: var(--xm-panel); border: 1px solid var(--xm-border);
  box-shadow: var(--xm-shadow);
  display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1.2fr) minmax(0, .85fr); gap: 12px; align-items: stretch;
}
@media (max-width: 960px) { .rp-deck { grid-template-columns: 1fr; } }
.rp-deck-box {
  display: flex; flex-direction: column; gap: 8px; padding: 10px; min-width: 0;
  border-radius: 10px; background: var(--xm-panel-soft); border: 1px solid var(--xm-border);
}
.rp-deck-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--xm-muted); display: flex; justify-content: space-between; gap: 6px; }
.rp-tbar-val { font-family: var(--xm-mono); color: var(--xm-accent); font-size: 13px; }
.rp-tbar-slider { width: 100%; accent-color: var(--xm-accent); cursor: ew-resize; }
.rp-preset-row { display: flex; flex-wrap: wrap; gap: 4px; }
.rp-preset-btn {
  flex: 1 1 40px; padding: 4px 6px; font-size: 11px; font-family: var(--xm-mono);
  border-radius: 6px; border: 1px solid var(--xm-border); background: var(--xm-panel); color: var(--xm-text); cursor: pointer;
}
.rp-preset-btn.active { background: var(--xm-accent); color: #fff; border-color: var(--xm-accent); }
.rp-take-btn {
  width: 100%; padding: 9px 12px; border-radius: 8px; border: none; font-weight: 700; font-size: 13px;
  cursor: pointer; color: #fff; transition: filter 120ms ease;
}
.rp-take-btn:hover { filter: brightness(0.92); }
.rp-take-cut { background: var(--xm-danger); }
.rp-take-dissolve { background: var(--xm-accent); }
.rp-cam-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.rp-cam-card {
  padding: 9px 10px; border-radius: 10px; text-align: left; cursor: pointer;
  background: var(--xm-panel-soft); border: 1.5px solid var(--xm-border); color: var(--xm-text);
  display: flex; flex-direction: column; gap: 4px; transition: border-color .15s, background .15s;
}
.rp-cam-card:hover { border-color: var(--xm-accent); }
.rp-cam-card.active-pvw { border-color: var(--xm-ok); background: var(--xm-ok-soft); }
.rp-cam-card.active-pgm { box-shadow: inset 0 0 0 1px var(--xm-danger); }
.rp-cam-head { display: flex; justify-content: space-between; align-items: center; font-weight: 700; font-size: 12px; }
.rp-cam-meta { font-size: 11px; color: var(--xm-muted); font-family: var(--xm-mono); display: flex; gap: 6px; flex-wrap: wrap; }
/* 2×2 实时监看墙（Opt-in WHEP） */
.rp-mv-grid {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-bottom: 10px;
}
@media (max-width: 640px) { .rp-mv-grid { grid-template-columns: 1fr; } }
.rp-mv-tile {
  position: relative; aspect-ratio: 16/9; max-height: clamp(140px, 24vh, 260px); border-radius: 10px; overflow: hidden;
  background: #05070b; border: 2px solid var(--xm-border); cursor: pointer;
  contain: layout paint; isolation: isolate; transform: translateZ(0);
  backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
}
.rp-mv-tile.active-pvw { border-color: var(--xm-ok); }
.rp-mv-tile.active-pgm { border-color: var(--xm-danger); box-shadow: 0 0 0 1px color-mix(in srgb, var(--xm-danger) 40%, transparent); }
.rp-mv-tile video { width: 100%; height: 100%; object-fit: contain; display: block; background: #000; }
.rp-mv-overlay {
  position: absolute; left: 6px; right: 6px; bottom: 6px; pointer-events: none;
  display: flex; justify-content: space-between; align-items: center; gap: 4px;
}
.rp-pl-panel {
  border-radius: var(--xm-radius); background: var(--xm-panel); border: 1px solid var(--xm-border);
  box-shadow: var(--xm-shadow); padding: 12px; display: flex; flex-direction: column; gap: 10px; min-width: 0;
}
.rp-pl-list { display: flex; flex-direction: column; gap: 8px; max-height: clamp(320px, 60vh, 720px); overflow-y: auto; padding-right: 2px; }
.rp-pl-item {
  border-radius: 10px; padding: 9px 10px; border: 1.5px solid var(--xm-border);
  background: var(--xm-panel-soft); display: flex; flex-direction: column; gap: 6px;
}
.rp-pl-item.locked { border-color: var(--xm-danger); background: var(--xm-danger-soft); }
.rp-pl-item.played { opacity: .72; }
.rp-pl-row-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
.rp-pl-title { font-size: 13px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rp-pl-badge {
  font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 999px; font-family: var(--xm-mono); white-space: nowrap;
}
.rp-pl-badge.onair { background: var(--xm-danger); color: #fff; }
.rp-pl-badge.queued { background: var(--xm-accent-soft); color: var(--xm-accent-strong); }
.rp-pl-badge.played { background: color-mix(in srgb, var(--xm-text) 10%, transparent); color: var(--xm-muted); }
.rp-pl-meta { font-size: 11px; color: var(--xm-muted); display: flex; flex-wrap: wrap; gap: 8px; font-family: var(--xm-mono); }
.rp-pl-actions { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.rp-mini-btn {
  padding: 3px 7px; font-size: 11px; border-radius: 6px; border: 1px solid var(--xm-border);
  background: var(--xm-panel); color: var(--xm-text); cursor: pointer;
}
.rp-mini-btn.active { background: var(--xm-accent); color: #fff; border-color: var(--xm-accent); }
.rp-mini-btn:disabled { opacity: .4; cursor: not-allowed; }
.rp-mini-sel {
  padding: 2px 5px; font-size: 11px; border-radius: 6px; border: 1px solid var(--xm-border);
  background: var(--xm-panel); color: var(--xm-text); font-family: var(--xm-mono);
}
.rp-toast {
  font-size: 12px; padding: 6px 10px; border-radius: 8px; display: none;
  background: var(--xm-danger-soft); color: var(--xm-danger); border: 1px solid color-mix(in srgb, var(--xm-danger) 40%, transparent);
}
.rp-toast.show { display: block; }
.rp-toast.ok { background: var(--xm-ok-soft); color: var(--xm-ok); border-color: color-mix(in srgb, var(--xm-ok) 40%, transparent); }
`

const fmtTimecode = (sec: number): string => {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0
  const totalFrames = Math.floor(safe * 25)
  const ff = totalFrames % 25
  const totalSec = Math.floor(totalFrames / 25)
  const ss = totalSec % 60
  const mm = Math.floor(totalSec / 60) % 60
  const hh = Math.floor(totalSec / 3600)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}.${pad(ff)}`
}

/** Tune WebRTC receiver for low-latency live sync across multiple browser tabs. */
const tuneWhepLowLatency = (pc: RTCPeerConnection): void => {
  try {
    for (const rx of pc.getReceivers() as RtpReceiverWithDelay[]) {
      if (rx.track?.kind !== 'video') continue
      if ('playoutDelayHint' in rx) rx.playoutDelayHint = 0.04
      if ('jitterBufferTarget' in rx) rx.jitterBufferTarget = 40
    }
  } catch { /* best-effort */ }
}

/** Measure real presented video FPS via requestVideoFrameCallback (or playbackQuality fallback). */
const attachFpsMonitor = (video: HTMLVideoElement, onFps: (fps: number) => void): (() => void) => {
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
 * Single reusable media channel controller shared by PVW, PGM Channel A,
 * PGM Channel B (pre-roll / true cross-dissolve), and 2×2 Multiviewer tiles.
 * Guarantees deterministic async cancellation via generation counter and zero
 * leaked WebRTC/HLS/MSE/RAF handles.
 */
class MediaSlot {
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

/** Pure look-ahead helper mirroring server-side `ReplayPlaylistStore.next()`. */
function findLookAheadNextItem(pl: ReplayPlaylistState): ReplayPlaylistItem | null {
  if (!pl.playing || pl.items.length === 0) return null
  const curIdx = pl.activeItemId !== null ? pl.items.findIndex((i) => i.id === pl.activeItemId) : -1
  if (curIdx >= 0 && curIdx + 1 < pl.items.length) return pl.items[curIdx + 1]!
  const nextQueued = pl.items.find((i) => i.status === 'QUEUED')
  if (nextQueued) return nextQueued
  if (pl.loopPlaylist && pl.items.length > 0) return pl.items[0]!
  return null
}

const plugin: UiPanelDef = {
  id: 'replay',
  title: '慢动作回放台',
  area: 'sidebar',
  group: '媒体面',
  order: 22,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="10 8 16 12 10 16 10 8"/><path d="M5 3L2 6M19 3l3 3"/></svg>',

  mount(el, ctx) {
    if (!document.getElementById('xm-replay-style')) {
      const style = document.createElement('style')
      style.id = 'xm-replay-style'
      style.textContent = STYLE_CSS
      document.head.appendChild(style)
    }

    el.innerHTML = `
      <div class="rp-shell">
        <div class="rp-topbar">
          <div class="rp-topbar-left">
            <h1 class="rp-title">慢动作回放台 · SimplyLive Replay</h1>
            <div class="rp-role-group" role="group" aria-label="双操作员角色">
              <button id="rp-role-a" class="rp-role-btn" type="button" title="主控 PGM 播出、T-Bar 变速、CUT/DISSOLVE 切换与播单联播">🎛️ 操作员 A · 播出控制</button>
              <button id="rp-role-b" class="rp-role-btn" type="button" title="专职多机位打点、剪辑入播单、热插队与排序（不中断播出）">✂️ 操作员 B · 剪辑编排</button>
            </div>
            <span id="rp-sync-badge" class="badge run">协同播单同步中…</span>
          </div>
          <div class="row" style="gap:8px; align-items:center">
            <span id="rp-tally-pill" class="rp-tally-pill">🟢 STANDBY</span>
            <button id="rp-refresh" class="btn" type="button">↻ 刷新机位与录像</button>
          </div>
        </div>

        <div id="rp-toast" class="rp-toast"></div>

        <div class="rp-grid">
          <div class="rp-left">
            <div class="rp-monitors">
              <section class="rp-mon-card pvw">
                <div class="rp-mon-head">
                  <span class="rp-mon-tag-pvw">● PVW 预监 · <span id="rp-pvw-angle">未选机位</span></span>
                  <div class="row" style="gap:4px">
                    <button id="rp-pvw-mode" class="rp-mini-btn" type="button" title="在录像回放（支持慢放/打点）与低延迟 WebRTC 实时监看之间切换">模式：录像</button>
                    <button id="rp-pvw-resync" class="rp-mini-btn" type="button" title="重新对齐实时低延迟边缘（消除多浏览器偏差）" style="display:none">⚡ 对齐实时</button>
                    <button id="rp-pvw-zoom" class="rp-mini-btn" type="button" title="滚轮缩放 1×-4×，左键拖拽平移，点此复位">🔍 1.0×</button>
                  </div>
                </div>
                <div id="rp-pvw-stage" class="rp-mon-stage">
                  <span>请从下方机位矩阵选择一路通道</span>
                  <div class="rp-mon-hud">
                    <span id="rp-pvw-tc" class="rp-hud-chip">00:00:00.00</span>
                    <span id="rp-pvw-speed-chip" class="rp-hud-chip">1.00×</span>
                  </div>
                </div>
                <div class="rp-mon-foot">
                  <div class="row" style="gap:6px; align-items:center">
                    <input id="rp-pvw-scrub" type="range" min="0" max="1000" step="200" value="0" style="flex:1" aria-label="PVW 时间轴">
                    <span id="rp-pvw-dur" class="label" style="font-family:var(--xm-mono); font-size:11px">00:00 / 00:00</span>
                  </div>
                  <div class="row" style="gap:5px; flex-wrap:wrap; align-items:center">
                    <span class="label" style="font-size:11px; font-weight:700">即时回溯：</span>
                    <button class="rp-mini-btn" type="button" data-instant="5" title="刷新当前机位录像并回跳 5 秒以 0.5× 慢放">⏮ -5s</button>
                    <button class="rp-mini-btn" type="button" data-instant="10" title="刷新当前机位录像并回跳 10 秒以 0.5× 慢放（快捷键 R）">⏮ -10s (R)</button>
                    <button class="rp-mini-btn" type="button" data-instant="15" title="刷新当前机位录像并回跳 15 秒以 0.5× 慢放">⏮ -15s</button>
                    <button id="rp-mark-in" class="rp-mini-btn" type="button" title="快捷键 I">设入点 (I)</button>
                    <button id="rp-mark-out" class="rp-mini-btn" type="button" title="快捷键 O">设出点 (O)</button>
                    <span id="rp-mark-info" class="label" style="font-family:var(--xm-mono); font-size:11px">入/出点：默认 6.0s</span>
                  </div>
                  <div class="row" style="gap:6px; flex-wrap:wrap; align-items:center">
                    <input id="rp-clip-tag" size="14" placeholder="片段标签（如 进球 / 犯规）" style="flex:1; min-width:110px">
                    <button id="rp-add-queue" class="btn primary" type="button" style="padding:5px 10px; font-size:12px">+ 入播单</button>
                    <button id="rp-hot-insert" class="btn" type="button" style="padding:5px 10px; font-size:12px" title="插入到当前正在播出的片段之后，下一条立即生效">⚡ 热插下一条</button>
                  </div>
                </div>
              </section>

              <section id="rp-pgm-card" class="rp-mon-card pgm">
                <div class="rp-mon-head">
                  <span class="rp-mon-tag-pgm">● PGM 主播出 · <span id="rp-pgm-title">待机中</span></span>
                  <span id="rp-pgm-status" class="label" style="font-family:var(--xm-mono); font-size:11px">IDLE</span>
                </div>
                <div id="rp-pgm-stage" class="rp-mon-stage">
                  <span id="rp-pgm-placeholder">点击「播单联播」或「CUT / DISSOLVE 送播」开始播出</span>
                  <div id="rp-pgm-layer-a" class="rp-pgm-layer"></div>
                  <div id="rp-pgm-layer-b" class="rp-pgm-layer"></div>
                  <div class="rp-mon-hud">
                    <span id="rp-pgm-tc" class="rp-hud-chip">00:00:00.00</span>
                    <span id="rp-pgm-speed-chip" class="rp-hud-chip">ON AIR —</span>
                  </div>
                </div>
                <div class="rp-mon-foot">
                  <div class="row" style="gap:6px; flex-wrap:wrap; align-items:center">
                    <button id="rp-pl-play" class="btn primary" type="button" style="padding:5px 10px; font-size:12px">▶ 播单联播</button>
                    <button id="rp-pl-next" class="btn" type="button" style="padding:5px 10px; font-size:12px">⏭ 切下一条</button>
                    <button id="rp-pl-stop" class="btn" type="button" style="padding:5px 10px; font-size:12px; color:var(--xm-danger)">■ 停播</button>
                    <button id="rp-push-pgm" class="btn" type="button" style="padding:5px 10px; font-size:12px" title="服务端 FFmpeg 按播单顺序、慢放倍速与 xfade 叠化连续推入 pgm-replay">📡 播单推入 pgm-replay</button>
                    <button id="rp-push-stop" class="btn" type="button" style="padding:5px 10px; font-size:12px; color:var(--xm-danger); display:none">⏹ 停止推播</button>
                  </div>
                  <div id="rp-playout-bar" class="label" style="font-size:11px; display:flex; flex-wrap:wrap; gap:6px; align-items:center">
                    <span>PGM A/B 双通道预加载真叠化（零黑场）· 实时监看 WebRTC WHEP (&lt;200ms)</span>
                  </div>
                </div>
              </section>
            </div>

            <section class="rp-deck">
              <div class="rp-deck-box">
                <div class="rp-deck-label">
                  <span>虚拟 T-Bar 变速推杆（录像/慢放）</span>
                  <span id="rp-tbar-val" class="rp-tbar-val">100% (1.00×)</span>
                </div>
                <input id="rp-tbar" class="rp-tbar-slider" type="range" min="0" max="200" step="5" value="100" aria-label="T-Bar 变速推杆">
                <div class="rp-preset-row" id="rp-speed-presets">
                  <button class="rp-preset-btn" data-spd="0" type="button">0%</button>
                  <button class="rp-preset-btn" data-spd="25" type="button">25%</button>
                  <button class="rp-preset-btn" data-spd="50" type="button">50%</button>
                  <button class="rp-preset-btn" data-spd="75" type="button">75%</button>
                  <button class="rp-preset-btn active" data-spd="100" type="button">100%</button>
                  <button class="rp-preset-btn" data-spd="200" type="button">200%</button>
                </div>
              </div>

              <div class="rp-deck-box">
                <div class="rp-deck-label">
                  <span>Jog / Shuttle 飞梭与逐帧审看</span>
                  <span style="font-family:var(--xm-mono)">快捷键 , / . / Space</span>
                </div>
                <div class="row" style="gap:6px; flex-wrap:wrap">
                  <button id="rp-jog-m5" class="btn" type="button" style="flex:1; padding:6px 4px; font-size:12px">⏪ -5帧</button>
                  <button id="rp-jog-m1" class="btn" type="button" style="flex:1; padding:6px 4px; font-size:12px">⏮ -1帧</button>
                  <button id="rp-jog-play" class="btn primary" type="button" style="flex:1.2; padding:6px 4px; font-size:12px">⏯ 播/停</button>
                  <button id="rp-jog-p1" class="btn" type="button" style="flex:1; padding:6px 4px; font-size:12px">+1帧 ⏭</button>
                  <button id="rp-jog-p5" class="btn" type="button" style="flex:1; padding:6px 4px; font-size:12px">+5帧 ⏩</button>
                </div>
              </div>

              <div class="rp-deck-box">
                <div class="rp-deck-label">
                  <span>一键送播 · TAKE</span>
                  <span style="font-family:var(--xm-mono)">Enter</span>
                </div>
                <button id="rp-take-cut" class="rp-take-btn rp-take-cut" type="button">⚡ CUT 硬切送播</button>
                <button id="rp-take-dissolve" class="rp-take-btn rp-take-dissolve" type="button">🌊 DISSOLVE 叠化送播</button>
              </div>
            </section>

            <section class="panel" style="margin:0">
              <div class="panel-head" style="margin-bottom:8px">
                <h2 style="font-size:14px">多机位矩阵（快捷键 1–4 按绝对时间码同步切角）</h2>
                <div class="row" style="gap:8px; align-items:center">
                  <button id="rp-mv-toggle" class="rp-mini-btn" type="button" title="开启后以静音 WebRTC WHEP 实时渲染最多 4 路机位缩略监看墙">📺 2×2 实时监看墙</button>
                  <span id="rp-cam-summary" class="label" style="font-size:12px">扫描中…</span>
                </div>
              </div>
              <div id="rp-mv-grid" class="rp-mv-grid" style="display:none"></div>
              <div id="rp-cam-grid" class="rp-cam-grid"></div>
            </section>
          </div>

          <aside class="rp-pl-panel">
            <div class="panel-head" style="margin:0">
              <h2 style="font-size:14px">双操作员协同播单（Shared Playlist）</h2>
              <div class="row" style="gap:6px; align-items:center">
                <label style="font-size:11px; display:inline-flex; align-items:center; gap:4px; cursor:pointer">
                  <input id="rp-pl-loop" type="checkbox"> 循环
                </label>
                <button id="rp-pl-clear-played" class="rp-mini-btn" type="button">清理已播</button>
              </div>
            </div>
            <div id="rp-pl-stats" class="label" style="font-size:12px; font-family:var(--xm-mono)">待播 0 · 已播 0</div>
            <div id="rp-pl-list" class="rp-pl-list"></div>
            <div style="border-top:1px solid var(--xm-border); padding-top:8px; display:flex; flex-direction:column; gap:6px">
              <div class="row" style="gap:6px; flex-wrap:wrap">
                <select id="rp-export-preset" class="btn" style="flex:1; font-size:12px; padding:5px 8px">
                  <option value="lossless">无损快剪 (lossless)</option>
                  <option value="archive_1080p">1080p 归档 (archive_1080p)</option>
                  <option value="social_9x16">竖屏 9:16 (social_9x16)</option>
                </select>
                <button id="rp-export-pl" class="btn" type="button" style="font-size:12px; padding:5px 10px">✂️ 导出播单集锦</button>
              </div>
              <div id="rp-export-status" style="font-size:12px; display:flex; flex-wrap:wrap; gap:6px; align-items:center"></div>
            </div>
          </aside>
        </div>
      </div>
    `

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    let role: OperatorRole = (sessionStorage.getItem(ROLE_STORAGE_KEY) === 'operator-b') ? 'operator-b' : 'operator-a'
    let multiviewEnabled = sessionStorage.getItem(MULTIVIEW_STORAGE_KEY) === '1'
    let endpoints: EndpointsWire = { hls: null, webrtc: null, playback: null }
    let angles: CameraAngle[] = []
    let pvwAnglePath: string | null = null
    let pvwMode: 'recording' | 'live' = 'recording'

    // Unified media controllers (zero duplicate player/WHEP/HLS/MSE/FPS code)
    const pvwSlot = new MediaSlot()
    const pgmSlots: [MediaSlot, MediaSlot] = [new MediaSlot(), new MediaSlot()]
    const pgmLayers: [HTMLElement, HTMLElement] = [$id('rp-pgm-layer-a'), $id('rp-pgm-layer-b')]
    let pgmActiveIdx: 0 | 1 = 0
    let pgmDissolveCleanupTimer: ReturnType<typeof setTimeout> | null = null
    let pgmAutoNextTimer: ReturnType<typeof setTimeout> | null = null
    let pgmPrerollTimer: ReturnType<typeof setTimeout> | null = null

    const mvSlots = new Map<string, MediaSlot>()
    let mvPathsKey = ''

    let tbarSpeed = 1.0
    let markInMs: number | null = null
    let markOutMs: number | null = null

    let playlist: ReplayPlaylistState = {
      revision: 0,
      playing: false,
      activeItemId: null,
      loopPlaylist: false,
      items: [],
      updatedAt: '',
    }

    let playoutStatus: ReplayPlayoutStatus = {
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

    let toastTimer: ReturnType<typeof setTimeout> | null = null
    const notifyToast = (msg: string, ok = false): void => {
      const box = $id('rp-toast')
      box.textContent = msg
      box.className = `rp-toast show${ok ? ' ok' : ''}`
      if (toastTimer !== null) clearTimeout(toastTimer)
      toastTimer = setTimeout(() => { box.classList.remove('show') }, 4500)
    }

    const applyRoleUi = (): void => {
      sessionStorage.setItem(ROLE_STORAGE_KEY, role)
      $id('rp-role-a').classList.toggle('active', role === 'operator-a')
      $id('rp-role-b').classList.toggle('active', role === 'operator-b')
    }

    const getPvwAngle = (): CameraAngle | null =>
      pvwAnglePath ? (angles.find((a) => a.path === pvwAnglePath) ?? null) : null

    const activePgmSlot = (): MediaSlot => pgmSlots[pgmActiveIdx]
    const standbyPgmIdx = (): 0 | 1 => (pgmActiveIdx === 0 ? 1 : 0)

    const paintPvwSpeedChip = (): void => {
      const fpsStr = pvwSlot.fps > 0 ? ` · ${pvwSlot.fps.toFixed(1)} fps` : ''
      if (pvwSlot.isLive) {
        $id('rp-pvw-speed-chip').textContent = `${pvwSlot.transport} LIVE 1.00×${fpsStr}`
      } else {
        const spdStr = tbarSpeed === 0 ? 'FREEZE' : `${tbarSpeed.toFixed(2)}×`
        $id('rp-pvw-speed-chip').textContent = `${pvwSlot.transport} ${spdStr}${fpsStr}`
      }
    }

    const paintPgmSpeedChip = (): void => {
      const slot = activePgmSlot()
      if (!playlist.playing || !playlist.activeItemId) {
        $id('rp-pgm-speed-chip').textContent = 'ON AIR —'
        return
      }
      const fpsStr = slot.fps > 0 ? ` · ${slot.fps.toFixed(1)} fps` : ''
      const rateStr = slot.isLive ? 'LIVE 1.00×' : `${slot.speed.toFixed(2)}×`
      const prerollReady = pgmSlots[standbyPgmIdx()].loadedItemId !== null ? ' · NEXT READY' : ''
      $id('rp-pgm-speed-chip').textContent = `🔴 ${slot.transport} ${rateStr}${fpsStr}${prerollReady}`
    }

    const currentPvwPosMs = (): number => {
      const angle = getPvwAngle()
      if (!angle || angle.entries.length === 0 || !pvwSlot.video || pvwSlot.isLive) return 0
      const cur = Number.isFinite(pvwSlot.video.currentTime) ? pvwSlot.video.currentTime : 0
      return Math.min(chainOffsetMs(angle.entries, pvwSlot.chainIndex) + cur * 1000, chainTotalMs(angle.entries))
    }

    const paintPvwHud = (): void => {
      const angle = getPvwAngle()
      if (!angle || pvwSlot.isLive || angle.entries.length === 0) {
        $id('rp-pvw-tc').textContent = pvwSlot.isLive ? 'LIVE · <200ms' : '00:00:00.00'
        $id('rp-pvw-dur').textContent = pvwSlot.isLive ? `${pvwSlot.transport} 实时` : '00:00 / 00:00'
        paintPvwSpeedChip()
        return
      }
      const total = chainTotalMs(angle.entries)
      const pos = currentPvwPosMs()
      $id<HTMLInputElement>('rp-pvw-scrub').max = String(Math.max(1, total))
      $id<HTMLInputElement>('rp-pvw-scrub').value = String(pos)
      $id('rp-pvw-tc').textContent = fmtTimecode(pos / 1000)
      $id('rp-pvw-dur').textContent = `${fmtDur(pos / 1000)} / ${fmtDur(total / 1000)}`
      paintPvwSpeedChip()
    }

    const paintMarkInfo = (): void => {
      if (markInMs === null && markOutMs === null) {
        $id('rp-mark-info').textContent = '入/出点：默认 6.0s'
        return
      }
      const lo = markInMs ?? Math.max(0, (markOutMs ?? 0) - 6000)
      const hi = markOutMs ?? (lo + 6000)
      const dur = Math.max(0.5, Math.abs(hi - lo) / 1000)
      $id('rp-mark-info').textContent = `入/出点：${fmtDur(Math.min(lo, hi) / 1000)} → ${fmtDur(Math.max(lo, hi) / 1000)} (${dur.toFixed(1)}s)`
    }

    const renderPlayoutBar = (): void => {
      const bar = $id('rp-playout-bar')
      const stopBtn = $id<HTMLButtonElement>('rp-push-stop')
      const pushBtn = $id<HTMLButtonElement>('rp-push-pgm')
      const st = playoutStatus

      stopBtn.style.display = st.phase === 'running' ? '' : 'none'
      pushBtn.disabled = st.phase === 'running'

      if (st.phase === 'idle') {
        bar.innerHTML = '<span>PGM A/B 双通道预加载真叠化（零黑场）· 实时监看 WebRTC WHEP (&lt;200ms)</span>'
        return
      }
      bar.innerHTML = ''
      const badge = document.createElement('span')
      if (st.phase === 'running') {
        badge.className = 'badge run'
        badge.textContent = `🔴 服务端播单推播中 → ${st.targetPath}（${st.itemCount} 段 · ${st.totalDurationSec.toFixed(1)}s · setpts/xfade）`
      } else if (st.phase === 'done') {
        badge.className = 'badge done'
        badge.textContent = `✅ 播单推播完成 (${st.targetPath} · ${st.itemCount} 段)`
      } else if (st.phase === 'stopped') {
        badge.className = 'badge'
        badge.textContent = `⏹ 播单推播已停止 (${st.targetPath})`
      } else {
        badge.className = 'badge fail'
        badge.textContent = `推播失败：${st.error ?? '未知错误'}`
      }
      bar.appendChild(badge)

      if (st.phase === 'running' || st.phase === 'done') {
        const watchBtn = document.createElement('button')
        watchBtn.className = 'rp-mini-btn'
        watchBtn.type = 'button'
        watchBtn.textContent = `📺 去直播台看 ${st.targetPath}`
        watchBtn.addEventListener('click', () => {
          ctx.activate('live')
          ctx.emit('xmedia:watch', { path: st.targetPath })
        })
        bar.appendChild(watchBtn)
      }
    }

    const applyTbarSpeed = (pct: number): void => {
      const clamped = Math.max(0, Math.min(200, Math.round(pct)))
      $id<HTMLInputElement>('rp-tbar').value = String(clamped)
      const rate = clamped / 100
      tbarSpeed = rate > 0 ? rate : 0
      $id('rp-tbar-val').textContent = clamped === 0 ? '0% (冻结)' : `${clamped}% (${rate.toFixed(2)}×)`
      paintPvwSpeedChip()

      el.querySelectorAll<HTMLButtonElement>('#rp-speed-presets .rp-preset-btn').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.spd) === clamped)
      })

      if (!pvwSlot.isLive) pvwSlot.resumeAt(tbarSpeed)
      const pgm = activePgmSlot()
      if (role === 'operator-a' && playlist.playing && !pgm.isLive) {
        pgm.resumeAt(tbarSpeed)
        paintPgmSpeedChip()
      }
    }

    const startPvwPlayer = (preservePosMs?: number): void => {
      pvwSlot.teardown()
      const angle = getPvwAngle()
      const stage = $id('rp-pvw-stage')
      const hud = stage.querySelector('.rp-mon-hud')!
      stage.querySelectorAll('span:not(.rp-hud-chip)').forEach((s) => s.remove())

      if (!angle) {
        const hint = document.createElement('span')
        hint.textContent = '请从下方机位矩阵选择一路通道'
        stage.insertBefore(hint, hud)
        $id('rp-pvw-angle').textContent = '未选机位'
        $id('rp-pvw-resync').style.display = 'none'
        return
      }

      $id('rp-pvw-angle').textContent = `${angle.label} (${angle.path})`
      const useRec = pvwMode === 'recording' && angle.entries.length > 0
      $id('rp-pvw-mode').textContent = useRec ? '模式：录像' : '模式：实时'
      $id('rp-pvw-resync').style.display = useRec ? 'none' : ''
      $id('rp-pvw-zoom').textContent = '🔍 1.0×'

      if (useRec) {
        pvwSlot.attachRecorded(
          stage,
          hud,
          angle.entries,
          preservePosMs ?? 0,
          tbarSpeed > 0 ? tbarSpeed : 1.0,
          {
            autoplay: tbarSpeed > 0,
            enablePanZoom: true,
            onScale: (s) => { $id('rp-pvw-zoom').textContent = `🔍 ${s.toFixed(1)}×` },
            onFps: () => paintPvwSpeedChip(),
            onTime: paintPvwHud,
            onSafariAdvance: (nextIdx) => {
              const nextOffset = chainOffsetMs(angle.entries, nextIdx)
              startPvwPlayer(nextOffset)
            },
          },
        )
        paintPvwHud()
      } else {
        pvwSlot.attachLive(stage, hud, angle.path, endpoints, {
          enablePanZoom: true,
          onScale: (s) => { $id('rp-pvw-zoom').textContent = `🔍 ${s.toFixed(1)}×` },
          onFps: () => paintPvwSpeedChip(),
          onTransport: () => paintPvwHud(),
          onError: (err) => notifyToast(`PVW 实时流连接失败：${err}`),
        })
        paintPvwHud()
      }
    }

    const seekPvwMs = (targetMs: number): void => {
      const angle = getPvwAngle()
      if (!angle || angle.entries.length === 0 || pvwSlot.isLive) return
      const total = chainTotalMs(angle.entries)
      const clamped = Math.max(0, Math.min(total, targetMs))
      const startOff = chainOffsetMs(angle.entries, pvwSlot.chainIndex)
      const relSec = (clamped - startOff) / 1000
      if (pvwSlot.video && relSec >= 0 && pvwSlot.video.buffered.length > 0) {
        for (let b = 0; b < pvwSlot.video.buffered.length; b++) {
          if (relSec >= pvwSlot.video.buffered.start(b) && relSec <= pvwSlot.video.buffered.end(b)) {
            pvwSlot.video.currentTime = relSec
            paintPvwHud()
            return
          }
        }
      }
      startPvwPlayer(clamped)
    }

    // ---- Feature #1: Instant Replay (-5s / -10s / -15s) -----------------------
    const triggerInstantReplay = async (lookbackSec: number): Promise<void> => {
      const angle = getPvwAngle()
      if (!angle) {
        notifyToast('请先在多机位矩阵中选择一路机位')
        return
      }
      const pb = await ctx.call<{ entries?: PlaybackEntry[] }>('mediamtx.playback.list', { name: angle.path })
      if (Array.isArray(pb?.entries)) {
        angle.entries = pb.entries.filter((e) => e.url !== '')
        if (angle.entries.length > 0) angle.hasRecordings = true
      }
      if (angle.entries.length === 0) {
        notifyToast(`${angle.label} 暂无可用录像，请先在直播台开启该通道录制`)
        return
      }
      const targetMs = instantReplayTargetMs(angle.entries, lookbackSec)
      if (targetMs === null) return
      const totalMs = chainTotalMs(angle.entries)
      pvwMode = 'recording'
      applyTbarSpeed(50)
      markInMs = targetMs
      markOutMs = Math.min(totalMs, targetMs + lookbackSec * 1000)
      paintMarkInfo()
      startPvwPlayer(targetMs)
      renderCamMatrix()
      notifyToast(`⏱ 已即时回溯 -${lookbackSec}s（0.50× 慢放），按 Enter 可直接叠化送播`, true)
    }

    // ---- Feature #2: PGM A/B Dual-Channel Pre-roll & True Cross-Dissolve ------
    const clearPgmTimers = (): void => {
      if (pgmAutoNextTimer !== null) { clearTimeout(pgmAutoNextTimer); pgmAutoNextTimer = null }
      if (pgmPrerollTimer !== null) { clearTimeout(pgmPrerollTimer); pgmPrerollTimer = null }
      if (pgmDissolveCleanupTimer !== null) { clearTimeout(pgmDissolveCleanupTimer); pgmDissolveCleanupTimer = null }
    }

    const teardownAllPgm = (): void => {
      clearPgmTimers()
      pgmSlots[0].teardown()
      pgmSlots[1].teardown()
      pgmLayers[0].style.opacity = '0'
      pgmLayers[0].style.zIndex = '1'
      pgmLayers[1].style.opacity = '0'
      pgmLayers[1].style.zIndex = '1'
      $id('rp-pgm-placeholder').style.display = ''
    }

    const ensureAngleEntries = async (path: string, angleLabel: string): Promise<CameraAngle | null> => {
      let angle = angles.find((a) => a.path === path) ?? null
      if (angle && angle.entries.length > 0) return angle
      const res = await ctx.call<{ entries?: PlaybackEntry[] }>('mediamtx.playback.list', { name: path })
      const entries = Array.isArray(res?.entries) ? res.entries.filter((e) => e.url !== '') : []
      if (angle) {
        angle.entries = entries
        if (entries.length > 0) angle.hasRecordings = true
        return angle
      }
      if (entries.length > 0) {
        return { path, label: angleLabel, ready: true, record: true, hasRecordings: true, entries }
      }
      return null
    }

    const loadItemIntoPgmSlot = async (
      slotIdx: 0 | 1,
      item: ReplayPlaylistItem,
      autoplay: boolean,
    ): Promise<void> => {
      const slot = pgmSlots[slotIdx]
      const layer = pgmLayers[slotIdx]
      const angle = await ensureAngleEntries(item.path, item.angleLabel)
      if (!playlist.playing) return

      const onTime = (): void => {
        if (pgmActiveIdx !== slotIdx || !slot.video) return
        $id('rp-pgm-tc').textContent = slot.isLive ? 'LIVE · <200ms' : fmtTimecode(slot.video.currentTime)
      }
      const onFps = (): void => {
        if (pgmActiveIdx === slotIdx) paintPgmSpeedChip()
      }

      if (angle && angle.entries.length > 0) {
        slot.attachRecorded(layer, null, angle.entries, item.startMs, item.speed, {
          autoplay,
          itemId: item.id,
          onFps,
          onTime,
        })
      } else if (item.url) {
        slot.attachDirectUrl(layer, null, item.url, item.speed, {
          autoplay,
          itemId: item.id,
          onFps,
          onTime,
        })
      } else {
        slot.attachLive(layer, null, item.path, endpoints, {
          onFps,
          onTransport: () => { if (pgmActiveIdx === slotIdx) paintPgmSpeedChip() },
          onError: (err) => notifyToast(`PGM 实时流连接失败：${err}`),
        })
        slot.loadedItemId = item.id
      }
    }

    const prerollNextPgmItem = (): void => {
      const next = findLookAheadNextItem(playlist)
      const stIdx = standbyPgmIdx()
      const standby = pgmSlots[stIdx]
      if (!next || next.id === playlist.activeItemId) {
        if (standby.loadedItemId !== null && pgmDissolveCleanupTimer === null) {
          standby.teardown()
          paintPgmSpeedChip()
        }
        return
      }
      if (standby.loadedItemId === next.id && standby.video) return
      // Keep standby hidden underneath while pre-buffering its first frame.
      pgmLayers[stIdx].style.transition = 'none'
      pgmLayers[stIdx].style.opacity = '0'
      pgmLayers[stIdx].style.zIndex = '1'
      void loadItemIntoPgmSlot(stIdx, next, false).then(() => {
        paintPgmSpeedChip()
      })
    }

    const presentPgmItem = async (item: ReplayPlaylistItem): Promise<void> => {
      if (pgmAutoNextTimer !== null) { clearTimeout(pgmAutoNextTimer); pgmAutoNextTimer = null }
      if (pgmPrerollTimer !== null) { clearTimeout(pgmPrerollTimer); pgmPrerollTimer = null }
      if (pgmDissolveCleanupTimer !== null) { clearTimeout(pgmDissolveCleanupTimer); pgmDissolveCleanupTimer = null }

      $id('rp-pgm-placeholder').style.display = 'none'
      $id('rp-pgm-title').textContent = `${item.angleLabel} · ${item.title}`
      $id('rp-pgm-status').textContent = `${item.transition.toUpperCase()} · ${item.speed.toFixed(2)}×`

      const outIdx = pgmActiveIdx
      const inIdx = standbyPgmIdx()
      const outSlot = pgmSlots[outIdx]
      const inSlot = pgmSlots[inIdx]
      const outLayer = pgmLayers[outIdx]
      const inLayer = pgmLayers[inIdx]

      const alreadyPrerolled = inSlot.loadedItemId === item.id && inSlot.video !== null
      if (!alreadyPrerolled) {
        await loadItemIntoPgmSlot(inIdx, item, true)
        if (!playlist.playing || playlist.activeItemId !== item.id) return
      } else {
        inSlot.resumeAt(item.speed)
      }

      const hasOutgoing = outSlot.video !== null && outSlot.loadedItemId !== null
      const dissolveMs = item.transition === 'dissolve' && hasOutgoing
        ? Math.max(150, Math.min(2500, item.transitionMs || 500))
        : 0

      pgmActiveIdx = inIdx
      outLayer.style.zIndex = '1'
      inLayer.style.zIndex = '2'

      if (dissolveMs > 0) {
        // True A/B Cross-Dissolve: incoming fades 0 -> 1 over live outgoing layer (zero black frames).
        inLayer.style.transition = 'none'
        inLayer.style.opacity = '0'
        void inLayer.offsetWidth
        inLayer.style.transition = `opacity ${dissolveMs}ms ease-in-out`
        inLayer.style.opacity = '1'
        pgmDissolveCleanupTimer = setTimeout(() => {
          pgmDissolveCleanupTimer = null
          outLayer.style.transition = 'none'
          outLayer.style.opacity = '0'
          outSlot.teardown()
          // Schedule look-ahead pre-roll onto the freed standby channel.
          prerollNextPgmItem()
        }, dissolveMs + 60)
      } else {
        inLayer.style.transition = 'none'
        inLayer.style.opacity = '1'
        outLayer.style.transition = 'none'
        outLayer.style.opacity = '0'
        outSlot.teardown()
      }

      paintPgmSpeedChip()

      const effSpeed = inSlot.isLive ? 1.0 : Math.max(0.1, item.speed)
      const wallMs = Math.max(1200, Math.round((item.durationSec / effSpeed) * 1000))

      // Pre-roll next item ~2.5s before current finishes (or immediately if dissolve already cleared).
      const prerollDelay = dissolveMs > 0
        ? Math.max(dissolveMs + 120, wallMs - 2500)
        : Math.max(150, wallMs - 2500)
      pgmPrerollTimer = setTimeout(() => {
        pgmPrerollTimer = null
        if (playlist.playing && playlist.activeItemId === item.id) {
          prerollNextPgmItem()
        }
      }, prerollDelay)

      // Only Operator A drives automatic look-ahead playlist advancement so two tabs don't double-skip.
      if (role === 'operator-a') {
        pgmAutoNextTimer = setTimeout(() => {
          pgmAutoNextTimer = null
          if (playlist.playing && playlist.activeItemId === item.id) {
            void ctx.call('mediamtx.replay.playlist.next').then((r) => {
              if (r && 'playlist' in r && r.playlist) applyPlaylistState(r.playlist as ReplayPlaylistState)
            })
          }
        }, wallMs)
      }
    }

    // ---- Feature #3: 2×2 Opt-in WHEP Multiviewer Wall -------------------------
    const teardownMultiview = (): void => {
      for (const slot of mvSlots.values()) slot.teardown()
      mvSlots.clear()
      mvPathsKey = ''
      $id('rp-mv-grid').innerHTML = ''
    }

    const syncMultiviewWall = (): void => {
      const grid = $id('rp-mv-grid')
      const btn = $id('rp-mv-toggle')
      btn.classList.toggle('active', multiviewEnabled)
      btn.textContent = multiviewEnabled ? '📺 关闭 2×2 监看墙' : '📺 2×2 实时监看墙'

      const isVisible = multiviewEnabled && document.visibilityState === 'visible' && ctx.activeView?.() === 'replay'
      if (!isVisible) {
        grid.style.display = 'none'
        if (mvSlots.size > 0) teardownMultiview()
        return
      }

      const top4 = angles.slice(0, 4)
      if (top4.length === 0) {
        grid.style.display = 'none'
        teardownMultiview()
        return
      }

      grid.style.display = ''
      const nextKey = top4.map((a) => `${a.path}:${a.ready ? '1' : '0'}`).join('|')
      const activeItem = playlist.items.find((i) => i.id === playlist.activeItemId)

      if (nextKey !== mvPathsKey) {
        teardownMultiview()
        mvPathsKey = nextKey
        top4.forEach((cam, idx) => {
          const tile = document.createElement('div')
          tile.className = 'rp-mv-tile'
          tile.dataset.mvCam = cam.path
          const overlay = document.createElement('div')
          overlay.className = 'rp-mv-overlay'
          const leftChip = document.createElement('span')
          leftChip.className = 'rp-hud-chip'
          leftChip.textContent = `[${idx + 1}] ${cam.label} · ${cam.path}`
          const rightChip = document.createElement('span')
          rightChip.className = 'rp-hud-chip'
          rightChip.textContent = cam.ready ? 'WHEP' : 'IDLE'
          overlay.append(leftChip, rightChip)
          tile.appendChild(overlay)
          tile.addEventListener('click', () => selectAngle(cam.path))
          grid.appendChild(tile)

          if (cam.ready) {
            const slot = new MediaSlot()
            mvSlots.set(cam.path, slot)
            slot.attachLive(tile, overlay, cam.path, endpoints, {
              onTransport: (proto) => {
                rightChip.textContent = slot.fps > 0 ? `${proto} ${slot.fps.toFixed(0)}fps` : proto
              },
              onFps: (fps) => {
                rightChip.textContent = `${slot.transport} ${fps.toFixed(0)}fps`
              },
              onError: () => {
                rightChip.textContent = 'OFFLINE'
              },
            })
          }
        })
      }

      grid.querySelectorAll<HTMLElement>('.rp-mv-tile').forEach((tile) => {
        const path = tile.dataset.mvCam ?? ''
        tile.classList.toggle('active-pvw', path === pvwAnglePath)
        tile.classList.toggle('active-pgm', Boolean(playlist.playing && activeItem?.path === path))
      })
    }

    const renderCamMatrix = (): void => {
      const grid = $id('rp-cam-grid')
      const activeItem = playlist.items.find((i) => i.id === playlist.activeItemId)
      $id('rp-cam-summary').textContent = angles.length > 0
        ? `已发现 ${angles.length} 路机位（1–4 绝对时间码同步切角）`
        : '未发现 MediaMTX 通道（请先在直播台推流或开启录制）'
      if (angles.length === 0) {
        grid.innerHTML = '<p class="hint" style="margin:0">暂无可用机位。启动 MediaMTX 推流或录制后点右上角「刷新机位与录像」。</p>'
        syncMultiviewWall()
        return
      }
      grid.innerHTML = angles.map((a, idx) => {
        const isPvw = a.path === pvwAnglePath
        const isPgm = activeItem?.path === a.path && playlist.playing
        const hotKey = idx < 4 ? `[${idx + 1}] ` : ''
        return `<button class="rp-cam-card${isPvw ? ' active-pvw' : ''}${isPgm ? ' active-pgm' : ''}" type="button" data-cam="${escHtml(a.path)}">
          <div class="rp-cam-head">
            <span>${escHtml(hotKey + a.label)}</span>
            <span style="color:${a.ready ? '#22c55e' : 'var(--xm-faint)'}">${a.ready ? '● LIVE' : '○ IDLE'}</span>
          </div>
          <div class="rp-cam-meta">
            <span>${escHtml(a.path)}</span>
            <span>${a.entries.length > 0 ? `📼 ${a.entries.length} 段录像` : '实时流'}</span>
          </div>
        </button>`
      }).join('')
      syncMultiviewWall()
    }

    const renderPlaylist = (): void => {
      const list = $id('rp-pl-list')
      const queuedCnt = playlist.items.filter((i) => i.status === 'QUEUED').length
      const playedCnt = playlist.items.filter((i) => i.status === 'PLAYED').length
      $id('rp-pl-stats').textContent = `待播 ${queuedCnt} · 已播 ${playedCnt} · 共 ${playlist.items.length} 条`
      $id<HTMLInputElement>('rp-pl-loop').checked = playlist.loopPlaylist
      $id('rp-sync-badge').textContent = `⚡ 协同播单 v${playlist.revision}`
      $id('rp-sync-badge').className = 'badge done'

      const tally = $id('rp-tally-pill')
      const pgmCard = $id('rp-pgm-card')
      if (playlist.playing && playlist.activeItemId) {
        tally.textContent = '🔴 ON AIR · 播单播出中'
        tally.className = 'rp-tally-pill on-air'
        pgmCard.classList.add('on-air')
      } else {
        tally.textContent = '🟢 STANDBY · 就绪'
        tally.className = 'rp-tally-pill'
        pgmCard.classList.remove('on-air')
      }

      if (playlist.items.length === 0) {
        list.innerHTML = '<p class="hint" style="margin:6px 0">播单为空。在左侧 PVW 预监打点（I / O 或一键 -5s/-10s/-15s）后点击「+ 入播单」或「⚡ 热插下一条」。</p>'
        return
      }

      list.innerHTML = playlist.items.map((it, idx) => {
        const locked = it.status === 'ON_AIR_LOCKED'
        const badgeCls = locked ? 'onair' : it.status === 'QUEUED' ? 'queued' : 'played'
        const badgeTxt = locked ? '🔴 ON AIR · LOCKED' : it.status === 'QUEUED' ? '⏳ QUEUED' : '✓ PLAYED'
        const lockAttr = locked ? 'disabled title="正在播出中（ON_AIR_LOCKED），禁止修改或删除"' : ''
        const who = it.addedBy === 'operator-a' ? 'A' : it.addedBy === 'operator-b' ? 'B' : it.addedBy
        return `<div class="rp-pl-item${locked ? ' locked' : ''}${it.status === 'PLAYED' ? ' played' : ''}" data-item-id="${escHtml(it.id)}">
          <div class="rp-pl-row-top">
            <span class="rp-pl-title">#${idx + 1} ${escHtml(it.title)}</span>
            <span class="rp-pl-badge ${badgeCls}">${badgeTxt}</span>
          </div>
          <div class="rp-pl-meta">
            <span>📷 ${escHtml(it.angleLabel)}</span>
            <span>⏱ ${it.durationSec.toFixed(1)}s</span>
            <span>⚡ ${it.speed.toFixed(2)}×</span>
            <span>🎞 ${it.transition.toUpperCase()}</span>
            <span>👤 ${escHtml(who)}</span>
            ${it.tag ? `<span>🏷 ${escHtml(it.tag)}</span>` : ''}
          </div>
          <div class="rp-pl-actions">
            <button class="rp-mini-btn" type="button" data-pl-play="${escHtml(it.id)}" title="立即播出此条">▶ 播</button>
            <select class="rp-mini-sel" data-pl-speed="${escHtml(it.id)}" ${lockAttr} aria-label="倍速">
              ${[0.25, 0.5, 0.75, 1, 1.5, 2].map((s) => `<option value="${s}"${Math.abs(it.speed - s) < 0.01 ? ' selected' : ''}>${s}×</option>`).join('')}
            </select>
            <button class="rp-mini-btn" type="button" data-pl-trans="${escHtml(it.id)}" ${lockAttr} title="切换 CUT / DISSOLVE 转场">${it.transition === 'dissolve' ? '🌊 叠化' : '⚡ 硬切'}</button>
            <button class="rp-mini-btn" type="button" data-pl-dur="${escHtml(it.id)}" data-delta="-1" ${lockAttr}>-1s</button>
            <button class="rp-mini-btn" type="button" data-pl-dur="${escHtml(it.id)}" data-delta="1" ${lockAttr}>+1s</button>
            <button class="rp-mini-btn" type="button" data-pl-move="${escHtml(it.id)}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button class="rp-mini-btn" type="button" data-pl-move="${escHtml(it.id)}" data-dir="1" ${idx === playlist.items.length - 1 ? 'disabled' : ''}>↓</button>
            <button class="rp-mini-btn" type="button" data-pl-del="${escHtml(it.id)}" style="color:var(--xm-danger)" ${lockAttr}>✕</button>
          </div>
        </div>`
      }).join('')
    }

    const applyPlaylistState = (next: ReplayPlaylistState): void => {
      playlist = next
      renderPlaylist()
      renderCamMatrix()

      const curActive = activePgmSlot()
      if (playlist.playing && playlist.activeItemId) {
        const active = playlist.items.find((i) => i.id === playlist.activeItemId)
        if (active && active.id !== curActive.loadedItemId) {
          void presentPgmItem(active)
        } else if (active && pgmDissolveCleanupTimer === null) {
          // Operator B may have hot-inserted or reordered the next item: refresh standby pre-roll.
          prerollNextPgmItem()
        }
      } else if (!playlist.playing && (curActive.loadedItemId !== null || pgmSlots[standbyPgmIdx()].loadedItemId !== null)) {
        teardownAllPgm()
        $id('rp-pgm-title').textContent = '待机中'
        $id('rp-pgm-status').textContent = 'IDLE'
        $id('rp-pgm-tc').textContent = '00:00:00.00'
        $id('rp-pgm-speed-chip').textContent = 'ON AIR —'
      }
    }

    const buildCurrentClipPayload = (transition: ReplayTransition, insertAfterActive = false): Record<string, unknown> | null => {
      const angle = getPvwAngle()
      if (!angle) {
        notifyToast('请先在多机位矩阵中选择一路通道')
        return null
      }
      const curMs = currentPvwPosMs()
      const lo = markInMs !== null ? markInMs : Math.max(0, curMs - 4000)
      const hi = markOutMs !== null ? markOutMs : (lo + 6000)
      const startMs = Math.min(lo, hi)
      const durationSec = Math.max(1, Math.round((Math.abs(hi - lo) / 1000) * 10) / 10)
      let startIso: string | undefined
      let url: string | undefined
      if (angle.entries.length > 0) {
        const loc = chainLocate(angle.entries, startMs)
        const entry = angle.entries[loc.index]
        if (entry?.url) url = entry.url
        const epochMs = chainPosToEpochMs(angle.entries, startMs)
        if (epochMs !== null) startIso = new Date(epochMs).toISOString()
      }
      const tag = $id<HTMLInputElement>('rp-clip-tag').value.trim()
      const speed = tbarSpeed > 0 ? tbarSpeed : 0.5
      return {
        title: tag ? `${angle.label} · ${tag}` : `${angle.label} · ${fmtDur(startMs / 1000)}`,
        path: angle.path,
        angleLabel: angle.label,
        ...(startIso ? { startIso } : {}),
        startMs,
        durationSec,
        speed,
        transition,
        transitionMs: transition === 'dissolve' ? 500 : 0,
        tag,
        ...(url ? { url } : {}),
        addedBy: role,
        insertAfterActive,
      }
    }

    const refreshSources = async (): Promise<void> => {
      const [epRes, pathsRes, recRes, plRes, poRes] = await Promise.all([
        ctx.call<{ endpoints?: EndpointsWire }>('mediamtx.endpoints'),
        ctx.call<{ paths?: Array<{ name: string; ready: boolean; record: boolean }> }>('mediamtx.paths.list'),
        ctx.call<{ recordings?: Array<{ name: string }> }>('mediamtx.recordings.list'),
        ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.get'),
        ctx.call<{ playout?: ReplayPlayoutStatus }>('mediamtx.replay.playlist.pushStatus'),
      ])

      if (epRes && 'endpoints' in epRes && epRes.endpoints) endpoints = epRes.endpoints
      if (poRes && 'playout' in poRes && poRes.playout) {
        playoutStatus = poRes.playout
        renderPlayoutBar()
      }
      if (plRes && 'playlist' in plRes && plRes.playlist) applyPlaylistState(plRes.playlist)

      const pathMap = new Map<string, CameraAngle>()
      const rawPaths = Array.isArray(pathsRes?.paths) ? pathsRes.paths : []
      rawPaths.forEach((p, i) => {
        if (p.name === 'pgm-replay') return
        pathMap.set(p.name, {
          path: p.name,
          label: `CAM ${i + 1}`,
          ready: Boolean(p.ready),
          record: Boolean(p.record),
          hasRecordings: false,
          entries: [],
        })
      })
      const rawRecs = Array.isArray(recRes?.recordings) ? recRes.recordings : []
      for (const r of rawRecs) {
        if (!r?.name || r.name === 'pgm-replay') continue
        const existing = pathMap.get(r.name)
        if (existing) {
          existing.hasRecordings = true
        } else {
          pathMap.set(r.name, {
            path: r.name,
            label: `CAM ${pathMap.size + 1}`,
            ready: false,
            record: true,
            hasRecordings: true,
            entries: [],
          })
        }
      }

      const list = Array.from(pathMap.values()).slice(0, 8)
      await Promise.all(list.map(async (cam) => {
        if (!cam.hasRecordings && !cam.record) return
        const pb = await ctx.call<{ entries?: PlaybackEntry[] }>('mediamtx.playback.list', { name: cam.path })
        if (Array.isArray(pb?.entries)) {
          cam.entries = pb.entries.filter((e) => e.url !== '')
          if (cam.entries.length > 0) cam.hasRecordings = true
        }
      }))

      angles = list
      if (!pvwAnglePath || !angles.some((a) => a.path === pvwAnglePath)) {
        pvwAnglePath = angles.find((a) => a.entries.length > 0)?.path ?? angles[0]?.path ?? null
        if (pvwAnglePath) startPvwPlayer()
      }
      renderCamMatrix()
    }

    // ---- Feature #4: Absolute-Timestamp (startIso) Multi-Angle Sync -----------
    const selectAngle = (path: string): void => {
      if (pvwAnglePath === path) return
      const prevAngle = getPvwAngle()
      const nextAngle = angles.find((a) => a.path === path) ?? null
      const prevRelPos = currentPvwPosMs()
      const prevEpochMs = prevAngle && !pvwSlot.isLive && prevAngle.entries.length > 0
        ? chainPosToEpochMs(prevAngle.entries, prevRelPos)
        : null

      pvwAnglePath = path
      markInMs = null
      markOutMs = null
      paintMarkInfo()
      renderCamMatrix()

      if (prevEpochMs !== null && nextAngle && nextAngle.entries.length > 0) {
        const syncedPos = epochMsToChainPos(nextAngle.entries, prevEpochMs)
        if (syncedPos !== null) {
          startPvwPlayer(syncedPos)
          notifyToast(`⏱ 已按绝对时间码同步切至 ${nextAngle.label}`, true)
          return
        }
      }
      startPvwPlayer(prevRelPos)
    }

    const stepPvwFrame = (deltaSec: number): void => {
      if (!pvwSlot.video || pvwSlot.isLive) return
      if (!pvwSlot.video.paused) pvwSlot.video.pause()
      const next = Math.max(0, (Number.isFinite(pvwSlot.video.currentTime) ? pvwSlot.video.currentTime : 0) + deltaSec)
      pvwSlot.video.currentTime = Number.isFinite(pvwSlot.video.duration) ? Math.min(pvwSlot.video.duration, next) : next
      paintPvwHud()
    }

    const addClipToPlaylist = async (transition: ReplayTransition, insertAfterActive: boolean, autoPlay = false): Promise<void> => {
      const payload = buildCurrentClipPayload(transition, insertAfterActive)
      if (!payload) return
      const res = await ctx.call<{ playlist?: ReplayPlaylistState; item?: ReplayPlaylistItem }>('mediamtx.replay.playlist.add', payload)
      if (res.error) { notifyToast(res.error.message ?? '入播单失败'); return }
      if (res.playlist) applyPlaylistState(res.playlist)
      $id<HTMLInputElement>('rp-clip-tag').value = ''
      markInMs = null
      markOutMs = null
      paintMarkInfo()

      if (autoPlay && res.item) {
        const playRes = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.play', {
          itemId: res.item.id,
          loopPlaylist: $id<HTMLInputElement>('rp-pl-loop').checked,
        })
        if (playRes.error) { notifyToast(playRes.error.message ?? '送播失败'); return }
        if (playRes.playlist) applyPlaylistState(playRes.playlist)
        notifyToast(`已通过 ${transition.toUpperCase()} 送播「${res.item.title}」`, true)
      } else {
        notifyToast(insertAfterActive ? '已热插队到当前播出条目之后' : '已追加到协同播单', true)
      }
    }

    // ---- Event bindings --------------------------------------------------------

    $id('rp-role-a').addEventListener('click', () => { role = 'operator-a'; applyRoleUi() })
    $id('rp-role-b').addEventListener('click', () => { role = 'operator-b'; applyRoleUi() })
    $id('rp-refresh').addEventListener('click', () => { void refreshSources() })

    $id('rp-pvw-mode').addEventListener('click', () => {
      pvwMode = pvwMode === 'recording' ? 'live' : 'recording'
      startPvwPlayer()
    })
    $id('rp-pvw-resync').addEventListener('click', () => {
      startPvwPlayer()
      notifyToast('已重新对齐实时低延迟边缘', true)
    })
    $id('rp-pvw-zoom').addEventListener('click', () => pvwSlot.resetZoom())
    $id<HTMLInputElement>('rp-pvw-scrub').addEventListener('input', (e) => {
      const v = Number((e.target as HTMLInputElement).value)
      if (Number.isFinite(v)) seekPvwMs(v)
    })

    el.querySelectorAll<HTMLButtonElement>('button[data-instant]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sec = Number(btn.dataset.instant ?? 10)
        if (Number.isFinite(sec) && sec > 0) void triggerInstantReplay(sec)
      })
    })

    $id('rp-mark-in').addEventListener('click', () => { markInMs = currentPvwPosMs(); paintMarkInfo() })
    $id('rp-mark-out').addEventListener('click', () => { markOutMs = currentPvwPosMs(); paintMarkInfo() })
    $id('rp-add-queue').addEventListener('click', () => { void addClipToPlaylist('dissolve', false, false) })
    $id('rp-hot-insert').addEventListener('click', () => { void addClipToPlaylist('dissolve', true, false) })

    $id('rp-take-cut').addEventListener('click', () => { void addClipToPlaylist('cut', true, true) })
    $id('rp-take-dissolve').addEventListener('click', () => { void addClipToPlaylist('dissolve', true, true) })

    $id<HTMLInputElement>('rp-tbar').addEventListener('input', (e) => {
      applyTbarSpeed(Number((e.target as HTMLInputElement).value))
    })
    $id('rp-speed-presets').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-spd]')
      if (btn?.dataset.spd !== undefined) applyTbarSpeed(Number(btn.dataset.spd))
    })

    $id('rp-jog-m5').addEventListener('click', () => stepPvwFrame(-0.2))
    $id('rp-jog-m1').addEventListener('click', () => stepPvwFrame(-0.04))
    $id('rp-jog-p1').addEventListener('click', () => stepPvwFrame(0.04))
    $id('rp-jog-p5').addEventListener('click', () => stepPvwFrame(0.2))
    $id('rp-jog-play').addEventListener('click', () => {
      if (!pvwSlot.video || pvwSlot.isLive) return
      if (pvwSlot.video.paused) {
        if (tbarSpeed === 0) applyTbarSpeed(100)
        else pvwSlot.video.play().catch(() => {})
      } else {
        pvwSlot.video.pause()
      }
    })

    $id('rp-mv-toggle').addEventListener('click', () => {
      multiviewEnabled = !multiviewEnabled
      sessionStorage.setItem(MULTIVIEW_STORAGE_KEY, multiviewEnabled ? '1' : '0')
      syncMultiviewWall()
    })

    $id('rp-cam-grid').addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-cam]')
      if (card?.dataset.cam) selectAngle(card.dataset.cam)
    })

    $id('rp-pl-play').addEventListener('click', async () => {
      const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.play', {
        loopPlaylist: $id<HTMLInputElement>('rp-pl-loop').checked,
      })
      if (res.error) { notifyToast(res.error.message ?? '启动播单失败'); return }
      if (res.playlist) applyPlaylistState(res.playlist)
    })

    $id('rp-pl-next').addEventListener('click', async () => {
      const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.next')
      if (res.error) { notifyToast(res.error.message ?? '切换下一条失败'); return }
      if (res.playlist) applyPlaylistState(res.playlist)
    })

    $id('rp-pl-stop').addEventListener('click', async () => {
      const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.stop')
      if (res.error) { notifyToast(res.error.message ?? '停播失败'); return }
      if (res.playlist) applyPlaylistState(res.playlist)
    })

    $id('rp-pl-clear-played').addEventListener('click', async () => {
      const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.clear', { mode: 'played' })
      if (res.error) { notifyToast(res.error.message ?? '清理失败'); return }
      if (res.playlist) applyPlaylistState(res.playlist)
    })

    // ---- Feature #5: Server-side Playlist Continuous Playout (setpts + xfade) -
    $id('rp-push-pgm').addEventListener('click', async () => {
      if (playlist.items.length === 0) {
        notifyToast('播单为空，请先入播单再推入 pgm-replay')
        return
      }
      const res = await ctx.call<{ playout?: ReplayPlayoutStatus }>('mediamtx.replay.playlist.push', {
        targetPath: 'pgm-replay',
        mode: 'queued',
      })
      if (res.error) {
        notifyToast(res.error.message ?? '播单推播启动失败')
        return
      }
      if (res.playout) {
        playoutStatus = res.playout
        renderPlayoutBar()
        notifyToast(`已启动服务端播单推播 → ${res.playout.targetPath}（${res.playout.itemCount} 段）`, true)
      }
    })

    $id('rp-push-stop').addEventListener('click', async () => {
      const res = await ctx.call<{ playout?: ReplayPlayoutStatus }>('mediamtx.replay.playlist.pushStop')
      if (res.error) { notifyToast(res.error.message ?? '停止推播失败'); return }
      if (res.playout) {
        playoutStatus = res.playout
        renderPlayoutBar()
        notifyToast('已停止服务端播单推播', true)
      }
    })

    $id('rp-export-pl').addEventListener('click', () => {
      if (playlist.items.length === 0) { notifyToast('播单为空，无可导出片段'); return }
      const markers: ClipMarker[] = playlist.items.map((it) => ({
        id: it.id,
        path: it.path,
        startMs: it.startMs,
        endMs: it.startMs + Math.round(it.durationSec * 1000),
        ...(it.startIso ? { startIso: it.startIso } : {}),
        durationSec: it.durationSec,
        tag: it.tag || it.title,
        note: '',
        createdAt: it.updatedAt,
      }))
      const v = $id<HTMLSelectElement>('rp-export-preset').value
      const preset: ClipExportPreset = v === 'archive_1080p' || v === 'social_9x16' ? v : 'lossless'
      void runClipExportFlow({
        call: ctx.call,
        markers,
        preset,
        statusEl: $id('rp-export-status'),
        activate: ctx.activate,
      })
    })

    $id('rp-pl-list').addEventListener('click', async (e) => {
      const target = e.target as HTMLElement | null
      const playBtn = target?.closest<HTMLButtonElement>('button[data-pl-play]')
      if (playBtn?.dataset.plPlay) {
        const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.play', {
          itemId: playBtn.dataset.plPlay,
          loopPlaylist: $id<HTMLInputElement>('rp-pl-loop').checked,
        })
        if (res.error) notifyToast(res.error.message ?? '播出失败')
        else if (res.playlist) applyPlaylistState(res.playlist)
        return
      }
      const transBtn = target?.closest<HTMLButtonElement>('button[data-pl-trans]')
      if (transBtn?.dataset.plTrans) {
        const cur = playlist.items.find((i) => i.id === transBtn.dataset.plTrans)
        if (!cur) return
        const nextTrans: ReplayTransition = cur.transition === 'dissolve' ? 'cut' : 'dissolve'
        const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.update', {
          id: cur.id,
          transition: nextTrans,
          transitionMs: nextTrans === 'dissolve' ? 500 : 0,
        })
        if (res.error) notifyToast(res.error.message ?? '修改转场失败')
        else if (res.playlist) applyPlaylistState(res.playlist)
        return
      }
      const durBtn = target?.closest<HTMLButtonElement>('button[data-pl-dur]')
      if (durBtn?.dataset.plDur) {
        const cur = playlist.items.find((i) => i.id === durBtn.dataset.plDur)
        if (!cur) return
        const delta = Number(durBtn.dataset.delta ?? 0)
        const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.update', {
          id: cur.id,
          durationSec: Math.max(1, Math.round((cur.durationSec + delta) * 10) / 10),
        })
        if (res.error) notifyToast(res.error.message ?? '裁剪时长失败')
        else if (res.playlist) applyPlaylistState(res.playlist)
        return
      }
      const moveBtn = target?.closest<HTMLButtonElement>('button[data-pl-move]')
      if (moveBtn?.dataset.plMove) {
        const ids = playlist.items.map((i) => i.id)
        const idx = ids.indexOf(moveBtn.dataset.plMove)
        const dir = Number(moveBtn.dataset.dir ?? 0)
        const swap = idx + dir
        if (idx < 0 || swap < 0 || swap >= ids.length) return
        ;[ids[idx], ids[swap]] = [ids[swap]!, ids[idx]!]
        const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.reorder', { orderedIds: ids })
        if (res.error) notifyToast(res.error.message ?? '排序失败')
        else if (res.playlist) applyPlaylistState(res.playlist)
        return
      }
      const delBtn = target?.closest<HTMLButtonElement>('button[data-pl-del]')
      if (delBtn?.dataset.plDel) {
        const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.remove', { id: delBtn.dataset.plDel })
        if (res.error) notifyToast(res.error.message ?? '删除失败')
        else if (res.playlist) applyPlaylistState(res.playlist)
      }
    })

    $id('rp-pl-list').addEventListener('change', async (e) => {
      const sel = (e.target as HTMLElement | null)?.closest<HTMLSelectElement>('select[data-pl-speed]')
      if (!sel?.dataset.plSpeed) return
      const spd = Number(sel.value)
      if (!Number.isFinite(spd) || spd <= 0) return
      const res = await ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.update', {
        id: sel.dataset.plSpeed,
        speed: spd,
      })
      if (res.error) {
        notifyToast(res.error.message ?? '修改倍速失败')
        renderPlaylist()
      } else if (res.playlist) {
        applyPlaylistState(res.playlist)
      }
    })

    // Broadcast keyboard shortcuts (active only when Replay view is focused)
    document.addEventListener('keydown', (e) => {
      if (ctx.activeView?.() !== 'replay' || isTypingTarget(e.target)) return
      if (e.key === 'i' || e.key === 'I') { markInMs = currentPvwPosMs(); paintMarkInfo(); e.preventDefault() }
      else if (e.key === 'o' || e.key === 'O') { markOutMs = currentPvwPosMs(); paintMarkInfo(); e.preventDefault() }
      else if (e.key === 'r' || e.key === 'R') { void triggerInstantReplay(10); e.preventDefault() }
      else if (e.key === ',') { stepPvwFrame(-0.04); e.preventDefault() }
      else if (e.key === '.') { stepPvwFrame(0.04); e.preventDefault() }
      else if (e.key === ' ') { $id('rp-jog-play').click(); e.preventDefault() }
      else if (e.key === 'Enter') { void addClipToPlaylist('dissolve', true, true); e.preventDefault() }
      else if (e.key >= '1' && e.key <= '4') {
        const cam = angles[Number(e.key) - 1]
        if (cam) { selectAngle(cam.path); e.preventDefault() }
      }
    })

    // Real-time multi-operator sync via host WebSocket broadcast + lightweight poll fallback
    ctx.on<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist', (payload) => {
      if (payload?.playlist && payload.playlist.revision >= playlist.revision) {
        applyPlaylistState(payload.playlist)
      }
    })

    ctx.on<{ playout?: ReplayPlayoutStatus }>('mediamtx.replay.playout', (payload) => {
      if (payload?.playout) {
        playoutStatus = payload.playout
        renderPlayoutBar()
      }
    })

    setInterval(() => {
      if (document.visibilityState !== 'visible' || ctx.activeView?.() !== 'replay') return
      void ctx.call<{ playlist?: ReplayPlaylistState }>('mediamtx.replay.playlist.get').then((res) => {
        if (res && 'playlist' in res && res.playlist && res.playlist.revision !== playlist.revision) {
          applyPlaylistState(res.playlist)
        }
      })
    }, 2000)

    document.addEventListener('visibilitychange', () => {
      syncMultiviewWall()
    })

    ctx.on<{ id?: string }>('xmedia:view-activated', (p) => {
      if (p?.id === 'replay') {
        void refreshSources()
      } else {
        // Release Multiviewer WHEP connections immediately when leaving Replay view.
        syncMultiviewWall()
      }
    })

    applyRoleUi()
    applyTbarSpeed(100)
    renderPlayoutBar()
    void refreshSources()
  },
}

export default plugin
