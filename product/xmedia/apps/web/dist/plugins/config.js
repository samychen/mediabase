import { f as fmtDay, a as fmtClock } from "../assets/_lib-Bu1zt2Zh.js";
import { e as escHtml } from "../assets/replay-tools-D2NRgFXX.js";
import { s as setVisibleInterval } from "../assets/visible-interval-CLURG5pc.js";
function fieldKind(value) {
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number") return "number";
  if (typeof value === "string" || value === null) return "string";
  return "complex";
}
const GROUP_RULES = [
  { group: "rtsp", prefixes: ["rtsp"] },
  { group: "rtmp", prefixes: ["rtmp"] },
  { group: "hls", prefixes: ["hls"] },
  { group: "webrtc", prefixes: ["webrtc"] },
  { group: "srt", prefixes: ["srt"] },
  { group: "mqtt", prefixes: ["mqtt"] },
  { group: "record", prefixes: ["record"] },
  { group: "auth", prefixes: ["auth"] },
  { group: "servers", prefixes: ["api", "metrics", "playback", "pprof"] },
  { group: "paths", prefixes: ["path"] }
];
const GROUP_ORDER = ["general", "servers", "rtsp", "rtmp", "hls", "webrtc", "srt", "mqtt", "record", "auth", "paths", "other"];
function groupOf(key) {
  const lower = key.toLowerCase();
  for (const rule of GROUP_RULES) {
    for (const prefix of rule.prefixes) {
      if (lower.startsWith(prefix)) return rule.group;
    }
  }
  if (lower.startsWith("log") || lower.startsWith("session") || lower.startsWith("udp") || lower.startsWith("read")) return "general";
  return "other";
}
function groupConfig(config) {
  const buckets = /* @__PURE__ */ new Map();
  for (const key of Object.keys(config).sort()) {
    const group = groupOf(key);
    const field = { key, kind: fieldKind(config[key]), value: config[key] };
    const fields = buckets.get(group);
    if (fields === void 0) buckets.set(group, [field]);
    else fields.push(field);
  }
  const known = GROUP_ORDER.filter((g) => buckets.has(g)).map((g) => ({ group: g, fields: buckets.get(g) ?? [] }));
  const extra = [...buckets.keys()].filter((g) => !GROUP_ORDER.includes(g)).sort().map((g) => ({ group: g, fields: buckets.get(g) ?? [] }));
  return [...known, ...extra];
}
function seedDraft(config) {
  const draft = {};
  for (const [key, value] of Object.entries(config)) {
    const kind = fieldKind(value);
    if (kind === "bool") draft[key] = value;
    else if (kind === "number") draft[key] = value;
    else if (kind === "string") draft[key] = value ?? "";
  }
  return draft;
}
function configDiff(config, draft) {
  const out = {};
  for (const [key, drafted] of Object.entries(draft)) {
    if (!(key in config)) continue;
    const original = config[key];
    if (typeof drafted === "boolean") {
      if (original !== drafted) out[key] = drafted;
    } else if (typeof drafted === "number") {
      if (typeof original !== "number" || !Number.isFinite(drafted) || original !== drafted) {
        if (Number.isFinite(drafted)) out[key] = drafted;
      }
    } else {
      const originalText = original === null ? "" : typeof original === "string" ? original : null;
      if (originalText === null) continue;
      if (originalText !== drafted) out[key] = drafted;
    }
  }
  return out;
}
function filterConfigGroups(groups, query) {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  const matched = [];
  for (const g of groups) {
    if (g.group.toLowerCase().includes(q)) {
      matched.push(g);
      continue;
    }
    const fields = g.fields.filter((f) => f.key.toLowerCase().includes(q));
    if (fields.length > 0) matched.push({ group: g.group, fields });
  }
  return matched;
}
function configDiffEntries(config, draft) {
  const diff = configDiff(config, draft);
  return Object.keys(diff).sort().map((key) => ({
    key,
    before: config[key],
    after: diff[key]
  }));
}
function buildRollbackPatch(previousConfig, appliedDiff) {
  const rollback = {};
  for (const key of Object.keys(appliedDiff)) {
    if (!(key in previousConfig)) continue;
    const orig = previousConfig[key];
    if (typeof orig === "boolean" || typeof orig === "number" || typeof orig === "string") {
      rollback[key] = orig;
    } else if (orig === null) {
      rollback[key] = "";
    }
  }
  return rollback;
}
function pushConfigSnapshot(history, snapshot, maxItems = 10) {
  const cap = Math.max(1, Math.floor(maxItems));
  return [snapshot, ...history].slice(0, cap);
}
const TOKEN_SOON_MS = 10 * 60 * 1e3;
const HISTORY_KEY = "xmedia:mtxconfig:history";
function loadHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
function saveHistory(items) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items));
  } catch {
  }
}
const fmtVal = (v) => {
  if (v === void 0) return "—";
  if (v === null) return "null";
  if (typeof v === "string") return v === "" ? '""' : v;
  return String(v);
};
const plugin = {
  id: "mtxconfig",
  title: "配置与引擎",
  area: "sidebar",
  group: "工具",
  order: 45,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  mount(el, ctx) {
    const { call } = ctx;
    el.innerHTML = `
      <header class="view-head">
        <h1>配置与引擎</h1>
        <p>统一管理引擎监督状态、多服务器注册表与 MediaMTX 全局配置：支持变更 Diff 预览与一键回滚上一版本。</p>
      </header>

      <div class="panel">
        <div class="panel-head" style="margin-bottom:8px">
          <h2 style="margin:0">引擎与诊断状态</h2>
          <div class="row" style="gap:8px;align-items:center">
            <span id="eng-badge" class="badge pause">检测中…</span>
            <span id="eng-meta" class="label"></span>
            <button id="eng-refresh" class="btn" type="button">🔄 刷新诊断</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:10px">
          <details>
            <summary class="label" style="cursor:pointer">原始引擎健康 JSON (/api/health)</summary>
            <pre id="state" style="margin-top:6px;max-height:180px;overflow:auto">连接中…</pre>
          </details>
          <details>
            <summary class="label" style="cursor:pointer">最近一次 RPC 调用结果</summary>
            <pre id="out-detail" style="margin-top:6px;max-height:180px;overflow:auto">—</pre>
          </details>
        </div>
      </div>

      <div class="panel">
        <h2>服务器注册表</h2>
        <div class="row" style="margin-bottom: 8px">
          <select id="cf-active" style="flex: 1 1 260px; min-width: 0"></select>
        </div>
        <div class="xm-table-wrap"><table class="jobs" id="cf-servers"><tbody></tbody></table></div>
        <div class="row" style="margin-top: 10px;gap:6px;flex-wrap:wrap">
          <input id="cf-srv-name" size="10" placeholder="名称 (office)">
          <input id="cf-srv-url" class="grow" size="30" placeholder="http://192.168.1.10:9997" style="font-family: var(--xm-mono)">
          <input id="cf-srv-user" size="12" placeholder="用户（留空=保留）">
          <input id="cf-srv-pass" size="12" type="password" placeholder="密码（留空=保留）" autocomplete="new-password">
          <input id="cf-srv-token" size="14" type="password" placeholder="Bearer（留空=保留）" autocomplete="off">
          <button id="cf-srv-submit" class="btn primary">注册</button>
          <button id="cf-srv-cancel" class="btn" style="display:none">取消编辑</button>
        </div>
        <p class="hint" id="cf-srv-msg"></p>
      </div>

      <div class="panel">
        <h2>全局配置（MediaMTX 上游真相）</h2>
        <div class="row" style="margin-bottom: 8px;gap:8px;flex-wrap:wrap;align-items:center">
          <button id="cf-refresh" class="btn">重读</button>
          <button id="cf-save" class="btn primary" disabled>保存 diff</button>
          <button id="cf-reset" class="btn" disabled>还原草稿</button>
          <button id="cf-rollback" class="btn" disabled title="一键回滚最近一次保存的全局配置改动">↶ 回滚上一版本</button>
          <span id="cf-dirty" class="badge pause" style="display:none"></span>
          <input id="cf-search" type="search" placeholder="筛选配置键或分组（如 rtsp / record / webrtc）…" style="flex:1 1 220px;min-width:160px">
          <button id="cf-toggle-all" class="btn" type="button">全部展开</button>
        </div>
        <p class="hint" id="cf-msg" style="color: var(--xm-muted)"></p>

        <div id="cf-diff-box" style="display:none;margin:10px 0;padding:10px;border:1px solid var(--xm-warn,#f59e0b);border-radius:8px;background:var(--xm-panel-soft)">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px">
            <strong style="font-size:12.5px">变更 Diff 预览（保存仅提交以下字段）</strong>
            <span class="label">global patch 会立即影响 listener</span>
          </div>
          <div class="xm-table-wrap">
            <table class="jobs">
              <thead><tr><th>配置键</th><th>原值</th><th>新值</th></tr></thead>
              <tbody id="cf-diff-body"></tbody>
            </table>
          </div>
        </div>

        <details id="cf-history-details" style="margin:8px 0">
          <summary class="label" style="cursor:pointer">配置变更历史与版本回滚 <span id="cf-history-count"></span></summary>
          <div id="cf-history-list" style="margin-top:8px"></div>
        </details>

        <div id="cf-groups" style="margin-top: 8px"></div>
      </div>`;
    const $id = (id) => el.querySelector("#" + id);
    const note = (text, isError) => {
      const node = $id("cf-srv-msg");
      node.textContent = text;
      node.style.color = isError ? "var(--xm-danger)" : "";
    };
    const refreshEngine = async () => {
      const stateEl = $id("state");
      const badge = $id("eng-badge");
      const meta = $id("eng-meta");
      try {
        const res = await fetch("/api/health");
        const health = await res.json();
        const xm = health.xmedia;
        const ok = (xm == null ? void 0 : xm.running) === true;
        badge.className = `badge ${ok ? "done" : "fail"}`;
        badge.textContent = ok ? "引擎运行中" : "引擎未运行";
        const uptimeSec = typeof (xm == null ? void 0 : xm.uptimeMs) === "number" ? Math.round(xm.uptimeMs / 1e3) : null;
        meta.textContent = ok ? `${(xm == null ? void 0 : xm.pid) ? `PID ${xm.pid}` : "运行正常"}${uptimeSec !== null ? ` · 已运行 ${uptimeSec}s` : ""}` : "宿主已响应，引擎离线";
        stateEl.textContent = JSON.stringify(xm ?? { offline: true }, null, 2);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        badge.className = "badge fail";
        badge.textContent = "宿主不可达";
        meta.textContent = msg.slice(0, 80);
        stateEl.textContent = `health 不可用: ${msg}`;
      }
    };
    $id("eng-refresh").addEventListener("click", () => {
      void refreshEngine();
    });
    const isVisible = () => {
      var _a;
      return document.visibilityState === "visible" && ((_a = ctx.activeView) == null ? void 0 : _a.call(ctx)) === "mtxconfig";
    };
    const enginePoll = setVisibleInterval(() => {
      if (isVisible()) void refreshEngine();
    }, 1e4, { catchUpOnVisible: false });
    const offViewActivated = ctx.on("xmedia:view-activated", ({ id }) => {
      if (id === "mtxconfig") void refreshEngine();
    });
    const onVisibilityChange = () => {
      if (isVisible()) void refreshEngine();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    let cfg = null;
    let draft = {};
    let cfgSaving = false;
    let searchQuery = "";
    let expandAll = false;
    let history = loadHistory();
    const numText = (v) => typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    const renderHistory = () => {
      const countEl = $id("cf-history-count");
      const listEl = $id("cf-history-list");
      const rollbackBtn = $id("cf-rollback");
      rollbackBtn.disabled = history.length === 0 || cfgSaving || cfg === null;
      countEl.textContent = history.length > 0 ? `(${history.length})` : "(暂无)";
      if (history.length === 0) {
        listEl.innerHTML = '<p class="hint">尚无已保存的配置变更快照。</p>';
        return;
      }
      listEl.innerHTML = history.map((snap, idx) => `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 8px;border:1px solid var(--xm-border);border-radius:6px;margin-bottom:6px;background:var(--xm-panel-soft)">
          <div>
            <span class="badge ${idx === 0 ? "run" : "cancel"}">${idx === 0 ? "最近一次" : `历史 #${idx + 1}`}</span>
            <span class="label" style="margin-left:6px">${escHtml(fmtDay(snap.savedAt))} ${escHtml(fmtClock(snap.savedAt))}</span>
            <code style="margin-left:8px;font-size:11.5px">${escHtml(snap.changedKeys.join(", "))}</code>
          </div>
          <button class="btn" type="button" data-rollback-id="${escHtml(snap.id)}" style="font-size:11.5px">↶ 回滚此变更</button>
        </div>
      `).join("");
    };
    const renderGroups = () => {
      const wrap = $id("cf-groups");
      const diffBox = $id("cf-diff-box");
      const diffBody = $id("cf-diff-body");
      if (cfg === null) {
        wrap.innerHTML = '<p class="hint">尚未加载</p>';
        diffBox.style.display = "none";
        renderHistory();
        return;
      }
      const entries = configDiffEntries(cfg, draft);
      const dirtyCount = entries.length;
      $id("cf-save").disabled = dirtyCount === 0 || cfgSaving;
      $id("cf-reset").disabled = dirtyCount === 0;
      const dirtyEl = $id("cf-dirty");
      dirtyEl.style.display = dirtyCount > 0 ? "" : "none";
      dirtyEl.textContent = `待保存 ${dirtyCount} 项`;
      if (dirtyCount > 0) {
        diffBox.style.display = "";
        diffBody.innerHTML = entries.map((e) => `
          <tr>
            <td class="path">${escHtml(e.key)}</td>
            <td class="path" style="color:var(--xm-muted);text-decoration:line-through">${escHtml(fmtVal(e.before))}</td>
            <td class="path" style="color:var(--xm-ok);font-weight:600">${escHtml(fmtVal(e.after))}</td>
          </tr>
        `).join("");
      } else {
        diffBox.style.display = "none";
        diffBody.innerHTML = "";
      }
      renderHistory();
      const groups = filterConfigGroups(groupConfig(cfg), searchQuery);
      wrap.innerHTML = "";
      if (groups.length === 0) {
        wrap.innerHTML = '<p class="hint">没有匹配的配置键，请尝试其他关键字。</p>';
        return;
      }
      const shouldOpen = expandAll || searchQuery.trim() !== "";
      for (const g of groups) {
        const details = document.createElement("details");
        if (shouldOpen) details.open = true;
        details.style.cssText = "border: 1px solid var(--xm-border); border-radius: 8px; padding: 6px 10px; margin-bottom: 6px";
        const fields = g.fields.map((f) => {
          const keyHtml = `<span class="label" title="${escHtml(f.key)}" style="font-family: var(--xm-mono)">${escHtml(f.key)}</span>`;
          const keyCol = `<div style="flex:0 1 240px;min-width:150px;word-break:break-all">${keyHtml}</div>`;
          if (f.kind === "complex") {
            return `<div class="row" style="align-items:flex-start">${keyCol}
              <pre style="flex:1 1 220px;min-width:0" title="复合值只读——它的编辑器是 mediamtx.yml">${escHtml(JSON.stringify(f.value, null, 1))}</pre></div>`;
          }
          if (f.kind === "bool") {
            return `<div class="row">${keyCol}
              <input type="checkbox" data-cf-key="${escHtml(f.key)}" data-cf-kind="bool" ${draft[f.key] === true ? "checked" : ""}></div>`;
          }
          if (f.kind === "number") {
            return `<div class="row">${keyCol}
              <input type="number" step="any" data-cf-key="${escHtml(f.key)}" data-cf-kind="number" value="${escHtml(numText(draft[f.key]))}" style="max-width: 200px"></div>`;
          }
          return `<div class="row">${keyCol}
            <input type="text" data-cf-key="${escHtml(f.key)}" data-cf-kind="string" value="${escHtml(typeof draft[f.key] === "string" ? draft[f.key] : "")}" style="flex:1 1 240px;min-width:0"></div>`;
        }).join("");
        details.innerHTML = `<summary class="label" style="cursor:pointer">${escHtml(g.group)} · ${g.fields.length}</summary>
          <div style="padding: 8px 0">${fields}</div>`;
        wrap.appendChild(details);
      }
    };
    $id("cf-groups").addEventListener("change", (event) => {
      const target = event.target;
      const input = target == null ? void 0 : target.closest("input[data-cf-key]");
      if (!input || cfg === null) return;
      const key = input.dataset.cfKey;
      if (!key) return;
      if (input.dataset.cfKind === "bool") draft[key] = input.checked;
      else if (input.dataset.cfKind === "number") draft[key] = input.value === "" ? Number.NaN : Number(input.value);
      else draft[key] = input.value;
      renderGroups();
    });
    const loadConfig = async () => {
      $id("cf-refresh").disabled = true;
      const value = await call("mediamtx.config.global.get");
      $id("cf-refresh").disabled = false;
      if (value && value.error) {
        cfg = null;
        $id("cf-msg").textContent = `全局配置不可达: ${value.error.message ?? JSON.stringify(value.error)}`;
        renderGroups();
        return;
      }
      cfg = value.config ?? {};
      draft = seedDraft(cfg);
      $id("cf-msg").textContent = `已加载 ${Object.keys(cfg).length} 个键 —— 修改后可实时预览 Diff，保存后支持一键回滚`;
      renderGroups();
    };
    const applyRollback = async (snap) => {
      if (cfgSaving) return;
      const keys = Object.keys(snap.rollbackPatch);
      if (keys.length === 0) return;
      cfgSaving = true;
      $id("cf-rollback").disabled = true;
      const res = await call("mediamtx.config.global.patch", { values: snap.rollbackPatch });
      cfgSaving = false;
      if (res && res.error) {
        $id("cf-msg").textContent = `回滚失败: ${res.error.message ?? JSON.stringify(res.error)}`;
        $id("cf-msg").style.color = "var(--xm-danger)";
        renderGroups();
        return;
      }
      history = history.filter((item) => item.id !== snap.id);
      saveHistory(history);
      $id("cf-msg").style.color = "";
      await loadConfig();
      $id("cf-msg").textContent = `已回滚 ${keys.length} 项配置（${keys.join(", ")}）`;
    };
    $id("cf-save").addEventListener("click", async () => {
      if (cfg === null || cfgSaving) return;
      const dirty = configDiff(cfg, draft);
      const changedKeys = Object.keys(dirty).sort();
      if (changedKeys.length === 0) return;
      const rollbackPatch = buildRollbackPatch(cfg, dirty);
      cfgSaving = true;
      $id("cf-save").disabled = true;
      const res = await call("mediamtx.config.global.patch", { values: dirty });
      cfgSaving = false;
      if (res && res.error) {
        $id("cf-msg").textContent = `保存失败: ${res.error.message ?? JSON.stringify(res.error)}`;
        $id("cf-msg").style.color = "var(--xm-danger)";
        renderGroups();
        return;
      }
      if (Object.keys(rollbackPatch).length > 0) {
        history = pushConfigSnapshot(history, {
          id: `snap_${Date.now()}`,
          savedAt: (/* @__PURE__ */ new Date()).toISOString(),
          changedKeys,
          rollbackPatch
        }, 10);
        saveHistory(history);
      }
      $id("cf-msg").style.color = "";
      await loadConfig();
      $id("cf-msg").textContent = `已保存 ${changedKeys.length} 项变更并记录回滚快照`;
    });
    $id("cf-rollback").addEventListener("click", () => {
      const latest = history[0];
      if (latest) void applyRollback(latest);
    });
    $id("cf-history-list").addEventListener("click", (event) => {
      var _a;
      const btn = (_a = event.target) == null ? void 0 : _a.closest("button[data-rollback-id]");
      if (!(btn == null ? void 0 : btn.dataset.rollbackId)) return;
      const snap = history.find((item) => item.id === btn.dataset.rollbackId);
      if (snap) void applyRollback(snap);
    });
    $id("cf-reset").addEventListener("click", () => {
      if (cfg !== null) draft = seedDraft(cfg);
      renderGroups();
    });
    $id("cf-refresh").addEventListener("click", () => {
      void loadConfig();
    });
    $id("cf-search").addEventListener("input", (e) => {
      searchQuery = e.target.value;
      renderGroups();
    });
    $id("cf-toggle-all").addEventListener("click", () => {
      expandAll = !expandAll;
      $id("cf-toggle-all").textContent = expandAll ? "全部折叠" : "全部展开";
      renderGroups();
    });
    let servers = [];
    let activeServer = null;
    let editing = null;
    const SRV_FIELDS = ["name", "url", "user", "pass", "token"];
    const srvForm = () => ({
      name: $id("cf-srv-name").value.trim(),
      url: $id("cf-srv-url").value.trim(),
      username: $id("cf-srv-user").value.trim(),
      password: $id("cf-srv-pass").value,
      token: $id("cf-srv-token").value.trim()
    });
    const resetSrvForm = () => {
      for (const f of SRV_FIELDS) $id(`cf-srv-${f}`).value = "";
      $id("cf-srv-name").disabled = false;
      editing = null;
      $id("cf-srv-submit").textContent = "注册";
      $id("cf-srv-submit").classList.add("primary");
      $id("cf-srv-cancel").style.display = "none";
    };
    const tokenBadge = (expiresAt) => {
      const ms = expiresAt * 1e3;
      const iso = new Date(ms).toISOString();
      const time = `${fmtDay(iso)} ${fmtClock(iso)}`;
      if (ms < Date.now()) return { state: "fail", text: `已过期 ${time}` };
      if (ms - Date.now() < TOKEN_SOON_MS) return { state: "pause", text: `即将过期 ${time}` };
      return { state: "cancel", text: `有效期至 ${time}` };
    };
    const renderServers = () => {
      const sel = $id("cf-active");
      sel.innerHTML = servers.map((s) => `<option value="${escHtml(s.name)}" ${s.name === activeServer ? "selected" : ""}>${escHtml(s.name)} · ${escHtml(s.url)}</option>`).join("");
      const tbody = $id("cf-servers").querySelector("tbody");
      tbody.innerHTML = servers.map((s) => {
        const exp = s.expiresAt !== null ? (() => {
          const b = tokenBadge(s.expiresAt);
          return `<span class="badge ${b.state}">${b.text}</span>`;
        })() : escHtml(s.auth ?? "");
        return `<tr>
          <td class="path">${escHtml(s.name)}${s.name === activeServer ? " · 当前" : ""}</td>
          <td class="path">${escHtml(s.url)}</td>
          <td>${exp}</td>
          <td>
            <button class="btn" data-edit="${escHtml(s.name)}" data-url="${escHtml(s.url)}">编辑</button>
            <button class="btn" data-remove="${escHtml(s.name)}" ${s.name === activeServer ? "disabled" : ""}>删除</button>
          </td>
        </tr>`;
      }).join("");
    };
    const loadServers = async () => {
      const value = await call("mediamtx.servers.list");
      if (value && value.error) {
        note(`注册表不可读: ${value.error.message ?? ""}`, true);
        return;
      }
      servers = value.servers ?? [];
      activeServer = value.active ?? null;
      renderServers();
    };
    $id("cf-active").addEventListener("change", async (e) => {
      const name = e.target.value;
      if (name === "" || name === activeServer) return;
      const res = await call("mediamtx.servers.switch", { name });
      if (res && res.error) {
        note(`切换失败: ${res.error.message ?? ""}`, true);
        return;
      }
      activeServer = name;
      note(`已切换到 ${name}`, false);
      renderServers();
    });
    $id("cf-srv-submit").addEventListener("click", async () => {
      const form = srvForm();
      if (form.name === "" || form.url === "") {
        note("名称与 URL 必填", true);
        return;
      }
      const payload = { name: form.name, url: form.url };
      if (form.username !== "") {
        payload.username = form.username;
        payload.password = form.password;
      }
      if (form.token !== "") payload.token = form.token;
      const res = await call(editing === null ? "mediamtx.servers.add" : "mediamtx.servers.update", payload);
      if (res && res.error) {
        note(`${editing === null ? "注册" : "更新"}失败: ${res.error.message ?? ""}`, true);
        return;
      }
      note(`${editing === null ? "已注册" : "已更新"} ${form.name}`, false);
      resetSrvForm();
      void loadServers();
    });
    $id("cf-srv-cancel").addEventListener("click", resetSrvForm);
    $id("cf-servers").addEventListener("click", (event) => {
      const target = event.target;
      const editBtn = target == null ? void 0 : target.closest("button[data-edit]");
      if (editBtn) {
        editing = editBtn.dataset.edit ?? null;
        $id("cf-srv-name").value = editing ?? "";
        $id("cf-srv-name").disabled = true;
        $id("cf-srv-url").value = editBtn.dataset.url ?? "";
        $id("cf-srv-submit").textContent = "更新";
        $id("cf-srv-submit").classList.remove("primary");
        $id("cf-srv-cancel").style.display = "";
        note(`正在编辑 ${editing ?? ""} —— 凭据留空即保留`, false);
        return;
      }
      const removeBtn = target == null ? void 0 : target.closest("button[data-remove]");
      if (removeBtn) {
        const name = removeBtn.dataset.remove ?? "";
        void call("mediamtx.servers.remove", { name }).then((res) => {
          if (res && res.error) {
            note(`删除失败: ${res.error.message ?? ""}`, true);
            return;
          }
          note(`已删除 ${name}`, false);
          void loadServers();
        });
      }
    });
    void refreshEngine();
    void loadConfig();
    void loadServers();
    el.__cfCleanup = () => {
      enginePoll.dispose();
      offViewActivated();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  },
  unmount(el) {
    var _a;
    (_a = el.__cfCleanup) == null ? void 0 : _a.call(el);
  }
};
export {
  plugin as default
};
