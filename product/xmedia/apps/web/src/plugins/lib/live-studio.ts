// Scoped styles & timeline/event state helpers for the 3-column broadcast studio in live.ts.
// Adapts automatically to the host app's light & dark theme tokens (--xm-*).

export type StudioEventKind = 'live' | 'overlay' | 'score' | 'record' | 'bookmark' | 'error'

export interface StudioEvent {
  id: string
  ts: number
  kind: StudioEventKind
  tag: string
  title: string
  detail: string
}

const STYLE_ID = 'xm-live-studio-css'

export function ensureLiveStudioStyles(): void {
  const existing = document.getElementById(STYLE_ID)
  const css = `
    main:has(#view-live.active) {
      padding-bottom: 56px;
    }

    .xm-studio {
      --st-glass: var(--xm-panel);
      --st-glass-soft: var(--xm-panel-soft);
      --st-glass-card: var(--xm-panel-soft);
      --st-border: var(--xm-border);
      --st-border-strong: color-mix(in srgb, var(--xm-border) 55%, var(--xm-text) 25%);
      --st-text: var(--xm-text);
      --st-muted: var(--xm-muted);
      --st-faint: var(--xm-faint);
      --st-accent: var(--xm-accent);
      --st-accent-strong: var(--xm-accent-strong);
      --st-accent-soft: var(--xm-accent-soft);
      --st-amber: var(--xm-warn);
      --st-amber-soft: var(--xm-warn-soft);
      --st-green: var(--xm-ok);
      --st-green-soft: var(--xm-ok-soft);
      --st-red: var(--xm-danger);
      --st-red-soft: var(--xm-danger-soft);
      color: var(--st-text);
    }

    .xm-studio .btn.danger {
      background: var(--st-red-soft);
      border-color: color-mix(in srgb, var(--st-red) 45%, transparent);
      color: var(--st-red);
    }
    .xm-studio .btn.danger:hover {
      filter: brightness(0.96);
    }

    /* Top control bar */
    .xm-st-topbar {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px 14px;
      margin-bottom: 14px;
      background: var(--st-glass);
      border: 1px solid var(--st-border);
      border-radius: 14px;
      box-shadow: var(--xm-shadow);
    }
    .xm-st-toprow {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .xm-st-input-group {
      flex: 1 1 360px;
      min-width: 240px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .xm-st-input-group input { flex: 1; min-width: 0; }
    .xm-st-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .xm-st-subrow {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
    }
    .xm-st-mtx {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    /* 3-Column Studio Grid */
    .xm-st-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.55fr) minmax(220px, 0.85fr) minmax(260px, 1.05fr);
      gap: 14px;
      align-items: stretch;
    }
    @media (max-width: 1220px) {
      .xm-st-grid { grid-template-columns: minmax(0, 1.35fr) minmax(240px, 1fr); }
      .xm-st-col-right { grid-column: 1 / -1; }
    }
    @media (max-width: 840px) {
      .xm-st-grid { grid-template-columns: 1fr; }
    }

    .xm-st-card {
      background: var(--st-glass);
      border: 1px solid var(--st-border);
      border-radius: 14px;
      box-shadow: var(--xm-shadow);
      display: flex;
      flex-direction: column;
      min-width: 0;
      overflow: hidden;
    }
    .xm-st-col-left {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }

    /* Player stage */
    .xm-st-stage {
      position: relative;
      background: #000;
      border: 1px solid var(--st-border);
      border-radius: 14px;
      box-shadow: var(--xm-shadow);
      overflow: hidden;
    }
    .xm-st-hud-top {
      position: absolute;
      top: 10px;
      left: 10px;
      right: 10px;
      z-index: 4;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      pointer-events: none;
    }
    .xm-st-hud-left,
    .xm-st-hud-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      pointer-events: auto;
    }
    .xm-st-pill-dark {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 99px;
      background: rgba(15, 23, 42, 0.72);
      backdrop-filter: blur(8px);
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: #f1f5f9;
      font-size: 11px;
      font-family: var(--xm-mono);
    }
    .xm-st-stage video {
      display: block;
      width: 100%;
      aspect-ratio: 16 / 9;
      max-height: clamp(220px, 48vh, 560px);
      object-fit: contain;
      background: #000;
      border-radius: 0 !important;
    }
    .xm-st-stage-foot {
      padding: 8px 12px;
      background: var(--st-glass);
      border-top: 1px solid var(--st-border);
    }
    .xm-st-stage-foot .bar {
      width: 100%;
      height: 4px;
      margin: 0 0 6px;
    }
    .xm-st-stage-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
    }

    /* Stage alternate panes (monitor charts / urls / tips) */
    .xm-st-subpane {
      padding: 12px;
      background: var(--st-glass);
      border: 1px solid var(--st-border);
      border-radius: 14px;
      box-shadow: var(--xm-shadow);
    }

    /* Mode capsule bar */
    .xm-st-modebar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 12px;
      background: var(--st-glass);
      border: 1px solid var(--st-border);
      border-radius: 14px;
      box-shadow: var(--xm-shadow);
      flex-wrap: wrap;
    }
    .xm-st-icon-toggle {
      width: 38px;
      height: 36px;
      border-radius: 10px;
      border: 1px solid var(--st-border);
      background: var(--st-glass-soft);
      color: var(--st-muted);
      cursor: pointer;
      display: grid;
      place-items: center;
      font-size: 15px;
      flex: none;
    }
    .xm-st-icon-toggle:hover {
      border-color: var(--st-accent);
      color: var(--st-accent-strong);
    }
    .xm-st-icon-toggle.active {
      background: var(--st-accent-soft);
      border-color: var(--st-accent);
      color: var(--st-accent-strong);
    }
    .xm-st-segmented {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px;
      border-radius: 11px;
      background: var(--st-glass-soft);
      border: 1px solid var(--st-border);
      flex-wrap: wrap;
    }
    .xm-st-seg-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--st-muted);
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      transition: background 120ms ease, color 120ms ease;
    }
    .xm-st-seg-btn:hover { color: var(--st-text); }
    .xm-st-seg-btn.active {
      background: var(--st-glass);
      color: var(--st-accent-strong);
      font-weight: 600;
      box-shadow: var(--xm-shadow);
    }

    /* Bottom stream source bar */
    .xm-st-sources {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 12px;
      background: var(--st-glass);
      border: 1px solid var(--st-border);
      border-radius: 14px;
      box-shadow: var(--xm-shadow);
    }
    .xm-st-source-list {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      flex: 1;
      min-width: 0;
    }
    .xm-st-src-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 9px;
      border: 1px solid transparent;
      background: var(--st-glass-soft);
      color: var(--st-muted);
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .xm-st-src-pill:hover { color: var(--st-text); border-color: var(--st-border); }
    .xm-st-src-pill.active {
      background: var(--st-accent-soft);
      border-color: var(--st-accent);
      color: var(--st-accent-strong);
      font-weight: 600;
    }
    .xm-st-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--st-faint);
      flex: none;
    }
    .xm-st-dot.live { background: var(--st-green); box-shadow: 0 0 6px var(--st-green); }
    .xm-st-dot.fail { background: var(--st-red); }

    /* Middle Column: Timeline */
    .xm-st-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 12px 14px;
      border-bottom: 1px solid var(--st-border);
    }
    .xm-st-card-title {
      font-size: 14px;
      font-weight: 700;
      color: var(--st-text);
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .xm-tl-body {
      flex: 1;
      display: flex;
      flex-direction: column;
      padding: 12px;
      gap: 12px;
      min-height: 400px;
    }
    .xm-tl-canvas {
      position: relative;
      flex: 1;
      min-height: 220px;
      max-height: clamp(240px, 46vh, 520px);
      overflow-y: auto;
      padding: 10px 8px;
      border-radius: 12px;
      background: var(--st-glass-soft);
      border: 1px solid var(--st-border);
    }
    .xm-tl-now-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      margin-bottom: 10px;
      border-radius: 10px;
      background: var(--st-amber-soft);
      border: 1px solid color-mix(in srgb, var(--st-amber) 38%, transparent);
    }
    .xm-tl-now-orb {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: var(--st-amber);
      box-shadow: 0 0 0 3px var(--st-amber-soft);
      flex: none;
    }
    .xm-tl-time-pill {
      padding: 2px 8px;
      border-radius: 99px;
      background: var(--st-accent);
      color: #fff;
      font: 600 11px var(--xm-mono);
    }
    .xm-tl-live-pill {
      margin-left: auto;
      padding: 2px 8px;
      border-radius: 99px;
      background: var(--st-red);
      color: #fff;
      font: 700 10.5px var(--xm-mono);
      letter-spacing: 0.4px;
    }
    .xm-tl-axis {
      position: relative;
      padding-left: 22px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .xm-tl-axis::before {
      content: "";
      position: absolute;
      left: 7px;
      top: 4px;
      bottom: 4px;
      width: 2px;
      background: linear-gradient(180deg, var(--st-amber) 0%, color-mix(in srgb, var(--st-accent) 45%, transparent) 60%, var(--st-border) 100%);
      border-radius: 99px;
    }
    .xm-tl-node {
      position: relative;
      padding: 6px 9px;
      border-radius: 9px;
      background: var(--st-glass);
      border: 1px solid var(--st-border);
      font-size: 11.5px;
      cursor: pointer;
    }
    .xm-tl-node:hover { border-color: var(--st-border-strong); }
    .xm-tl-node::before {
      content: "";
      position: absolute;
      left: -19px;
      top: 11px;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--st-accent);
      border: 2px solid var(--st-glass);
    }
    .xm-tl-node.score::before { background: var(--st-amber); }
    .xm-tl-node.error::before { background: var(--st-red); }
    .xm-tl-node.live::before { background: var(--st-green); }
    .xm-tl-node-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      color: var(--st-text);
      font-weight: 600;
    }
    .xm-tl-node-time { font: 10.5px var(--xm-mono); color: var(--st-muted); }
    .xm-tl-node-sub { font-size: 11px; color: var(--st-muted); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .xm-tl-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .xm-tl-tag-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 9px;
      border-radius: 99px;
      border: 1px solid var(--st-border);
      background: var(--st-glass-soft);
      color: var(--st-text);
      font-size: 11.5px;
      cursor: pointer;
    }
    .xm-tl-tag-btn:hover {
      border-color: var(--st-accent);
      background: var(--st-accent-soft);
      color: var(--st-accent-strong);
    }
    .xm-tl-tag-btn.active {
      background: var(--st-accent-soft);
      border-color: var(--st-accent);
      color: var(--st-accent-strong);
      font-weight: 600;
    }

    /* Right Column */
    .xm-st-right-body {
      flex: 1;
      padding: 12px;
      overflow-y: auto;
      max-height: clamp(300px, 58vh, 680px);
    }
    .xm-st-count {
      padding: 1px 7px;
      border-radius: 99px;
      background: var(--st-glass-soft);
      border: 1px solid var(--st-border);
      font: 600 11px var(--xm-mono);
      color: var(--st-muted);
    }
    .xm-clip-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 10px;
      margin-bottom: 8px;
      border-radius: 11px;
      background: var(--st-glass-card);
      border: 1px solid var(--st-border);
    }
    .xm-clip-card:hover { border-color: var(--st-border-strong); }
    .xm-clip-main { min-width: 0; flex: 1; }
    .xm-clip-badges { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-bottom: 4px; }
    .xm-clip-tag {
      padding: 1px 7px;
      border-radius: 99px;
      font-size: 10.5px;
      font-weight: 600;
      background: var(--st-accent-soft);
      color: var(--st-accent-strong);
    }
    .xm-clip-tag.kind-live { background: var(--st-green-soft); color: var(--st-green); }
    .xm-clip-tag.kind-score { background: var(--st-amber-soft); color: var(--st-amber); }
    .xm-clip-tag.kind-error { background: var(--st-red-soft); color: var(--st-red); }
    .xm-clip-title { font-size: 12.5px; font-weight: 600; color: var(--st-text); }
    .xm-clip-meta { font-size: 11px; color: var(--st-muted); font-family: var(--xm-mono); margin-top: 2px; }

    /* Slide-over settings drawer */
    .xm-st-drawer-backdrop {
      position: fixed;
      inset: 0;
      z-index: 50;
      background: rgba(15, 23, 42, 0.36);
      backdrop-filter: blur(3px);
      display: none;
      justify-content: flex-end;
    }
    .xm-st-drawer-backdrop.open { display: flex; }
    .xm-st-drawer {
      width: min(560px, 96vw);
      height: 100%;
      background: var(--xm-panel);
      color: var(--xm-text);
      border-left: 1px solid var(--xm-border);
      display: flex;
      flex-direction: column;
      box-shadow: -12px 0 36px rgba(15, 23, 42, 0.16);
    }
    .xm-st-drawer-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 14px 18px;
      background: var(--xm-panel-soft);
      border-bottom: 1px solid var(--xm-border);
    }
    .xm-st-drawer-body {
      flex: 1;
      overflow-y: auto;
      padding: 16px 18px;
      background: var(--xm-bg);
    }
    /* 服务器文件面板：挂 body + fixed，逃出 topbar 的 overflow 裁切 */
    .xm-srv-files {
      position: fixed;
      z-index: 999;
      width: min(540px, calc(100vw - 32px));
      max-height: min(400px, calc(100vh - 96px));
      overflow-y: auto;
      background: var(--st-glass-card, var(--xm-panel));
      border: 1px solid var(--st-border-strong, var(--xm-border));
      border-radius: 12px;
      box-shadow: 0 16px 48px rgba(0, 0, 0, .5);
      font-size: 13px;
      backdrop-filter: blur(16px);
    }
    .xm-srv-files-head {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 14px;
      background: var(--st-glass-soft, transparent);
      border-bottom: 1px solid var(--st-border, var(--xm-border));
      color: var(--st-muted);
      font-size: 12px;
    }
    .xm-srv-files-head .xm-srv-root {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: var(--xm-mono, monospace);
      color: var(--st-text);
    }
    .xm-srv-files-close {
      border: 0;
      background: transparent;
      color: var(--st-muted);
      cursor: pointer;
      font-size: 15px;
      line-height: 1;
      padding: 2px 6px;
      border-radius: 6px;
    }
    .xm-srv-files-close:hover {
      color: var(--st-text);
      background: var(--st-accent-soft, rgba(255, 255, 255, .08));
    }
    .xm-srv-file-item {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 9px 14px;
      cursor: pointer;
      color: var(--st-text);
    }
    .xm-srv-file-item:hover {
      background: var(--st-accent-soft, rgba(255, 255, 255, .07));
    }
    .xm-srv-file-item .xm-srv-icon { flex: none; }
    .xm-srv-file-item .xm-srv-name {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: var(--xm-mono, monospace);
      font-size: 12.5px;
    }
    .xm-srv-file-item .xm-srv-size {
      flex: none;
      color: var(--st-muted);
      font-size: 11.5px;
      white-space: nowrap;
    }
    .xm-srv-files-empty { padding: 14px; color: var(--st-muted); }
  `
  if (existing) {
    existing.textContent = css
    return
  }
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = css
  document.head.appendChild(style)
}

export function fmtClock(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

export type RestreamPlatformId = 'bilibili' | 'douyin' | 'kuaishou' | 'wechat' | 'youtube' | 'twitch' | 'custom'

export interface RestreamPlatformPreset {
  id: RestreamPlatformId
  label: string
  hint: string
}

export const RESTREAM_PLATFORMS: RestreamPlatformPreset[] = [
  { id: 'bilibili', label: '哔哩哔哩 (Bilibili)', hint: '在 B站直播中心 → 开始直播 中复制「服务器地址」与「串流密钥」（支持 ? 开头参数密钥）' },
  { id: 'douyin', label: '抖音直播', hint: '在抖音直播伴侣 / 开播页获取「推流地址」与「推流码」并粘贴' },
  { id: 'kuaishou', label: '快手直播', hint: '在快手直播伴侣中获取 RTMP 推流地址与串流密钥' },
  { id: 'wechat', label: '微信视频号', hint: '在视频号助手「直播管理」中获取动态 RTMP 推流地址与推流码' },
  { id: 'youtube', label: 'YouTube Live', hint: '在 YouTube Studio 直播控制台中复制 Stream URL 与 Stream Key' },
  { id: 'twitch', label: 'Twitch', hint: '在 Twitch 创作者仪表板中复制 Ingest Server 与 Stream Key' },
  { id: 'custom', label: '自定义 RTMP / SRT', hint: '支持任意开源 MediaMTX / SRS / Nginx-RTMP 或私有流媒体服务器' },
]

export interface RestreamChannel {
  id: string
  platform: RestreamPlatformId
  name: string
  serverUrl: string
  streamKey: string
  enabled: boolean
  copyCodec: boolean
}

const RESTREAM_STORAGE_KEY = 'xmedia:live:restream-channels'

export function loadRestreamChannels(): RestreamChannel[] {
  try {
    const raw = localStorage.getItem(RESTREAM_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((c): c is RestreamChannel => !!c && typeof c.id === 'string' && typeof c.serverUrl === 'string')
  } catch {
    return []
  }
}

export function saveRestreamChannels(channels: RestreamChannel[]): void {
  try {
    localStorage.setItem(RESTREAM_STORAGE_KEY, JSON.stringify(channels))
  } catch { /* ignore */ }
}

export function buildRestreamOutputUrl(serverUrl: string, streamKey: string): string {
  const base = serverUrl.trim()
  const key = streamKey.trim()
  if (!base) return key
  if (!key) return base
  if (key.startsWith('?') || key.startsWith('&')) return `${base}${key}`
  const cleanBase = base.replace(/\/+$/, '')
  const cleanKey = key.replace(/^\/+/, '')
  return `${cleanBase}/${cleanKey}`
}

export function maskStreamKey(key: string): string {
  const k = key.trim()
  if (!k) return '（未填密钥）'
  if (k.length <= 8) return '••••••••'
  return `${k.slice(0, 4)}••••${k.slice(-4)}`
}

