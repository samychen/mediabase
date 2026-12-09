// Scoped styles & timeline/event state helpers for the 3-column dark broadcast studio in live.ts.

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
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = `
    main:has(#view-live.active) {
      max-width: 1680px;
      padding-bottom: 56px;
    }

    .xm-studio {
      --st-bg: linear-gradient(145deg, #0b1024 0%, #111834 52%, #0d1328 100%);
      --st-glass: rgba(19, 27, 54, 0.78);
      --st-glass-soft: rgba(27, 37, 72, 0.66);
      --st-glass-card: rgba(24, 34, 66, 0.82);
      --st-border: rgba(148, 163, 184, 0.16);
      --st-border-strong: rgba(148, 163, 184, 0.3);
      --st-text: #eef2ff;
      --st-muted: #94a3b8;
      --st-faint: #64748b;
      --st-accent: #3b82f6;
      --st-accent-soft: rgba(59, 130, 246, 0.18);
      --st-amber: #f59e0b;
      --st-green: #22c55e;
      --st-red: #ef4444;
      background: var(--st-bg);
      color: var(--st-text);
      border: 1px solid var(--st-border);
      border-radius: 18px;
      padding: 14px;
      box-shadow: 0 20px 50px rgba(3, 7, 18, 0.45);
    }

    .xm-studio input,
    .xm-studio select,
    .xm-studio .btn {
      background: rgba(15, 23, 42, 0.72);
      color: var(--st-text);
      border: 1px solid var(--st-border);
    }
    .xm-studio input::placeholder { color: var(--st-faint); }
    .xm-studio .btn:hover {
      background: rgba(30, 41, 59, 0.92);
      border-color: var(--st-border-strong);
    }
    .xm-studio .btn.primary {
      background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);
      border-color: rgba(96, 165, 250, 0.55);
      color: #fff;
    }
    .xm-studio .btn.primary:hover { filter: brightness(1.08); }
    .xm-studio .btn.danger {
      background: rgba(239, 68, 68, 0.18);
      border-color: rgba(239, 68, 68, 0.45);
      color: #fca5a5;
    }
    .xm-studio .label,
    .xm-studio .hint { color: var(--st-muted); }
    .xm-studio .hint strong { color: var(--st-text); }
    .xm-studio .xm-chip {
      background: rgba(15, 23, 42, 0.65);
      border-color: var(--st-border);
      color: var(--st-muted);
      font-size: 11.5px;
      padding: 4px 10px;
    }
    .xm-studio .xm-chip:hover { color: var(--st-text); border-color: rgba(96, 165, 250, 0.5); }
    .xm-studio .xm-chip.active {
      background: rgba(59, 130, 246, 0.24);
      border-color: rgba(96, 165, 250, 0.65);
      color: #dbeafe;
    }

    /* Top control bar */
    .xm-st-topbar {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px 14px;
      margin-bottom: 14px;
      background: var(--st-glass);
      backdrop-filter: blur(14px);
      border: 1px solid var(--st-border);
      border-radius: 14px;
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
      grid-template-columns: minmax(460px, 1.55fr) minmax(240px, 0.85fr) minmax(310px, 1.05fr);
      gap: 14px;
      align-items: stretch;
    }
    @media (max-width: 1280px) {
      .xm-st-grid { grid-template-columns: minmax(420px, 1.3fr) minmax(280px, 1fr); }
      .xm-st-col-right { grid-column: 1 / -1; }
    }
    @media (max-width: 880px) {
      .xm-st-grid { grid-template-columns: 1fr; }
    }

    .xm-st-card {
      background: var(--st-glass);
      backdrop-filter: blur(14px);
      border: 1px solid var(--st-border);
      border-radius: 14px;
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
      background: #030712;
      border: 1px solid var(--st-border);
      border-radius: 14px;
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
      background: rgba(10, 15, 32, 0.72);
      backdrop-filter: blur(8px);
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #e2e8f0;
      font-size: 11px;
      font-family: var(--xm-mono);
    }
    .xm-st-stage video {
      display: block;
      width: 100%;
      aspect-ratio: 16 / 9;
      background: #000;
      border-radius: 0 !important;
    }
    .xm-st-stage-foot {
      padding: 8px 12px;
      background: rgba(11, 16, 36, 0.92);
      border-top: 1px solid var(--st-border);
    }
    .xm-st-stage-foot .bar {
      width: 100%;
      height: 4px;
      margin: 0 0 6px;
      background: rgba(148, 163, 184, 0.16);
    }
    .xm-st-stage-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
    }

    /* Stage alternate panes (overlay preview / monitor charts / urls) */
    .xm-st-subpane {
      padding: 12px;
      background: var(--st-glass);
      border: 1px solid var(--st-border);
      border-radius: 14px;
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
      flex-wrap: wrap;
    }
    .xm-st-icon-toggle {
      width: 38px;
      height: 36px;
      border-radius: 10px;
      border: 1px solid var(--st-border);
      background: rgba(15, 23, 42, 0.8);
      color: var(--st-muted);
      cursor: pointer;
      display: grid;
      place-items: center;
      font-size: 15px;
      flex: none;
    }
    .xm-st-icon-toggle.active {
      background: rgba(59, 130, 246, 0.24);
      border-color: rgba(96, 165, 250, 0.65);
      color: #fff;
    }
    .xm-st-segmented {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px;
      border-radius: 11px;
      background: rgba(10, 15, 32, 0.65);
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
      background: #f8fafc;
      color: #0f172a;
      font-weight: 600;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
    }

    /* Bottom stream source bar */
    .xm-st-sources {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      background: var(--st-glass);
      border: 1px solid var(--st-border);
      border-radius: 14px;
    }
    .xm-st-source-list {
      display: flex;
      align-items: center;
      gap: 6px;
      flex: 1;
      overflow-x: auto;
      padding-bottom: 2px;
    }
    .xm-st-src-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 9px;
      border: 1px solid transparent;
      background: rgba(15, 23, 42, 0.48);
      color: var(--st-muted);
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .xm-st-src-pill:hover { color: var(--st-text); background: rgba(30, 41, 59, 0.75); }
    .xm-st-src-pill.active {
      background: rgba(30, 41, 59, 0.95);
      border-color: var(--st-border-strong);
      color: #fff;
      font-weight: 600;
    }
    .xm-st-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--st-faint);
      flex: none;
    }
    .xm-st-dot.live { background: var(--st-green); box-shadow: 0 0 8px rgba(34, 197, 94, 0.75); }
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
      min-height: 260px;
      max-height: 410px;
      overflow-y: auto;
      padding: 10px 8px;
      border-radius: 12px;
      background: rgba(11, 16, 36, 0.56);
      border: 1px solid rgba(148, 163, 184, 0.12);
    }
    .xm-tl-now-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      margin-bottom: 10px;
      border-radius: 10px;
      background: rgba(245, 158, 11, 0.1);
      border: 1px solid rgba(245, 158, 11, 0.35);
    }
    .xm-tl-now-orb {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--st-amber);
      box-shadow: 0 0 0 4px rgba(245, 158, 11, 0.22);
      flex: none;
    }
    .xm-tl-time-pill {
      padding: 2px 8px;
      border-radius: 99px;
      background: #2563eb;
      color: #fff;
      font: 600 11px var(--xm-mono);
    }
    .xm-tl-live-pill {
      margin-left: auto;
      padding: 2px 8px;
      border-radius: 99px;
      background: #ef4444;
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
      background: linear-gradient(180deg, var(--st-amber) 0%, rgba(59, 130, 246, 0.35) 60%, rgba(148, 163, 184, 0.14) 100%);
      border-radius: 99px;
    }
    .xm-tl-node {
      position: relative;
      padding: 6px 9px;
      border-radius: 9px;
      background: rgba(24, 34, 66, 0.72);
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
      background: #60a5fa;
      border: 2px solid #0f172a;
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
      background: rgba(15, 23, 42, 0.65);
      color: #cbd5e1;
      font-size: 11.5px;
      cursor: pointer;
    }
    .xm-tl-tag-btn:hover {
      border-color: rgba(96, 165, 250, 0.6);
      background: rgba(59, 130, 246, 0.22);
      color: #fff;
    }
    .xm-tl-tag-btn.active {
      background: rgba(59, 130, 246, 0.28);
      border-color: #60a5fa;
      color: #fff;
    }

    /* Right Column */
    .xm-st-right-body {
      flex: 1;
      padding: 12px;
      overflow-y: auto;
      max-height: 680px;
    }
    .xm-st-count {
      padding: 1px 7px;
      border-radius: 99px;
      background: rgba(15, 23, 42, 0.78);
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
      background: rgba(59, 130, 246, 0.22);
      color: #93c5fd;
    }
    .xm-clip-tag.kind-live { background: rgba(34, 197, 94, 0.2); color: #86efac; }
    .xm-clip-tag.kind-score { background: rgba(245, 158, 11, 0.2); color: #fcd34d; }
    .xm-clip-tag.kind-error { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
    .xm-clip-title { font-size: 12.5px; font-weight: 600; color: var(--st-text); }
    .xm-clip-meta { font-size: 11px; color: var(--st-muted); font-family: var(--xm-mono); margin-top: 2px; }
    .xm-clip-actions { display: inline-flex; align-items: center; gap: 4px; flex: none; }
    .xm-clip-icon {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      border: 1px solid var(--st-border);
      background: rgba(15, 23, 42, 0.7);
      color: var(--st-muted);
      cursor: pointer;
      display: grid;
      place-items: center;
      font-size: 12px;
    }
    .xm-clip-icon:hover { color: #fff; border-color: var(--st-border-strong); }

    /* Slide-over settings drawer */
    .xm-st-drawer-backdrop {
      position: fixed;
      inset: 0;
      z-index: 50;
      background: rgba(2, 6, 23, 0.56);
      backdrop-filter: blur(4px);
      display: none;
      justify-content: flex-end;
    }
    .xm-st-drawer-backdrop.open { display: flex; }
    .xm-st-drawer {
      width: min(560px, 96vw);
      height: 100%;
      background: #0f172a;
      color: #e2e8f0;
      border-left: 1px solid rgba(148, 163, 184, 0.22);
      display: flex;
      flex-direction: column;
      box-shadow: -12px 0 40px rgba(0, 0, 0, 0.45);
    }
    .xm-st-drawer-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 14px 18px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.16);
    }
    .xm-st-drawer-body {
      flex: 1;
      overflow-y: auto;
      padding: 16px 18px;
    }
    .xm-st-drawer .panel {
      background: rgba(30, 41, 59, 0.55);
      border-color: rgba(148, 163, 184, 0.18);
      color: #e2e8f0;
    }
    .xm-st-drawer input,
    .xm-st-drawer select,
    .xm-st-drawer .btn {
      background: rgba(15, 23, 42, 0.85);
      color: #e2e8f0;
      border-color: rgba(148, 163, 184, 0.25);
    }
  `
  document.head.appendChild(style)
}

export function fmtClock(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}
