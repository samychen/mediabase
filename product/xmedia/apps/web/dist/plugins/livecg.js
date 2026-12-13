import { e as escHtml } from "../assets/agent-md-C3TdGbiK.js";
const CG_TEMPLATES = [
  { id: "scoreboard", label: "赛事比分牌", description: "顶部/底部双队比分、节次与比赛时钟" },
  { id: "player-card", label: "球员/嘉宾卡", description: "Lower-Third 姓名、号码、身份与实时数据条" },
  { id: "countdown", label: "演播室倒计时", description: "开赛/中场/发布倒计时大字牌（临近自动预警）" },
  { id: "ticker", label: "滚动字幕条", description: "底部新闻/赛事快讯无缝循环跑马灯" }
];
function createDefaultCgState() {
  return {
    activeTemplate: "scoreboard",
    visible: true,
    scoreboard: {
      league: "XMEDIA CHAMPIONSHIP",
      period: "Q4 · FINAL",
      clock: "04:32",
      homeName: "SHANGHAI DRAGONS",
      homeTag: "SHD",
      homeScore: 88,
      homeColor: "#2563eb",
      awayName: "BEIJING TIGERS",
      awayTag: "BJT",
      awayScore: 84,
      awayColor: "#dc2626"
    },
    "player-card": {
      name: "林宇轩 · LIN YUXUAN",
      role: "主攻手 · CAPTAIN",
      team: "SHANGHAI DRAGONS",
      number: "07",
      stats: "24 PTS · 8 AST · 62% FG",
      accentColor: "#38bdf8"
    },
    countdown: {
      title: "决赛即将开始",
      subtitle: "GRAND FINALS · LIVE SOON",
      remainingSec: 300,
      urgentSec: 30,
      accentColor: "#f59e0b"
    },
    ticker: {
      badge: "LIVE 快讯",
      speedSec: 22,
      accentColor: "#ef4444",
      items: [
        "欢迎收看 XMedia 4K 低延迟演播室信号",
        "当前导播主备链路正常 · EBU R128 响度达标",
        "慢动作回放通道 pgm-replay 已就绪，支持一键切播"
      ]
    }
  };
}
function formatCountdown(totalSec) {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor(safe % 3600 / 60);
  const s = safe % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
function applyCgJsonPatch(state, templateId, patch) {
  let obj = patch;
  if (typeof patch === "string") {
    try {
      obj = JSON.parse(patch);
    } catch (e) {
      return {
        ok: false,
        state,
        error: `JSON 解析失败: ${e instanceof Error ? e.message : String(e)}`
      };
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, state, error: "JSON 根节点必须是对象（Record）" };
  }
  const rec = obj;
  const targetTemplate = typeof rec["template"] === "string" && CG_TEMPLATES.some((t) => t.id === rec["template"]) ? rec["template"] : templateId;
  const payload = rec["data"] && typeof rec["data"] === "object" && !Array.isArray(rec["data"]) ? rec["data"] : rec;
  const nextVisible = typeof rec["visible"] === "boolean" ? rec["visible"] : state.visible;
  const currentTpl = state[targetTemplate];
  const merged = { ...currentTpl, ...payload };
  if (targetTemplate === "scoreboard") {
    const sb = merged;
    sb.homeScore = Math.max(0, Math.round(Number(sb.homeScore) || 0));
    sb.awayScore = Math.max(0, Math.round(Number(sb.awayScore) || 0));
  } else if (targetTemplate === "countdown") {
    const cd = merged;
    cd.remainingSec = Math.max(0, Math.round(Number(cd.remainingSec) || 0));
    cd.urgentSec = Math.max(0, Math.round(Number(cd.urgentSec) || 0));
  } else if (targetTemplate === "ticker") {
    const tk = merged;
    tk.speedSec = Math.max(6, Math.min(120, Number(tk.speedSec) || 22));
    if (!Array.isArray(tk.items)) tk.items = state.ticker.items;
    else tk.items = tk.items.map((x) => String(x)).filter(Boolean);
  }
  return {
    ok: true,
    state: {
      ...state,
      activeTemplate: targetTemplate,
      visible: nextVisible,
      [targetTemplate]: merged
    }
  };
}
function buildCgOverlayCommand(state) {
  const sb = state.scoreboard;
  const pc = state["player-card"];
  return {
    command: "data",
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
      visible: state.visible
    }
  };
}
function buildLiveCgUrlCommand(origin, version) {
  const clean = origin.replace(/\/+$/, "");
  const suffix = typeof version === "number" && Number.isFinite(version) && version > 0 ? `?v=${Math.floor(version)}` : "";
  return {
    command: "url",
    payload: { url: `${clean}/api/overlay/livecg${suffix}` }
  };
}
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function renderCgTemplateHtml(state) {
  const initialJson = JSON.stringify(state).replace(/</g, "\\u003c");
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
<\/script>
</body>
</html>`;
}
const STORAGE_CG = "xmedia:livecg:state:v1";
const CG_STYLES = `
#view-livecg .xm-cg-wrap { display:flex; flex-direction:column; gap:12px; }
#view-livecg .xm-cg-head { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px; }
#view-livecg .xm-cg-tpls { display:flex; flex-wrap:wrap; gap:6px; }
#view-livecg .xm-cg-tpl { padding:6px 12px; border-radius:8px; border:1px solid var(--xm-border); background:var(--xm-surface-2); color:var(--xm-text); font-size:12px; font-weight:600; cursor:pointer; }
#view-livecg .xm-cg-tpl.active { background:var(--xm-accent); border-color:var(--xm-accent); color:#fff; }

#view-livecg .xm-cg-stage { border-radius:12px; overflow:hidden; border:1px solid var(--xm-border); background:repeating-conic-gradient(#1e293b 0% 25%, #0f172a 0% 50%) 50% / 18px 18px; }
#view-livecg .xm-cg-stage-bar { display:flex; justify-content:space-between; align-items:center; padding:6px 12px; background:rgba(15,23,42,.9); color:#94a3b8; font-size:11px; }
#view-livecg .xm-cg-frame { width:100%; height:260px; border:0; display:block; background:transparent; }

#view-livecg .xm-cg-grid { display:grid; grid-template-columns:1.15fr 1fr; gap:12px; }
@media (max-width: 980px) { #view-livecg .xm-cg-grid { grid-template-columns:1fr; } }

#view-livecg .xm-cg-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
#view-livecg .xm-cg-field { display:flex; flex-direction:column; gap:4px; flex:1 1 140px; font-size:12px; }
#view-livecg .xm-cg-field label { color:var(--xm-muted); font-size:11px; }
#view-livecg .xm-cg-json { width:100%; min-height:190px; font-family:var(--xm-mono, monospace); font-size:12px; padding:10px; border-radius:8px; border:1px solid var(--xm-border); background:var(--xm-surface-2); color:var(--xm-text); resize:vertical; }
`;
function loadInitialCgState() {
  try {
    const raw = localStorage.getItem(STORAGE_CG);
    if (raw) {
      const parsed = JSON.parse(raw);
      const def = createDefaultCgState();
      return {
        ...def,
        ...parsed,
        scoreboard: { ...def.scoreboard, ...parsed.scoreboard ?? {} },
        "player-card": { ...def["player-card"], ...parsed["player-card"] ?? {} },
        countdown: { ...def.countdown, ...parsed.countdown ?? {} },
        ticker: { ...def.ticker, ...parsed.ticker ?? {} }
      };
    }
  } catch {
  }
  return createDefaultCgState();
}
const plugin = {
  id: "livecg",
  title: "演播室图文包装",
  area: "sidebar",
  group: "创作",
  order: 42,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M7 9h6M7 13h10M8 21h8"/></svg>',
  mount(el, ctx) {
    if (!document.getElementById("xm-livecg-styles")) {
      const style = document.createElement("style");
      style.id = "xm-livecg-styles";
      style.textContent = CG_STYLES;
      document.head.appendChild(style);
    }
    let state = loadInitialCgState();
    let cdTimer = null;
    let cdTargetMs = null;
    let feedWs = null;
    el.innerHTML = `
      <div class="xm-cg-wrap">
        <div class="panel xm-cg-head">
          <div>
            <h2 style="margin:0 0 4px">数据驱动演播室图文包装（Live CG）</h2>
            <div style="font-size:12px;color:var(--xm-muted)">HTML/CSS/JS 透明图层模板 · 支持 JSON / WebSocket 实时热更新与 CEF/OBS 浏览器源叠加</div>
          </div>
          <div class="xm-cg-row">
            <button type="button" id="cg-toggle-vis" class="secondary">👁 隐藏图层</button>
            <button type="button" id="cg-push-overlay">📡 推送至直播流叠加</button>
            <button type="button" id="cg-export-html" class="secondary">⬇ 导出透明 HTML</button>
          </div>
        </div>

        <div class="xm-cg-tpls" id="cg-tpl-bar"></div>

        <div class="xm-cg-stage">
          <div class="xm-cg-stage-bar">
            <span>透明图层实时预览（棋盘格为 Alpha 镂空区域）</span>
            <span id="cg-stage-status">就绪</span>
          </div>
          <iframe id="cg-preview-frame" class="xm-cg-frame" sandbox="allow-scripts"></iframe>
        </div>

        <div class="xm-cg-grid">
          <div class="panel">
            <h3 style="margin:0 0 10px;font-size:14px">快捷导播控制</h3>
            <div id="cg-quick-form"></div>
          </div>

          <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <h3 style="margin:0;font-size:14px">JSON 热更新 & WebSocket 实时数据源</h3>
              <button type="button" id="cg-apply-json">⚡ 应用 JSON</button>
            </div>
            <textarea id="cg-json-editor" class="xm-cg-json" spellcheck="false"></textarea>
            <div id="cg-json-msg" style="font-size:11px;color:var(--xm-muted);margin:6px 0 10px">修改 JSON 后点击「应用 JSON」即可无刷新热更新预览。</div>
            <div class="xm-cg-row">
              <input id="cg-ws-url" value="ws://127.0.0.1:8765/cg" style="flex:1;min-width:170px" placeholder="ws://127.0.0.1:8765/cg" />
              <button type="button" id="cg-ws-conn" class="secondary">连接数据源</button>
              <button type="button" id="cg-ws-disc" class="secondary">断开</button>
            </div>
            <div id="cg-ws-status" style="font-size:11px;color:var(--xm-muted);margin-top:6px">WebSocket 未连接（支持推送 {"template","visible","data"} 或当前模板字段 JSON）</div>
          </div>
        </div>
      </div>
    `;
    const q = (sel) => el.querySelector(sel);
    const iframe = q("#cg-preview-frame");
    let frameInitialized = false;
    const persistAndPushPreview = () => {
      var _a, _b;
      try {
        localStorage.setItem(STORAGE_CG, JSON.stringify(state));
      } catch {
      }
      if (!frameInitialized) {
        iframe.srcdoc = renderCgTemplateHtml(state);
        frameInitialized = true;
      } else {
        (_a = iframe.contentWindow) == null ? void 0 : _a.postMessage({ type: "xmedia-cg-update", state }, "*");
      }
      q("#cg-toggle-vis").textContent = state.visible ? "👁 隐藏图层" : "👁 显示图层";
      q("#cg-json-editor").value = JSON.stringify(state[state.activeTemplate], null, 2);
      q("#cg-stage-status").textContent = `${((_b = CG_TEMPLATES.find((t) => t.id === state.activeTemplate)) == null ? void 0 : _b.label) ?? state.activeTemplate} · ${state.visible ? "ON AIR" : "HIDDEN"}`;
    };
    const pushToStreamOverlay = async () => {
      const statusEl = q("#cg-stage-status");
      const html = renderCgTemplateHtml(state);
      let version;
      try {
        const postRes = await fetch("/api/overlay/livecg", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ html })
        });
        if (postRes.ok) {
          const body = await postRes.json();
          if (typeof body.version === "number") version = body.version;
        }
      } catch {
      }
      const cmd = state.activeTemplate === "scoreboard" ? buildCgOverlayCommand(state) : buildLiveCgUrlCommand(window.location.origin, version ?? Date.now());
      const res = await ctx.call("xmedia.compose.overlay", cmd);
      ctx.show(res);
      statusEl.textContent = res.error ? `叠加推送失败: ${res.error.message ?? "未检测到活跃合成流"}` : `已推送至直播流 (${(/* @__PURE__ */ new Date()).toLocaleTimeString()})`;
    };
    const renderTemplateTabs = () => {
      const bar = q("#cg-tpl-bar");
      bar.innerHTML = CG_TEMPLATES.map(
        (t) => `<button type="button" class="xm-cg-tpl ${t.id === state.activeTemplate ? "active" : ""}" data-tpl="${t.id}" title="${escHtml(t.description)}">${escHtml(t.label)}</button>`
      ).join("");
      bar.querySelectorAll("[data-tpl]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state = { ...state, activeTemplate: btn.dataset.tpl };
          renderAll();
        });
      });
    };
    const renderQuickForm = () => {
      var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m;
      const host = q("#cg-quick-form");
      if (state.activeTemplate === "scoreboard") {
        const d = state.scoreboard;
        host.innerHTML = `
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>赛事标题</label><input id="f-sb-league" value="${escHtml(d.league)}" /></div>
            <div class="xm-cg-field"><label>节次/赛段</label><input id="f-sb-period" value="${escHtml(d.period)}" /></div>
            <div class="xm-cg-field"><label>比赛时钟</label><input id="f-sb-clock" value="${escHtml(d.clock)}" /></div>
          </div>
          <div class="xm-cg-row" style="margin-bottom:10px">
            <div class="xm-cg-field"><label>主队名称</label><input id="f-sb-home" value="${escHtml(d.homeName)}" /></div>
            <div class="xm-cg-field"><label>客队名称</label><input id="f-sb-away" value="${escHtml(d.awayName)}" /></div>
          </div>
          <div class="xm-cg-row">
            <button type="button" id="f-sb-h-minus" class="secondary">主队 -1</button>
            <strong style="min-width:34px;text-align:center">${d.homeScore}</strong>
            <button type="button" id="f-sb-h-plus">主队 +1</button>
            <span style="margin:0 8px;color:var(--xm-muted)">VS</span>
            <button type="button" id="f-sb-a-minus" class="secondary">客队 -1</button>
            <strong style="min-width:34px;text-align:center">${d.awayScore}</strong>
            <button type="button" id="f-sb-a-plus">客队 +1</button>
            <button type="button" id="f-sb-reset" class="secondary" style="margin-left:auto">↺ 比分归零</button>
          </div>
        `;
        const bindText = (id, key) => {
          var _a2;
          (_a2 = host.querySelector(id)) == null ? void 0 : _a2.addEventListener("input", (e) => {
            state = { ...state, scoreboard: { ...state.scoreboard, [key]: e.target.value } };
            persistAndPushPreview();
          });
        };
        bindText("#f-sb-league", "league");
        bindText("#f-sb-period", "period");
        bindText("#f-sb-clock", "clock");
        bindText("#f-sb-home", "homeName");
        bindText("#f-sb-away", "awayName");
        const bump = (side, delta) => {
          state = {
            ...state,
            scoreboard: { ...state.scoreboard, [side]: Math.max(0, state.scoreboard[side] + delta) }
          };
          renderQuickForm();
          persistAndPushPreview();
        };
        (_a = host.querySelector("#f-sb-h-plus")) == null ? void 0 : _a.addEventListener("click", () => bump("homeScore", 1));
        (_b = host.querySelector("#f-sb-h-minus")) == null ? void 0 : _b.addEventListener("click", () => bump("homeScore", -1));
        (_c = host.querySelector("#f-sb-a-plus")) == null ? void 0 : _c.addEventListener("click", () => bump("awayScore", 1));
        (_d = host.querySelector("#f-sb-a-minus")) == null ? void 0 : _d.addEventListener("click", () => bump("awayScore", -1));
        (_e = host.querySelector("#f-sb-reset")) == null ? void 0 : _e.addEventListener("click", () => {
          state = { ...state, scoreboard: { ...state.scoreboard, homeScore: 0, awayScore: 0 } };
          renderQuickForm();
          persistAndPushPreview();
        });
      } else if (state.activeTemplate === "player-card") {
        const d = state["player-card"];
        host.innerHTML = `
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>姓名</label><input id="f-pc-name" value="${escHtml(d.name)}" /></div>
            <div class="xm-cg-field" style="flex:0 1 90px"><label>号码</label><input id="f-pc-num" value="${escHtml(d.number)}" /></div>
          </div>
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>所属队伍</label><input id="f-pc-team" value="${escHtml(d.team)}" /></div>
            <div class="xm-cg-field"><label>位置/头衔</label><input id="f-pc-role" value="${escHtml(d.role)}" /></div>
          </div>
          <div class="xm-cg-field"><label>实时数据条</label><input id="f-pc-stats" value="${escHtml(d.stats)}" /></div>
        `;
        const bind = (id, key) => {
          var _a2;
          (_a2 = host.querySelector(id)) == null ? void 0 : _a2.addEventListener("input", (e) => {
            state = { ...state, "player-card": { ...state["player-card"], [key]: e.target.value } };
            persistAndPushPreview();
          });
        };
        bind("#f-pc-name", "name");
        bind("#f-pc-num", "number");
        bind("#f-pc-team", "team");
        bind("#f-pc-role", "role");
        bind("#f-pc-stats", "stats");
      } else if (state.activeTemplate === "countdown") {
        const d = state.countdown;
        host.innerHTML = `
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>主标题</label><input id="f-cd-title" value="${escHtml(d.title)}" /></div>
            <div class="xm-cg-field"><label>副标题</label><input id="f-cd-sub" value="${escHtml(d.subtitle)}" /></div>
          </div>
          <div class="xm-cg-row">
            <strong style="font-family:var(--xm-mono,monospace);font-size:20px;min-width:74px" id="f-cd-readout">${formatCountdown(d.remainingSec)}</strong>
            <button type="button" id="f-cd-toggle">${cdTimer ? "⏸ 暂停倒计时" : "▶ 开始倒计时"}</button>
            <button type="button" id="f-cd-add60" class="secondary">+60 秒</button>
            <button type="button" id="f-cd-reset" class="secondary">↺ 重置 05:00</button>
          </div>
        `;
        (_f = host.querySelector("#f-cd-title")) == null ? void 0 : _f.addEventListener("input", (e) => {
          state = { ...state, countdown: { ...state.countdown, title: e.target.value } };
          persistAndPushPreview();
        });
        (_g = host.querySelector("#f-cd-sub")) == null ? void 0 : _g.addEventListener("input", (e) => {
          state = { ...state, countdown: { ...state.countdown, subtitle: e.target.value } };
          persistAndPushPreview();
        });
        (_h = host.querySelector("#f-cd-toggle")) == null ? void 0 : _h.addEventListener("click", () => {
          if (cdTimer) {
            clearInterval(cdTimer);
            cdTimer = null;
            cdTargetMs = null;
          } else {
            cdTargetMs = Date.now() + Math.max(0, state.countdown.remainingSec) * 1e3;
            cdTimer = setInterval(() => {
              if (cdTargetMs === null) return;
              const nextSec = Math.max(0, Math.ceil((cdTargetMs - Date.now()) / 1e3));
              if (nextSec !== state.countdown.remainingSec) {
                state = {
                  ...state,
                  countdown: { ...state.countdown, remainingSec: nextSec }
                };
                const r = host.querySelector("#f-cd-readout");
                if (r) r.textContent = formatCountdown(nextSec);
                persistAndPushPreview();
              }
              if (nextSec <= 0) {
                if (cdTimer) clearInterval(cdTimer);
                cdTimer = null;
                cdTargetMs = null;
                renderQuickForm();
              }
            }, 250);
          }
          renderQuickForm();
        });
        (_i = host.querySelector("#f-cd-add60")) == null ? void 0 : _i.addEventListener("click", () => {
          const nextSec = state.countdown.remainingSec + 60;
          if (cdTargetMs !== null) cdTargetMs += 6e4;
          state = { ...state, countdown: { ...state.countdown, remainingSec: nextSec } };
          renderQuickForm();
          persistAndPushPreview();
        });
        (_j = host.querySelector("#f-cd-reset")) == null ? void 0 : _j.addEventListener("click", () => {
          if (cdTargetMs !== null) cdTargetMs = Date.now() + 3e5;
          state = { ...state, countdown: { ...state.countdown, remainingSec: 300 } };
          renderQuickForm();
          persistAndPushPreview();
        });
      } else {
        const d = state.ticker;
        host.innerHTML = `
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>角标文字</label><input id="f-tk-badge" value="${escHtml(d.badge)}" /></div>
            <div class="xm-cg-field" style="flex:0 1 130px"><label>滚动周期 (秒)</label><input id="f-tk-speed" type="number" min="6" max="120" value="${d.speedSec}" /></div>
          </div>
          <div class="xm-cg-row" style="margin-bottom:8px">
            <input id="f-tk-new" style="flex:1" placeholder="输入新的快讯条目…" />
            <button type="button" id="f-tk-add">+ 添加条目</button>
          </div>
          <div style="font-size:12px;color:var(--xm-muted)">当前共 ${d.items.length} 条滚动字幕</div>
        `;
        (_k = host.querySelector("#f-tk-badge")) == null ? void 0 : _k.addEventListener("input", (e) => {
          state = { ...state, ticker: { ...state.ticker, badge: e.target.value } };
          persistAndPushPreview();
        });
        (_l = host.querySelector("#f-tk-speed")) == null ? void 0 : _l.addEventListener("input", (e) => {
          state = { ...state, ticker: { ...state.ticker, speedSec: Number(e.target.value) || 22 } };
          persistAndPushPreview();
        });
        (_m = host.querySelector("#f-tk-add")) == null ? void 0 : _m.addEventListener("click", () => {
          const inp = host.querySelector("#f-tk-new");
          const val = inp == null ? void 0 : inp.value.trim();
          if (!val) return;
          state = { ...state, ticker: { ...state.ticker, items: [...state.ticker.items, val] } };
          if (inp) inp.value = "";
          renderQuickForm();
          persistAndPushPreview();
        });
      }
    };
    const renderAll = () => {
      renderTemplateTabs();
      renderQuickForm();
      persistAndPushPreview();
    };
    q("#cg-toggle-vis").addEventListener("click", () => {
      state = { ...state, visible: !state.visible };
      persistAndPushPreview();
    });
    q("#cg-push-overlay").addEventListener("click", () => {
      void pushToStreamOverlay();
    });
    q("#cg-export-html").addEventListener("click", () => {
      const html = renderCgTemplateHtml(state);
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `xmedia-livecg-${state.activeTemplate}.html`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1e3);
    });
    q("#cg-apply-json").addEventListener("click", () => {
      const raw = q("#cg-json-editor").value;
      const res = applyCgJsonPatch(state, state.activeTemplate, raw);
      const msgEl = q("#cg-json-msg");
      if (!res.ok) {
        msgEl.textContent = res.error ?? "JSON 校验失败";
        msgEl.style.color = "var(--xm-danger, #ef4444)";
        return;
      }
      state = res.state;
      msgEl.textContent = `✓ 已热更新 (${(/* @__PURE__ */ new Date()).toLocaleTimeString()})`;
      msgEl.style.color = "var(--xm-ok, #22c55e)";
      renderAll();
    });
    const disconnectFeed = () => {
      if (feedWs) {
        try {
          feedWs.close();
        } catch {
        }
        feedWs = null;
      }
      q("#cg-ws-status").textContent = "WebSocket 已断开";
    };
    q("#cg-ws-conn").addEventListener("click", () => {
      disconnectFeed();
      const url = q("#cg-ws-url").value.trim();
      if (!url) return;
      const statusEl = q("#cg-ws-status");
      statusEl.textContent = `正在连接 ${url}…`;
      try {
        const ws = new WebSocket(url);
        feedWs = ws;
        ws.addEventListener("open", () => {
          statusEl.textContent = `● 已连接实时数据源 (${url})`;
        });
        ws.addEventListener("message", (ev) => {
          const res = applyCgJsonPatch(state, state.activeTemplate, ev.data);
          if (res.ok) {
            state = res.state;
            renderAll();
            void pushToStreamOverlay();
          }
        });
        ws.addEventListener("error", () => {
          statusEl.textContent = `连接失败：请检查数据源服务 ${url}`;
        });
        ws.addEventListener("close", () => {
          if (feedWs === ws) feedWs = null;
        });
      } catch (e) {
        statusEl.textContent = `连接异常: ${e instanceof Error ? e.message : String(e)}`;
      }
    });
    q("#cg-ws-disc").addEventListener("click", disconnectFeed);
    renderAll();
    el.__cgCleanup = () => {
      if (cdTimer) clearInterval(cdTimer);
      disconnectFeed();
    };
  },
  unmount(el) {
    var _a;
    (_a = el.__cgCleanup) == null ? void 0 : _a.call(el);
  }
};
export {
  plugin as default
};
