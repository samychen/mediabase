import { startWhep, nativeHlsSupported } from '../whep.js'
import { isHlsSupported, startHls, type HlsHandle } from './lib/hls.js'
import { diagnoseLiveError } from './lib/live-diagnose.js'
import { RESTREAM_PLATFORMS, buildRestreamOutputUrl, ensureLiveStudioStyles, fmtClock, loadRestreamChannels, maskStreamKey, saveRestreamChannels, type RestreamChannel, type RestreamPlatformId, type StudioEvent, type StudioEventKind } from './lib/live-studio.js'
import { MiniChart } from './lib/mini-chart.js'
import {
  DEFAULT_OVERLAY_CONFIG,
  adjustOverlayScore,
  buildOverlayDataPayload,
  normalizeOverlayConfig,
  resetOverlayScores,
  resolveOverlayUrl,
  swapOverlaySides,
  type OverlayConfig,
} from './lib/overlay-state.js'
import type { UiPanelDef } from '../types.ts'

interface TranscodePreset {
  id: string
  name: string
  videoCodec: string
  audioCodec: string
  videoBitrate: number
  audioBitrate: number
  width: number
  height: number
  fps: number
  gop: number
  profile: string
  desc: string
}

interface LiveConfig {
  input: string
  path: string
  loop: boolean
  transcodeMode: 'preset' | 'abr' | 'custom'
  selectedPreset: string
  abrLadder: string
  customPresets: string[]
  custom: {
    videoCodec: string
    audioCodec: string
    videoBitrate: number
    audioBitrate: number
    width: number
    height: number
    fps: number
    gop: number
    profile: string
    preset: string
    tune: string
  }
  watermark: {
    enabled: boolean
    type: 'image' | 'text'
    imageUrl: string
    text: string
    fontSize: number
    fontColor: string
    opacity: number
    position: string
    margin: number
  }
  auth: {
    enabled: boolean
    token: string
    tokenExpire: number
    refererWhitelist: string
    ipWhitelist: string
    ipBlacklist: string
  }
  record: {
    enabled: boolean
    format: string
    segmentDuration: number
    maxDuration: number
    backupEnabled?: boolean
    backupOut?: string
  }
  retry: {
    enabled: boolean
    maxRetries: number
    retryInterval: number
    alertWebhook: string
  }
  monitor: {
    enabled: boolean
    interval: number
    showCharts: boolean
  }
  overlay: OverlayConfig
}

interface ViewersInfo {
  path?: string
  publish?: string
  whep?: string
  hls?: string
  srtPublish?: string
  srtRead?: string
}

interface PublishStatus {
  kind?: 'publish' | 'compose' | 'external'
  jobId?: string
  input?: string
  output?: string
  running?: boolean
  paused?: boolean
  done?: boolean
  ok?: boolean
  error?: string
  progress?: number
  elapsedMs?: number
  framesEncoded?: number
  overlayVisible?: boolean
  overlayUrl?: string
  videoCodec?: string
  videoBitrate?: number
  width?: number
  height?: number
  fps?: number
  viewers?: ViewersInfo
  _abrIndex?: number
  _isAbrChild?: boolean
  _mtxReaders?: number
  _mtxRecord?: boolean
}

interface MtxStatus {
  online?: boolean
  managed?: boolean
  api?: string
  pid?: number
  error?: string
}

const BUILTIN_PRESETS: TranscodePreset[] = [
  { id: 'passthrough', name: '直通 (无转码)', videoCodec: 'copy', audioCodec: 'copy', videoBitrate: 0, audioBitrate: 0, width: 0, height: 0, fps: 0, gop: 0, profile: '', desc: '原封不动转发，适合已是标准编码的源' },
  { id: '1080p', name: '1080p 高清', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 5000, audioBitrate: 128, width: 1920, height: 1080, fps: 30, gop: 60, profile: 'high', desc: '主流高清，5 Mbps，适合 PC/TV' },
  { id: '720p', name: '720p 标清', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 2500, audioBitrate: 128, width: 1280, height: 720, fps: 30, gop: 60, profile: 'high', desc: '移动端首选，2.5 Mbps' },
  { id: '480p', name: '480p 流畅', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 1000, audioBitrate: 96, width: 896, height: 480, fps: 30, gop: 60, profile: 'main', desc: '弱网兜底，1 Mbps（128 字节对齐）' },
  { id: '360p', name: '360p 极速', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 500, audioBitrate: 64, width: 640, height: 360, fps: 25, gop: 50, profile: 'baseline', desc: '最低带宽，500 Kbps' },
  { id: 'audio-only', name: '纯音频', videoCodec: 'none', audioCodec: 'aac', videoBitrate: 0, audioBitrate: 128, width: 0, height: 0, fps: 0, gop: 0, profile: '', desc: '仅转码音频，适合电台/播客' },
]

const ABR_LADDERS: Record<string, { name: string; presets: string[]; desc: string }> = {
  'live-standard': { name: '标准直播阶梯 (3档)', presets: ['1080p', '720p', '480p'], desc: '覆盖 PC/移动/弱网，最常用配置' },
  'live-full': { name: '全阶梯 (5档)', presets: ['1080p', '720p', '480p', '360p', 'audio-only'], desc: '最大兼容性，含纯音频兜底' },
  'mobile-first': { name: '移动优先 (3档)', presets: ['720p', '480p', '360p'], desc: '移动端为主，省带宽' },
  'custom': { name: '自定义阶梯', presets: [], desc: '手动勾选预设组合' },
}

const WATERMARK_POSITIONS = [
  { value: 'top-left', label: '左上', x: '10', y: '10' },
  { value: 'top-center', label: '顶中', x: '(main_w-overlay_w)/2', y: '10' },
  { value: 'top-right', label: '右上', x: 'main_w-overlay_w-10', y: '10' },
  { value: 'middle-left', label: '左中', x: '10', y: '(main_h-overlay_h)/2' },
  { value: 'center', label: '正中', x: '(main_w-overlay_w)/2', y: '(main_h-overlay_h)/2' },
  { value: 'middle-right', label: '右中', x: 'main_w-overlay_w-10', y: '(main_h-overlay_h)/2' },
  { value: 'bottom-left', label: '左下', x: '10', y: 'main_h-overlay_h-10' },
  { value: 'bottom-center', label: '底中', x: '(main_w-overlay_w)/2', y: 'main_h-overlay_h-10' },
  { value: 'bottom-right', label: '右下', x: 'main_w-overlay_w-10', y: 'main_h-overlay_h-10' },
]

const DEFAULT_CONFIG: LiveConfig = {
  input: '',
  path: '',
  loop: false,
  transcodeMode: 'preset',
  selectedPreset: '720p',
  abrLadder: 'live-standard',
  customPresets: ['720p', '480p'],
  custom: {
    videoCodec: 'libx264',
    audioCodec: 'aac',
    videoBitrate: 2500,
    audioBitrate: 128,
    width: 1280,
    height: 720,
    fps: 30,
    gop: 60,
    profile: 'high',
    preset: 'veryfast',
    tune: 'zerolatency',
  },
  watermark: {
    enabled: false,
    type: 'image',
    imageUrl: '',
    text: 'xmedia',
    fontSize: 24,
    fontColor: '#FFFFFF',
    opacity: 0.8,
    position: 'top-right',
    margin: 10,
  },
  auth: {
    enabled: false,
    token: '',
    tokenExpire: 3600,
    refererWhitelist: '',
    ipWhitelist: '',
    ipBlacklist: '',
  },
  record: {
    enabled: false,
    format: 'fmp4',
    segmentDuration: 10,
    maxDuration: 0,
    backupEnabled: false,
    backupOut: '',
  },
  retry: {
    enabled: true,
    maxRetries: 3,
    retryInterval: 5,
    alertWebhook: '',
  },
  monitor: {
    enabled: true,
    interval: 2000,
    showCharts: true,
  },
  overlay: { ...DEFAULT_OVERLAY_CONFIG },
}

const fmtBitrate = (kbps: number): string => (kbps >= 1000 ? (kbps / 1000).toFixed(1) + ' Mbps' : kbps + ' Kbps')
const fmtResolution = (w: number, h: number): string => (w && h ? `${w}×${h}` : '—')
const genJobId = (): string => globalThis.crypto?.randomUUID?.() ?? `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const genPath = (): string => `live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
const isLiveOutput = (output?: string): boolean => typeof output === 'string' && /^[a-z][a-z0-9+.-]*:\/\//i.test(output)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v))

const STORAGE_KEY = 'xmedia:live:config'

function loadConfig(): LiveConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LiveConfig>
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        overlay: normalizeOverlayConfig(parsed.overlay),
      }
    }
  } catch { /* ignore */ }
  return structuredClone(DEFAULT_CONFIG)
}

function saveConfig(cfg: LiveConfig): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)) } catch { /* ignore */ }
}

function applyPreset(cfg: LiveConfig, presetId: string): LiveConfig {
  const preset = BUILTIN_PRESETS.find((p) => p.id === presetId)
  if (!preset) return cfg
  if (preset.id === 'passthrough') {
    return { ...cfg, custom: { ...cfg.custom, videoCodec: 'copy', audioCodec: 'copy' } }
  }
  if (preset.id === 'audio-only') {
    return { ...cfg, custom: { ...cfg.custom, videoCodec: 'none', audioCodec: preset.audioCodec, videoBitrate: 0, width: 0, height: 0, fps: 0, gop: 0 } }
  }
  return { ...cfg, custom: { ...cfg.custom, ...preset } }
}

/** Align width to 128 so BOTH luma (w) and YUV420p chroma (w/2) are 64-byte aligned (zero stride padding/color banding). */
function alignWidth(w: number): number {
  return w > 0 ? Math.max(128, Math.round(w / 128) * 128) : 0
}
function alignHeight(h: number): number {
  return h > 0 ? Math.max(8, Math.round(h / 8) * 8) : 0
}

function buildScaleFilter(outputWidth: number, outputHeight: number): string {
  const w = alignWidth(outputWidth)
  const h = alignHeight(outputHeight)
  if (w > 0 && h > 0) {
    return `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`
  }
  if (w > 0) return `scale=${w}:-2`
  if (h > 0) return `scale=-2:${h}`
  return ''
}

function hasActiveWatermark(wm: LiveConfig['watermark']): boolean {
  if (!wm.enabled) return false
  if (wm.type === 'image') return wm.imageUrl.trim() !== ''
  if (wm.type === 'text') return wm.text.trim() !== ''
  return false
}

function renderTextWatermarkDataUrl(wm: LiveConfig['watermark']): string {
  const text = wm.text.trim()
  if (!text) return ''
  const fontSize = Math.max(12, Math.min(200, Number(wm.fontSize) || 24))
  const padX = Math.ceil(fontSize * 0.45)
  const padY = Math.ceil(fontSize * 0.35)
  const font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`
  const canvas = document.createElement('canvas')
  const ctx2d = canvas.getContext('2d')
  if (!ctx2d) return ''
  ctx2d.font = font
  const metrics = ctx2d.measureText(text)
  const textW = Math.ceil(metrics.width)
  const textH = Math.ceil(fontSize * 1.25)
  canvas.width = Math.max(2, (textW + padX * 2 + 1) & ~1)
  canvas.height = Math.max(2, (textH + padY * 2 + 1) & ~1)
  ctx2d.font = font
  ctx2d.textBaseline = 'middle'
  ctx2d.fillStyle = wm.fontColor || '#FFFFFF'
  ctx2d.shadowColor = 'rgba(0, 0, 0, 0.65)'
  ctx2d.shadowBlur = Math.max(3, Math.round(fontSize * 0.16))
  ctx2d.shadowOffsetX = 1
  ctx2d.shadowOffsetY = 1
  ctx2d.fillText(text, padX, canvas.height / 2)
  return canvas.toDataURL('image/png')
}

function resolveWatermarkImage(wm: LiveConfig['watermark']): string {
  if (!hasActiveWatermark(wm)) return ''
  if (wm.type === 'image') return wm.imageUrl.trim()
  return renderTextWatermarkDataUrl(wm)
}

function buildFilterComplex(cfg: LiveConfig, outputWidth: number, outputHeight: number, outputFps = 0): string {
  const scaleExpr = buildScaleFilter(outputWidth, outputHeight)
  const fpsExpr = outputFps > 0 ? `fps=${Math.round(outputFps)}` : ''
  const preChain = [scaleExpr, fpsExpr].filter(Boolean).join(',')
  const wm = cfg.watermark
  if (hasActiveWatermark(wm)) {
    const pos = WATERMARK_POSITIONS.find((p) => p.value === wm.position) ?? WATERMARK_POSITIONS[2]!
    const m = String(Math.max(0, Number(wm.margin ?? 10) || 0))
    const x = pos.x.replaceAll('10', m)
    const y = pos.y.replaceAll('10', m)
    const head = `[1:v]format=rgba,colorchannelmixer=aa=${wm.opacity}[wm]`
    if (preChain) {
      return `${head};[0:v]${preChain}[base];[base][wm]overlay=${x}:${y},format=yuv420p`
    }
    return `${head};[0:v][wm]overlay=${x}:${y},format=yuv420p`
  }
  return preChain ? `[0:v]${preChain},format=yuv420p` : ''
}



const plugin: UiPanelDef = {
  id: 'live',
  title: '实时转码推流',
  area: 'sidebar',
  group: '媒体面',
  order: 10,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8M12 18v3"/></svg>',

  mount(el, ctx) {
    ensureLiveStudioStyles()
    const { call, show } = ctx
    let cfg = loadConfig()

    let viewers: ViewersInfo | null = null
    let whep: { pc?: RTCPeerConnection; close: () => Promise<void> | void } | null = null
    let hlsHandle: HlsHandle | null = null
    let statusTimer: ReturnType<typeof setInterval> | null = null
    let playbackError = ''
    let watchSeq = 0
    let currentJobId: string | null = null
    let currentJobKind: 'publish' | 'compose' | 'external' = 'publish'
    let currentMultiJobIds: string[] = []
    let loopIntent = false
    let wantPlaying = false
    let watchingBusy = false
    let autoRepublishBusy = false
    let consecutiveAutoRepublishFailures = 0
    let engineStale = false
    let charts: Record<string, MiniChart> = {}
    let monLast: { in: number; out: number } | null = null
    let monTs = 0
    let monPath = ''
    let monBusy = false
    let fpsFrames = 0
    let lastDropFrames: number | null = null
    let visibleDroppedFrames = 0
    let lastJbDelay = 0
    let lastJbCount = 0

    let studioEvents: StudioEvent[] = []
    let systemEvents: StudioEvent[] = []
    let lastMtxOnline: boolean | null = null
    let rightTab: 'overlay' | 'channels' | 'pool' | 'events' = 'overlay'
    let tlWindowMin: 10 | 30 = 10
    let lastPoolRows: PublishStatus[] = []
    let lastMtxPaths = new Set<string>()
    let restreamChannels: RestreamChannel[] = loadRestreamChannels()
    const restreamJobs = new Map<string, string>()
    const restreamErrors = new Map<string, string>()
    const revealedChannels = new Set<string>()
    let channelsFormPlatform: RestreamPlatformId = 'bilibili'

    const $ = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    const escHtml = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

    const updateRightCount = (): void => {
      const cnt = el.querySelector('#studio-right-count')
      if (!cnt) return
      if (rightTab === 'channels') cnt.textContent = `${restreamJobs.size}/${restreamChannels.length}`
      else if (rightTab === 'pool') cnt.textContent = String(lastPoolRows.length)
      else if (rightTab === 'events') cnt.textContent = String(systemEvents.length)
      else cnt.textContent = cfg.overlay.enabled ? (cfg.overlay.visible ? 'ON' : 'HIDE') : 'OFF'
    }

    const renderTimeline = (): void => {
      const axis = el.querySelector('#studio-tl-axis')
      if (!axis) return
      const cutoff = Date.now() - tlWindowMin * 60_000
      const visible = studioEvents.filter((ev) => ev.ts >= cutoff).slice(0, 30)
      if (visible.length === 0) {
        axis.innerHTML = '<div class="hint" style="font-size:11.5px;padding:6px 4px">暂无时间线事件 —— 开播、加分、热更新或点击下方快捷标签即可打点</div>'
        return
      }
      axis.innerHTML = visible.map((ev) => `
        <div class="xm-tl-node ${ev.kind}" data-tl-id="${ev.id}">
          <div class="xm-tl-node-head">
            <span>${escHtml(ev.title)}</span>
            <span class="xm-tl-node-time">${fmtClock(ev.ts)}</span>
          </div>
          ${ev.detail ? `<div class="xm-tl-node-sub">${escHtml(ev.detail)}</div>` : ''}
        </div>
      `).join('')
    }

    const renderEventsList = (): void => {
      const list = el.querySelector('#studio-events-list')
      if (!list) return
      if (systemEvents.length === 0) {
        list.innerHTML = '<div class="hint" style="padding:12px">暂无系统事件记录</div>'
        return
      }
      list.innerHTML = systemEvents.slice(0, 60).map((ev) => `
        <div class="xm-clip-card">
          <div class="xm-clip-main">
            <div class="xm-clip-badges">
              <span class="xm-clip-tag kind-${ev.kind}">${escHtml(ev.tag)}</span>
              <span class="xm-clip-meta">${fmtClock(ev.ts)}</span>
            </div>
            <div class="xm-clip-title">${escHtml(ev.title)}</div>
            ${ev.detail ? `<div class="xm-clip-meta">${escHtml(ev.detail)}</div>` : ''}
          </div>
        </div>
      `).join('')
    }

    const pushStudioEvent = (kind: StudioEventKind, tag: string, title: string, detail = ''): void => {
      studioEvents.unshift({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
        kind,
        tag,
        title,
        detail,
      })
      if (studioEvents.length > 100) studioEvents = studioEvents.slice(0, 100)
      renderTimeline()
    }

    const pushSystemEvent = (kind: StudioEventKind, tag: string, title: string, detail = ''): void => {
      systemEvents.unshift({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
        kind,
        tag,
        title,
        detail,
      })
      if (systemEvents.length > 100) systemEvents = systemEvents.slice(0, 100)
      renderEventsList()
      updateRightCount()
    }

    const renderStreamPills = (): void => {
      const host = el.querySelector('#studio-stream-pills')
      if (!host) return
      const byPath = new Map<string, { r: PublishStatus; p: string }>()
      for (const r of lastPoolRows) {
        let p = '—'
        try { p = new URL(r.output ?? '').pathname.replace(/^\//, '') || '—' } catch { /* ignore */ }
        if (p === '—' && r.viewers?.path) p = r.viewers.path
        if (p === '—') continue
        // Drop finished/stopped engine jobs whose path no longer exists in MediaMTX.
        if (!r.running && !lastMtxPaths.has(p)) continue
        const existing = byPath.get(p)
        if (!existing || (r.running && !existing.r.running)) {
          byPath.set(p, { r, p })
        }
      }
      const pillRows = Array.from(byPath.values()).sort((a, b) => Number(b.r.running === true) - Number(a.r.running === true))
      if (pillRows.length === 0) {
        host.innerHTML = '<span class="xm-st-src-pill active"><span class="xm-st-dot"></span>主画面（未开播）</span>'
        return
      }
      host.innerHTML = pillRows.map(({ r, p }) => {
        const jid = String(r.jobId ?? '')
        const jobKind = r.kind === 'compose' ? 'compose' : r.kind === 'external' ? 'external' : 'publish'
        const active = (currentJobId ? jid === currentJobId : false) || viewers?.path === p
        const dotCls = r.running ? 'live' : ''
        const title = r.running ? '直播中' : (r.done && !r.ok ? '已失败' : '未就绪')
        return `<button type="button" class="xm-st-src-pill ${active ? 'active' : ''}" data-stream-path="${escHtml(p)}" data-stream-job="${escHtml(jid)}" data-stream-kind="${jobKind}" data-stream-running="${r.running ? '1' : '0'}" title="${title}"><span class="xm-st-dot ${dotCls}"></span>${escHtml(p)}</button>`
      }).join('')
    }

    const renderPresetDetail = (c: LiveConfig): string => {
      const preset = BUILTIN_PRESETS.find((p) => p.id === c.selectedPreset) ?? BUILTIN_PRESETS[2]!
      if (preset.id === 'passthrough') return '<span style="color:var(--xm-accent)">直通模式：不转码，原封不动转发。要求源已为标准编码（H.264 + AAC，关键帧间隔规律）。</span>'
      if (preset.id === 'audio-only') return '<span style="color:var(--xm-accent)">纯音频模式：仅转码音频为 AAC，视频轨丢弃。适合电台/播客直播。</span>'
      return `
        <strong>${preset.name}</strong> · ${preset.desc}
        <br>编码器: <code>${preset.videoCodec}</code> / <code>${preset.audioCodec}</code> · 码率: <code>${fmtBitrate(preset.videoBitrate)}</code> / <code>${fmtBitrate(preset.audioBitrate)}</code>
        <br>分辨率: <code>${fmtResolution(preset.width, preset.height)}</code> · 帧率: <code>${preset.fps}fps</code> · GOP: <code>${preset.gop}</code> · Profile: <code>${preset.profile}</code>
        <br>FFmpeg preset: <code>veryfast</code> · tune: <code>zerolatency</code>
      `
    }

    const renderABRDetail = (c: LiveConfig): string => {
      const ladder = ABR_LADDERS[c.abrLadder] ?? ABR_LADDERS['live-standard']!
      const presets = ladder.presets.length ? ladder.presets : c.customPresets
      if (presets.length === 0) return '<span style="color:var(--xm-danger)">未选择任何预设，请至少勾选一个</span>'
      const rows = presets.map((pid) => {
        const p = BUILTIN_PRESETS.find((x) => x.id === pid)
        return p ? `<tr><td>${p.name}</td><td>${fmtBitrate(p.videoBitrate)}</td><td>${fmtResolution(p.width, p.height)}</td><td>${p.fps}fps</td><td>${p.gop}</td><td>${p.profile}</td></tr>` : ''
      }).join('')
      const totalKbps = presets.reduce((sum, pid) => sum + (BUILTIN_PRESETS.find((p) => p.id === pid)?.videoBitrate ?? 0), 0)
      return `
        <strong>${ladder.name}</strong> · 共 ${presets.length} 档 · ${ladder.desc}
        <table class="jobs" style="margin-top:8px;font-size:11px">
          <thead><tr><th>预设</th><th>视频码率</th><th>分辨率</th><th>帧率</th><th>GOP</th><th>Profile</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        总估算出流带宽: <strong>${fmtBitrate(totalKbps)}</strong> (不含音频/开销)
      `
    }

    const renderPresetMode = (c: LiveConfig): string => `
      <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
        <span class="label">选择预设</span>
        <select id="preset-select" class="btn" style="min-width:200px;padding:6px 12px">
          ${BUILTIN_PRESETS.map((p) => `<option value="${p.id}" ${p.id === c.selectedPreset ? 'selected' : ''}>${p.name} ${p.id !== 'passthrough' && p.id !== 'audio-only' ? `(${fmtBitrate(p.videoBitrate)} / ${fmtResolution(p.width, p.height)} @ ${p.fps}fps)` : ''}</option>`).join('')}
        </select>
      </div>
      <div id="preset-detail" style="margin-top:8px;padding:10px;background:var(--xm-panel-soft);border-radius:8px;font-size:12px;font-family:var(--xm-mono)">
        ${renderPresetDetail(c)}
      </div>
      <p class="hint">「直通」不转码直接转发；「纯音频」仅转码音频轨。其余预设均为重新编码，保证规律关键帧。如需调整参数，请切换到「完全自定义」模式。</p>
    `

    const renderABRMode = (c: LiveConfig): string => {
      const ladder = ABR_LADDERS[c.abrLadder] ?? ABR_LADDERS['live-standard']!
      const presets = ladder.presets.length ? ladder.presets : c.customPresets
      return `
        <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
          <span class="label">阶梯预设</span>
          <select id="abr-ladder" class="btn" style="min-width:200px;padding:6px 12px">
            ${Object.entries(ABR_LADDERS).map(([k, v]) => `<option value="${k}" ${k === c.abrLadder ? 'selected' : ''}>${v.name}</option>`).join('')}
          </select>
        </div>
        <div id="abr-custom-row" style="display:${c.abrLadder === 'custom' ? '' : 'none'};margin-bottom:8px">
          <span class="label">自定义勾选预设：</span>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-left:60px">
            ${BUILTIN_PRESETS.filter((p) => !['passthrough', 'audio-only'].includes(p.id)).map((p) => `
              <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer">
                <input type="checkbox" class="abr-preset-check" data-preset="${p.id}" ${presets.includes(p.id) ? 'checked' : ''}>
                ${p.name} (${fmtBitrate(p.videoBitrate)}/${fmtResolution(p.width, p.height)})
              </label>
            `).join('')}
          </div>
        </div>
        <div id="abr-detail" style="padding:10px;background:var(--xm-panel-soft);border-radius:8px;font-size:12px;font-family:var(--xm-mono)">
          ${renderABRDetail(c)}
        </div>
        <p class="hint">ABR 模式下，「开播」会并发启动 ${presets.length} 个编码任务，分别推向 <code>${c.path || 'live-xxx'}_1080p</code> / <code>_720p</code> 等子路径。播放端通过 hls.js 支持自适应码率切换。</p>
      `
    }

    const renderCustomMode = (c: LiveConfig): string => {
      const cu = c.custom
      return `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-bottom:8px">
          <div><label class="label">视频编码器</label><select id="vcodec" class="btn" style="width:100%"><option value="libx264" ${cu.videoCodec === 'libx264' ? 'selected' : ''}>libx264 (CPU)</option><option value="h264_videotoolbox" ${cu.videoCodec === 'h264_videotoolbox' ? 'selected' : ''}>h264_videotoolbox (macOS 硬编)</option><option value="h264_nvenc" ${cu.videoCodec === 'h264_nvenc' ? 'selected' : ''}>h264_nvenc (NVIDIA)</option><option value="h264_qsv" ${cu.videoCodec === 'h264_qsv' ? 'selected' : ''}>h264_qsv (Intel)</option><option value="h264_amf" ${cu.videoCodec === 'h264_amf' ? 'selected' : ''}>h264_amf (AMD)</option><option value="libx265" ${cu.videoCodec === 'libx265' ? 'selected' : ''}>libx265 (HEVC)</option><option value="copy" ${cu.videoCodec === 'copy' ? 'selected' : ''}>copy (直通)</option></select></div>
          <div><label class="label">音频编码器</label><select id="acodec" class="btn" style="width:100%"><option value="aac" ${cu.audioCodec === 'aac' ? 'selected' : ''}>aac</option><option value="libmp3lame" ${cu.audioCodec === 'libmp3lame' ? 'selected' : ''}>mp3</option><option value="copy" ${cu.audioCodec === 'copy' ? 'selected' : ''}>copy</option><option value="none" ${cu.audioCodec === 'none' ? 'selected' : ''}>无音频</option></select></div>
          <div><label class="label">视频码率</label><input id="vbitrate" type="number" class="grow" min="0" max="50000" step="100" value="${cu.videoBitrate}" placeholder="Kbps, 0=VBR"></div>
          <div><label class="label">音频码率</label><input id="abitrate" type="number" class="grow" min="0" max="512" step="8" value="${cu.audioBitrate}" placeholder="Kbps"></div>
          <div><label class="label">宽度</label><input id="width" type="number" class="grow" min="0" max="7680" step="2" value="${cu.width}"></div>
          <div><label class="label">高度</label><input id="height" type="number" class="grow" min="0" max="4320" step="2" value="${cu.height}"></div>
          <div><label class="label">帧率</label><input id="fps" type="number" class="grow" min="1" max="120" step="1" value="${cu.fps}"></div>
          <div><label class="label">GOP 大小</label><input id="gop" type="number" class="grow" min="0" max="500" step="1" value="${cu.gop}" placeholder="0=自动(2*fps)"></div>
          <div><label class="label">H.264 Profile</label><select id="profile" class="btn" style="width:100%"><option value="baseline" ${cu.profile === 'baseline' ? 'selected' : ''}>baseline（实时推流固定值）</option><option value="main" ${cu.profile === 'main' ? 'selected' : ''}>main（仅离线转码生效）</option><option value="high" ${cu.profile === 'high' ? 'selected' : ''}>high（仅离线转码生效）</option></select></div>
          <div><label class="label">FFmpeg preset</label><select id="ffmpeg-preset" class="btn" style="width:100%"><option value="ultrafast" ${cu.preset === 'ultrafast' ? 'selected' : ''}>ultrafast</option><option value="superfast" ${cu.preset === 'superfast' ? 'selected' : ''}>superfast</option><option value="veryfast" ${cu.preset === 'veryfast' ? 'selected' : ''}>veryfast</option><option value="faster" ${cu.preset === 'faster' ? 'selected' : ''}>faster</option><option value="fast" ${cu.preset === 'fast' ? 'selected' : ''}>fast</option><option value="medium" ${cu.preset === 'medium' ? 'selected' : ''}>medium</option></select></div>
          <div><label class="label">FFmpeg tune</label><select id="ffmpeg-tune" class="btn" style="width:100%"><option value="zerolatency" ${cu.tune === 'zerolatency' ? 'selected' : ''}>zerolatency</option><option value="fastdecode" ${cu.tune === 'fastdecode' ? 'selected' : ''}>fastdecode</option><option value="film" ${cu.tune === 'film' ? 'selected' : ''}>film</option><option value="animation" ${cu.tune === 'animation' ? 'selected' : ''}>animation</option><option value="" ${cu.tune === '' ? 'selected' : ''}>无</option></select></div>
        </div>
        <p class="hint">完全自定义模式：所有参数直接透传给 FFmpeg。建议保持 <code>zerolatency</code> tune 以获得最低延迟。</p>
      `
    }

    const renderTranscodePanel = (c: LiveConfig): void => {
      const panel = $('transcode-panel')
      const mode = c.transcodeMode
      panel.innerHTML = `
        <div class="row" style="margin-bottom:12px;gap:16px;align-items:center;flex-wrap:wrap">
          <span class="label">转码模式</span>
          <select id="transcode-mode" class="btn" style="padding:6px 12px;min-width:160px">
            <option value="preset" ${mode === 'preset' ? 'selected' : ''}>单预设</option>
            <option value="abr" ${mode === 'abr' ? 'selected' : ''}>ABR 多码率阶梯</option>
            <option value="custom" ${mode === 'custom' ? 'selected' : ''}>完全自定义</option>
          </select>
        </div>
        <div id="mode-preset" style="display:${mode === 'preset' ? '' : 'none'}">${renderPresetMode(c)}</div>
        <div id="mode-abr" style="display:${mode === 'abr' ? '' : 'none'}">${renderABRMode(c)}</div>
        <div id="mode-custom" style="display:${mode === 'custom' ? '' : 'none'}">${renderCustomMode(c)}</div>
      `
    }

    const renderWatermarkPanel = (c: LiveConfig): void => {
      const wm = c.watermark
      $('watermark-panel').innerHTML = `
        <div class="row" style="gap:12px;align-items:center;margin-bottom:8px">
          <span class="label">启用水印</span>
          <input id="wm-enabled" type="checkbox" ${wm.enabled ? 'checked' : ''}>
          <span class="label">类型</span>
          <select id="wm-type" class="btn" style="min-width:140px"><option value="image" ${wm.type === 'image' ? 'selected' : ''}>图片水印</option><option value="text" ${wm.type === 'text' ? 'selected' : ''}>文字水印（支持中文）</option></select>
        </div>
        <div id="wm-panel" style="display:${wm.enabled ? '' : 'none'}">
          <div id="wm-image-row" style="display:${wm.type === 'image' ? '' : 'none'}">
            <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">图片 URL</span><input id="wm-image" class="grow" placeholder="https://example.com/logo.png" value="${wm.imageUrl}"></div>
          </div>
          <div id="wm-text-row" style="display:${wm.type === 'text' ? '' : 'none'}">
            <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">文字内容</span><input id="wm-text" class="grow" value="${wm.text}"></div>
            <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">字号</span><input id="wm-fontsize" type="number" min="8" max="200" value="${wm.fontSize}" style="width:80px"><span class="label">颜色</span><input id="wm-color" type="color" value="${wm.fontColor}" style="width:40px;height:32px;border-radius:6px"></div>
          </div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">透明度</span><input id="wm-opacity" type="range" min="0" max="1" step="0.05" value="${wm.opacity}" style="flex:1 1 200px"><span id="wm-opacity-val" class="label">${(wm.opacity * 100).toFixed(0)}%</span></div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">位置</span><select id="wm-position" class="btn" style="min-width:140px">${WATERMARK_POSITIONS.map((p) => `<option value="${p.value}" ${p.value === wm.position ? 'selected' : ''}>${p.label}</option>`).join('')}</select><span class="label">边距</span><input id="wm-margin" type="number" min="0" max="100" value="${wm.margin}" style="width:80px">px</div>
        </div>
        <p class="hint">图片水印推荐透明 PNG/WebP；文字水印自动渲染为透明抗锯齿 PNG 后通过 <code>overlay</code> 叠加（支持中文与透明度）。</p>
      `
      const opacityEl = el.querySelector<HTMLInputElement>('#wm-opacity')
      const opacityVal = el.querySelector('#wm-opacity-val')
      if (opacityEl && opacityVal) opacityEl.addEventListener('input', () => { opacityVal.textContent = (parseFloat(opacityEl.value) * 100).toFixed(0) + '%' })
    }

    const renderAuthPanel = (c: LiveConfig): void => {
      const auth = c.auth
      $('auth-panel').innerHTML = `
        <div class="row" style="gap:12px;align-items:center;margin-bottom:8px">
          <span class="label">启用鉴权</span>
          <input id="auth-enabled" type="checkbox" ${auth.enabled ? 'checked' : ''}>
        </div>
        <div id="auth-panel-inner" style="display:${auth.enabled ? '' : 'none'}">
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">Token</span><input id="auth-token" class="grow" placeholder="留空则不校验 Token" value="${auth.token}"><span class="label">过期(秒)</span><input id="auth-expire" type="number" min="60" max="86400" value="${auth.tokenExpire}" style="width:100px"></div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">Referer 白名单</span><input id="auth-referer" class="grow" placeholder="每行一个域名" value="${auth.refererWhitelist}"></div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">IP 白名单</span><input id="auth-ip-white" class="grow" placeholder="每行一个 CIDR" value="${auth.ipWhitelist}"></div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">IP 黑名单</span><input id="auth-ip-black" class="grow" placeholder="每行一个 CIDR" value="${auth.ipBlacklist}"></div>
        </div>
      `
    }

    const renderRecordPanel = (c: LiveConfig): void => {
      const rec = c.record
      $('record-panel').innerHTML = `
        <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
          <span class="label">启用录制</span>
          <input id="rec-enabled" type="checkbox" ${rec.enabled ? 'checked' : ''}>
          <span class="label">格式</span>
          <select id="rec-format" class="btn" style="min-width:120px"><option value="fmp4" ${rec.format === 'fmp4' ? 'selected' : ''}>fMP4 (推荐，可Seek)</option><option value="mp4" ${rec.format === 'mp4' ? 'selected' : ''}>MP4</option><option value="flv" ${rec.format === 'flv' ? 'selected' : ''}>FLV</option><option value="hls" ${rec.format === 'hls' ? 'selected' : ''}>HLS</option></select>
          <span class="label">分段时长</span><input id="rec-seg" type="number" min="2" max="600" value="${rec.segmentDuration}" style="width:80px">秒
          <span class="label">最大时长</span><input id="rec-max" type="number" min="0" max="86400" value="${rec.maxDuration}" style="width:80px">秒 (0=不限)
        </div>
        <div class="row" style="gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px;padding-top:10px;border-top:1px solid var(--xm-border,#222632)">
          <label class="row" for="rec-backup-enabled" style="gap:6px;align-items:center;cursor:pointer">
            <input id="rec-backup-enabled" type="checkbox" aria-label="一源多目标冗余备份" ${rec.backupEnabled ? 'checked' : ''}>
            <span class="label">一源多目标冗余备份</span>
          </label>
          <input id="rec-backup-out" class="grow" aria-label="冗余备份输出地址" value="${escHtml(rec.backupOut ?? '')}" placeholder="本地 MP4 路径（如 /tmp/pgm-backup.mp4）或备用 RTMP URL" style="min-width:260px;font-family:var(--xm-mono)">
          <span class="hint" style="margin:0">合成模式零额外编码开销；备份失败不中断主路</span>
        </div>
      `
    }

    const renderRetryPanel = (c: LiveConfig): void => {
      const retry = c.retry
      $('retry-panel').innerHTML = `
        <div class="row" style="gap:12px;align-items:center;margin-bottom:10px">
          <label class="row" style="gap:6px;align-items:center;cursor:pointer">
            <span class="label">启用自动重试</span>
            <input id="retry-enabled" type="checkbox" ${retry.enabled ? 'checked' : ''}>
          </label>
        </div>
        <div style="display:grid;grid-template-columns:minmax(140px,1fr) minmax(140px,1fr) minmax(240px,2fr);gap:12px;align-items:end">
          <div style="display:flex;flex-direction:column;gap:4px">
            <label class="label" for="retry-max">最大重试次数</label>
            <input id="retry-max" type="number" min="0" max="10" value="${retry.maxRetries}" style="width:100%">
          </div>
          <div style="display:flex;flex-direction:column;gap:4px">
            <label class="label" for="retry-interval">重试间隔（秒）</label>
            <input id="retry-interval" type="number" min="1" max="300" value="${retry.retryInterval}" style="width:100%">
          </div>
          <div style="display:flex;flex-direction:column;gap:4px">
            <label class="label" for="retry-webhook">告警 Webhook</label>
            <input id="retry-webhook" placeholder="https://..." value="${retry.alertWebhook}" style="width:100%">
          </div>
        </div>
      `
    }

    const renderHTML = (c: LiveConfig): string => `
      <div class="xm-studio">
        <div class="xm-st-topbar">
          <div class="xm-st-toprow">
            <div class="xm-st-input-group">
              <input id="input" list="live-presets" placeholder="本地文件、https://… 或 FFmpeg 设备 URI (avfoundation/x11grab/gdigrab)" value="${c.input}">
              <button id="pick-file" class="btn" title="选择本地文件" style="white-space:nowrap">📁 选文件</button>
              <datalist id="live-presets">
                <option value="/path/to/video.mp4">
                <option value="https://example.com/live.m3u8">
                <option value="rtsp://camera.local:554/stream">
                <option value="avfoundation:0:0">
                <option value="x11grab::0:0">
              </datalist>
            </div>
            <div class="xm-st-actions">
              <label class="label" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;cursor:pointer">
                <input id="loop" type="checkbox" ${c.loop ? 'checked' : ''}>循环推流
              </label>
              <button id="go" class="btn primary" style="padding:7px 18px;font-size:13.5px">▶ 开播</button>
              <button id="stop" class="btn danger" style="display:none;padding:7px 16px">■ 停播</button>
              <button id="hls" class="btn">HLS 回退</button>
              <button id="studio-settings-btn" type="button" class="btn">⚙ 高级设置</button>
            </div>
          </div>

          <div class="xm-st-subrow">
            <span class="label">快捷预设</span>
            <button type="button" class="xm-chip ${c.transcodeMode === 'preset' && c.selectedPreset === '720p' && !c.loop ? 'active' : ''}" data-quick-preset="smooth">🚀 直播流畅 (720p)</button>
            <button type="button" class="xm-chip ${c.transcodeMode === 'preset' && c.selectedPreset === '1080p' && c.record.enabled ? 'active' : ''}" data-quick-preset="hd-rec">🎬 高清录制 (1080p)</button>
            <button type="button" class="xm-chip ${c.transcodeMode === 'preset' && c.selectedPreset === '480p' && c.loop ? 'active' : ''}" data-quick-preset="loop-test">🔁 循环压测 (480p)</button>
            <span class="xm-st-mtx">
              <span id="mtx-badge" class="badge pause" title="MediaMTX 流服务状态">流服务检测中…</span>
              <button id="mtx-start" class="btn" style="display:none;padding:3px 10px;font-size:12px">启动流服务</button>
              <button id="mtx-check" class="btn" style="padding:3px 10px;font-size:12px">检测</button>
              <span id="mtx-detail" class="label" style="font-size:11.5px"></span>
            </span>
          </div>
        </div>

        <div class="xm-st-grid">
          <div class="xm-st-col-left">
            <div class="xm-st-stage">
              <div class="xm-st-hud-top">
                <div class="xm-st-hud-left">
                  <span id="live-badge" class="badge cancel">未开播</span>
                  <span id="live-codec" class="badge pause" style="display:none"></span>
                  <span id="live-metric" class="xm-st-pill-dark"></span>
                </div>
                <div class="xm-st-hud-right">
                  <button id="live-vision-diag" class="cp-diag-btn" type="button" title="让 AI Copilot 截屏查看当前画面并排查黑屏/卡顿/异常">🔍 AI 看图诊断</button>
                  <button id="live-ai-diag" class="cp-diag-btn" type="button" style="display:none" title="让 AI Copilot 自动检查流服务与推流日志">✨ 问 AI 诊断</button>
                </div>
              </div>
              <video id="video" controls autoplay playsinline muted></video>
              <div class="xm-st-stage-foot">
                <div class="bar"><i id="live-progress"></i></div>
                <div class="xm-st-stage-meta">
                  <div id="player-state" class="hint" style="margin:0;flex:1 1 240px">点「开播」后将自动等待首帧并接通画面</div>
                </div>
                <div id="live-fix-bar" class="xm-fix-bar"></div>
              </div>
            </div>

            <div class="xm-st-modebar">
              <button type="button" id="studio-ov-quick-toggle" class="xm-st-icon-toggle ${c.overlay.enabled && c.overlay.visible ? 'active' : ''}" title="快捷切换透明包装图层显隐">🎭</button>
              <div class="xm-st-segmented">
                <button type="button" class="xm-st-seg-btn active" data-studio-mode="live">📺 直播画面</button>
                <button type="button" class="xm-st-seg-btn" data-studio-mode="monitor">📊 监控大盘</button>
                <button type="button" class="xm-st-seg-btn" data-studio-mode="urls">🔗 推流地址</button>
                <button type="button" class="xm-st-seg-btn" data-studio-mode="tips">💡 排查</button>
              </div>
              <button type="button" class="btn" data-studio-jump="stream" title="查看各路径录制文件与回放窗口" style="margin-left:auto;white-space:nowrap">📹 录制管理</button>
            </div>

            <div id="studio-pane-monitor" class="xm-st-subpane" style="display:none">
              <div class="row" style="gap:12px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
                <label class="row" style="gap:6px;align-items:center"><input id="mon-enabled" type="checkbox" ${c.monitor.enabled ? 'checked' : ''}> 启用实时监控</label>
                <label class="row" style="gap:6px;align-items:center"><span class="label">采样间隔</span><input id="mon-interval" type="number" min="500" max="10000" step="500" value="${c.monitor.interval}" style="width:100px"> 毫秒</label>
              </div>
              <div id="charts" style="display:${c.monitor.enabled ? 'grid' : 'none'};grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px"></div>
            </div>

            <div id="studio-pane-urls" class="xm-st-subpane" style="display:none">
              <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px;flex-wrap:wrap;gap:6px">
                <strong style="font-size:13px">推流与播放地址（含 SRT 远程回传）</strong>
                <div class="row" style="gap:6px;flex-wrap:wrap">
                  <button id="copy" class="btn">复制 WHEP</button>
                  <button id="copy-srt-pub" class="btn">复制 SRT 推流</button>
                  <button id="copy-srt-read" class="btn">复制 SRT 拉流</button>
                </div>
              </div>
              <div id="urls" style="font-family:var(--xm-mono);font-size:11.5px;color:var(--st-muted);word-break:break-all;white-space:pre-wrap">观看地址读取中…</div>
            </div>

            <div id="studio-pane-tips" class="xm-st-subpane" style="display:none">
              <p class="hint" style="margin:0">
                实时推流<strong>默认重新编码（libx264）</strong>，保证规律关键帧。
                有限片源按实时配速推完会断开推流；<strong>默认不循环</strong>，勾选「循环推流」后才会自动重新发布并重连。
                HLS 回退已接入 <code>hls.js</code>，Chrome / Firefox / Safari 均可播放。
              </p>
            </div>

            <div class="xm-st-sources">
              <div id="studio-stream-pills" class="xm-st-source-list">
                <span class="xm-st-src-pill active"><span class="xm-st-dot"></span>主画面（未开播）</span>
              </div>
              <button type="button" id="studio-refresh-pool" class="btn" title="刷新多流池" style="padding:4px 10px">↻</button>
            </div>
          </div>

          <div class="xm-st-card">
            <div class="xm-st-card-head">
              <span class="xm-st-card-title">Timeline</span>
              <div class="row" style="gap:4px">
                <button type="button" id="studio-tl-10m" class="btn primary" style="padding:3px 9px;font-size:11px">10m</button>
                <button type="button" id="studio-tl-30m" class="btn" style="padding:3px 9px;font-size:11px">30m</button>
                <button type="button" id="studio-tl-clear" class="btn" style="padding:3px 9px;font-size:11px" title="清空时间线">清空</button>
              </div>
            </div>
            <div class="xm-tl-body">
              <div class="xm-tl-canvas">
                <div class="xm-tl-now-row">
                  <span class="xm-tl-now-orb"></span>
                  <span id="studio-tl-clock" class="xm-tl-time-pill">--:--:--</span>
                  <span class="xm-tl-live-pill">LIVE</span>
                </div>
                <div id="studio-tl-axis" class="xm-tl-axis"></div>
              </div>
              <div class="xm-tl-tags">
                <button type="button" class="xm-tl-tag-btn" data-tl-action="blue+1">🔵 蓝方 +1</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="red+1">🔴 红方 +1</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="toggle-vis">👁 显隐包装</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="push-data">⚡ 热更新</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="play-anim">▶ 进场</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="stop-anim">⏹ 退场</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="bookmark">⭐ 打点</button>
                <button type="button" id="studio-rec-pill" class="xm-tl-tag-btn ${c.record.enabled ? 'active' : ''}" data-tl-action="toggle-rec">● Rec</button>
              </div>
            </div>
          </div>

          <div class="xm-st-card xm-st-col-right">
            <div class="xm-st-card-head">
              <div class="xm-st-segmented">
                <button type="button" class="xm-st-seg-btn active" data-right-tab="overlay">🎭 包装</button>
                <button type="button" class="xm-st-seg-btn" data-right-tab="channels">🚀 推流渠道</button>
                <button type="button" class="xm-st-seg-btn" data-right-tab="pool">📡 多流池</button>
                <button type="button" class="xm-st-seg-btn" data-right-tab="events">🕒 事件</button>
              </div>
              <span id="studio-right-count" class="xm-st-count">0</span>
            </div>
            <div class="xm-st-right-body">
              <div id="studio-tab-overlay">
                <div id="overlay-panel"></div>
              </div>
              <div id="studio-tab-channels" style="display:none">
                <div id="channels-panel"></div>
              </div>
              <div id="studio-tab-pool" style="display:none">
                <div id="pool-body"><div class="hint" style="padding:12px">读取中…</div></div>
              </div>
              <div id="studio-tab-events" style="display:none">
                <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
                  <span class="hint" style="margin:0;font-size:11.5px">引擎任务、流服务与传输异常日志</span>
                  <button type="button" id="studio-events-clear" class="btn" style="padding:3px 9px;font-size:11px">清空</button>
                </div>
                <div id="studio-events-list"></div>
              </div>
            </div>
          </div>
        </div>

        <div id="studio-settings-drawer" class="xm-st-drawer-backdrop">
          <div class="xm-st-drawer">
            <div class="xm-st-drawer-head">
              <strong style="font-size:15px">⚙ 高级设置 · 转码 / 水印 / 鉴权 / 录制 / 重试</strong>
              <button type="button" id="studio-settings-close" class="btn">✕</button>
            </div>
            <div class="xm-st-drawer-body">
              <div class="panel">
                <div class="row" style="gap:8px;align-items:center;margin-bottom:10px">
                  <label class="label" for="path">自定义流路径</label>
                  <input id="path" style="min-width:220px;flex:1" size="24" placeholder="留空自动生成（多路必填不同）" value="${c.path}">
                </div>
                <div id="transcode-panel"></div>
              </div>
              <details class="panel" open>
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🖼 水印/Logo 叠加</summary>
                <div id="watermark-panel" style="margin-top:12px"></div>
              </details>
              <details class="panel">
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🔐 推流鉴权/防盗链</summary>
                <div id="auth-panel" style="margin-top:12px"></div>
              </details>
              <details class="panel">
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">💾 录制配置</summary>
                <div id="record-panel" style="margin-top:12px"></div>
              </details>
              <details class="panel">
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🔁 失败重试与告警</summary>
                <div id="retry-panel" style="margin-top:12px"></div>
              </details>
            </div>
          </div>
        </div>
      </div>
    `

    const pushOverlayCommand = async (command: 'data' | 'action' | 'visible' | 'url', payload: Record<string, unknown>): Promise<void> => {
      try {
        const jobArg = currentJobKind === 'compose' && currentJobId ? { jobId: currentJobId } : {}
        await call('xmedia.compose.overlay', { ...jobArg, command, payload })
        const label = command === 'data'
          ? '更新赛事包装数据'
          : command === 'visible'
            ? (payload.visible ? '显示包装图层' : '隐藏包装图层')
            : command === 'url'
              ? '热切包装 URL'
              : `执行动作 ${String(payload.action ?? '')}`
        pushStudioEvent('overlay', 'OVERLAY', label, `${cfg.overlay.blueTeam} ${cfg.overlay.blueScore}:${cfg.overlay.redScore} ${cfg.overlay.redTeam}`)
      } catch (e) {
        note(`包装热更新失败: ${e instanceof Error ? e.message : String(e)}`, true)
      }
    }

    const renderOverlayPanel = (c: LiveConfig): void => {
      const o = c.overlay
      const host = $('overlay-panel')
      const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
      const previewSrc = resolveOverlayUrl(o, window.location.origin)
      host.innerHTML = `
        <div class="row" style="gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
          <label class="row" style="gap:6px;align-items:center;font-weight:600">
            <input id="ov-enabled" type="checkbox" ${o.enabled ? 'checked' : ''}> 启用实时透明包装图层（CEF 实时合成）
          </label>
          <select id="ov-mode" style="min-width:210px">
            <option value="builtin-ograf" ${o.mode === 'builtin-ograf' ? 'selected' : ''}>内置电竞赛事模板（EBU OGraf v1）</option>
            <option value="external-url" ${o.mode === 'external-url' ? 'selected' : ''}>外部透明包装 URL（SPX-GC / NodeCG）</option>
          </select>
          <select id="ov-theme" style="min-width:130px;display:${o.mode === 'builtin-ograf' ? '' : 'none'}">
            <option value="esports-neon" ${o.theme === 'esports-neon' ? 'selected' : ''}>霓虹电竞主题</option>
            <option value="minimal-dark" ${o.theme === 'minimal-dark' ? 'selected' : ''}>极简暗色主题</option>
          </select>
        </div>
        <div id="ov-external-box" style="display:${o.mode === 'external-url' ? '' : 'none'};margin-bottom:10px">
          <div class="row" style="gap:8px;align-items:center">
            <label class="label" style="white-space:nowrap">包装页面 URL</label>
            <input id="ov-ext-url" class="grow" placeholder="例如 SPX-GC 或 NodeCG 透明渲染地址" value="${esc(o.externalUrl)}">
            <button type="button" class="btn" id="ov-apply-url">热切地址</button>
          </div>
          <p class="hint" style="margin-top:4px">支持任意透明背景 HTML 页面（SPX-GC Renderer、NodeCG Graphic、自建 OGraf 模板），推流中可直接热切地址不断流。</p>
        </div>
        <div id="ov-director-box" style="display:${o.mode === 'builtin-ograf' ? '' : 'none'}">
          <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <input id="ov-match-title" style="flex:1 1 180px" placeholder="赛事名称" value="${esc(o.matchTitle)}">
            <input id="ov-stage" style="flex:0 1 150px" placeholder="赛段（如 GRAND FINALS）" value="${esc(o.stageLabel)}">
            <input id="ov-bo" style="width:78px" placeholder="BO5" value="${esc(o.bestOf)}">
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-bottom:10px">
            <div style="padding:10px;border-radius:8px;border:1px solid rgba(59,130,246,0.35);background:rgba(37,99,235,0.08)">
              <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px">
                <strong style="color:#60a5fa">蓝方（左侧）</strong>
                <div class="row" style="gap:6px;align-items:center">
                  <button type="button" class="btn" id="ov-blue-minus">-1</button>
                  <strong id="ov-blue-score" style="min-width:24px;text-align:center;font-size:18px">${o.blueScore}</strong>
                  <button type="button" class="btn primary" id="ov-blue-plus">+1</button>
                </div>
              </div>
              <div class="row" style="gap:6px">
                <input id="ov-blue-tag" style="width:68px" placeholder="队标" value="${esc(o.blueTag)}">
                <input id="ov-blue-team" class="grow" placeholder="蓝方队名" value="${esc(o.blueTeam)}">
              </div>
              <input id="ov-blue-player" style="width:100%;margin-top:6px" placeholder="蓝方选手名" value="${esc(o.bluePlayer)}">
            </div>
            <div style="padding:10px;border-radius:8px;border:1px solid rgba(239,68,68,0.35);background:rgba(220,38,38,0.08)">
              <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px">
                <strong style="color:#f87171">红方（右侧）</strong>
                <div class="row" style="gap:6px;align-items:center">
                  <button type="button" class="btn" id="ov-red-minus">-1</button>
                  <strong id="ov-red-score" style="min-width:24px;text-align:center;font-size:18px">${o.redScore}</strong>
                  <button type="button" class="btn primary" id="ov-red-plus">+1</button>
                </div>
              </div>
              <div class="row" style="gap:6px">
                <input id="ov-red-tag" style="width:68px" placeholder="队标" value="${esc(o.redTag)}">
                <input id="ov-red-team" class="grow" placeholder="红方队名" value="${esc(o.redTeam)}">
              </div>
              <input id="ov-red-player" style="width:100%;margin-top:6px" placeholder="红方选手名" value="${esc(o.redPlayer)}">
            </div>
          </div>
          <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:10px">
            <button type="button" class="btn primary" id="ov-push-data">⚡ 应用热更新</button>
            <button type="button" class="btn" id="ov-swap">⇄ 交换红蓝</button>
            <button type="button" class="btn" id="ov-reset-score">↺ 比分归零</button>
            <button type="button" class="btn" id="ov-toggle-vis">${o.visible ? '👁 隐藏图层' : '👁 显示图层'}</button>
            <button type="button" class="btn" id="ov-play-anim">▶ 进场动效</button>
            <button type="button" class="btn" id="ov-stop-anim">⏹ 退场动效</button>
          </div>
        </div>
        <div style="border:1px solid var(--xm-border,rgba(255,255,255,0.12));border-radius:8px;overflow:hidden;background:repeating-conic-gradient(#1e293b 0% 25%,#0f172a 0% 50%) 50%/16px 16px">
          <div style="font-size:11px;padding:4px 8px;background:rgba(15,23,42,0.85);color:#94a3b8">透明图层实时预览（棋盘格区域为镂空透明，开播时将直接透出底层游戏画面）</div>
          <iframe id="ov-preview" src="${esc(previewSrc || 'about:blank')}" style="width:100%;height:210px;border:0;background:transparent;display:block"></iframe>
        </div>
      `

      const readFields = (): void => {
        const v = (id: string, fb: string): string => host.querySelector<HTMLInputElement>(`#${id}`)?.value ?? fb
        cfg.overlay = {
          ...cfg.overlay,
          matchTitle: v('ov-match-title', cfg.overlay.matchTitle),
          stageLabel: v('ov-stage', cfg.overlay.stageLabel),
          bestOf: v('ov-bo', cfg.overlay.bestOf),
          blueTag: v('ov-blue-tag', cfg.overlay.blueTag),
          blueTeam: v('ov-blue-team', cfg.overlay.blueTeam),
          bluePlayer: v('ov-blue-player', cfg.overlay.bluePlayer),
          redTag: v('ov-red-tag', cfg.overlay.redTag),
          redTeam: v('ov-red-team', cfg.overlay.redTeam),
          redPlayer: v('ov-red-player', cfg.overlay.redPlayer),
          externalUrl: v('ov-ext-url', cfg.overlay.externalUrl),
        }
        saveConfig(cfg)
      }

      const syncAndPush = (): void => {
        readFields()
        void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
      }

      host.querySelector<HTMLInputElement>('#ov-enabled')?.addEventListener('change', (e) => {
        cfg.overlay.enabled = (e.target as HTMLInputElement).checked
        saveConfig(cfg)
      })
      host.querySelector<HTMLSelectElement>('#ov-mode')?.addEventListener('change', (e) => {
        cfg.overlay.mode = (e.target as HTMLSelectElement).value === 'external-url' ? 'external-url' : 'builtin-ograf'
        saveConfig(cfg)
        renderOverlayPanel(cfg)
      })
      host.querySelector<HTMLSelectElement>('#ov-theme')?.addEventListener('change', (e) => {
        cfg.overlay.theme = (e.target as HTMLSelectElement).value === 'minimal-dark' ? 'minimal-dark' : 'esports-neon'
        saveConfig(cfg)
        void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
      })
      host.querySelector<HTMLButtonElement>('#ov-apply-url')?.addEventListener('click', () => {
        readFields()
        const nextUrl = resolveOverlayUrl(cfg.overlay, window.location.origin)
        if (!nextUrl) { note('请输入有效的透明包装 URL', true); return }
        const iframe = host.querySelector<HTMLIFrameElement>('#ov-preview')
        if (iframe) iframe.src = nextUrl
        void pushOverlayCommand('url', { url: nextUrl })
      })
      host.querySelector<HTMLButtonElement>('#ov-push-data')?.addEventListener('click', syncAndPush)
      host.querySelector<HTMLButtonElement>('#ov-blue-plus')?.addEventListener('click', () => {
        readFields()
        cfg.overlay = adjustOverlayScore(cfg.overlay, 'blue', 1)
        saveConfig(cfg)
        const elScore = host.querySelector('#ov-blue-score')
        if (elScore) elScore.textContent = String(cfg.overlay.blueScore)
        void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
      })
      host.querySelector<HTMLButtonElement>('#ov-blue-minus')?.addEventListener('click', () => {
        readFields()
        cfg.overlay = adjustOverlayScore(cfg.overlay, 'blue', -1)
        saveConfig(cfg)
        const elScore = host.querySelector('#ov-blue-score')
        if (elScore) elScore.textContent = String(cfg.overlay.blueScore)
        void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
      })
      host.querySelector<HTMLButtonElement>('#ov-red-plus')?.addEventListener('click', () => {
        readFields()
        cfg.overlay = adjustOverlayScore(cfg.overlay, 'red', 1)
        saveConfig(cfg)
        const elScore = host.querySelector('#ov-red-score')
        if (elScore) elScore.textContent = String(cfg.overlay.redScore)
        void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
      })
      host.querySelector<HTMLButtonElement>('#ov-red-minus')?.addEventListener('click', () => {
        readFields()
        cfg.overlay = adjustOverlayScore(cfg.overlay, 'red', -1)
        saveConfig(cfg)
        const elScore = host.querySelector('#ov-red-score')
        if (elScore) elScore.textContent = String(cfg.overlay.redScore)
        void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
      })
      host.querySelector<HTMLButtonElement>('#ov-swap')?.addEventListener('click', () => {
        readFields()
        cfg.overlay = swapOverlaySides(cfg.overlay)
        saveConfig(cfg)
        renderOverlayPanel(cfg)
        void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
      })
      host.querySelector<HTMLButtonElement>('#ov-reset-score')?.addEventListener('click', () => {
        readFields()
        cfg.overlay = resetOverlayScores(cfg.overlay)
        saveConfig(cfg)
        renderOverlayPanel(cfg)
        void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
      })
      host.querySelector<HTMLButtonElement>('#ov-toggle-vis')?.addEventListener('click', () => {
        cfg.overlay.visible = !cfg.overlay.visible
        saveConfig(cfg)
        const btn = host.querySelector('#ov-toggle-vis')
        if (btn) btn.textContent = cfg.overlay.visible ? '👁 隐藏图层' : '👁 显示图层'
        void pushOverlayCommand('visible', { visible: cfg.overlay.visible })
      })
      host.querySelector<HTMLButtonElement>('#ov-play-anim')?.addEventListener('click', () => {
        cfg.overlay.visible = true
        saveConfig(cfg)
        void pushOverlayCommand('action', { action: 'play' })
      })
      host.querySelector<HTMLButtonElement>('#ov-stop-anim')?.addEventListener('click', () => {
        cfg.overlay.visible = false
        saveConfig(cfg)
        void pushOverlayCommand('action', { action: 'stop' })
      })
    }

    const startRestreamChannel = async (ch: RestreamChannel): Promise<void> => {
      const outUrl = buildRestreamOutputUrl(ch.serverUrl, ch.streamKey)
      if (!outUrl) {
        restreamErrors.set(ch.id, '推流地址或密钥为空')
        renderChannelsPanel()
        return
      }
      if (!viewers?.publish) {
        await refreshViewers()
      }
      const ingestUrl = viewers?.publish
      if (!ingestUrl) {
        restreamErrors.set(ch.id, '主画面尚未就绪，请先点「开播」')
        renderChannelsPanel()
        return
      }
      restreamErrors.delete(ch.id)
      const jobId = `restream-${ch.id}-${Date.now().toString(36)}`
      try {
        const res = await call<PublishStatus>('xmedia.publish.start', {
          input: ingestUrl,
          output: outUrl,
          jobId,
          format: 'flv',
          realtime: false,
          videoCodec: ch.copyCodec ? 'copy' : undefined,
          audioCodec: ch.copyCodec ? 'copy' : undefined,
        })
        if (res && !res.error) {
          restreamJobs.set(ch.id, res.jobId ?? jobId)
          pushSystemEvent('live', 'RESTREAM', `开始转推 · ${ch.name}`, ch.platform)
          void refreshPool()
        } else {
          const err = typeof res?.error === 'string' ? res.error : JSON.stringify(res?.error ?? '启动失败')
          restreamErrors.set(ch.id, err)
          pushSystemEvent('error', 'RESTREAM', `转推失败 · ${ch.name}`, err)
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        restreamErrors.set(ch.id, msg)
        pushSystemEvent('error', 'RESTREAM', `转推异常 · ${ch.name}`, msg)
      }
      renderChannelsPanel()
      updateRightCount()
    }

    const stopRestreamChannel = async (chId: string): Promise<void> => {
      const jobId = restreamJobs.get(chId)
      if (jobId) {
        try { await call('xmedia.publish.stop', { jobId }) } catch { /* ignore */ }
        restreamJobs.delete(chId)
        const ch = restreamChannels.find((c) => c.id === chId)
        pushSystemEvent('live', 'RESTREAM', `停止转推 · ${ch?.name ?? chId}`)
      }
      renderChannelsPanel()
      updateRightCount()
      void refreshPool()
    }

    const startEnabledRestreams = async (): Promise<void> => {
      const targets = restreamChannels.filter((c) => c.enabled && !restreamJobs.has(c.id))
      if (targets.length === 0) return
      await Promise.all(targets.map((c) => startRestreamChannel(c)))
    }

    const stopAllRestreams = async (): Promise<void> => {
      const entries = Array.from(restreamJobs.entries())
      if (entries.length === 0) return
      await Promise.all(entries.map(([, jobId]) => call('xmedia.publish.stop', { jobId }).catch(() => null)))
      restreamJobs.clear()
      renderChannelsPanel()
      updateRightCount()
    }

    const renderChannelsPanel = (): void => {
      const host = el.querySelector<HTMLElement>('#channels-panel')
      if (!host) return
      const activePreset = RESTREAM_PLATFORMS.find((p) => p.id === channelsFormPlatform) ?? RESTREAM_PLATFORMS[0]!
      const activeCount = restreamJobs.size
      host.innerHTML = `
        <div style="padding:10px;border-radius:10px;background:var(--st-glass-soft);border:1px solid var(--st-border);margin-bottom:10px">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;flex-wrap:wrap">
            <strong style="font-size:12.5px">➕ 添加推流渠道（商业免费 · 本地零转码转发）</strong>
            <span class="badge ${activeCount > 0 ? 'run' : 'pause'}">${activeCount > 0 ? `正在转推 ${activeCount} 路` : '待机'}</span>
          </div>
          <div class="row" style="gap:6px;margin-bottom:6px;flex-wrap:wrap">
            <select id="rs-platform" style="flex:1 1 140px">
              ${RESTREAM_PLATFORMS.map((p) => `<option value="${p.id}" ${p.id === channelsFormPlatform ? 'selected' : ''}>${escHtml(p.label)}</option>`).join('')}
            </select>
            <input id="rs-name" style="flex:1 1 120px" placeholder="渠道别名（如 主号）">
          </div>
          <input id="rs-server" style="width:100%;margin-bottom:6px" placeholder="RTMP 服务器地址（如 rtmp://...）">
          <div class="row" style="gap:6px;margin-bottom:6px">
            <input id="rs-key" type="password" class="grow" placeholder="串流密钥 / 推流码（支持 ? 参数）">
            <button type="button" class="btn" id="rs-key-eye" title="显示/隐藏密钥">👁</button>
          </div>
          <div class="row" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <label class="row" style="gap:5px;align-items:center;font-size:11.5px;cursor:pointer">
              <input id="rs-copy-codec" type="checkbox" checked> 零转码直推（copy，推荐）
            </label>
            <button type="button" class="btn primary" id="rs-add">＋ 添加渠道</button>
          </div>
          <div class="hint" style="margin-top:6px;font-size:11px">${escHtml(activePreset.hint)}</div>
        </div>
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;flex-wrap:wrap">
          <span class="label" style="font-size:12px">已配置渠道 (${restreamChannels.length})</span>
          <div class="row" style="gap:6px">
            <button type="button" class="btn" id="rs-start-all" ${restreamChannels.length === 0 ? 'disabled' : ''}>▶ 全部开推</button>
            <button type="button" class="btn danger" id="rs-stop-all" ${activeCount === 0 ? 'disabled' : ''}>■ 全部停止</button>
          </div>
        </div>
        <div id="rs-list">
          ${restreamChannels.length === 0
            ? '<div class="hint" style="padding:10px;text-align:center">暂无推流渠道 —— 支持哔哩哔哩、抖音、快手、微信视频号及任意开源 RTMP 服务器，开播后自动同步转推</div>'
            : restreamChannels.map((ch) => {
                const pLabel = RESTREAM_PLATFORMS.find((p) => p.id === ch.platform)?.label ?? ch.platform
                const isLive = restreamJobs.has(ch.id)
                const err = restreamErrors.get(ch.id) ?? ''
                const revealed = revealedChannels.has(ch.id)
                const keyDisplay = revealed ? ch.streamKey : maskStreamKey(ch.streamKey)
                return `
                  <div class="xm-clip-card" style="flex-direction:column;align-items:stretch;gap:6px">
                    <div class="row" style="justify-content:space-between;align-items:center;gap:6px">
                      <div class="xm-clip-badges" style="margin:0">
                        <span class="xm-clip-tag ${isLive ? 'kind-live' : err ? 'kind-error' : ''}">${escHtml(pLabel)}</span>
                        <strong class="xm-clip-title">${escHtml(ch.name)}</strong>
                        ${ch.copyCodec ? '<span class="badge pause" style="font-size:10px">copy</span>' : ''}
                      </div>
                      <label class="row" style="gap:4px;font-size:11px;cursor:pointer" title="主画面开播时自动同步推流">
                        <input type="checkbox" data-rs-enable="${escHtml(ch.id)}" ${ch.enabled ? 'checked' : ''}> 自动随播
                      </label>
                    </div>
                    <div class="xm-clip-meta" style="word-break:break-all">${escHtml(ch.serverUrl || '（直填完整地址）')} · ${escHtml(keyDisplay)}</div>
                    ${err ? `<div style="font-size:11px;color:var(--st-red)">⚠ ${escHtml(err)}</div>` : ''}
                    <div class="row" style="gap:6px;flex-wrap:wrap">
                      ${isLive
                        ? `<button type="button" class="btn danger" data-rs-stop="${escHtml(ch.id)}">■ 停止</button>`
                        : `<button type="button" class="btn primary" data-rs-start="${escHtml(ch.id)}">▶ 推流</button>`}
                      <button type="button" class="btn" data-rs-reveal="${escHtml(ch.id)}">${revealed ? '🙈 隐藏' : '👁 密钥'}</button>
                      <button type="button" class="btn" data-rs-copy="${escHtml(ch.id)}">📋 复制</button>
                      <button type="button" class="btn" data-rs-del="${escHtml(ch.id)}" style="margin-left:auto">🗑 删除</button>
                    </div>
                  </div>
                `
              }).join('')}
        </div>
      `

      host.querySelector<HTMLSelectElement>('#rs-platform')?.addEventListener('change', (e) => {
        channelsFormPlatform = (e.target as HTMLSelectElement).value as RestreamPlatformId
        renderChannelsPanel()
      })
      host.querySelector<HTMLButtonElement>('#rs-key-eye')?.addEventListener('click', () => {
        const keyInput = host.querySelector<HTMLInputElement>('#rs-key')
        if (keyInput) keyInput.type = keyInput.type === 'password' ? 'text' : 'password'
      })
      host.querySelector<HTMLButtonElement>('#rs-add')?.addEventListener('click', () => {
        const platform = channelsFormPlatform
        const presetLabel = RESTREAM_PLATFORMS.find((p) => p.id === platform)?.label ?? platform
        const name = host.querySelector<HTMLInputElement>('#rs-name')?.value.trim() || presetLabel
        const serverUrl = host.querySelector<HTMLInputElement>('#rs-server')?.value.trim() || ''
        const streamKey = host.querySelector<HTMLInputElement>('#rs-key')?.value.trim() || ''
        const copyCodec = host.querySelector<HTMLInputElement>('#rs-copy-codec')?.checked ?? true
        if (!serverUrl && !streamKey) {
          note('请至少填写推流服务器地址或串流密钥', true)
          return
        }
        restreamChannels.push({
          id: `ch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          platform,
          name,
          serverUrl,
          streamKey,
          enabled: true,
          copyCodec,
        })
        saveRestreamChannels(restreamChannels)
        renderChannelsPanel()
        updateRightCount()
      })
      host.querySelector<HTMLButtonElement>('#rs-start-all')?.addEventListener('click', () => {
        void Promise.all(restreamChannels.filter((c) => !restreamJobs.has(c.id)).map((c) => startRestreamChannel(c)))
      })
      host.querySelector<HTMLButtonElement>('#rs-stop-all')?.addEventListener('click', () => {
        void stopAllRestreams()
      })
      host.querySelectorAll<HTMLInputElement>('input[data-rs-enable]').forEach((chk) => {
        chk.addEventListener('change', () => {
          const id = chk.dataset.rsEnable ?? ''
          const ch = restreamChannels.find((c) => c.id === id)
          if (ch) {
            ch.enabled = chk.checked
            saveRestreamChannels(restreamChannels)
          }
        })
      })
      host.querySelectorAll<HTMLButtonElement>('button[data-rs-start]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const ch = restreamChannels.find((c) => c.id === btn.dataset.rsStart)
          if (ch) void startRestreamChannel(ch)
        })
      })
      host.querySelectorAll<HTMLButtonElement>('button[data-rs-stop]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.rsStop ?? ''
          if (id) void stopRestreamChannel(id)
        })
      })
      host.querySelectorAll<HTMLButtonElement>('button[data-rs-reveal]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.rsReveal ?? ''
          if (revealedChannels.has(id)) revealedChannels.delete(id)
          else revealedChannels.add(id)
          renderChannelsPanel()
        })
      })
      host.querySelectorAll<HTMLButtonElement>('button[data-rs-copy]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ch = restreamChannels.find((c) => c.id === btn.dataset.rsCopy)
          if (!ch) return
          const full = buildRestreamOutputUrl(ch.serverUrl, ch.streamKey)
          try {
            await navigator.clipboard.writeText(full)
            btn.textContent = '✓ 已复制'
            setTimeout(() => { btn.textContent = '📋 复制' }, 1500)
          } catch { note('复制失败，请检查浏览器剪贴板权限', true) }
        })
      })
      host.querySelectorAll<HTMLButtonElement>('button[data-rs-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.rsDel ?? ''
          if (restreamJobs.has(id)) await stopRestreamChannel(id)
          restreamChannels = restreamChannels.filter((c) => c.id !== id)
          restreamErrors.delete(id)
          revealedChannels.delete(id)
          saveRestreamChannels(restreamChannels)
          renderChannelsPanel()
          updateRightCount()
        })
      })
    }

    el.innerHTML = renderHTML(cfg)
    renderTranscodePanel(cfg)
    renderOverlayPanel(cfg)
    renderChannelsPanel()
    renderWatermarkPanel(cfg)
    renderAuthPanel(cfg)
    renderRecordPanel(cfg)
    renderRetryPanel(cfg)


    const renderFixBar = (text: string, isError: boolean): void => {
      const bar = el.querySelector<HTMLElement>('#live-fix-bar')
      if (!bar) return
      if (!isError) {
        bar.classList.remove('show')
        bar.innerHTML = ''
        return
      }
      const diag = diagnoseLiveError(text, { loopEnabled: loopIntent })
      if (!diag) {
        bar.classList.remove('show')
        bar.innerHTML = ''
        return
      }
      bar.innerHTML = `<span>${diag.summary}</span>` +
        diag.actions.map((a) => `<button type="button" class="btn" data-live-fix="${a.id}">${a.label}</button>`).join('')
      bar.classList.add('show')
    }

    const note = (text: string, isError: boolean): void => {
      playbackError = isError ? text : ''
      const elState = el.querySelector<HTMLElement>('#player-state')
      if (elState) { elState.textContent = text; elState.style.color = isError ? 'var(--xm-danger)' : '' }
      const diagBtn = el.querySelector<HTMLElement>('#live-ai-diag')
      if (diagBtn) diagBtn.style.display = isError ? '' : 'none'
      renderFixBar(text, isError)
      if (isError && text) pushSystemEvent('error', 'ERROR', text, viewers?.path || '')
    }
    const askVisionDiagnose = (): void => {
      const curPath = el.querySelector<HTMLInputElement>('#path')?.value?.trim() || viewers?.path || '未指定'
      const curInput = el.querySelector<HTMLInputElement>('#input')?.value?.trim() || '未指定'
      ctx.askCopilot?.(`请先用 Cua 截图查看当前直播台视频画面，帮我视觉排查是否存在黑屏、绿屏、花屏、卡顿或报错提示，并结合流服务与推流状态给出修复建议：
- 当前状态：${playbackError || el.querySelector('#player-state')?.textContent || '未知'}
- 流路径：${curPath}
- 输入源：${curInput}`, true)
    }
    el.querySelector<HTMLButtonElement>('#live-ai-diag')?.addEventListener('click', () => {
      if (!playbackError) return
      const curPath = el.querySelector<HTMLInputElement>('#path')?.value?.trim() || viewers?.path || '未指定'
      const curInput = el.querySelector<HTMLInputElement>('#input')?.value?.trim() || '未指定'
      ctx.askCopilot?.(`实时推流/播放出现异常，请帮我排查原因并给出修复方案：
- 报错信息：${playbackError}
- 流路径：${curPath}
- 输入源：${curInput}`, true)
    })
    el.querySelector<HTMLButtonElement>('#live-vision-diag')?.addEventListener('click', askVisionDiagnose)
    el.querySelector<HTMLElement>('#live-fix-bar')?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-live-fix]')
      const action = btn?.dataset.liveFix
      if (!action) return
      if (action === 'restart-mtx') {
        void (async () => {
          await call('mediamtx.start')
          await goLive()
        })()
      } else if (action === 'enable-loop-go') {
        const loopEl = $<HTMLInputElement>('loop')
        loopEl.checked = true
        cfg.loop = true
        loopIntent = true
        saveConfig(cfg)
        void goLive()
      } else if (action === 'retry-go') {
        void goLive()
      } else if (action === 'switch-hls') {
        watchHls()
      } else if (action === 'ai-vision') {
        askVisionDiagnose()
      }
    })

    const freshVideo = (): HTMLVideoElement => {
      const old = el.querySelector('#video')!
      const video = document.createElement('video')
      video.id = 'video'
      video.controls = true
      video.autoplay = true
      video.playsInline = true
      video.muted = true
      video.style.cssText = 'width:100%;aspect-ratio:16/9;background:#000'
      old.replaceWith(video)
      return video
    }

    const stopViewer = (): void => {
      if (whep) { void whep.close(); whep = null }
      if (hlsHandle) { hlsHandle.dispose(); hlsHandle = null }
      lastJbDelay = 0
      lastJbCount = 0
      lastDropFrames = null
      visibleDroppedFrames = 0
      monLast = null
      monTs = 0
      const v = el.querySelector<HTMLVideoElement>('#video')
      if (v) { v.srcObject = null; v.removeAttribute('src'); v.load() }
      note('已停止观看', false)
    }

    const hasDecodableVideo = (video: HTMLVideoElement | null): boolean =>
      !!video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0

    const waitForFrames = async (
      video: HTMLVideoElement | null,
      timeoutMs: number,
      stillActive: () => boolean,
    ): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline && stillActive()) {
        if (hasDecodableVideo(video)) return true
        await wait(250)
      }
      return hasDecodableVideo(video)
    }

    const renderUrls = (): void => {
      if (!viewers) { $('urls').textContent = '观看地址读取中…'; return }
      const lines = [
        `RTMP 推流  ${viewers.publish ?? ''}`,
        `WHEP 观看  ${viewers.whep ?? ''}`,
        `HLS  观看  ${viewers.hls ?? ''}`,
      ]
      if (viewers.srtPublish) lines.push(`SRT  推流  ${viewers.srtPublish}`)
      if (viewers.srtRead) lines.push(`SRT  拉流  ${viewers.srtRead}`)
      $('urls').textContent = lines.join('\n')
    }

    const jobParam = (): Record<string, unknown> => (currentJobId ? { jobId: currentJobId } : {})

    const syncLoopIntent = (): void => {
      loopIntent = el.querySelector<HTMLInputElement>('#loop')?.checked ?? false
    }

    const checkEngineStale = async (): Promise<void> => {
      try {
        const state = await call<{ binaryStale?: boolean }>('xmedia.engine.state')
        engineStale = state?.binaryStale === true
      } catch {
        engineStale = false
      }
    }

    const renderMtx = (s: MtxStatus | null): void => {
      const badge = $('mtx-badge')
      if (!s) { lastMtxOnline = false; badge.className = 'badge fail'; badge.textContent = '流服务状态未知'; $('mtx-start').style.display = ''; return }
      const nextOnline = s.online === true
      if (lastMtxOnline !== null ? nextOnline !== lastMtxOnline : !nextOnline) {
        pushSystemEvent(nextOnline ? 'live' : 'error', 'MTX', nextOnline ? 'MediaMTX 流服务已就绪' : 'MediaMTX 流服务未运行', s.api ?? '')
      }
      lastMtxOnline = nextOnline
      badge.className = s.online ? 'badge run' : 'badge cancel'
      badge.textContent = s.online ? (s.managed ? '流服务运行中' : '流服务运行中（外部）') : '流服务未运行'
      $('mtx-start').style.display = s.online ? 'none' : ''
      const detail = s.online ? `${s.api ?? ''}${s.pid ? ' · PID ' + s.pid : ''}` : (s.error || `未检测到服务：${s.api ?? ''}`)
      $('mtx-detail').textContent = engineStale ? `${detail} · ⚠ bridge 已重建，请重启宿主服务后再开播` : detail
      $('mtx-detail').style.color = engineStale ? 'var(--xm-danger)' : ''
    }

    const checkMtx = async (): Promise<MtxStatus | null> => {
      await checkEngineStale()
      try {
        const value = await call<{ status?: MtxStatus }>('mediamtx.status')
        renderMtx(value?.status ?? null)
        return value?.status ?? null
      } catch (e) {
        renderMtx(null)
        const msg = e instanceof Error ? e.message : String(e)
        $('mtx-detail').textContent = msg.slice(0, 120)
        return null
      }
    }

    const refreshViewers = async (): Promise<unknown> => {
      const value = await call<ViewersInfo>('xmedia.publish.viewers', viewers?.path ? { path: viewers.path } : {})
      if (value && !value.error) { viewers = value; renderUrls() }
      return value
    }

    const initCharts = (): void => {
      const wrap = $('charts')
      wrap.innerHTML = `
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">推流码率</div><canvas id="chart-vbitrate" style="width:100%;height:80px"></canvas><div class="label" id="chart-vbitrate-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">出向码率</div><canvas id="chart-abitrate" style="width:100%;height:80px"></canvas><div class="label" id="chart-abitrate-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">播放帧率（实测）</div><canvas id="chart-fps" style="width:100%;height:80px"></canvas><div class="label" id="chart-fps-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">解码丢帧</div><canvas id="chart-drop" style="width:100%;height:80px"></canvas><div class="label" id="chart-drop-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">传输/播放延迟（实测）</div><canvas id="chart-latency" style="width:100%;height:80px"></canvas><div class="label" id="chart-latency-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">观看者数</div><canvas id="chart-viewers" style="width:100%;height:80px"></canvas><div class="label" id="chart-viewers-val" style="margin-top:4px">—</div></div>
      `
      charts = {
        vbitrate: new MiniChart($<HTMLCanvasElement>('chart-vbitrate'), { color: 'var(--xm-accent)', formatValue: fmtBitrate }),
        abitrate: new MiniChart($<HTMLCanvasElement>('chart-abitrate'), { color: '#06b6d4', formatValue: fmtBitrate }),
        fps: new MiniChart($<HTMLCanvasElement>('chart-fps'), { color: 'var(--xm-ok)' }),
        drop: new MiniChart($<HTMLCanvasElement>('chart-drop'), { color: 'var(--xm-danger)' }),
        latency: new MiniChart($<HTMLCanvasElement>('chart-latency'), { color: 'var(--xm-warn)' }),
        viewers: new MiniChart($<HTMLCanvasElement>('chart-viewers'), { color: '#a855f7' }),
      }
    }

    const ensureFpsMeter = (video: HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }): void => {
      if (video.dataset.fpsMeter === '1' || !video.requestVideoFrameCallback) return
      video.dataset.fpsMeter = '1'
      const tick = (): void => {
        fpsFrames++
        video.requestVideoFrameCallback?.(tick)
      }
      video.requestVideoFrameCallback(tick)
    }

    const isVideoInViewport = (video: HTMLVideoElement): boolean => {
      if (document.visibilityState !== 'visible') return false
      if (ctx.activeView && ctx.activeView() !== 'live') return false
      const rect = video.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return false
      return rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth
    }

    const updateCharts = (status: PublishStatus | null): void => {
      if (!cfg.monitor.enabled || !status || monBusy) return
      const path = status.viewers?.path
      if (!path) return
      if (monPath !== path) {
        monPath = path
        monLast = null
        monTs = 0
        lastDropFrames = null
        visibleDroppedFrames = 0
        fpsFrames = 0
      }
      monBusy = true
      void (async () => {
        try {
          const stats = await call<{ online?: boolean; inboundBytes?: number; outboundBytes?: number; readerCount?: number; inboundFramesInError?: number }>('xmedia.media.stats', { path })
          const val = (id: string, text: string): void => { const n = el.querySelector('#' + id); if (n) n.textContent = text }
          const now = Date.now()
          const dt = monTs > 0 ? (now - monTs) / 1000 : 0
          monTs = now
          if (!stats || !stats.online) {
            monLast = null
            val('chart-vbitrate-val', '流未在线')
            val('chart-abitrate-val', '—')
            return
          }
          const inBytes = stats.inboundBytes ?? 0
          const outBytes = stats.outboundBytes ?? 0
          const inboundErr = stats.inboundFramesInError ?? 0
          if (monLast && dt >= 0.5 && inBytes >= monLast.in && outBytes >= monLast.out) {
            const kbpsIn = Math.max(0, Math.round((inBytes - monLast.in) * 8 / dt / 1000))
            const kbpsOut = Math.max(0, Math.round((outBytes - monLast.out) * 8 / dt / 1000))
            charts.vbitrate?.push(kbpsIn)
            val('chart-vbitrate-val', fmtBitrate(kbpsIn) + '（视频+音频）')
            charts.abitrate?.push(kbpsOut)
            val('chart-abitrate-val', fmtBitrate(kbpsOut))
            charts.viewers?.push(stats.readerCount ?? 0)
            val('chart-viewers-val', String(stats.readerCount ?? 0))
          }
          monLast = { in: inBytes, out: outBytes }
          const video = el.querySelector<HTMLVideoElement>('#video')
          if (video) {
            ensureFpsMeter(video)
            const videoVisible = isVideoInViewport(video)
            if (dt >= 0.5 && videoVisible && !video.paused && !video.ended && video.readyState >= 2) {
              const fps = fpsFrames / dt
              fpsFrames = 0
              charts.fps?.push(fps)
              val('chart-fps-val', fps.toFixed(1) + ' fps')
            } else {
              fpsFrames = 0
            }
            if (typeof video.getVideoPlaybackQuality === 'function') {
              const q = video.getVideoPlaybackQuality()
              const rawDropped = q.droppedVideoFrames
              const rawDelta = lastDropFrames !== null && rawDropped >= lastDropFrames ? rawDropped - lastDropFrames : 0
              lastDropFrames = rawDropped
              const visibleDelta = videoVisible ? rawDelta : 0
              visibleDroppedFrames += visibleDelta
              charts.drop?.push(visibleDelta)
              val(
                'chart-drop-val',
                videoVisible
                  ? `本周期 ${visibleDelta} 帧 · 可见累计 ${visibleDroppedFrames} · 入流错帧 ${inboundErr}`
                  : `画面隐藏中（暂停计丢帧）· 入流错帧 ${inboundErr}`,
              )
            }
          } else {
            val('chart-fps-val', '未观看')
            val('chart-drop-val', `未观看 · 入流错帧 ${inboundErr}`)
          }
          if (whep?.pc && typeof whep.pc.getStats === 'function') {
            try {
              const report = await whep.pc.getStats()
              let rttMs: number | null = null
              let jbMs: number | null = null
              let jitterMs: number | null = null
              report.forEach((stat: Record<string, unknown>) => {
                if (stat.type === 'candidate-pair' && (stat.state === 'succeeded' || stat.nominated === true)) {
                  const rtt = Number(stat.currentRoundTripTime)
                  if (Number.isFinite(rtt) && rtt >= 0) rttMs = Math.round(rtt * 1000)
                }
                if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
                  const jbd = Number(stat.jitterBufferDelay)
                  const jbc = Number(stat.jitterBufferEmittedCount)
                  if (Number.isFinite(jbd) && Number.isFinite(jbc) && jbc > 0) {
                    const dDelay = jbd - lastJbDelay
                    const dCount = jbc - lastJbCount
                    if (dCount > 0 && dDelay >= 0) jbMs = (dDelay / dCount) * 1000
                    else jbMs = (jbd / jbc) * 1000
                    lastJbDelay = jbd
                    lastJbCount = jbc
                  }
                  const jit = Number(stat.jitter)
                  if (Number.isFinite(jit) && jit >= 0) jitterMs = Math.round(jit * 1000)
                }
              })
              if (rttMs !== null || jbMs !== null) {
                const oneWay = rttMs !== null ? rttMs / 2 : 0
                const totalMs = Math.max(0, Math.round(oneWay + (jbMs ?? 0)))
                charts.latency?.push(totalMs)
                const parts = [
                  ...(rttMs !== null ? [`RTT ${rttMs}ms`] : []),
                  ...(jbMs !== null ? [`缓冲 ${Math.round(jbMs)}ms`] : []),
                  ...(jitterMs !== null && jbMs === null ? [`抖动 ${jitterMs}ms`] : []),
                ]
                val('chart-latency-val', `${totalMs} ms（WHEP · ${parts.join(' / ')}）`)
              } else {
                val('chart-latency-val', 'WHEP 建连采样中…')
              }
            } catch {
              val('chart-latency-val', 'WHEP 统计暂不可用')
            }
          } else if (hlsHandle?.getLatencyMs) {
            const ms = hlsHandle.getLatencyMs()
            if (ms !== null) {
              charts.latency?.push(ms)
              val('chart-latency-val', `${ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms + ' ms'}（HLS 直播缓冲）`)
            } else {
              val('chart-latency-val', 'HLS 缓冲采样中…')
            }
          } else {
            val('chart-latency-val', '未观看')
          }
        } catch { /* ignore */ } finally {
          monBusy = false
        }
      })()
    }

    const buildPublishParams = (baseParams: { input: string; jobId: string; path: string }): Record<string, unknown> => {
      const params: Record<string, unknown> = { ...baseParams }
      if (cfg.transcodeMode === 'preset') {
        const preset = BUILTIN_PRESETS.find((p) => p.id === cfg.selectedPreset)
        if (preset && preset.id !== 'passthrough' && preset.id !== 'audio-only') {
          params.videoCodec = preset.videoCodec
          params.audioCodec = preset.audioCodec
          params.format = 'flv'
          params.width = alignWidth(preset.width) || undefined
          params.height = alignHeight(preset.height) || undefined
          params.fps = preset.fps || undefined
          params.gop = preset.gop || undefined
          params.videoBitrate = preset.videoBitrate || undefined
          params.ffmpegPreset = 'veryfast'
          params.ffmpegTune = 'zerolatency'
          params.filterComplex = buildFilterComplex(cfg, preset.width, preset.height, preset.fps)
        } else if (preset?.id === 'passthrough') {
          params.videoCodec = 'copy'
          params.audioCodec = 'copy'
          params.format = 'flv'
        } else if (preset?.id === 'audio-only') {
          params.videoCodec = 'none'
          params.audioCodec = preset.audioCodec
          params.format = 'flv'
        }
      } else if (cfg.transcodeMode === 'abr') {
        const ladder = ABR_LADDERS[cfg.abrLadder] ?? ABR_LADDERS['live-standard']!
        const presets = ladder.presets.length ? ladder.presets : cPresets()
        const abrPresets = presets.map((pid) => BUILTIN_PRESETS.find((p) => p.id === pid)).filter((x): x is TranscodePreset => !!x)
        const first = abrPresets[0]
        if (first) {
          params.videoCodec = first.videoCodec
          params.audioCodec = first.audioCodec
          params.videoBitrate = first.videoBitrate || undefined
          params.format = 'flv'
          params.filterComplex = buildFilterComplex(cfg, first.width, first.height, first.fps)
        }
      } else if (cfg.transcodeMode === 'custom') {
        const cu = cfg.custom
        params.videoCodec = cu.videoCodec
        params.audioCodec = cu.audioCodec
        params.videoBitrate = cu.videoBitrate > 0 ? cu.videoBitrate : undefined
        params.format = 'flv'
        params.width = alignWidth(cu.width) || undefined
        params.height = alignHeight(cu.height) || undefined
        params.fps = cu.fps || undefined
        params.gop = cu.gop || undefined
        params.profile = cu.profile || undefined
        params.ffmpegPreset = cu.preset || undefined
        params.ffmpegTune = cu.tune || undefined
        params.filterComplex = (cu.videoCodec !== 'copy' && cu.videoCodec !== 'none')
          ? buildFilterComplex(cfg, cu.width, cu.height, cu.fps)
          : ''
      }
      if (params.filterComplex && hasActiveWatermark(cfg.watermark)) {
        const wmImg = resolveWatermarkImage(cfg.watermark)
        if (wmImg) params.watermarkImage = wmImg
      }
      if (cfg.auth.enabled) {
        params.authToken = cfg.auth.token || undefined
        params.authExpire = cfg.auth.tokenExpire
        params.refererWhitelist = cfg.auth.refererWhitelist || undefined
        params.ipWhitelist = cfg.auth.ipWhitelist || undefined
        params.ipBlacklist = cfg.auth.ipBlacklist || undefined
      }
      if (cfg.record.enabled) {
        params.record = true
        params.recordFormat = cfg.record.format
        params.recordSegmentDuration = cfg.record.segmentDuration
        params.recordMaxDuration = cfg.record.maxDuration || undefined
      }
      if (cfg.record.backupEnabled && cfg.record.backupOut?.trim()) {
        params.backupOut = cfg.record.backupOut.trim()
      }
      if (cfg.retry.enabled) {
        params.maxRetries = cfg.retry.maxRetries
        params.retryInterval = cfg.retry.retryInterval
        params.alertWebhook = cfg.retry.alertWebhook || undefined
      }
      return params
    }

    const cPresets = (): string[] => cfg.customPresets

    async function startPublish(isAbrChild = false, abrPreset: TranscodePreset | null = null): Promise<PublishStatus & { error?: unknown }> {
      await checkEngineStale()
      if (engineStale) {
        const error = '引擎程序已重建但宿主仍在运行旧 bridge，请重启宿主服务后再开播'
        note(error, true)
        show({ error })
        return { error }
      }
      const input = $<HTMLInputElement>('input').value.trim()
      if (!input) { show({ error: '请输入输入源' }); return { error: '请输入输入源' } }

      const jobId = genJobId()
      const basePath = $<HTMLInputElement>('path').value.trim() || genPath()
      const path = isAbrChild && abrPreset ? `${basePath}_${abrPreset.id}` : basePath

      const params = buildPublishParams({ input, jobId, path })

      if (isAbrChild && abrPreset) {
        params.videoCodec = abrPreset.videoCodec
        params.audioCodec = abrPreset.audioCodec
        params.videoBitrate = abrPreset.videoBitrate || undefined
        params.width = alignWidth(abrPreset.width) || undefined
        params.height = alignHeight(abrPreset.height) || undefined
        params.fps = abrPreset.fps || undefined
        params.gop = abrPreset.gop || undefined
        params.profile = abrPreset.profile || undefined
        params.filterComplex = buildFilterComplex(cfg, abrPreset.width, abrPreset.height, abrPreset.fps)
        if (params.filterComplex && hasActiveWatermark(cfg.watermark)) {
          const wmImg = resolveWatermarkImage(cfg.watermark)
          if (wmImg) params.watermarkImage = wmImg
        }
      }

      let result: PublishStatus
      if (!isAbrChild && cfg.overlay.enabled) {
        const overlayUrl = resolveOverlayUrl(cfg.overlay, window.location.origin)
        if (!overlayUrl) {
          const error = '已启用外部包装模式，但未填写包装页面 URL'
          note(error, true)
          show({ error })
          return { error }
        }
        currentJobKind = 'compose'
        result = await call<PublishStatus>('xmedia.compose.start', {
          input,
          overlayUrl,
          jobId,
          path,
          width: params.width ?? 1280,
          height: params.height ?? 720,
          fps: params.fps ?? 30,
          gop: params.gop ?? 60,
          bitrateKbps: Number(params.videoBitrate) || 2500,
          videoCodec: typeof params.videoCodec === 'string' ? params.videoCodec : undefined,
          overlayVisible: cfg.overlay.visible,
          data: buildOverlayDataPayload(cfg.overlay),
          ...(cfg.record.enabled ? {
            record: true,
            recordFormat: cfg.record.format,
            recordSegmentDuration: cfg.record.segmentDuration,
            recordMaxDuration: cfg.record.maxDuration || undefined,
          } : {}),
          ...(cfg.record.backupEnabled && cfg.record.backupOut?.trim() ? {
            backupOut: cfg.record.backupOut.trim(),
          } : {}),
        })
      } else {
        if (!isAbrChild) currentJobKind = 'publish'
        result = await call<PublishStatus>('xmedia.publish.start', params)
      }
      if (result && !result.error && result.jobId) {
        if (!isAbrChild) {
          currentJobId = result.jobId
          if (result.viewers) {
            viewers = result.viewers
            renderUrls()
          }
        } else {
          currentMultiJobIds.push(result.jobId)
        }
      }
      show(result)
      return result as PublishStatus & { error?: unknown }
    }

    function playHls(text: string, isError: boolean, _keepLoop = false): void {
      watchSeq += 1
      if (whep) { void whep.close(); whep = null }
      if (hlsHandle) { hlsHandle.dispose(); hlsHandle = null }
      note(text, isError)
      pushSystemEvent('live', 'HLS', '切换至 HLS 播放', viewers?.path || '')
      const video = freshVideo()
      if (!viewers?.hls) { note('HLS 地址尚未就绪', true); return }
      hlsHandle = startHls(viewers.hls, video, (err) => {
        note(`HLS 加载失败: ${err}`, true)
      })
    }

    function watchHls(): void {
      if (!viewers) { note('观看地址尚未就绪', true); return }
      wantPlaying = true
      stopViewer()
      if (!isHlsSupported()) { note('此浏览器不支持 HLS 播放', true); return }
      playHls(`HLS 播放（hls.js / 原生，延迟高于 WHEP）· ${viewers.hls ?? ''} · 若提示无流，请先重新「开播」`, false)
    }

    async function ensurePublishing(): Promise<{ running: boolean; reason?: string; auto?: boolean }> {
      const statusVerb = currentJobKind === 'compose' ? 'xmedia.compose.status' : 'xmedia.publish.status'
      const status = await call<PublishStatus>(statusVerb, jobParam())
      if (status && !status.error && status.running) return { running: true }
      if (!$<HTMLInputElement>('input').value.trim()) {
        return { running: false, reason: '请先填输入源再点「开播」。' }
      }
      note('当前无活跃流，正在自动重新发布输入源…', false)
      const result = await startPublish()
      if (!result || result.error) {
        return { running: false, reason: `自动发布失败: ${JSON.stringify(result?.error ?? result)}` }
      }
      pushStudioEvent('live', 'LIVE', '自动重推已启动', result.viewers?.path || '')
      return { running: true, auto: true }
    }

    async function watch(path?: string, isAutoRepublish = false): Promise<boolean> {
      const seq = ++watchSeq
      const live = (): boolean => seq === watchSeq
      wantPlaying = true
      watchingBusy = true
      try {
        const external = typeof path === 'string' && path !== ''
        if (external) {
          const v = await call<ViewersInfo>('xmedia.publish.viewers', { path })
          if (!v || v.error) { note(`观看地址获取失败: ${JSON.stringify(v?.error ?? v)}`, true); return false }
          viewers = v
          renderUrls()
        }
        if (!viewers) { note('观看地址尚未就绪', true); return false }
        stopViewer()

        let ready: { running: boolean; reason?: string; auto?: boolean } = { running: true }
        if (!external) {
          ready = await ensurePublishing()
          if (!ready.running) { note(ready.reason ?? '未开播', true); return false }
        }
        note(`等待首帧并连接 WHEP… ${viewers.whep ?? ''}`, false)

        const deadline = Date.now() + 12000
        const startGrace = ready.auto ? Date.now() + 3000 : 0
        let detail = ''
        while (Date.now() < deadline && live()) {
          try {
            const handle = await startWhep(viewers.whep ?? '', $<HTMLVideoElement>('video'), { audio: false })
            if (!live()) { void handle.close(); return false }
            whep = handle
            consecutiveAutoRepublishFailures = 0
            note(`直播中（低延迟，媒体直连 MediaMTX）· ${viewers.path ?? path ?? ''}${ready.auto ? ' · 已自动重启发布' : ''}`, false)
            pushSystemEvent('live', 'WHEP', 'WHEP 已连接', viewers.path ?? path ?? '')
            const observed = handle
            void waitForFrames($<HTMLVideoElement>('video'), 12000, () => live() && whep === observed).then((ok) => {
              if (ok || !live() || whep !== observed) return
              note('已连接但迟迟未出现画面（>12s）：请确认浏览器允许本地 WebRTC/UDP。', true)
            })
            return true
          } catch (e) {
            whep = null
            detail = e instanceof Error ? e.message : String(e)
            if (!/no stream/i.test(detail)) break
            if (external) break
            const statusVerb = currentJobKind === 'compose' ? 'xmedia.compose.status' : 'xmedia.publish.status'
            const status = await call<PublishStatus>(statusVerb, jobParam())
            if (!live()) return false
            if ((!status || status.error || !status.running) && Date.now() >= startGrace) {
              detail = '推流已结束（片源播完）'
              break
            }
            note(`等待首帧到达 MediaMTX… ${detail}`, false)
            await wait(400)
          }
        }
        if (!live()) return false
        const streamEnded = /推流已结束|播完/.test(detail)
        if ((isHlsSupported() || nativeHlsSupported()) && !streamEnded) {
          consecutiveAutoRepublishFailures = 0
          playHls(`${external ? 'WHEP 失败' : 'WHEP 无可用流'}：${detail} · 自动回退 HLS（hls.js / 原生）· ${viewers.hls ?? ''}`, false, true)
          return true
        }
        if (streamEnded && loopIntent && !external) {
          consecutiveAutoRepublishFailures += 1
          if (isAutoRepublish || consecutiveAutoRepublishFailures >= 2) {
            if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
            note('片源过短或推流在首帧接通前已结束，已停止自动重推。请更换较长片源或检查输入源后重新「开播」。', true)
            return false
          }
        }
        const hint = external ? '该路径可能已断开。' : '片源播完后 MediaMTX 会移除该 path，请重新点「开播」。'
        note(`WHEP 无可用流/失败：${detail}。${hint}`, true)
        return false
      } finally {
        watchingBusy = false
      }
    }

    const setBadge = (text: string, kind: string): void => {
      const badge = el.querySelector('#live-badge')
      if (badge) { badge.className = 'badge ' + kind; badge.textContent = text }
    }

    const renderPublishState = (value: PublishStatus | null): void => {
      if (!value) { setBadge('状态未知', 'fail'); $('live-metric').textContent = ''; return }
      if (value.input && !$<HTMLInputElement>('input').value.trim()) $<HTMLInputElement>('input').value = value.input
      if (value.error) {
        const errMsg = typeof value.error === 'string' ? value.error : JSON.stringify(value.error)
        const cancelled = /cancel/i.test(errMsg)
        setBadge(cancelled ? '已取消' : (value.done ? '失败' : '异常'), cancelled ? 'cancel' : 'fail')
        $('live-progress').style.width = `${value.progress ?? 0}%`
        $('live-metric').textContent = cancelled
          ? `${((value.elapsedMs ?? 0) / 1000).toFixed(1)}s · 已取消`
          : `${((value.elapsedMs ?? 0) / 1000).toFixed(1)}s · ${errMsg}`
        $('stop').style.display = value.running ? '' : 'none'
        $('live-codec').style.display = 'none'
        updateCharts(null)
        return
      }
      const phase = value.running ? '直播中' : value.done ? (value.ok ? '已完成' : '失败') : '未开播'
      if (value.running && playbackError) setBadge('画面未接通', 'fail')
      else setBadge(phase, value.running ? 'done' : value.done ? (value.ok ? 'done' : 'fail') : 'cancel')
      $('live-progress').style.width = `${value.progress ?? 0}%`
      $('live-metric').textContent = value.running
        ? `进度 ${value.progress ?? 0}% · ${((value.elapsedMs ?? 0) / 1000).toFixed(1)}s · ${value.videoCodec || '—'}`
        : value.done ? `${((value.elapsedMs ?? 0) / 1000).toFixed(1)}s · ${value.videoCodec || ''}` : ''
      $('stop').style.display = value.running ? '' : 'none'
      const codecBadge = $('live-codec')
      if (value.videoCodec) {
        codecBadge.style.display = ''
        codecBadge.textContent = `${value.videoCodec} ${value.width ? `· ${value.width}×${value.height ?? ''}` : ''} ${value.fps ? `· ${value.fps}fps` : ''}`
        codecBadge.className = 'badge ' + (value.running ? 'run' : 'done')
      }
      updateCharts(value)
    }

    const refreshPublish = async (): Promise<PublishStatus | null> => {
      if (currentJobKind === 'external') {
        const activePath = viewers?.path || ''
        if (!activePath) {
          renderPublishState({ running: false, done: false })
          if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
          return null
        }
        const stats = await call<{ online?: boolean; inboundBytes?: number; outboundBytes?: number; readerCount?: number }>('xmedia.media.stats', { path: activePath })
        if (stats?.online) {
          setBadge(playbackError ? '画面未接通' : '直播中（在线接管）', playbackError ? 'fail' : 'done')
          $('live-progress').style.width = '100%'
          $('live-metric').textContent = `在线接管 · ${activePath} · 观看 ${stats.readerCount ?? 0}`
          $('stop').style.display = ''
          $('live-codec').style.display = 'none'
          const synthetic: PublishStatus = {
            kind: 'external',
            jobId: currentJobId ?? `mtx:${activePath}`,
            running: true,
            done: false,
            ok: true,
            viewers: viewers ?? { path: activePath },
          }
          updateCharts(synthetic)
          return synthetic
        }
        setBadge('已下线', 'cancel')
        $('live-progress').style.width = '0%'
        $('live-metric').textContent = `${activePath} · 已下线`
        $('stop').style.display = 'none'
        if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
        updateCharts(null)
        return { kind: 'external', running: false, done: true, ok: true }
      }
      const statusVerb = currentJobKind === 'compose' ? 'xmedia.compose.status' : 'xmedia.publish.status'
      const value = await call<PublishStatus>(statusVerb, jobParam())
      if (!value) {
        renderPublishState(value)
        return value
      }
      // Ignore offline local-file transcodes (e.g. started from monitor view)
      // so they never hijack the live studio player or state.
      if (currentJobKind === 'publish' && value.output && !isLiveOutput(value.output)) {
        if (currentJobId && value.jobId === currentJobId) currentJobId = null
        return null
      }
      const jobPath = value.viewers?.path || poolPathOf(value)
      const watchingOtherLivePath = Boolean(
        viewers?.path && jobPath && jobPath !== '—' && viewers.path !== jobPath && (whep || hlsHandle || lastMtxPaths.has(viewers.path)),
      )
      if (watchingOtherLivePath) {
        if (lastMtxPaths.has(viewers!.path!)) {
          currentJobKind = 'external'
          currentJobId = `mtx:${viewers!.path!}`
        }
        return null
      }
      if (!value.error && value.jobId && (currentJobId !== null || value.running)) {
        currentJobId = value.jobId
      }
      renderPublishState(value)
      if (value.done && !value.ok && !value.running) {
        if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
        note(`推流已中断：${value.error || '编码/写包失败'}。请重新开播。`, true)
        return value
      }
      if (!value.error) {
        if (value.viewers && (value.running || !viewers?.path)) {
          viewers = value.viewers
          renderUrls()
        }
        if (!value.running && value.done && value.ok) {
          if (!loopIntent || currentJobKind !== 'publish') {
            if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
            wantPlaying = false
            stopViewer()
            note(currentJobKind === 'compose' ? '包装合成推流已结束。' : '片源已播完（未开启循环推流）。如需反复播放，请勾选「循环推流」后重新开播。', false)
            return value
          }
          if (watchingBusy || autoRepublishBusy) return value
          autoRepublishBusy = true
          note('片源已播完，自动重新发布并重连画面…', false)
          if (whep) { void whep.close(); whep = null }
          void (async () => { try { await watch(undefined, true) } finally { autoRepublishBusy = false } })()
          return value
        }
        if (!value.running && !value.done && statusTimer !== null) {
          clearInterval(statusTimer); statusTimer = null
        }
      }
      return value
    }

    const restartStatusTimer = (): void => {
      if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
      if (cfg.monitor.enabled) statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
    }

    const ensureMtxReady = async (): Promise<boolean> => {
      const cur = await checkMtx()
      if (cur?.online) return true
      note('步骤 1/3：检测到 MediaMTX 流服务未启动，正在自动拉起…', false)
      $('mtx-detail').textContent = '正在自动拉起流服务…'
      try {
        const res = await call<{ status?: MtxStatus }>('mediamtx.start')
        const st = res?.status ?? null
        renderMtx(st)
        if (st?.online) {
          await refreshViewers()
          note('步骤 2/3：流服务已就绪，正在启动编码推流…', false)
          return true
        }
        const errText = res?.error?.message ?? st?.error ?? 'MediaMTX 启动后未响应'
        note(`自动启动流服务失败：${errText}`, true)
        return false
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        note(`自动启动流服务异常：${msg}`, true)
        return false
      }
    }

    const goLive = async (): Promise<void> => {
      syncLoopIntent()
      consecutiveAutoRepublishFailures = 0
      const input = $<HTMLInputElement>('input').value.trim()
      if (!input) {
        note('请先选择本地视频文件或填写输入流地址', true)
        show({ error: '请输入输入源' })
        return
      }
      if (!(await ensureMtxReady())) return
      const mode = cfg.transcodeMode
      if (mode === 'abr') {
        const ladder = ABR_LADDERS[cfg.abrLadder] ?? ABR_LADDERS['live-standard']!
        const presets = ladder.presets.length ? ladder.presets : cfg.customPresets
        if (presets.length === 0) { show({ error: '请至少选择一个 ABR 预设' }); return }
        currentMultiJobIds = []
        note(`正在启动 ABR ${presets.length} 路编码任务…`, false)
        const results = await Promise.all(presets.map((pid) => {
          const preset = BUILTIN_PRESETS.find((p) => p.id === pid) ?? null
          return startPublish(true, preset)
        }))
        const failed = results.filter((r) => r.error)
        if (failed.length) {
          note(`ABR 启动部分失败: ${failed.map((f) => String(f.error)).join('; ')}`, true)
        } else {
          note(`ABR ${results.length} 路任务已启动，正在接通画面…`, false)
        }
        if (statusTimer === null) statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        await watch()
        void refreshPool()
        void startEnabledRestreams()
      } else {
        const started = await startPublish()
        if (started && !started.error) {
          pushStudioEvent('live', 'LIVE', '开始推流', input)
          if (statusTimer === null) statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
          await watch()
          void startEnabledRestreams()
        }
      }
    }

    const kickMtxPublisher = async (path: string): Promise<void> => {
      if (!path || path === '—') return
      try {
        const res = await call<{ sessions?: Array<{ kind?: string; id?: string; path?: string | null; detail?: string | null }> }>('mediamtx.sessions.list')
        const pubs = (res?.sessions ?? []).filter((s) => s.path === path && /\bpublish\b/i.test(String(s.detail ?? '')))
        for (const s of pubs) {
          if (s.kind && s.id) {
            try { await call('mediamtx.sessions.kick', { kind: s.kind, id: s.id }) } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
    }

    const stopAll = async (): Promise<void> => {
      watchSeq += 1
      wantPlaying = false
      consecutiveAutoRepublishFailures = 0
      $<HTMLInputElement>('loop').checked = false
      syncLoopIntent()
      stopViewer()
      await stopAllRestreams()
      if (currentJobKind === 'external') {
        if (viewers?.path) await kickMtxPublisher(viewers.path)
      } else {
        const jobsToStop = [currentJobId, ...currentMultiJobIds].filter((j): j is string => typeof j === 'string' && j !== '')
        for (const jid of jobsToStop) {
          const stopVerb = jid === currentJobId && currentJobKind === 'compose' ? 'xmedia.compose.stop' : 'xmedia.publish.stop'
          try { await call(stopVerb, { jobId: jid }) } catch { /* ignore */ }
        }
      }
      currentJobId = null
      currentJobKind = 'publish'
      currentMultiJobIds = []
      pushStudioEvent('live', 'STOP', '已停止推流', viewers?.path || '')
      void refreshPublish()
      void refreshPool()
    }

    const copyUrlToClipboard = async (url: string | undefined, btnId: string, label: string): Promise<void> => {
      if (!url) { note(`${label}尚未就绪`, true); return }
      try {
        await navigator.clipboard.writeText(url)
        const btn = $(btnId)
        btn.textContent = '✓ 已复制'
        setTimeout(() => { btn.textContent = label }, 1500)
      } catch {
        note('复制失败：浏览器未授权剪贴板，请展开地址手动复制', true)
      }
    }

    const poolPathOf = (row: PublishStatus): string => {
      try { return new URL(row.output ?? '').pathname.replace(/^\//, '') || '—' }
      catch { return '—' }
    }

    const renderPool = (rows: PublishStatus[] | { error?: unknown }): void => {
      const body = $('pool-body')
      if (!Array.isArray(rows)) {
        lastPoolRows = []
        renderStreamPills()
        body.innerHTML = `<div class="hint" style="padding:12px;color:var(--st-red)">任务池读取失败：${escHtml(JSON.stringify(rows?.error ?? rows))}</div>`
        return
      }
      lastPoolRows = rows
      let channelsChanged = false
      for (const [chId, jid] of Array.from(restreamJobs.entries())) {
        const match = rows.find((r) => r.jobId === jid)
        if (match && !match.running) {
          restreamJobs.delete(chId)
          if (match.done && !match.ok && match.error) {
            restreamErrors.set(chId, String(match.error))
          }
          channelsChanged = true
        }
      }
      if (channelsChanged) renderChannelsPanel()
      renderStreamPills()
      updateRightCount()
      if (rows.length === 0) { body.innerHTML = '<div class="hint" style="padding:12px;text-align:center">暂无任务 —— 点「开播」推一路</div>'; return }
      body.innerHTML = rows.map((r) => {
        const path = poolPathOf(r)
        const jobKind = r.kind === 'compose' ? 'compose' : r.kind === 'external' ? 'external' : 'publish'
        const state = r.running ? (r.paused ? '已暂停' : '直播中') : jobKind === 'external' ? '未就绪' : r.done ? (r.ok ? '已完成' : '失败') : '空闲'
        const kind = r.running ? (r.paused ? 'pause' : 'done') : r.done ? (r.ok ? 'done' : 'fail') : 'cancel'
        const job = String(r.jobId ?? '')
        const short = job.length > 12 ? job.slice(0, 12) + '…' : job
        const inputName = (r.input ?? '').split('/').pop() ?? ''
        let modeLabel = jobKind === 'compose' ? '包装合成' : jobKind === 'external' ? (r.running ? '在线接管' : '流配置') : '单路'
        if (r._abrIndex !== undefined) modeLabel = `ABR-${r._abrIndex + 1}`
        else if (r._isAbrChild) modeLabel = 'ABR子任务'
        const progressText = r.running
          ? (jobKind === 'compose' && typeof r.framesEncoded === 'number' ? `${r.framesEncoded} 帧` : jobKind === 'external' ? `观看 ${r._mtxReaders ?? 0}` : `${r.progress ?? 0}%`)
          : (r.done ? (r.ok ? '已完成' : '失败') : '')
        const specParts = [
          r.videoBitrate ? fmtBitrate(r.videoBitrate) : '',
          r.width && r.height ? `${r.width}×${r.height}` : '',
          r.fps ? `${r.fps}fps` : '',
        ].filter(Boolean)
        const specText = specParts.length ? specParts.join(' · ') : (jobKind === 'external' ? 'MediaMTX 在线流' : '默认参数')
        const isCurrent = currentJobId === job || (jobKind === 'external' && viewers?.path === path)
        return `
          <div class="xm-clip-card" style="flex-direction:column;align-items:stretch;gap:6px">
            <div class="row" style="justify-content:space-between;align-items:center;gap:6px;flex-wrap:nowrap">
              <div class="xm-clip-badges" style="margin:0;flex-wrap:nowrap">
                <span class="badge ${kind}" style="white-space:nowrap">${state}</span>
                <span class="badge pause" style="white-space:nowrap">${modeLabel}</span>
                ${isCurrent ? '<span class="xm-clip-tag" style="white-space:nowrap">当前</span>' : ''}
              </div>
              ${progressText ? `<span class="xm-clip-meta" style="margin:0;white-space:nowrap">${escHtml(progressText)}</span>` : ''}
            </div>
            <div class="xm-clip-title" style="font-family:var(--xm-mono);font-size:12px;word-break:break-all">${escHtml(path)}</div>
            <div class="xm-clip-meta" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml((inputName ? inputName + ' · ' : '') + job)}">${escHtml(inputName || short)} · ${escHtml(specText)}</div>
            ${r.error ? `<div style="font-size:11px;color:var(--st-red);word-break:break-word">⚠ ${escHtml(String(r.error))}</div>` : ''}
            <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
              <button type="button" class="btn ${isCurrent ? 'primary' : ''}" style="white-space:nowrap" data-pool-watch="${escHtml(path)}" data-pool-job="${escHtml(job)}" data-pool-kind="${jobKind}" title="把这一路接到上方画面">▶ 观看</button>
              ${r.running ? `<button type="button" class="btn danger" style="white-space:nowrap" data-pool-stop="${escHtml(job)}" data-pool-kind="${jobKind}" data-pool-path="${escHtml(path)}">■ 停播</button>` : ''}
              ${(!r.running && ((r.done && !r.ok) || r.error)) ? `<button type="button" class="btn cp-diag-btn" style="white-space:nowrap" data-pool-diag="${escHtml(job)}" data-pool-path="${escHtml(path)}" data-pool-err="${escHtml(String(r.error ?? '任务失败'))}">✨ 诊断</button>` : ''}
              <span class="xm-clip-meta" style="margin:0 0 0 auto;font-size:10.5px;white-space:nowrap" title="${escHtml(job)}">${escHtml(short)}</span>
            </div>
          </div>
        `
      }).join('')
    }

    const refreshPool = async (): Promise<void> => {
      try {
        const [pubRes, compRes, evRes, mtxRes] = await Promise.allSettled([
          call<PublishStatus[]>('xmedia.publish.jobs'),
          call<PublishStatus[]>('xmedia.compose.jobs'),
          call<Array<{ type?: string; jobId?: string; ok?: boolean; error?: string }>>('xmedia.events'),
          lastMtxOnline === true
            ? call<{ paths?: Array<{ name: string; ready?: boolean; source?: string | null; readers?: number; record?: boolean }> }>('mediamtx.paths.list')
            : Promise.resolve({ paths: [] }),
        ])
        if (evRes.status === 'fulfilled' && Array.isArray(evRes.value)) {
          for (const ev of evRes.value) {
            if (ev.type === 'PublishDone' || ev.type === 'ComposeDone') {
              const ok = ev.ok === true
              const label = ev.type === 'ComposeDone' ? '合成任务结束' : '推流任务结束'
              pushSystemEvent(ok ? 'live' : 'error', ev.type === 'ComposeDone' ? 'COMPOSE' : 'PUBLISH', label, ev.error || (ev.jobId ?? ''))
            } else if (ev.type === 'PublishPaused') {
              pushSystemEvent('live', 'PUBLISH', '推流任务已暂停', ev.jobId ?? '')
            } else if (ev.type === 'PublishResumed') {
              pushSystemEvent('live', 'PUBLISH', '推流任务已恢复', ev.jobId ?? '')
            }
          }
        }
        if (pubRes.status === 'rejected' && compRes.status === 'rejected' && mtxRes.status === 'rejected') {
          const msg = pubRes.reason instanceof Error ? pubRes.reason.message : String(pubRes.reason)
          renderPool({ error: msg })
          return
        }
        const pubRows = pubRes.status === 'fulfilled' && Array.isArray(pubRes.value)
          ? pubRes.value
              .filter((r) => isLiveOutput(r.output))
              .map((r) => ({ ...r, kind: 'publish' as const }))
          : []
        const compRows = compRes.status === 'fulfilled' && Array.isArray(compRes.value)
          ? compRes.value.map((r) => ({ ...r, kind: 'compose' as const }))
          : []
        const engineKnownPaths = new Set(
          [...pubRows, ...compRows]
            .map((r) => poolPathOf(r))
            .filter((p) => p !== '—'),
        )
        const mtxPaths = mtxRes.status === 'fulfilled' && Array.isArray(mtxRes.value?.paths) ? mtxRes.value.paths : []
        lastMtxPaths = new Set(mtxPaths.map((p) => p.name).filter((n): n is string => Boolean(n)))
        const extRows: PublishStatus[] = mtxPaths
          .filter((p) => p.name && !engineKnownPaths.has(p.name))
          .map((p) => ({
            kind: 'external' as const,
            jobId: `mtx:${p.name}`,
            running: p.ready === true,
            done: false,
            ok: p.ready === true,
            input: p.source || (p.ready === true ? 'MediaMTX 在线流' : '未就绪路径'),
            output: `rtmp://127.0.0.1:1935/${p.name}`,
            viewers: { path: p.name },
            _mtxReaders: p.readers ?? 0,
            _mtxRecord: p.record === true,
          }))
        renderPool([...pubRows, ...compRows, ...extRows])
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        renderPool({ error: msg })
      }
    }

    $('pool-body').addEventListener('click', async (event) => {
      const target = event.target as HTMLElement | null
      const stopBtn = target?.closest<HTMLButtonElement>('button[data-pool-stop]')
      if (stopBtn) {
        const job = stopBtn.dataset.poolStop ?? ''
        if (stopBtn.dataset.poolKind === 'external') {
          const p = stopBtn.dataset.poolPath ?? ''
          await kickMtxPublisher(p)
          show({ ok: true, kicked: p })
        } else {
          const stopVerb = stopBtn.dataset.poolKind === 'compose' ? 'xmedia.compose.stop' : 'xmedia.publish.stop'
          show(await call(stopVerb, { jobId: job }))
        }
        if (currentJobId === job || (stopBtn.dataset.poolKind === 'external' && viewers?.path === stopBtn.dataset.poolPath)) {
          wantPlaying = false; stopViewer(); currentJobId = null; currentJobKind = 'publish'; void refreshPublish()
        }
        currentMultiJobIds = currentMultiJobIds.filter((j) => j !== job)
        void refreshPool()
        return
      }
      const diagBtn = target?.closest<HTMLButtonElement>('button[data-pool-diag]')
      if (diagBtn) {
        const jid = diagBtn.dataset.poolDiag ?? ''
        const p = diagBtn.dataset.poolPath ?? '—'
        const err = diagBtn.dataset.poolErr ?? '推流任务失败'
        ctx.askCopilot?.(`推流任务失败，请帮我排查：
- 任务 ID：${jid}
- 流路径：${p}
- 错误信息：${err}`, true)
        return
      }
      const watchBtn = target?.closest<HTMLButtonElement>('button[data-pool-watch]')
      if (watchBtn) {
        currentJobId = watchBtn.dataset.poolJob || null
        currentJobKind = watchBtn.dataset.poolKind === 'compose' ? 'compose' : watchBtn.dataset.poolKind === 'external' ? 'external' : 'publish'
        const watchPath = watchBtn.dataset.poolWatch ?? ''
        const v = await call<ViewersInfo>('xmedia.publish.viewers', { path: watchPath })
        if (v && !v.error) { viewers = v; renderUrls() }
        if (statusTimer === null && cfg.monitor.enabled) {
          statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        }
        void watch(watchPath)
        void refreshPublish()
      }
    })

    const syncCustomInputs = (): void => {
      const c = cfg.custom
      const map: Record<string, string | number> = {
        vcodec: c.videoCodec, acodec: c.audioCodec, vbitrate: c.videoBitrate, abitrate: c.audioBitrate,
        width: c.width, height: c.height, fps: c.fps, gop: c.gop, profile: c.profile,
        'ffmpeg-preset': c.preset, 'ffmpeg-tune': c.tune,
      }
      for (const [id, val] of Object.entries(map)) {
        const node = el.querySelector<HTMLInputElement | HTMLSelectElement>('#' + id)
        if (node) node.value = String(val)
      }
    }

    const syncCustomToConfig = (): void => {
      cfg.custom = {
        videoCodec: $<HTMLSelectElement>('vcodec').value,
        audioCodec: $<HTMLSelectElement>('acodec').value,
        videoBitrate: parseInt($<HTMLInputElement>('vbitrate').value, 10) || 0,
        audioBitrate: parseInt($<HTMLInputElement>('abitrate').value, 10) || 0,
        width: parseInt($<HTMLInputElement>('width').value, 10) || 0,
        height: parseInt($<HTMLInputElement>('height').value, 10) || 0,
        fps: parseInt($<HTMLInputElement>('fps').value, 10) || 0,
        gop: parseInt($<HTMLInputElement>('gop').value, 10) || 0,
        profile: $<HTMLSelectElement>('profile').value,
        preset: $<HTMLSelectElement>('ffmpeg-preset').value,
        tune: $<HTMLSelectElement>('ffmpeg-tune').value,
      }
      saveConfig(cfg)
    }

    const toggleWatermarkPanel = (): void => {
      $('wm-panel').style.display = cfg.watermark.enabled ? '' : 'none'
      if (cfg.watermark.enabled) {
        $('wm-image-row').style.display = cfg.watermark.type === 'image' ? '' : 'none'
        $('wm-text-row').style.display = cfg.watermark.type === 'text' ? '' : 'none'
      }
    }

    $('pick-file').addEventListener('click', async () => {
      const result = await call<{ path?: string; error?: { message?: string } }>('xmedia.files.pick')
      // RPC 失败（如宿主无图形会话、缺少文件选择器）必须提示，否则按钮像失灵
      if (result?.error) { show(result); return }
      if (result?.path) {
        $<HTMLInputElement>('input').value = result.path
        $('input').dispatchEvent(new Event('input'))
      } else if (!result || Object.keys(result).length === 0) {
        show({ error: '文件选择没有返回结果，宿主可能未运行或版本过旧，请刷新页面重试' })
      }
    })
    $('input').addEventListener('input', (e) => { cfg.input = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('path').addEventListener('input', (e) => { cfg.path = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('loop').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked
      cfg.loop = checked
      loopIntent = checked
      saveConfig(cfg)
    })

    const CUSTOM_INPUT_IDS = ['vcodec', 'acodec', 'vbitrate', 'abitrate', 'width', 'height', 'fps', 'gop', 'profile', 'ffmpeg-preset', 'ffmpeg-tune']
    el.addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement | HTMLSelectElement
      const id = t.id
      if (id === 'transcode-mode') {
        cfg.transcodeMode = t.value as LiveConfig['transcodeMode']
        saveConfig(cfg)
        renderTranscodePanel(cfg)
        toggleWatermarkPanel()
        $('abr-detail').innerHTML = renderABRDetail(cfg)
        syncCustomInputs()
        $('preset-detail').innerHTML = renderPresetDetail(cfg)
      } else if (id === 'preset-select') {
        cfg.selectedPreset = t.value
        cfg = applyPreset(cfg, t.value)
        saveConfig(cfg)
        $('preset-detail').innerHTML = renderPresetDetail(cfg)
        syncCustomInputs()
      } else if (id === 'abr-ladder') {
        cfg.abrLadder = t.value
        $('abr-custom-row').style.display = t.value === 'custom' ? '' : 'none'
        saveConfig(cfg)
        $('abr-detail').innerHTML = renderABRDetail(cfg)
      } else if (CUSTOM_INPUT_IDS.includes(id)) {
        syncCustomToConfig()
      } else if (t.matches('.abr-preset-check')) {
        const presetId = t.dataset.preset ?? ''
        if ((t as HTMLInputElement).checked) {
          if (!cfg.customPresets.includes(presetId)) cfg.customPresets.push(presetId)
        } else {
          cfg.customPresets = cfg.customPresets.filter((p) => p !== presetId)
        }
        saveConfig(cfg)
        $('abr-detail').innerHTML = renderABRDetail(cfg)
      }
    })

    $('wm-enabled').addEventListener('change', (e) => { cfg.watermark.enabled = (e.target as HTMLInputElement).checked; saveConfig(cfg); toggleWatermarkPanel() })
    $('wm-type').addEventListener('change', (e) => { cfg.watermark.type = (e.target as HTMLSelectElement).value as 'image' | 'text'; saveConfig(cfg); toggleWatermarkPanel() })
    $('wm-image').addEventListener('input', (e) => { cfg.watermark.imageUrl = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('wm-text').addEventListener('input', (e) => { cfg.watermark.text = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('wm-fontsize').addEventListener('input', (e) => { cfg.watermark.fontSize = parseInt((e.target as HTMLInputElement).value, 10) || 24; saveConfig(cfg) })
    $('wm-color').addEventListener('input', (e) => { cfg.watermark.fontColor = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('wm-opacity').addEventListener('input', (e) => { cfg.watermark.opacity = parseFloat((e.target as HTMLInputElement).value) || 0.8; saveConfig(cfg) })
    $('wm-position').addEventListener('change', (e) => { cfg.watermark.position = (e.target as HTMLSelectElement).value; saveConfig(cfg) })
    $('wm-margin').addEventListener('input', (e) => { cfg.watermark.margin = parseInt((e.target as HTMLInputElement).value, 10) || 0; saveConfig(cfg) })

    $('auth-enabled').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked
      cfg.auth.enabled = checked
      saveConfig(cfg)
      const inner = el.querySelector<HTMLElement>('#auth-panel-inner')
      if (inner) inner.style.display = checked ? '' : 'none'
    })
    $('auth-token').addEventListener('input', (e) => { cfg.auth.token = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('auth-expire').addEventListener('input', (e) => { cfg.auth.tokenExpire = parseInt((e.target as HTMLInputElement).value, 10) || 3600; saveConfig(cfg) })
    $('auth-referer').addEventListener('input', (e) => { cfg.auth.refererWhitelist = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('auth-ip-white').addEventListener('input', (e) => { cfg.auth.ipWhitelist = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('auth-ip-black').addEventListener('input', (e) => { cfg.auth.ipBlacklist = (e.target as HTMLInputElement).value; saveConfig(cfg) })

    const syncLiveRecording = async (enabled: boolean): Promise<void> => {
      const recChk = el.querySelector<HTMLInputElement>('#rec-enabled')
      if (recChk) recChk.checked = enabled
      el.querySelector('#studio-rec-pill')?.classList.toggle('active', enabled)
      const activePath = viewers?.path || ''
      if (!activePath) return
      try {
        const patchRes = await call<{ error?: unknown }>('mediamtx.config.paths.patch', { name: activePath, record: enabled })
        if (patchRes?.error) {
          await call('mediamtx.config.paths.add', { name: activePath, record: enabled })
        }
      } catch {
        await call('mediamtx.config.paths.add', { name: activePath, record: enabled }).catch(() => undefined)
      }
    }
    $('rec-enabled').addEventListener('change', (e) => {
      cfg.record.enabled = (e.target as HTMLInputElement).checked
      saveConfig(cfg)
      void syncLiveRecording(cfg.record.enabled)
      pushStudioEvent('record', 'REC', cfg.record.enabled ? '已开启录制' : '已关闭录制', cfg.record.format)
    })
    $('rec-format').addEventListener('change', (e) => { cfg.record.format = (e.target as HTMLSelectElement).value; saveConfig(cfg) })
    $('rec-seg').addEventListener('input', (e) => { cfg.record.segmentDuration = parseInt((e.target as HTMLInputElement).value, 10) || 10; saveConfig(cfg) })
    $('rec-max').addEventListener('input', (e) => { cfg.record.maxDuration = parseInt((e.target as HTMLInputElement).value, 10) || 0; saveConfig(cfg) })
    $('rec-backup-enabled').addEventListener('change', (e) => { cfg.record.backupEnabled = (e.target as HTMLInputElement).checked; saveConfig(cfg) })
    $('rec-backup-out').addEventListener('input', (e) => { cfg.record.backupOut = (e.target as HTMLInputElement).value; saveConfig(cfg) })

    $('retry-enabled').addEventListener('change', (e) => { cfg.retry.enabled = (e.target as HTMLInputElement).checked; saveConfig(cfg) })
    $('retry-max').addEventListener('input', (e) => { cfg.retry.maxRetries = parseInt((e.target as HTMLInputElement).value, 10) || 3; saveConfig(cfg) })
    $('retry-interval').addEventListener('input', (e) => { cfg.retry.retryInterval = parseInt((e.target as HTMLInputElement).value, 10) || 5; saveConfig(cfg) })
    $('retry-webhook').addEventListener('input', (e) => { cfg.retry.alertWebhook = (e.target as HTMLInputElement).value; saveConfig(cfg) })

    $('mon-enabled').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked
      cfg.monitor.enabled = checked
      saveConfig(cfg)
      $('charts').style.display = checked ? 'grid' : 'none'
    })
    $('mon-interval').addEventListener('input', (e) => {
      cfg.monitor.interval = clamp(parseInt((e.target as HTMLInputElement).value, 10) || 2000, 500, 10000)
      saveConfig(cfg)
      restartStatusTimer()
    })

    $('go').addEventListener('click', () => { void goLive() })
    $('stop').addEventListener('click', () => { void stopAll() })
    $('hls').addEventListener('click', watchHls)
    $('copy').addEventListener('click', () => { void copyUrlToClipboard(viewers?.whep, 'copy', '复制 WHEP') })
    $('copy-srt-pub').addEventListener('click', () => { void copyUrlToClipboard(viewers?.srtPublish, 'copy-srt-pub', '复制 SRT 推流') })
    $('copy-srt-read').addEventListener('click', () => { void copyUrlToClipboard(viewers?.srtRead, 'copy-srt-read', '复制 SRT 拉流') })
    $('mtx-check').addEventListener('click', async () => { show(await checkMtx()) })
    $('mtx-start').addEventListener('click', async () => {
      $('mtx-detail').textContent = '正在启动流服务…'
      try {
        const value = await call<{ status?: MtxStatus }>('mediamtx.start')
        renderMtx(value?.status ?? null)
        note('流服务已就绪，点「开播」即可推流', false)
        await refreshViewers()
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        $('mtx-detail').textContent = msg.slice(0, 160)
        note('流服务启动失败', true)
      }
    })

    const syncQuickPresetChips = (activeKey: string): void => {
      el.querySelectorAll<HTMLButtonElement>('button[data-quick-preset]').forEach((b) => {
        b.classList.toggle('active', b.dataset.quickPreset === activeKey)
      })
    }
    el.querySelectorAll<HTMLButtonElement>('button[data-quick-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.quickPreset ?? ''
        cfg.transcodeMode = 'preset'
        if (key === 'smooth') {
          cfg.selectedPreset = '720p'
          cfg = applyPreset(cfg, '720p')
          cfg.loop = false
          cfg.record.enabled = false
        } else if (key === 'hd-rec') {
          cfg.selectedPreset = '1080p'
          cfg = applyPreset(cfg, '1080p')
          cfg.loop = false
          cfg.record.enabled = true
        } else if (key === 'loop-test') {
          cfg.selectedPreset = '480p'
          cfg = applyPreset(cfg, '480p')
          cfg.loop = true
          cfg.record.enabled = false
        }
        loopIntent = cfg.loop
        $<HTMLInputElement>('loop').checked = cfg.loop
        const recChk = el.querySelector<HTMLInputElement>('#rec-enabled')
        if (recChk) recChk.checked = cfg.record.enabled
        el.querySelector('#studio-rec-pill')?.classList.toggle('active', cfg.record.enabled)
        saveConfig(cfg)
        renderTranscodePanel(cfg)
        syncCustomInputs()
        syncQuickPresetChips(key)
        note(`已应用快捷预设：${btn.textContent?.trim() ?? key}`, false)
      })
    })

    ctx.on<{ path?: string }>('xmedia:watch', ({ path }) => {
      if (!path) return
      const matched = lastPoolRows.find((r) => poolPathOf(r) === path || r.viewers?.path === path)
      if (matched) {
        currentJobId = matched.jobId ?? null
        currentJobKind = matched.kind === 'compose' ? 'compose' : matched.kind === 'external' ? 'external' : 'publish'
      } else {
        currentJobId = null
        currentJobKind = 'external'
      }
      renderStreamPills()
      if (statusTimer === null && cfg.monitor.enabled) {
        statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
      }
      void (async () => {
        await watch(path)
        await refreshPublish()
      })()
    })

    ctx.on<{ input?: string; path?: string; autoStart?: boolean }>('xmedia:use-input', ({ input, path, autoStart }) => {
      if (typeof input === 'string' && input.trim() !== '') {
        cfg.input = input.trim()
        $<HTMLInputElement>('input').value = cfg.input
      }
      if (typeof path === 'string' && path.trim() !== '') {
        cfg.path = path.trim()
        $<HTMLInputElement>('path').value = cfg.path
      }
      saveConfig(cfg)
      note(`已载入输入源：${cfg.input}，点「▶ 开播」即可推流`, false)
      if (autoStart) void goLive()
    })

    const drawer = el.querySelector<HTMLElement>('#studio-settings-drawer')
    $('studio-settings-btn').addEventListener('click', () => { drawer?.classList.add('open') })
    $('studio-settings-close').addEventListener('click', () => { drawer?.classList.remove('open') })
    drawer?.addEventListener('click', (e) => {
      if (e.target === drawer) drawer.classList.remove('open')
    })

    const ovQuickToggle = $('studio-ov-quick-toggle')
    ovQuickToggle.addEventListener('click', () => {
      if (!cfg.overlay.enabled) {
        cfg.overlay.enabled = true
        cfg.overlay.visible = true
      } else {
        cfg.overlay.visible = !cfg.overlay.visible
      }
      saveConfig(cfg)
      ovQuickToggle.classList.toggle('active', cfg.overlay.enabled && cfg.overlay.visible)
      renderOverlayPanel(cfg)
      updateRightCount()
      void pushOverlayCommand('visible', { visible: cfg.overlay.visible })
    })

    el.querySelectorAll<HTMLButtonElement>('button[data-studio-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn.dataset.studioMode ?? 'live') as 'live' | 'monitor' | 'urls' | 'tips'
        el.querySelectorAll<HTMLButtonElement>('button[data-studio-mode]').forEach((b) => {
          b.classList.toggle('active', b.dataset.studioMode === mode)
        })
        $('studio-pane-monitor').style.display = mode === 'monitor' ? '' : 'none'
        $('studio-pane-urls').style.display = mode === 'urls' ? '' : 'none'
        $('studio-pane-tips').style.display = mode === 'tips' ? '' : 'none'
        if (mode === 'monitor') requestAnimationFrame(resizeAllCharts)
      })
    })

    el.querySelectorAll<HTMLButtonElement>('button[data-studio-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const viewId = btn.dataset.studioJump
        if (viewId) ctx.activate(viewId)
      })
    })

    el.querySelectorAll<HTMLButtonElement>('button[data-right-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = (btn.dataset.rightTab ?? 'overlay') as 'overlay' | 'channels' | 'pool' | 'events'
        rightTab = tab
        el.querySelectorAll<HTMLButtonElement>('button[data-right-tab]').forEach((b) => {
          b.classList.toggle('active', b.dataset.rightTab === tab)
        })
        $('studio-tab-overlay').style.display = tab === 'overlay' ? '' : 'none'
        $('studio-tab-channels').style.display = tab === 'channels' ? '' : 'none'
        $('studio-tab-pool').style.display = tab === 'pool' ? '' : 'none'
        $('studio-tab-events').style.display = tab === 'events' ? '' : 'none'
        updateRightCount()
      })
    })

    $('studio-tl-10m').addEventListener('click', () => {
      tlWindowMin = 10
      $('studio-tl-10m').classList.add('primary')
      $('studio-tl-30m').classList.remove('primary')
      renderTimeline()
    })
    $('studio-tl-30m').addEventListener('click', () => {
      tlWindowMin = 30
      $('studio-tl-30m').classList.add('primary')
      $('studio-tl-10m').classList.remove('primary')
      renderTimeline()
    })
    $('studio-tl-clear').addEventListener('click', () => {
      studioEvents = []
      renderTimeline()
    })
    $('studio-events-clear').addEventListener('click', () => {
      systemEvents = []
      renderEventsList()
      updateRightCount()
    })

    el.querySelectorAll<HTMLButtonElement>('button[data-tl-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.tlAction ?? ''
        if (act === 'blue+1') {
          cfg.overlay = adjustOverlayScore(cfg.overlay, 'blue', 1)
          saveConfig(cfg)
          renderOverlayPanel(cfg)
          pushStudioEvent('score', 'SCORE', `${cfg.overlay.blueTeam} +1 (${cfg.overlay.blueScore}:${cfg.overlay.redScore})`, cfg.overlay.matchTitle)
          void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
        } else if (act === 'red+1') {
          cfg.overlay = adjustOverlayScore(cfg.overlay, 'red', 1)
          saveConfig(cfg)
          renderOverlayPanel(cfg)
          pushStudioEvent('score', 'SCORE', `${cfg.overlay.redTeam} +1 (${cfg.overlay.blueScore}:${cfg.overlay.redScore})`, cfg.overlay.matchTitle)
          void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
        } else if (act === 'toggle-vis') {
          cfg.overlay.visible = !cfg.overlay.visible
          saveConfig(cfg)
          ovQuickToggle.classList.toggle('active', cfg.overlay.enabled && cfg.overlay.visible)
          renderOverlayPanel(cfg)
          updateRightCount()
          void pushOverlayCommand('visible', { visible: cfg.overlay.visible })
        } else if (act === 'push-data') {
          void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
        } else if (act === 'play-anim') {
          cfg.overlay.visible = true
          saveConfig(cfg)
          ovQuickToggle.classList.toggle('active', cfg.overlay.enabled && cfg.overlay.visible)
          void pushOverlayCommand('action', { action: 'play' })
        } else if (act === 'stop-anim') {
          cfg.overlay.visible = false
          saveConfig(cfg)
          ovQuickToggle.classList.toggle('active', cfg.overlay.enabled && cfg.overlay.visible)
          void pushOverlayCommand('action', { action: 'stop' })
        } else if (act === 'bookmark') {
          pushStudioEvent('bookmark', 'MARK', '人工打点标记', `${viewers?.path || '主画面'} · ${cfg.overlay.blueScore}:${cfg.overlay.redScore}`)
        } else if (act === 'toggle-rec') {
          cfg.record.enabled = !cfg.record.enabled
          saveConfig(cfg)
          void syncLiveRecording(cfg.record.enabled)
          pushStudioEvent('record', 'REC', cfg.record.enabled ? '已开启录制' : '已关闭录制', cfg.record.format)
        }
      })
    })

    $('studio-refresh-pool').addEventListener('click', () => { void refreshPool() })
    $('studio-stream-pills').addEventListener('click', (e) => {
      const pill = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-stream-path]')
      if (!pill) return
      const watchPath = pill.dataset.streamPath ?? ''
      const jobId = pill.dataset.streamJob ?? ''
      const isRunning = pill.dataset.streamRunning === '1'
      if (!watchPath || watchPath === '—') return
      currentJobId = jobId || null
      currentJobKind = pill.dataset.streamKind === 'compose' ? 'compose' : pill.dataset.streamKind === 'external' ? 'external' : 'publish'
      renderStreamPills()
      void (async () => {
        const v = await call<ViewersInfo>('xmedia.publish.viewers', { path: watchPath })
        if (v && !v.error) { viewers = v; renderUrls() }
        if (!isRunning) {
          wantPlaying = false
          if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
          stopViewer()
          setBadge('未就绪', 'cancel')
          $('live-progress').style.width = '0%'
          $('live-metric').textContent = `${watchPath} · 未就绪`
          $('stop').style.display = 'none'
          note(`${watchPath} 当前未就绪或已结束，无可用画面。`, false)
          return
        }
        if (statusTimer === null && cfg.monitor.enabled) {
          statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        }
        await watch(watchPath)
        await refreshPublish()
      })()
    })

    const updateTlClock = (): void => {
      const clk = el.querySelector('#studio-tl-clock')
      if (clk) clk.textContent = fmtClock(Date.now())
    }
    updateTlClock()
    setInterval(updateTlClock, 1000)

    toggleWatermarkPanel()
    syncCustomInputs()
    initCharts()
    renderTimeline()
    renderEventsList()
    renderStreamPills()
    updateRightCount()

    const isLiveVisible = (): boolean =>
      document.visibilityState === 'visible' && ctx.activeView?.() === 'live'

    const resizeAllCharts = (): void => {
      for (const ch of Object.values(charts)) ch.resize()
    }

    const ensureActivePlayback = (): void => {
      if (watchingBusy || !wantPlaying || !viewers?.path) return
      const video = el.querySelector<HTMLVideoElement>('#video')
      if (whep) {
        const st = whep.pc?.connectionState
        const ice = whep.pc?.iceConnectionState
        if (st === 'failed' || st === 'closed' || st === 'disconnected' || ice === 'failed' || ice === 'closed' || ice === 'disconnected') {
          void watch(viewers.path)
          return
        }
        if (video && video.paused && video.srcObject) {
          void video.play().catch(() => {
            if (viewers?.path) void watch(viewers.path)
          })
        }
        return
      }
      if (hlsHandle) {
        if (video && video.paused) {
          void video.play().catch(() => undefined)
        }
        return
      }
      if (lastMtxPaths.has(viewers.path)) {
        void watch(viewers.path)
      }
    }

    const initialize = async (): Promise<void> => {
      await checkMtx()
      await refreshViewers()
      await refreshPool()
      syncLoopIntent()
      const status = await refreshPublish()
      if (status && !status.error && status.running) {
        if (statusTimer === null) statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        await watch()
      } else {
        const firstLive = lastPoolRows.find((r) => r.running)
        if (firstLive) {
          currentJobId = firstLive.jobId ?? null
          currentJobKind = firstLive.kind === 'compose' ? 'compose' : firstLive.kind === 'external' ? 'external' : 'publish'
          const watchPath = poolPathOf(firstLive)
          if (statusTimer === null && cfg.monitor.enabled) {
            statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
          }
          renderStreamPills()
          if (watchPath && watchPath !== '—') {
            const v = await call<ViewersInfo>('xmedia.publish.viewers', { path: watchPath })
            if (v && !v.error) { viewers = v; renderUrls() }
            await watch(watchPath)
            await refreshPublish()
          }
        }
      }
      setInterval(() => {
        if (isLiveVisible()) void checkMtx()
      }, 5000)
      setInterval(() => {
        if (isLiveVisible()) void refreshPool()
      }, 2500)
      ctx.on<{ id?: string }>('xmedia:view-activated', ({ id }) => {
        if (id === 'live') {
          void checkMtx()
          void refreshPool()
          requestAnimationFrame(() => {
            resizeAllCharts()
            ensureActivePlayback()
          })
        }
      })
      document.addEventListener('visibilitychange', () => {
        if (isLiveVisible()) {
          void checkMtx()
          void refreshPool()
          ensureActivePlayback()
        }
      })
    }

    void initialize()
  },
}

export default plugin
