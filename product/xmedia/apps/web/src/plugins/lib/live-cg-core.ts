// Pure data-driven Live CG (Character Generator) template state, JSON patcher,
// and self-contained transparent HTML5 renderer (compatible with CEF / OBS Browser Source / EBU OGraf).

export type CgTemplateId = 'scoreboard' | 'player-card' | 'countdown' | 'ticker'

export interface ScoreboardData {
  league: string
  period: string
  clock: string
  homeName: string
  homeTag: string
  homeScore: number
  homeColor: string
  awayName: string
  awayTag: string
  awayScore: number
  awayColor: string
}

export interface PlayerCardData {
  name: string
  role: string
  team: string
  number: string
  stats: string
  accentColor: string
}

export interface CountdownData {
  title: string
  subtitle: string
  remainingSec: number
  urgentSec: number
  accentColor: string
}

export interface TickerData {
  badge: string
  speedSec: number
  accentColor: string
  items: string[]
}

export interface LiveCgState {
  activeTemplate: CgTemplateId
  visible: boolean
  scoreboard: ScoreboardData
  'player-card': PlayerCardData
  countdown: CountdownData
  ticker: TickerData
}

export interface CgTemplateMeta {
  id: CgTemplateId
  label: string
  description: string
}

export const CG_TEMPLATES: readonly CgTemplateMeta[] = [
  { id: 'scoreboard', label: '赛事比分牌', description: '顶部/底部双队比分、节次与比赛时钟' },
  { id: 'player-card', label: '球员/嘉宾卡', description: 'Lower-Third 姓名、号码、身份与实时数据条' },
  { id: 'countdown', label: '演播室倒计时', description: '开赛/中场/发布倒计时大字牌（临近自动预警）' },
  { id: 'ticker', label: '滚动字幕条', description: '底部新闻/赛事快讯无缝循环跑马灯' },
] as const

export function createDefaultCgState(): LiveCgState {
  return {
    activeTemplate: 'scoreboard',
    visible: true,
    scoreboard: {
      league: 'XMEDIA CHAMPIONSHIP',
      period: 'Q4 · FINAL',
      clock: '04:32',
      homeName: 'SHANGHAI DRAGONS',
      homeTag: 'SHD',
      homeScore: 88,
      homeColor: '#2563eb',
      awayName: 'BEIJING TIGERS',
      awayTag: 'BJT',
      awayScore: 84,
      awayColor: '#dc2626',
    },
    'player-card': {
      name: '林宇轩 · LIN YUXUAN',
      role: '主攻手 · CAPTAIN',
      team: 'SHANGHAI DRAGONS',
      number: '07',
      stats: '24 PTS · 8 AST · 62% FG',
      accentColor: '#38bdf8',
    },
    countdown: {
      title: '决赛即将开始',
      subtitle: 'GRAND FINALS · LIVE SOON',
      remainingSec: 300,
      urgentSec: 30,
      accentColor: '#f59e0b',
    },
    ticker: {
      badge: 'LIVE 快讯',
      speedSec: 22,
      accentColor: '#ef4444',
      items: [
        '欢迎收看 XMedia 4K 低延迟演播室信号',
        '当前导播主备链路正常 · EBU R128 响度达标',
        '慢动作回放通道 pgm-replay 已就绪，支持一键切播',
      ],
    },
  }
}

export function formatCountdown(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0))
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const s = safe % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

export interface JsonPatchResult {
  ok: boolean
  state: LiveCgState
  error?: string
}

/**
 * Applies a JSON string or plain object patch to the selected CG template,
 * validating types and keeping the state immutable.
 */
export function applyCgJsonPatch(
  state: LiveCgState,
  templateId: CgTemplateId,
  patch: string | Record<string, unknown>,
): JsonPatchResult {
  let obj: unknown = patch
  if (typeof patch === 'string') {
    try {
      obj = JSON.parse(patch)
    } catch (e) {
      return {
        ok: false,
        state,
        error: `JSON 解析失败: ${e instanceof Error ? e.message : String(e)}`,
      }
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, state, error: 'JSON 根节点必须是对象（Record）' }
  }
  const rec = obj as Record<string, unknown>

  // Support optional top-level envelope `{ template, visible, data }` from WS feeds
  const targetTemplate =
    typeof rec['template'] === 'string' &&
    CG_TEMPLATES.some((t) => t.id === rec['template'])
      ? (rec['template'] as CgTemplateId)
      : templateId
  const payload =
    rec['data'] && typeof rec['data'] === 'object' && !Array.isArray(rec['data'])
      ? (rec['data'] as Record<string, unknown>)
      : rec
  const nextVisible = typeof rec['visible'] === 'boolean' ? rec['visible'] : state.visible

  const currentTpl = state[targetTemplate]
  const merged = { ...currentTpl, ...payload }

  // Normalize numeric / array fields per template
  if (targetTemplate === 'scoreboard') {
    const sb = merged as ScoreboardData
    sb.homeScore = Math.max(0, Math.round(Number(sb.homeScore) || 0))
    sb.awayScore = Math.max(0, Math.round(Number(sb.awayScore) || 0))
  } else if (targetTemplate === 'countdown') {
    const cd = merged as CountdownData
    cd.remainingSec = Math.max(0, Math.round(Number(cd.remainingSec) || 0))
    cd.urgentSec = Math.max(0, Math.round(Number(cd.urgentSec) || 0))
  } else if (targetTemplate === 'ticker') {
    const tk = merged as TickerData
    tk.speedSec = Math.max(6, Math.min(120, Number(tk.speedSec) || 22))
    if (!Array.isArray(tk.items)) tk.items = state.ticker.items
    else tk.items = tk.items.map((x) => String(x)).filter(Boolean)
  }

  return {
    ok: true,
    state: {
      ...state,
      activeTemplate: targetTemplate,
      visible: nextVisible,
      [targetTemplate]: merged,
    },
  }
}

/**
 * Maps Live CG state to host `xmedia.compose.overlay` (`EsportsOverlayData` for
 * scoreboard, or standalone `/api/overlay/livecg` URL switch for all templates).
 */
export function buildCgOverlayCommand(state: LiveCgState): {
  command: 'data'
  payload: Record<string, unknown>
} {
  const sb = state.scoreboard
  const pc = state['player-card']
  return {
    command: 'data',
    payload: {
      matchTitle: sb.league,
      stageLabel: sb.period,
      bestOf: sb.clock,
      blueTeam: sb.homeName,
      blueTag: sb.homeTag,
      bluePlayer: pc.name,
      blueScore: sb.homeScore,
      redTeam: sb.awayName,
      redTag: sb.awayTag,
      redScore: sb.awayScore,
      visible: state.visible,
    },
  }
}

export function buildLiveCgUrlCommand(
  origin: string,
  version?: number,
): {
  command: 'url'
  payload: { url: string }
} {
  const clean = origin.replace(/\/+$/, '')
  const suffix =
    typeof version === 'number' && Number.isFinite(version) && version > 0
      ? `?v=${Math.floor(version)}`
      : ''
  return {
    command: 'url',
    payload: { url: `${clean}/api/overlay/livecg${suffix}` },
  }
}

function esc(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Generates a standalone transparent-background HTML5 graphic document that
 * can be rendered directly inside an iframe preview, CEF transparent overlay,
 * or OBS Browser Source, and accepts live `postMessage({ type: 'xmedia-cg-update', state })`.
 */
export function renderCgTemplateHtml(state: LiveCgState): string {
  const initialJson = JSON.stringify(state).replace(/</g, '\\u003c')
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>XMedia Live CG · ${esc(state.activeTemplate)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #f8fafc; }
  #root { width: 100%; height: 100%; position: relative; transition: opacity .28s ease, transform .28s ease; }
  #root.hidden { opacity: 0; transform: translateY(10px); pointer-events: none; }

  .sb { position: absolute; top: 20px; left: 50%; transform: translateX(-50%); display: flex; align-items: stretch; border-radius: 10px; overflow: hidden; box-shadow: 0 12px 32px rgba(0,0,0,.45); background: rgba(15,23,42,.92); border: 1px solid rgba(255,255,255,.16); min-width: 520px; }
  .sb-team { display: flex; align-items: center; gap: 10px; padding: 10px 16px; flex: 1; }
  .sb-tag { font-weight: 800; font-size: 13px; padding: 3px 8px; border-radius: 5px; letter-spacing: .05em; }
  .sb-name { font-weight: 700; font-size: 14px; white-space: nowrap; }
  .sb-score { font-size: 28px; font-weight: 900; font-variant-numeric: tabular-nums; padding: 0 10px; }
  .sb-mid { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 6px 16px; background: rgba(2,6,23,.85); border-left: 1px solid rgba(255,255,255,.1); border-right: 1px solid rgba(255,255,255,.1); }
  .sb-clock { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 18px; font-weight: 800; color: #38bdf8; }
  .sb-period { font-size: 10px; letter-spacing: .08em; color: #94a3b8; margin-top: 2px; }

  .pc { position: absolute; left: 32px; bottom: 28px; display: flex; align-items: stretch; border-radius: 10px; overflow: hidden; background: rgba(15,23,42,.92); border: 1px solid rgba(255,255,255,.16); box-shadow: 0 12px 30px rgba(0,0,0,.45); }
  .pc-num { width: 68px; display: flex; align-items: center; justify-content: center; font-size: 28px; font-weight: 900; color: #0f172a; }
  .pc-body { padding: 10px 18px; display: flex; flex-direction: column; gap: 3px; }
  .pc-name { font-size: 18px; font-weight: 800; letter-spacing: .02em; }
  .pc-role { font-size: 12px; color: #cbd5e1; }
  .pc-stats { font-family: ui-monospace, monospace; font-size: 12px; font-weight: 700; margin-top: 3px; }

  .cd { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
  .cd-box { padding: 22px 42px; border-radius: 14px; background: rgba(15,23,42,.92); border: 2px solid rgba(255,255,255,.18); text-align: center; box-shadow: 0 16px 42px rgba(0,0,0,.5); }
  .cd-sub { font-size: 11px; letter-spacing: .16em; color: #94a3b8; }
  .cd-title { font-size: 18px; font-weight: 700; margin: 4px 0 8px; }
  .cd-time { font-family: ui-monospace, monospace; font-size: 56px; font-weight: 900; font-variant-numeric: tabular-nums; line-height: 1; }
  .cd-time.urgent { color: #ef4444 !important; }

  .tk { position: absolute; left: 0; right: 0; bottom: 18px; height: 42px; display: flex; align-items: center; background: rgba(15,23,42,.92); border-top: 1px solid rgba(255,255,255,.15); border-bottom: 1px solid rgba(255,255,255,.15); overflow: hidden; }
  .tk-badge { flex-shrink: 0; height: 100%; padding: 0 16px; display: flex; align-items: center; font-weight: 800; font-size: 13px; letter-spacing: .06em; color: #fff; }
  .tk-track { flex: 1; overflow: hidden; white-space: nowrap; }
  .tk-rail { display: inline-block; padding-left: 100%; animation: xm-marquee var(--tk-dur, 22s) linear infinite; font-size: 14px; font-weight: 600; }
  @keyframes xm-marquee { 0% { transform: translateX(0); } 100% { transform: translateX(-100%); } }
</style>
</head>
<body>
<div id="root"></div>
<script>
  let cgState = ${initialJson};
  const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const fmtCd = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h > 0 ? p(h)+':'+p(m)+':'+p(r) : p(m)+':'+p(r);
  };
  function render(st) {
    const root = document.getElementById('root');
    root.classList.toggle('hidden', !st.visible);
    if (st.activeTemplate === 'scoreboard') {
      const d = st.scoreboard;
      root.innerHTML =
        '<div class="sb">' +
          '<div class="sb-team">' +
            '<span class="sb-tag" style="background:'+esc(d.homeColor)+'">'+esc(d.homeTag)+'</span>' +
            '<span class="sb-name">'+esc(d.homeName)+'</span>' +
            '<span class="sb-score" style="margin-left:auto">'+esc(d.homeScore)+'</span>' +
          '</div>' +
          '<div class="sb-mid">' +
            '<div class="sb-clock">'+esc(d.clock)+'</div>' +
            '<div class="sb-period">'+esc(d.period)+'</div>' +
          '</div>' +
          '<div class="sb-team">' +
            '<span class="sb-score">'+esc(d.awayScore)+'</span>' +
            '<span class="sb-name" style="margin-left:auto">'+esc(d.awayName)+'</span>' +
            '<span class="sb-tag" style="background:'+esc(d.awayColor)+'">'+esc(d.awayTag)+'</span>' +
          '</div>' +
        '</div>';
    } else if (st.activeTemplate === 'player-card') {
      const d = st['player-card'];
      root.innerHTML =
        '<div class="pc">' +
          '<div class="pc-num" style="background:'+esc(d.accentColor)+'">'+esc(d.number)+'</div>' +
          '<div class="pc-body">' +
            '<div class="pc-name">'+esc(d.name)+'</div>' +
            '<div class="pc-role">'+esc(d.team)+' · '+esc(d.role)+'</div>' +
            '<div class="pc-stats" style="color:'+esc(d.accentColor)+'">'+esc(d.stats)+'</div>' +
          '</div>' +
        '</div>';
    } else if (st.activeTemplate === 'countdown') {
      const d = st.countdown;
      const urgent = d.remainingSec <= d.urgentSec;
      root.innerHTML =
        '<div class="cd"><div class="cd-box" style="border-color:'+esc(d.accentColor)+'">' +
          '<div class="cd-sub">'+esc(d.subtitle)+'</div>' +
          '<div class="cd-title">'+esc(d.title)+'</div>' +
          '<div class="cd-time '+(urgent?'urgent':'')+'" style="color:'+esc(d.accentColor)+'">'+fmtCd(d.remainingSec)+'</div>' +
        '</div></div>';
    } else if (st.activeTemplate === 'ticker') {
      const d = st.ticker;
      const text = (d.items || []).map(esc).join(' &nbsp;&nbsp;●&nbsp;&nbsp; ');
      root.innerHTML =
        '<div class="tk" style="--tk-dur:'+esc(d.speedSec)+'s">' +
          '<div class="tk-badge" style="background:'+esc(d.accentColor)+'">'+esc(d.badge)+'</div>' +
          '<div class="tk-track"><div class="tk-rail">'+text+'</div></div>' +
        '</div>';
    }
  }
  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'xmedia-cg-update' && ev.data.state) {
      cgState = ev.data.state;
      render(cgState);
    }
  });
  render(cgState);
</script>
</body>
</html>`
}
