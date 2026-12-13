// live-config.ts — Pure configuration types, presets, filter builders, and param assembly for Live Studio.
import { DEFAULT_OVERLAY_CONFIG, normalizeOverlayConfig, type OverlayConfig } from './overlay-state.js'

export interface TranscodePreset {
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

export interface LiveConfig {
  input: string
  path: string
  loop: boolean
  autoProxy: boolean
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

export interface ViewersInfo {
  path?: string
  publish?: string
  whep?: string
  hls?: string
  srtPublish?: string
  srtRead?: string
}

export interface PublishStatus {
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

export interface MtxStatus {
  online?: boolean
  managed?: boolean
  api?: string
  pid?: number
  error?: string
}

export const BUILTIN_PRESETS: TranscodePreset[] = [
  { id: 'passthrough', name: '直通 (无转码)', videoCodec: 'copy', audioCodec: 'copy', videoBitrate: 0, audioBitrate: 0, width: 0, height: 0, fps: 0, gop: 0, profile: '', desc: '原封不动转发，适合已是标准编码的源' },
  { id: '4k-hevc', name: '4K 超清 (HEVC)', videoCodec: 'hevc', audioCodec: 'aac', videoBitrate: 18000, audioBitrate: 192, width: 3840, height: 2160, fps: 30, gop: 60, profile: 'main', desc: '4K HEVC 硬编，18 Mbps，推荐搭配伴生 _proxy 监看' },
  { id: '1080p', name: '1080p 高清', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 5000, audioBitrate: 128, width: 1920, height: 1080, fps: 30, gop: 60, profile: 'high', desc: '主流高清，5 Mbps，适合 PC/TV' },
  { id: '720p', name: '720p 标清', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 2500, audioBitrate: 128, width: 1280, height: 720, fps: 30, gop: 60, profile: 'high', desc: '移动端首选，2.5 Mbps' },
  { id: '480p', name: '480p 流畅', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 1000, audioBitrate: 96, width: 896, height: 480, fps: 30, gop: 60, profile: 'main', desc: '弱网兜底，1 Mbps（128 字节对齐）' },
  { id: '360p', name: '360p 极速', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 500, audioBitrate: 64, width: 640, height: 360, fps: 25, gop: 50, profile: 'baseline', desc: '最低带宽，500 Kbps' },
  { id: 'audio-only', name: '纯音频', videoCodec: 'none', audioCodec: 'aac', videoBitrate: 0, audioBitrate: 128, width: 0, height: 0, fps: 0, gop: 0, profile: '', desc: '仅转码音频，适合电台/播客' },
]

export const ABR_LADDERS: Record<string, { name: string; presets: string[]; desc: string }> = {
  'live-standard': { name: '标准直播阶梯 (3档)', presets: ['1080p', '720p', '480p'], desc: '覆盖 PC/移动/弱网，最常用配置' },
  'live-full': { name: '全阶梯 (5档)', presets: ['1080p', '720p', '480p', '360p', 'audio-only'], desc: '最大兼容性，含纯音频兜底' },
  'mobile-first': { name: '移动优先 (3档)', presets: ['720p', '480p', '360p'], desc: '移动端为主，省带宽' },
  'custom': { name: '自定义阶梯', presets: [], desc: '手动勾选预设组合' },
}

export const WATERMARK_POSITIONS = [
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

export const DEFAULT_CONFIG: LiveConfig = {
  input: '',
  path: '',
  loop: false,
  autoProxy: false,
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

export const STORAGE_KEY = 'xmedia:live:config'

export const fmtBitrate = (kbps: number): string => (kbps >= 1000 ? (kbps / 1000).toFixed(1) + ' Mbps' : kbps + ' Kbps')
export const fmtResolution = (w: number, h: number): string => (w && h ? `${w}×${h}` : '—')
export const genJobId = (): string => globalThis.crypto?.randomUUID?.() ?? `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
export const genPath = (): string => `live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
export const isLiveOutput = (output?: string): boolean => typeof output === 'string' && /^[a-z][a-z0-9+.-]*:\/\//i.test(output)
export const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
export const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v))

export function poolPathOf(row: Pick<PublishStatus, 'output' | 'viewers'>): string {
  try {
    const p = new URL(row.output ?? '').pathname.replace(/^\//, '')
    if (p) return p
  } catch { /* ignore */ }
  return row.viewers?.path || '—'
}

export function loadConfig(): LiveConfig {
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

export function saveConfig(cfg: LiveConfig): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)) } catch { /* ignore */ }
}

export function applyPreset(cfg: LiveConfig, presetId: string): LiveConfig {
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
export function alignWidth(w: number): number {
  return w > 0 ? Math.max(128, Math.round(w / 128) * 128) : 0
}

export function alignHeight(h: number): number {
  return h > 0 ? Math.max(8, Math.round(h / 8) * 8) : 0
}

export function buildScaleFilter(outputWidth: number, outputHeight: number): string {
  const w = alignWidth(outputWidth)
  const h = alignHeight(outputHeight)
  if (w > 0 && h > 0) {
    return `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`
  }
  if (w > 0) return `scale=${w}:-2`
  if (h > 0) return `scale=-2:${h}`
  return ''
}

export function hasActiveWatermark(wm: LiveConfig['watermark']): boolean {
  if (!wm.enabled) return false
  if (wm.type === 'image') return wm.imageUrl.trim() !== ''
  if (wm.type === 'text') return wm.text.trim() !== ''
  return false
}

export function renderTextWatermarkDataUrl(wm: LiveConfig['watermark']): string {
  const text = wm.text.trim()
  if (!text || typeof document === 'undefined') return ''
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

export function resolveWatermarkImage(wm: LiveConfig['watermark']): string {
  if (!hasActiveWatermark(wm)) return ''
  if (wm.type === 'image') return wm.imageUrl.trim()
  return renderTextWatermarkDataUrl(wm)
}

export function buildFilterComplex(cfg: LiveConfig, outputWidth: number, outputHeight: number, outputFps = 0): string {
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

export function buildPublishParams(
  cfg: LiveConfig,
  baseParams: { input: string; jobId: string; path: string },
): Record<string, unknown> {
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
      params.profile = preset.profile || undefined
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
    const presets = ladder.presets.length ? ladder.presets : cfg.customPresets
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
  if (cfg.autoProxy) {
    params.autoProxy = true
  }
  return params
}
