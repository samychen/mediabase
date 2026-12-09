// Built-in EBU OGraf v1 compatible transparent overlay host & esports template.
//
// Served over local HTTP (/api/overlay/ograf-host) rather than file:// because
// CEF OSR renders relative file:// scripts black. The page forces a fully
// transparent background (alpha = 0) with a hollow center region so the z=0
// game video shines through untouched while the scoreboard and player frames
// alpha-blend cleanly on top.

export interface EsportsOverlayData {
  matchTitle: string
  stageLabel: string
  bestOf: string
  blueTeam: string
  blueTag: string
  bluePlayer: string
  blueScore: number
  redTeam: string
  redTag: string
  redPlayer: string
  redScore: number
  visible: boolean
  theme?: 'esports-neon' | 'minimal-dark' | undefined
}

export interface OverlayTemplateMeta {
  id: string
  name: string
  standard: 'ograf-v1'
  description: string
  defaultData: EsportsOverlayData
}

export const DEFAULT_ESPORTS_OVERLAY_DATA: EsportsOverlayData = {
  matchTitle: 'XMEDIA PRO LEAGUE',
  stageLabel: 'GRAND FINALS',
  bestOf: 'BO5',
  blueTeam: 'AZURE DRAGONS',
  blueTag: 'AZR',
  bluePlayer: 'KAIRO',
  blueScore: 0,
  redTeam: 'CRIMSON TITANS',
  redTag: 'CRM',
  redPlayer: 'VEXEN',
  redScore: 0,
  visible: true,
  theme: 'esports-neon',
}

export const OVERLAY_TEMPLATES: readonly OverlayTemplateMeta[] = Object.freeze([
  {
    id: 'esports-scoreboard',
    name: '电竞赛事包装（红蓝选手边框 + 顶部比分栏）',
    standard: 'ograf-v1',
    description: '中间全透明镂空区叠加原游戏画面，支持 playAction / updateAction / stopAction 进出场动效与实时热改比分',
    defaultData: DEFAULT_ESPORTS_OVERLAY_DATA,
  },
])

export function mergeEsportsOverlayData(
  base: EsportsOverlayData,
  patch?: Record<string, unknown>,
): EsportsOverlayData {
  if (!patch) return { ...base }
  const str = (key: keyof EsportsOverlayData, fallback: string): string =>
    typeof patch[key] === 'string' ? (patch[key] as string) : fallback
  const num = (key: keyof EsportsOverlayData, fallback: number): number => {
    const v = patch[key]
    if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.floor(v))
    return fallback
  }
  const theme = patch.theme === 'minimal-dark' ? 'minimal-dark'
    : patch.theme === 'esports-neon' ? 'esports-neon'
      : base.theme
  return {
    matchTitle: str('matchTitle', base.matchTitle),
    stageLabel: str('stageLabel', base.stageLabel),
    bestOf: str('bestOf', base.bestOf),
    blueTeam: str('blueTeam', base.blueTeam),
    blueTag: str('blueTag', base.blueTag),
    bluePlayer: str('bluePlayer', base.bluePlayer),
    blueScore: num('blueScore', base.blueScore),
    redTeam: str('redTeam', base.redTeam),
    redTag: str('redTag', base.redTag),
    redPlayer: str('redPlayer', base.redPlayer),
    redScore: num('redScore', base.redScore),
    visible: typeof patch.visible === 'boolean' ? patch.visible : base.visible,
    theme,
  }
}

/** Escape JSON for safe inline embedding inside a <script> tag. */
function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
}

export interface RenderOgrafHostOptions {
  templateId?: string | undefined
  stateUrl?: string | undefined
  initialData?: EsportsOverlayData | undefined
}

/**
 * Render the EBU OGraf v1 transparent host page with the built-in esports
 * graphic web component. Works identically in CEF OSR (via window.update) and
 * in browser preview iframes (via HTTP state polling).
 */
export function renderOgrafHostHtml(options: RenderOgrafHostOptions = {}): string {
  const templateId = options.templateId || 'esports-scoreboard'
  const stateUrl = options.stateUrl || '/api/overlay/state'
  const initialData = options.initialData ?? DEFAULT_ESPORTS_OVERLAY_DATA
  const initialJson = safeInlineJson(initialData)
  const stateUrlJson = safeInlineJson(stateUrl)
  const templateIdJson = safeInlineJson(templateId)

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>xmedia OGraf Host — ${templateId}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: transparent !important;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    user-select: none;
    -webkit-font-smoothing: antialiased;
  }
  xmedia-esports-overlay {
    display: block;
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    background: transparent;
    pointer-events: none;
  }
  .stage-shell {
    position: relative;
    width: 100%;
    height: 100%;
    background: transparent;
  }
  /* Hollow transparent center viewport: underlying z=0 video shows untouched */
  .hollow-viewport {
    position: absolute;
    top: 84px;
    left: 24px;
    right: 24px;
    bottom: 24px;
    background: transparent;
    border: 2px solid rgba(255, 255, 255, 0.14);
    border-radius: 12px;
    box-shadow: inset 0 0 0 1px rgba(59, 130, 246, 0.18);
    transition: opacity 320ms cubic-bezier(.22,1,.36,1), transform 320ms cubic-bezier(.22,1,.36,1);
  }
  /* Top Broadcast Scoreboard */
  .scoreboard {
    position: absolute;
    top: 14px;
    left: 50%;
    transform: translateX(-50%) translateY(0);
    display: grid;
    grid-template-columns: minmax(220px, 1fr) 72px 176px 72px minmax(220px, 1fr);
    align-items: stretch;
    min-width: 780px;
    max-width: 92vw;
    height: 58px;
    border-radius: 12px;
    overflow: hidden;
    background: rgba(10, 14, 24, 0.88);
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.48);
    transition: opacity 320ms cubic-bezier(.22,1,.36,1), transform 360ms cubic-bezier(.22,1,.36,1);
  }
  .team-box {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    color: #f8fafc;
    position: relative;
  }
  .team-box.blue {
    background: linear-gradient(90deg, rgba(37, 99, 235, 0.34), rgba(15, 23, 42, 0.25));
    border-left: 4px solid #3b82f6;
  }
  .team-box.red {
    flex-direction: row-reverse;
    text-align: right;
    background: linear-gradient(270deg, rgba(220, 38, 38, 0.34), rgba(15, 23, 42, 0.25));
    border-right: 4px solid #ef4444;
  }
  .team-tag {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    height: 28px;
    padding: 0 8px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.08em;
    color: #fff;
  }
  .team-box.blue .team-tag { background: #2563eb; }
  .team-box.red .team-tag { background: #dc2626; }
  .team-meta { display: flex; flex-direction: column; min-width: 0; }
  .team-name {
    font-size: 15px;
    font-weight: 800;
    letter-spacing: 0.04em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .team-sub {
    font-size: 11px;
    color: rgba(226, 232, 240, 0.78);
    letter-spacing: 0.04em;
  }
  .score-cell {
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 30px;
    font-weight: 900;
    font-variant-numeric: tabular-nums;
    color: #fff;
    transition: transform 220ms ease, background-color 220ms ease;
  }
  .score-cell.blue { background: rgba(37, 99, 235, 0.45); }
  .score-cell.red { background: rgba(220, 38, 38, 0.45); }
  .score-cell.pulse { transform: scale(1.22); }
  .center-meta {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 4px 10px;
    background: rgba(15, 23, 42, 0.94);
    border-left: 1px solid rgba(255, 255, 255, 0.08);
    border-right: 1px solid rgba(255, 255, 255, 0.08);
  }
  .match-title {
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.1em;
    color: #facc15;
    white-space: nowrap;
  }
  .match-sub {
    margin-top: 2px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #cbd5e1;
  }
  /* Side Player Frames */
  .player-frame {
    position: absolute;
    bottom: 24px;
    width: 224px;
    padding: 10px 14px;
    border-radius: 10px;
    background: rgba(10, 14, 24, 0.86);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 8px 22px rgba(0, 0, 0, 0.42);
    color: #f8fafc;
    transition: opacity 320ms cubic-bezier(.22,1,.36,1), transform 360ms cubic-bezier(.22,1,.36,1);
  }
  .player-frame.blue {
    left: 24px;
    border-left: 4px solid #3b82f6;
  }
  .player-frame.red {
    right: 24px;
    text-align: right;
    border-right: 4px solid #ef4444;
  }
  .player-role {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    opacity: 0.72;
  }
  .player-name {
    margin-top: 2px;
    font-size: 17px;
    font-weight: 800;
    letter-spacing: 0.03em;
  }
  /* Minimal Dark theme variant */
  .stage-shell[data-theme="minimal-dark"] .team-box.blue,
  .stage-shell[data-theme="minimal-dark"] .team-box.red {
    background: rgba(15, 23, 42, 0.78);
  }
  .stage-shell[data-theme="minimal-dark"] .hollow-viewport {
    border-color: rgba(255, 255, 255, 0.08);
    box-shadow: none;
  }
  /* OGraf stopAction / out-of-air animation */
  .stage-shell[data-state="out"] .scoreboard {
    opacity: 0;
    transform: translateX(-50%) translateY(-48px);
  }
  .stage-shell[data-state="out"] .player-frame.blue {
    opacity: 0;
    transform: translateX(-40px);
  }
  .stage-shell[data-state="out"] .player-frame.red {
    opacity: 0;
    transform: translateX(40px);
  }
  .stage-shell[data-state="out"] .hollow-viewport {
    opacity: 0;
  }
</style>
</head>
<body>
<xmedia-esports-overlay id="ograf-graphic"></xmedia-esports-overlay>
<script>
(function () {
  const INITIAL_DATA = ${initialJson};
  const STATE_URL = ${stateUrlJson};
  const TEMPLATE_ID = ${templateIdJson};

  class XmediaEsportsOverlay extends HTMLElement {
    constructor() {
      super();
      this._state = Object.assign({}, INITIAL_DATA);
      this._loaded = false;
      this._version = -1;
    }

    async load(params) {
      this._renderShell();
      if (params && params.data) {
        this._applyData(params.data, false);
      } else {
        this._applyData(this._state, false);
      }
      this._loaded = true;
      return { statusCode: 200 };
    }

    async dispose() {
      this.innerHTML = '';
      this._loaded = false;
      return { statusCode: 200 };
    }

    async playAction() {
      if (!this._loaded) await this.load();
      this._state.visible = true;
      const shell = this.querySelector('.stage-shell');
      if (shell) shell.setAttribute('data-state', 'in');
      return { statusCode: 200, currentStep: 0 };
    }

    async updateAction(params) {
      if (!this._loaded) await this.load();
      const data = params && params.data ? params.data : params;
      if (data && typeof data === 'object') {
        this._applyData(data, true);
      }
      return { statusCode: 200 };
    }

    async stopAction() {
      if (!this._loaded) await this.load();
      this._state.visible = false;
      const shell = this.querySelector('.stage-shell');
      if (shell) shell.setAttribute('data-state', 'out');
      return { statusCode: 200 };
    }

    async customAction(params) {
      if (params && params.id === 'swapSides') {
        const s = this._state;
        this._applyData({
          blueTeam: s.redTeam, blueTag: s.redTag, bluePlayer: s.redPlayer, blueScore: s.redScore,
          redTeam: s.blueTeam, redTag: s.blueTag, redPlayer: s.bluePlayer, redScore: s.blueScore,
        }, true);
      }
      return { statusCode: 200 };
    }

    _renderShell() {
      if (this.querySelector('.stage-shell')) return;
      this.innerHTML =
        '<div class="stage-shell" data-state="in" data-theme="esports-neon" data-template="' + TEMPLATE_ID + '">' +
          '<div class="hollow-viewport" aria-label="transparent-video-viewport"></div>' +
          '<div class="scoreboard">' +
            '<div class="team-box blue">' +
              '<span class="team-tag" data-k="blueTag"></span>' +
              '<div class="team-meta">' +
                '<span class="team-name" data-k="blueTeam"></span>' +
                '<span class="team-sub" data-k="bluePlayerSub"></span>' +
              '</div>' +
            '</div>' +
            '<div class="score-cell blue" data-k="blueScore">0</div>' +
            '<div class="center-meta">' +
              '<span class="match-title" data-k="matchTitle"></span>' +
              '<span class="match-sub" data-k="matchSub"></span>' +
            '</div>' +
            '<div class="score-cell red" data-k="redScore">0</div>' +
            '<div class="team-box red">' +
              '<span class="team-tag" data-k="redTag"></span>' +
              '<div class="team-meta">' +
                '<span class="team-name" data-k="redTeam"></span>' +
                '<span class="team-sub" data-k="redPlayerSub"></span>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="player-frame blue">' +
            '<div class="player-role">BLUE SIDE PLAYER</div>' +
            '<div class="player-name" data-k="bluePlayer"></div>' +
          '</div>' +
          '<div class="player-frame red">' +
            '<div class="player-role">RED SIDE PLAYER</div>' +
            '<div class="player-name" data-k="redPlayer"></div>' +
          '</div>' +
        '</div>';
    }

    _applyData(patch, animateScore) {
      const prevBlue = this._state.blueScore;
      const prevRed = this._state.redScore;
      Object.assign(this._state, patch);
      const s = this._state;
      const setText = (key, val) => {
        const el = this.querySelector('[data-k="' + key + '"]');
        if (el) el.textContent = String(val ?? '');
      };
      setText('blueTag', s.blueTag || 'BLU');
      setText('blueTeam', s.blueTeam || 'BLUE');
      setText('bluePlayerSub', s.bluePlayer || '');
      setText('bluePlayer', s.bluePlayer || '');
      setText('blueScore', s.blueScore ?? 0);
      setText('redTag', s.redTag || 'RED');
      setText('redTeam', s.redTeam || 'RED');
      setText('redPlayerSub', s.redPlayer || '');
      setText('redPlayer', s.redPlayer || '');
      setText('redScore', s.redScore ?? 0);
      setText('matchTitle', s.matchTitle || 'MATCH');
      setText('matchSub', [s.stageLabel, s.bestOf].filter(Boolean).join(' · '));

      const shell = this.querySelector('.stage-shell');
      if (shell) {
        shell.setAttribute('data-state', s.visible === false ? 'out' : 'in');
        shell.setAttribute('data-theme', s.theme || 'esports-neon');
      }
      if (animateScore && prevBlue !== s.blueScore) this._pulse('blueScore');
      if (animateScore && prevRed !== s.redScore) this._pulse('redScore');
    }

    _pulse(key) {
      const el = this.querySelector('[data-k="' + key + '"]');
      if (!el) return;
      el.classList.remove('pulse');
      void el.offsetWidth;
      el.classList.add('pulse');
      setTimeout(() => el.classList.remove('pulse'), 260);
    }
  }

  if (!customElements.get('xmedia-esports-overlay')) {
    customElements.define('xmedia-esports-overlay', XmediaEsportsOverlay);
  }

  const graphic = document.getElementById('ograf-graphic');
  graphic.load({ data: INITIAL_DATA });

  // Bridge for CEF SetHtmlData(json) and external OGraf controllers.
  window.xmediaOgraf = graphic;
  window.update = function (payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.__ografAction === 'play') {
      graphic.playAction();
      return;
    }
    if (payload.__ografAction === 'stop') {
      graphic.stopAction();
      return;
    }
    if (payload.__ografAction === 'custom') {
      graphic.customAction(payload);
      return;
    }
    graphic.updateAction({ data: payload });
  };

  // Live state sync from host HTTP state endpoint (keeps preview iframe & CEF in sync).
  async function syncState() {
    if (!STATE_URL) return;
    try {
      const res = await fetch(STATE_URL, { cache: 'no-store' });
      if (!res.ok) return;
      const body = await res.json();
      if (typeof body.version === 'number' && body.version === graphic._version) return;
      if (typeof body.version === 'number') graphic._version = body.version;
      if (body.data && typeof body.data === 'object') {
        graphic.updateAction({ data: body.data });
      }
      if (body.lastAction === 'stop') {
        graphic.stopAction();
      } else if (body.lastAction === 'play' && body.data && body.data.visible !== false) {
        graphic.playAction();
      }
    } catch {
      // ignore transient poll failures
    }
  }
  setInterval(syncState, 600);
})();
</script>
</body>
</html>`
}
