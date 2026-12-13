import { e as escHtml, r as renderMarkdown } from "../assets/agent-md-C3TdGbiK.js";
import { C as CUA_QUICK_SCENARIOS } from "../assets/step-media-ZY4gfqia.js";
function detectDependencyConflicts(installed) {
  const conflicts = [];
  const byTool = /* @__PURE__ */ new Map();
  const byPackage = /* @__PURE__ */ new Map();
  for (const p of installed) {
    const pkgKey = p.packageName.trim().toLowerCase();
    if (pkgKey) {
      const list = byPackage.get(pkgKey) ?? [];
      list.push(p.id);
      byPackage.set(pkgKey, list);
    }
    if (!p.enabled) continue;
    for (const rawTool of p.adaptedTools ?? []) {
      const tool = rawTool.trim();
      if (!tool) continue;
      const list = byTool.get(tool) ?? [];
      if (!list.includes(p.id)) list.push(p.id);
      byTool.set(tool, list);
    }
  }
  for (const [pkg, ids] of byPackage.entries()) {
    if (ids.length > 1) {
      conflicts.push({
        kind: "duplicate-package",
        subject: pkg,
        plugins: ids,
        severity: "warn"
      });
    }
  }
  for (const [tool, ids] of byTool.entries()) {
    if (ids.length > 1) {
      conflicts.push({
        kind: "tool-collision",
        subject: tool,
        plugins: ids,
        severity: "crit"
      });
    }
  }
  return conflicts.sort((a, b) => a.severity === b.severity ? a.subject.localeCompare(b.subject) : a.severity === "crit" ? -1 : 1);
}
function recordPluginMetric(map, entry) {
  const normalized = {
    ...entry,
    loadMs: Math.max(0, Math.round(entry.loadMs)),
    updatedAt: entry.updatedAt ?? Date.now()
  };
  map.set(normalized.id, normalized);
  return normalized;
}
function summarizePluginHealth(installed, runtimePlugins, metrics, conflicts) {
  const enabledCount = installed.filter((p) => p.enabled).length;
  const errorIds = /* @__PURE__ */ new Set();
  for (const r of runtimePlugins) {
    if (r.state === "error") errorIds.add(r.id);
  }
  for (const p of installed) {
    if (p.runtimeState === "error") errorIds.add(p.id);
  }
  let rolledBackCount = 0;
  let totalLoadMs = 0;
  let latencySamples = 0;
  for (const m of metrics.values()) {
    if (m.rolledBack) {
      rolledBackCount += 1;
      errorIds.add(m.id);
    }
    if (Number.isFinite(m.loadMs) && m.loadMs >= 0) {
      totalLoadMs += m.loadMs;
      latencySamples += 1;
    }
  }
  return {
    totalInstalled: installed.length,
    enabledCount,
    errorCount: errorIds.size,
    rolledBackCount,
    conflictCount: conflicts.length,
    avgLoadMs: latencySamples > 0 ? Math.round(totalLoadMs / latencySamples) : null
  };
}
function fmtLatencyMs(ms) {
  if (ms === null || ms === void 0 || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms >= 1e3) return `${(ms / 1e3).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}
function compatBadge(c) {
  if (c === "xmedia-native") return '<span class="badge done">xmedia 原生</span>';
  if (c === "dsh-tool") return '<span class="badge run">DSH 工具</span>';
  return '<span class="badge pause">仅限 DSH 宿主</span>';
}
function fmtDateShort(iso) {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function fmtBytes(n) {
  if (!n || n <= 0) return "";
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
const PERM_LABELS = {
  fs: "文件读写",
  exec: "子进程命令",
  network: "网络访问",
  env: "环境变量"
};
const plugin = {
  id: "market",
  title: "插件市场",
  area: "sidebar",
  group: "扩展",
  order: 75,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3 3h4v4l3 3-3 3v4h-4l-3 3-3-3H5v-4l-3-3 3-3V5h4l3-3z"/><circle cx="12" cy="12" r="3"/></svg>',
  mount(el, ctx) {
    const { call, show } = ctx;
    let query = "";
    let compatFilter = "all";
    let categoryFilter = "all";
    let sortMode = "compat";
    let limit = 24;
    let totalCount = 0;
    let categories = [];
    let searching = false;
    let installingPkg = "";
    let items = [];
    let sourceHealth = [];
    let installed = [];
    let runtimePlugins = [];
    let updateMap = /* @__PURE__ */ new Map();
    let checkingUpdates = false;
    let upgradingId = "";
    let activeSettingsDispose = null;
    let cuaStatus = { installed: false, binary: null, connected: false, reconnecting: false, reconnectAttempts: 0, pid: null, tools: [], config: { autoConnect: false, autoReconnect: true } };
    let cuaBusy = false;
    let pluginsDir = "";
    let sources = [];
    const metricsMap = /* @__PURE__ */ new Map();
    el.innerHTML = `
      <header class="view-head">
        <h1>插件市场</h1>
        <p>基于 <code>@deepseek-ai/cordis</code> 运行时插件系统：支持兼容 Format 1 社区索引与 npm 公共包检索，提供禁用安装脚本的安全下载、静态权限扫描、开源许可证展示与运行时工具桥接。</p>
      </header>

      <div class="panel" style="padding:10px 16px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:10px">
          <div class="row" style="gap:6px">
            <button id="mk-tab-discover" class="btn primary">🔍 发现市场</button>
            <button id="mk-tab-installed" class="btn">📦 已安装 (<span id="mk-inst-count">0</span>)</button>
            <button id="mk-tab-sources" class="btn">🌐 索引源 (<span id="mk-src-count">0</span>)</button>
          </div>
          <div class="row" style="gap:6px">
            <input id="mk-quick-pkg" placeholder="直接输入 npm 包名安装，如 dshmarket" style="width:240px">
            <button id="mk-quick-install" class="btn primary">⬇ 安装</button>
          </div>
        </div>
        <div class="hint" style="margin-top:6px;font-size:11px">⚠ 第三方插件均由各自作者提供并承担责任，xmedia 仅按用户指令从公共 npm 下载（默认禁用 install 脚本）；使用前请核对开源许可证与权限扫描结果。</div>
        <div id="mk-banner" class="hint" style="margin-top:6px;display:none"></div>
      </div>

      <div id="mk-view-discover">
        <div class="panel">
          <div class="row" style="gap:8px;align-items:center">
            <input id="mk-search" class="grow" placeholder="搜索社区 / npm 插件，如 memory、weather、mcp、search…">
            <select id="mk-compat" class="btn" style="padding:7px 10px">
              <option value="all">全部兼容级别</option>
              <option value="xmedia-native">仅看 xmedia 原生</option>
              <option value="dsh-tool">仅看 DSH 工具类</option>
              <option value="dsh-only">仅看 DSH 宿主专属</option>
            </select>
            <select id="mk-category" class="btn" style="padding:7px 10px;max-width:160px">
              <option value="all">全部分类</option>
            </select>
            <select id="mk-sort" class="btn" style="padding:7px 10px">
              <option value="compat">推荐排序</option>
              <option value="stars">按 Star 数</option>
              <option value="name">按名称 A-Z</option>
            </select>
            <button id="mk-search-btn" class="btn primary">搜索</button>
            <button id="mk-refresh-btn" class="btn">🔄 刷新目录</button>
          </div>
          <div id="mk-src-status" class="hint" style="margin-top:8px">点击「搜索」或「刷新目录」拉取社区插件目录…</div>
        </div>
        <div id="mk-results" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:12px"></div>
        <div id="mk-more-wrap" style="text-align:center;margin-top:14px;display:none">
          <button id="mk-load-more" class="btn">加载更多插件…</button>
        </div>
      </div>

      <div id="mk-view-installed" style="display:none">
        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
            <h2 style="margin:0">🖥️ Cua Driver 桌面控制桥接（stdio MCP）</h2>
            <div class="row" style="gap:6px">
              <button id="mk-cua-refresh" class="btn" style="padding:4px 10px;font-size:12px">刷新检测</button>
              <button id="mk-cua-toggle" class="btn primary" style="padding:4px 12px;font-size:12px">连接 Cua Driver</button>
            </div>
          </div>
          <div id="mk-cua-body" class="hint" style="margin:0">正在检测本机 cua-driver…</div>
        </div>
        <div id="mk-health-panel" class="panel"></div>
        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px">
            <div class="row" style="gap:10px;align-items:center">
              <h2 style="margin:0">市场已安装插件</h2>
              <span id="mk-dir-hint" class="label"></span>
            </div>
            <button id="mk-check-updates" class="btn" style="padding:4px 10px;font-size:12px">🔄 检查更新</button>
          </div>
          <div id="mk-installed-list"></div>
        </div>
        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:10px">
            <h2 style="margin:0">运行时 Cordis 插件（<code>@mediabase/plugins</code>）</h2>
            <button id="mk-rt-refresh" class="btn" style="padding:4px 10px;font-size:12px">刷新状态</button>
          </div>
          <div id="mk-runtime-list"></div>
        </div>
      </div>

      <div id="mk-view-sources" style="display:none">
        <div class="panel">
          <h2>插件市场索引源</h2>
          <p class="hint" style="margin:0 0 12px">兼容 DSH Format 1 JSON 目录（如 <code>dsh-plugin-catalog/index.json</code>）与 npm registry 搜索。你可以随时追加私有或团队内部插件目录 URL。</p>
          <div class="row" style="gap:8px;margin-bottom:12px">
            <input id="mk-src-name" placeholder="源名称（如 团队内部插件）" style="width:200px">
            <input id="mk-src-url" class="grow" placeholder="https://example.com/index.json">
            <button id="mk-src-add" class="btn primary">+ 添加索引源</button>
          </div>
          <div id="mk-sources-list"></div>
        </div>
      </div>

      <div id="mk-detail-modal" class="cp-modal" style="display:none">
        <div class="cp-modal-card" style="max-width:640px;max-height:85vh;display:flex;flex-direction:column">
          <div class="cp-modal-head">
            <strong id="mk-d-title">插件详情</strong>
            <button id="mk-d-close" class="cp-icon-btn">✕</button>
          </div>
          <div id="mk-d-body" style="padding:16px 18px;overflow:auto;flex:1"></div>
        </div>
      </div>

      <div id="mk-settings-modal" class="cp-modal" style="display:none">
        <div class="cp-modal-card" style="max-width:640px;max-height:85vh;display:flex;flex-direction:column">
          <div class="cp-modal-head">
            <strong id="mk-s-title">插件配置</strong>
            <button id="mk-s-close" class="cp-icon-btn">✕</button>
          </div>
          <div id="mk-s-body" style="padding:16px 18px;overflow:auto;flex:1"></div>
        </div>
      </div>
    `;
    const $ = (id) => el.querySelector("#" + id);
    const showBanner = (text, isErr = false) => {
      const b = $("mk-banner");
      b.style.display = text ? "" : "none";
      b.textContent = text;
      b.style.color = isErr ? "var(--xm-danger)" : "var(--xm-ok)";
    };
    const switchTab = (tab) => {
      $("mk-tab-discover").className = tab === "discover" ? "btn primary" : "btn";
      $("mk-tab-installed").className = tab === "installed" ? "btn primary" : "btn";
      $("mk-tab-sources").className = tab === "sources" ? "btn primary" : "btn";
      $("mk-view-discover").style.display = tab === "discover" ? "" : "none";
      $("mk-view-installed").style.display = tab === "installed" ? "" : "none";
      $("mk-view-sources").style.display = tab === "sources" ? "" : "none";
      if (tab === "installed") void loadInstalled();
      if (tab === "sources") void loadSources();
    };
    const openDetailModal = async (item) => {
      var _a;
      const modal = $("mk-detail-modal");
      const body = $("mk-d-body");
      $("mk-d-title").textContent = `${item.name} · 插件详情`;
      modal.style.display = "flex";
      body.innerHTML = `<div class="hint" style="margin:0">正在从 npm 拉取 <code>${escHtml(item.id)}</code> 的完整元数据与 README…</div>`;
      const res = await call("plugins.market.detail", { packageName: item.id }).catch(() => null);
      const d = res == null ? void 0 : res.detail;
      const desc = (d == null ? void 0 : d.description) || item.description || "暂无详细简介";
      const ver = (d == null ? void 0 : d.version) || item.version || "—";
      const lic = (d == null ? void 0 : d.license) || item.license || "未声明";
      const author = (d == null ? void 0 : d.author) || item.author || "未知";
      const sizeStr = fmtBytes(d == null ? void 0 : d.unpackedSize);
      const modStr = fmtDateShort((d == null ? void 0 : d.modifiedAt) || item.updatedAt);
      const deps = (d == null ? void 0 : d.dependencies) ?? [];
      const engines = (d == null ? void 0 : d.engines) ? Object.entries(d.engines).map(([k, v]) => `${k}: ${v}`).join(" · ") : "";
      const tags = ((d == null ? void 0 : d.keywords) && d.keywords.length > 0 ? d.keywords : item.tags) ?? [];
      const repoUrl = (d == null ? void 0 : d.repository) || item.repository || (d == null ? void 0 : d.homepage) || item.homepage || "";
      body.innerHTML = `
        <div class="row" style="gap:6px;align-items:center;margin-bottom:8px;flex-wrap:wrap">
          <code style="font-size:13px;font-weight:700">${escHtml(item.id)}</code>
          <span class="badge cancel" style="font-size:11px">v${escHtml(ver)}</span>
          <span class="badge done" style="font-size:11px">${escHtml(lic)}</span>
          ${compatBadge(item.compatibility)}
          ${item.stars !== void 0 ? `<span class="badge pause" style="font-size:11px">★ ${item.stars}</span>` : ""}
        </div>
        <p style="margin:0 0 10px;font-size:13px;line-height:1.6">${escHtml(desc)}</p>
        <div style="padding:10px;background:var(--xm-panel-soft);border:1px solid var(--xm-border);border-radius:8px;font-size:12px;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px 12px;margin-bottom:10px">
          <div><span class="label">作者：</span>${escHtml(author)}</div>
          ${item.category ? `<div><span class="label">分类：</span>${escHtml(item.category)}</div>` : ""}
          ${modStr ? `<div><span class="label">更新：</span>${escHtml(modStr)}</div>` : ""}
          ${sizeStr ? `<div><span class="label">解压体积：</span>${escHtml(sizeStr)}</div>` : ""}
          ${engines ? `<div style="grid-column:1/-1"><span class="label">运行环境：</span><code>${escHtml(engines)}</code></div>` : ""}
          ${deps.length > 0 ? `<div style="grid-column:1/-1"><span class="label">依赖 (${deps.length})：</span><code>${escHtml(deps.join(", "))}</code></div>` : ""}
        </div>
        ${tags.length > 0 ? `<div class="row" style="gap:4px;margin-bottom:10px">${tags.map((t) => `<span style="font-size:11px;padding:1px 7px;border-radius:5px;background:var(--xm-bg);color:var(--xm-muted)">${escHtml(t)}</span>`).join("")}</div>` : ""}
        <div class="row" style="justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px">
          <code style="font-size:11.5px;padding:4px 8px;background:var(--xm-panel-soft);border-radius:6px">npm i ${escHtml(item.id)}</code>
          <div class="row" style="gap:6px">
            ${repoUrl ? `<a class="btn" href="${escHtml(repoUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:inherit">仓库 / 主页 ↗</a>` : ""}
            ${item.installed ? '<button class="btn" disabled>✓ 已下载</button>' : `<button id="mk-d-install" class="btn primary">⬇ 下载安装</button>`}
          </div>
        </div>
        ${(d == null ? void 0 : d.readme) ? `<details open style="border-top:1px solid var(--xm-border);padding-top:10px"><summary class="label" style="cursor:pointer;font-weight:600;margin-bottom:8px">README 预览</summary><div class="cp-md" style="font-size:12.5px;line-height:1.6">${renderMarkdown(d.readme)}</div></details>` : ""}
      `;
      (_a = body.querySelector("#mk-d-install")) == null ? void 0 : _a.addEventListener("click", () => {
        modal.style.display = "none";
        void doInstall(item.id, item.sourceId);
      });
    };
    const renderCategorySelect = () => {
      const sel = $("mk-category");
      const cur = categoryFilter;
      sel.innerHTML = `<option value="all">全部分类 (${categories.length})</option>${categories.map((c) => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join("")}`;
      sel.value = categories.includes(cur) ? cur : "all";
      categoryFilter = sel.value;
    };
    const renderResults = () => {
      const box = $("mk-results");
      const moreWrap = $("mk-more-wrap");
      if (searching) {
        box.innerHTML = '<div class="panel" style="grid-column:1/-1;text-align:center;color:var(--xm-muted)">正在从社区目录与 npm 检索插件并补全元数据…</div>';
        moreWrap.style.display = "none";
        return;
      }
      if (items.length === 0) {
        box.innerHTML = '<div class="panel" style="grid-column:1/-1;text-align:center;color:var(--xm-muted)">未找到匹配的插件。可尝试更换关键词，或在右上角直接输入 npm 包名安装。</div>';
        moreWrap.style.display = "none";
        return;
      }
      box.innerHTML = items.map((it, idx) => {
        const busy = installingPkg === it.id;
        const metaChips = [];
        if (it.version) metaChips.push(`<code>v${escHtml(it.version)}</code>`);
        if (it.license) metaChips.push(`<span style="padding:0 5px;border-radius:4px;border:1px solid var(--xm-border)">${escHtml(it.license)}</span>`);
        if (it.author) metaChips.push(`<span>@${escHtml(it.author)}</span>`);
        if (it.stars !== void 0) metaChips.push(`<span>★ ${it.stars}</span>`);
        const dt = fmtDateShort(it.updatedAt);
        if (dt) metaChips.push(`<span>${escHtml(dt)}</span>`);
        const tags = [...it.category ? [it.category] : [], ...(it.tags ?? []).filter((t) => t !== it.category)].slice(0, 4);
        const tagsHtml = tags.map((t) => `<span style="font-size:10.5px;padding:1px 6px;border-radius:5px;background:var(--xm-bg);color:var(--xm-muted)">${escHtml(t)}</span>`).join("");
        const installBtn = it.installed ? `<button class="btn" disabled>✓ 已下载</button>` : `<button class="btn primary" data-mk-install="${escHtml(it.id)}" data-mk-src="${escHtml(it.sourceId)}" ${busy ? "disabled" : ""}>${busy ? "下载中…" : "⬇ 安装"}</button>`;
        const linkBtn = it.homepage ? `<a class="btn" href="${escHtml(it.homepage)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:inherit;padding:5px 9px;font-size:12px">源码 ↗</a>` : "";
        return `<div class="panel" style="margin:0;display:flex;flex-direction:column;gap:8px;min-width:0;overflow:hidden">
          <div class="row" style="justify-content:space-between;align-items:flex-start;gap:6px;flex-wrap:nowrap">
            <div style="min-width:0;flex:1">
              <div style="font-weight:700;font-size:14px;overflow-wrap:anywhere;line-height:1.35">${escHtml(it.name)}</div>
              <div style="font-family:var(--xm-mono);font-size:11px;color:var(--xm-muted);overflow-wrap:anywhere">${escHtml(it.id)}</div>
            </div>
            <div style="flex:none">${compatBadge(it.compatibility)}</div>
          </div>
          ${metaChips.length > 0 ? `<div class="row" style="gap:6px;font-size:11px;color:var(--xm-muted);flex-wrap:wrap">${metaChips.join("")}</div>` : ""}
          <div style="font-size:12.5px;color:var(--xm-muted);line-height:1.55;flex:1;overflow-wrap:anywhere">${escHtml(it.description || "暂无简介（点击「详情」查看 README 与依赖）")}</div>
          ${tagsHtml ? `<div class="row" style="gap:4px">${tagsHtml}</div>` : ""}
          <div class="row" style="justify-content:space-between;align-items:center;padding-top:6px;border-top:1px solid var(--xm-border);gap:6px">
            <span class="label" style="font-size:10.5px;overflow:hidden;text-overflow:ellipsis;max-width:110px" title="${escHtml(it.sourceName)}">${escHtml(it.sourceName)}</span>
            <div class="row" style="gap:5px">
              <button class="btn" style="padding:5px 9px;font-size:12px" data-mk-detail="${idx}">详情</button>
              ${linkBtn}
              ${installBtn}
            </div>
          </div>
        </div>`;
      }).join("");
      moreWrap.style.display = items.length < totalCount ? "" : "none";
      $("mk-load-more").textContent = `加载更多（当前 ${items.length} / 共 ${totalCount} 项）`;
      box.querySelectorAll("[data-mk-detail]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const item = items[Number(btn.dataset.mkDetail)];
          if (item) void openDetailModal(item);
        });
      });
      box.querySelectorAll("[data-mk-install]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const pkg = btn.dataset.mkInstall ?? "";
          const src = btn.dataset.mkSrc ?? "";
          if (pkg) void doInstall(pkg, src);
        });
      });
    };
    const renderHealthPanel = () => {
      const host = el.querySelector("#mk-health-panel");
      if (!host) return;
      const conflicts = detectDependencyConflicts(installed);
      const summary = summarizePluginHealth(installed, runtimePlugins, metricsMap, conflicts);
      const isolatedIds = /* @__PURE__ */ new Set();
      for (const r of runtimePlugins) {
        if (r.state === "error") isolatedIds.add(r.id);
      }
      for (const p of installed) {
        if (p.runtimeState === "error") isolatedIds.add(p.id);
      }
      for (const m of metricsMap.values()) {
        if (m.rolledBack) isolatedIds.add(m.id);
      }
      const isolatedList = Array.from(isolatedIds).map((id) => {
        const m = metricsMap.get(id);
        const rt = runtimePlugins.find((x) => x.id === id);
        const inst = installed.find((x) => x.id === id);
        return {
          id,
          label: (inst == null ? void 0 : inst.packageName) ?? id,
          isRuntime: Boolean(rt),
          reason: (m == null ? void 0 : m.rollbackReason) || ((rt == null ? void 0 : rt.state) === "error" ? "运行时加载异常（已自动隔离，不影响主控台）" : "插件运行异常"),
          loadMs: m == null ? void 0 : m.loadMs
        };
      });
      host.innerHTML = `
        <div class="row" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
          <h2 style="margin:0">🛡 故障隔离与依赖健康诊断</h2>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <span class="badge pause">已安装 ${summary.totalInstalled}</span>
            <span class="badge done">已启用 ${summary.enabledCount}</span>
            <span class="badge ${summary.errorCount > 0 ? "fail" : "done"}">异常隔离 ${summary.errorCount}</span>
            <span class="badge ${summary.conflictCount > 0 ? "fail" : "done"}">依赖/工具冲突 ${summary.conflictCount}</span>
            <span class="badge pause">平均加载耗时 ${escHtml(fmtLatencyMs(summary.avgLoadMs))}</span>
          </div>
        </div>
        ${conflicts.length > 0 ? `
          <div style="margin-bottom:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--xm-danger);background:var(--xm-danger-soft,rgba(239,68,68,0.08))">
            <div style="font-size:12px;font-weight:600;color:var(--xm-danger);margin-bottom:4px">⚠ 检测到 ${conflicts.length} 项工具或包名冲突</div>
            ${conflicts.map((c) => `
              <div style="font-size:11.5px;margin:3px 0">
                <span class="badge ${c.severity === "crit" ? "fail" : "pause"}" style="font-size:10px">${c.kind === "tool-collision" ? "工具名冲突" : "重复包名"}</span>
                <code>${escHtml(c.subject)}</code> · 涉及：${c.plugins.map((pid) => `<code>${escHtml(pid)}</code>`).join(" / ")}
              </div>
            `).join("")}
          </div>
        ` : ""}
        ${isolatedList.length > 0 ? `
          <div style="display:flex;flex-direction:column;gap:6px">
            ${isolatedList.map((item) => `
              <div class="row" style="justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--xm-border);background:var(--xm-panel-soft)">
                <div style="min-width:0;flex:1">
                  <div class="row" style="gap:6px;align-items:center">
                    <span class="badge fail" style="font-size:10.5px">🛡 异常已隔离</span>
                    <strong style="font-family:var(--xm-mono);font-size:12px">${escHtml(item.label)}</strong>
                    ${item.loadMs !== void 0 ? `<span class="badge pause" style="font-size:10px">⏱ ${escHtml(fmtLatencyMs(item.loadMs))}</span>` : ""}
                  </div>
                  <div style="font-size:11.5px;color:var(--xm-muted);margin-top:3px">${escHtml(item.reason)}</div>
                </div>
                <div class="row" style="gap:6px">
                  <button type="button" class="btn" style="padding:4px 9px;font-size:11.5px" data-mk-retry="${escHtml(item.id)}" data-mk-retry-rt="${item.isRuntime ? "1" : "0"}">🔄 重试加载</button>
                  <button type="button" class="btn cp-diag-btn" style="padding:4px 9px;font-size:11.5px" data-mk-diag="${escHtml(item.id)}" data-mk-diag-reason="${escHtml(item.reason)}">✨ Copilot 诊断</button>
                </div>
              </div>
            `).join("")}
          </div>
        ` : '<div class="hint" style="margin:0">所有插件运行隔离正常，未检测到工具名冲突或加载回滚事件。</div>'}
      `;
      host.querySelectorAll("[data-mk-retry]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.mkRetry ?? "";
          const isRt = btn.dataset.mkRetryRt === "1";
          if (!id) return;
          const t0 = performance.now();
          const res = isRt ? await call("plugins.reload", { id }) : await call("plugins.market.toggle", { id, enabled: true });
          const loadMs = performance.now() - t0;
          show(res);
          if (res == null ? void 0 : res.error) {
            const reason = res.error.message ?? JSON.stringify(res.error);
            recordPluginMetric(metricsMap, { id, lastAction: isRt ? "reload" : "toggle", loadMs, ok: false, rolledBack: true, rollbackReason: reason });
            showBanner(`重试加载失败（已继续隔离）：${reason}`, true);
          } else {
            recordPluginMetric(metricsMap, { id, lastAction: isRt ? "reload" : "toggle", loadMs, ok: true, rolledBack: false });
            showBanner(`✓ 已恢复加载插件 ${id}（耗时 ${fmtLatencyMs(loadMs)}）`);
          }
          void loadInstalled();
        });
      });
      host.querySelectorAll("[data-mk-diag]").forEach((btn) => {
        btn.addEventListener("click", () => {
          var _a;
          const id = btn.dataset.mkDiag ?? "";
          const reason = btn.dataset.mkDiagReason ?? "加载异常";
          (_a = ctx.askCopilot) == null ? void 0 : _a.call(ctx, `插件 ${id} 触发了故障隔离/回滚，请帮我排查原因并给出修复方案：
- 插件 ID：${id}
- 异常原因：${reason}`, true);
        });
      });
    };
    const renderInstalled = () => {
      $("mk-inst-count").textContent = String(installed.length);
      $("mk-dir-hint").textContent = pluginsDir ? `安装目录：${pluginsDir}` : "";
      renderHealthPanel();
      const listEl = $("mk-installed-list");
      if (installed.length === 0) {
        listEl.innerHTML = '<div class="hint" style="margin:0">尚未通过市场下载任何插件。前往「发现市场」搜索或直接输入 npm 包名安装。</div>';
      } else {
        listEl.innerHTML = installed.map((r) => {
          const permHtml = r.permissions.length > 0 ? r.permissions.map((p) => `<span class="badge pause" style="font-size:10px;padding:0 6px">${escHtml(PERM_LABELS[p] ?? p)}</span>`).join("") : '<span class="badge done" style="font-size:10px;padding:0 6px">无敏感权限</span>';
          const tools = Array.isArray(r.adaptedTools) ? r.adaptedTools : [];
          const rtParts = [];
          if (tools.length > 0) rtParts.push(`已桥接 ${tools.length} 个 AI 工具`);
          if (r.hasDshClient && r.enabled) rtParts.push("已挂载前端浮层");
          const metric = metricsMap.get(r.id);
          const isIsolated = r.runtimeState === "error" || (metric == null ? void 0 : metric.rolledBack) === true;
          const rtBadge = isIsolated ? '<span class="badge fail">🛡 异常已隔离</span>' : r.runtimeState === "loaded" ? '<span class="badge done">运行中</span>' : r.runtimeState === "adapted" || rtParts.length > 0 ? `<span class="badge done">${escHtml(rtParts.join(" · ") || "已桥接")}</span>` : r.compatibility === "xmedia-native" || r.compatibility === "dsh-tool" || r.hasDshClient || r.hasDshBundle ? '<span class="badge cancel">未启用</span>' : '<span class="badge pause">已落盘（仅限 DSH 宿主）</span>';
          const latencyBadge = metric ? `<span class="badge pause" style="font-size:10px" title="最近操作：${escHtml(metric.lastAction)}">⏱ ${escHtml(fmtLatencyMs(metric.loadMs))}</span>` : "";
          const toolsHtml = tools.length > 0 ? `<div class="row" style="gap:4px;align-items:center;margin-top:4px"><span class="label" style="font-size:11px">已挂载工具：</span>${tools.slice(0, 6).map((t) => `<code style="font-size:11px;padding:1px 5px;border-radius:4px;background:var(--xm-accent-soft);color:var(--xm-accent-strong)">${escHtml(t)}</code>`).join("")}</div>` : "";
          const canToggle = r.compatibility === "xmedia-native" || r.compatibility === "dsh-tool" || r.hasDshBundle || r.hasDshClient;
          const upd = updateMap.get(r.id);
          const updBadge = (upd == null ? void 0 : upd.hasUpdate) && upd.latestVersion ? `<span class="badge run" style="font-size:10.5px">可升级 v${escHtml(upd.latestVersion)}</span>` : "";
          const dshSettingsApi = window.xmediaDshSettings;
          const hasSettingsUi = Boolean(r.enabled && dshSettingsApi && dshSettingsApi.list(r.id).length > 0);
          return `<div style="padding:10px 4px;border-bottom:1px solid var(--xm-border);display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
            <div style="flex:1 1 280px;min-width:0">
              <div class="row" style="gap:6px;align-items:center">
                <strong style="font-family:var(--xm-mono);font-size:13px">${escHtml(r.packageName)}</strong>
                <code style="font-size:11px;color:var(--xm-muted)">v${escHtml(r.version)}</code>
                ${r.license ? `<span style="font-size:10.5px;padding:0 5px;border-radius:4px;border:1px solid var(--xm-border);color:var(--xm-muted)">${escHtml(r.license)}</span>` : ""}
                ${compatBadge(r.compatibility)}
                ${rtBadge}
                ${latencyBadge}
                ${updBadge}
              </div>
              <div style="font-size:12px;color:var(--xm-muted);margin:4px 0">${escHtml(r.description || "—")}</div>
              <div class="row" style="gap:4px;align-items:center">
                <span class="label" style="font-size:11px">静态权限扫描：</span>${permHtml}
              </div>
              ${toolsHtml}
            </div>
            <div class="row" style="gap:6px">
              ${(upd == null ? void 0 : upd.hasUpdate) ? `<button class="btn primary" data-mk-upgrade="${escHtml(r.id)}" ${upgradingId === r.id ? "disabled" : ""}>${upgradingId === r.id ? "升级中…" : "⬆ 升级"}</button>` : ""}
              ${hasSettingsUi ? `<button class="btn" data-mk-settings="${escHtml(r.id)}" data-mk-pkg="${escHtml(r.packageName)}">⚙ 插件配置</button>` : ""}
              ${tools.length > 0 ? `<button class="btn cp-diag-btn" data-mk-try="${escHtml(tools[0])}" data-mk-pkg="${escHtml(r.packageName)}">✨ Copilot 试用</button>` : ""}
              ${canToggle ? `<button class="btn" data-mk-toggle="${escHtml(r.id)}" data-mk-next="${r.enabled ? "0" : "1"}">${r.enabled ? "停用" : "启用"}</button>` : ""}
              <button class="btn" style="color:var(--xm-danger)" data-mk-uninst="${escHtml(r.id)}">卸载</button>
            </div>
          </div>`;
        }).join("");
        listEl.querySelectorAll("[data-mk-try]").forEach((btn) => {
          btn.addEventListener("click", () => {
            var _a;
            const toolName = btn.dataset.mkTry ?? "";
            const pkg = btn.dataset.mkPkg ?? "";
            (_a = ctx.askCopilot) == null ? void 0 : _a.call(ctx, `请直接调用 xmedia MCP 工具 \`${toolName}\` 试用我刚安装的插件 ${pkg}（若需要参数请传入合适示例值，不要使用 shell/grep 搜索代码仓库），并简要介绍它的作用。`, true);
          });
        });
        listEl.querySelectorAll("[data-mk-toggle]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            var _a;
            const id = btn.dataset.mkToggle ?? "";
            const enabled = btn.dataset.mkNext === "1";
            const t0 = performance.now();
            const res = await call("plugins.market.toggle", { id, enabled });
            const loadMs = performance.now() - t0;
            show(res);
            if (res == null ? void 0 : res.error) {
              const reason = res.error.message ?? JSON.stringify(res.error);
              recordPluginMetric(metricsMap, { id, lastAction: "toggle", loadMs, ok: false, rolledBack: true, rollbackReason: reason });
              showBanner(`操作失败（已自动隔离回滚）：${reason}`, true);
            } else {
              recordPluginMetric(metricsMap, { id, lastAction: "toggle", loadMs, ok: true, rolledBack: false });
              showBanner(`${enabled ? `✓ 已启用插件 ${id}` : `✓ 已停用插件 ${id}`}（耗时 ${fmtLatencyMs(loadMs)}）`);
              void ((_a = window.xmediaReloadDshClients) == null ? void 0 : _a.call(window));
            }
            void loadInstalled();
          });
        });
        listEl.querySelectorAll("[data-mk-settings]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const id = btn.dataset.mkSettings ?? "";
            const pkg = btn.dataset.mkPkg ?? id;
            const api = window.xmediaDshSettings;
            if (!id || !api) return;
            try {
              activeSettingsDispose == null ? void 0 : activeSettingsDispose();
            } catch {
            }
            activeSettingsDispose = null;
            $("mk-s-title").textContent = `${pkg} · 插件配置`;
            $("mk-settings-modal").style.display = "flex";
            activeSettingsDispose = api.mount(id, $("mk-s-body"));
          });
        });
        listEl.querySelectorAll("[data-mk-upgrade]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            var _a;
            const id = btn.dataset.mkUpgrade ?? "";
            if (!id || upgradingId) return;
            upgradingId = id;
            renderInstalled();
            showBanner(`正在升级插件 ${id} 到最新版本…`);
            try {
              const t0 = performance.now();
              const res = await call("plugins.market.upgrade", { id });
              const loadMs = performance.now() - t0;
              show(res);
              if (res == null ? void 0 : res.error) {
                const reason = res.error.message ?? JSON.stringify(res.error);
                recordPluginMetric(metricsMap, { id, lastAction: "upgrade", loadMs, ok: false, rolledBack: true, rollbackReason: reason });
                showBanner(`升级失败：${reason}`, true);
              } else if (res == null ? void 0 : res.plugin) {
                updateMap.delete(id);
                recordPluginMetric(metricsMap, {
                  id,
                  lastAction: "upgrade",
                  loadMs,
                  ok: !res.loadError,
                  rolledBack: Boolean(res.loadError),
                  ...res.loadError ? { rollbackReason: res.loadError } : {}
                });
                showBanner(`✓ 已升级 ${res.plugin.packageName} 到 v${res.plugin.version}（耗时 ${fmtLatencyMs(loadMs)}）${res.loadError ? `（重载警告：${res.loadError}）` : ""}`, Boolean(res.loadError));
                void ((_a = window.xmediaReloadDshClients) == null ? void 0 : _a.call(window));
              }
            } finally {
              upgradingId = "";
              await loadInstalled();
            }
          });
        });
        listEl.querySelectorAll("[data-mk-uninst]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            var _a;
            const id = btn.dataset.mkUninst ?? "";
            const res = await call("plugins.market.uninstall", { id });
            show(res);
            if (res == null ? void 0 : res.error) showBanner(`卸载失败：${res.error.message ?? JSON.stringify(res.error)}`, true);
            else {
              updateMap.delete(id);
              showBanner(`✓ 已卸载并清理插件 ${id}`);
              void ((_a = window.xmediaReloadDshClients) == null ? void 0 : _a.call(window));
            }
            void loadInstalled();
            void doSearch(false);
          });
        });
      }
      const rtEl = $("mk-runtime-list");
      if (runtimePlugins.length === 0) {
        rtEl.innerHTML = '<div class="hint" style="margin:0">暂无注册的运行时 Cordis 插件。</div>';
      } else {
        rtEl.innerHTML = `<div class="xm-table-wrap"><table class="jobs"><thead><tr><th>插件 ID</th><th>说明</th><th>状态</th><th>耗时</th><th>操作</th></tr></thead><tbody>${runtimePlugins.map((p) => {
          const m = metricsMap.get(p.id);
          const bCls = p.state === "loaded" ? "done" : p.state === "error" ? "fail" : "cancel";
          const stateLabel = p.state === "error" ? "🛡 异常已隔离" : p.state;
          return `<tr>
            <td><code>${escHtml(p.id)}</code></td>
            <td>${escHtml(p.description || "—")}</td>
            <td><span class="badge ${bCls}">${escHtml(stateLabel)}</span></td>
            <td><code>${escHtml(fmtLatencyMs(m == null ? void 0 : m.loadMs))}</code></td>
            <td>
              ${p.state === "loaded" ? `<button class="btn" data-rt-act="reload" data-rt-id="${escHtml(p.id)}">重载</button><button class="btn" data-rt-act="unload" data-rt-id="${escHtml(p.id)}">卸载</button>` : `<button class="btn primary" data-rt-act="load" data-rt-id="${escHtml(p.id)}">加载</button>`}
            </td>
          </tr>`;
        }).join("")}</tbody></table></div>`;
        rtEl.querySelectorAll("[data-rt-act]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.rtId ?? "";
            const act = btn.dataset.rtAct ?? "load";
            const t0 = performance.now();
            const res = await call(`plugins.${act}`, { id });
            const loadMs = performance.now() - t0;
            show(res);
            if (res == null ? void 0 : res.error) {
              const reason = res.error.message ?? JSON.stringify(res.error);
              recordPluginMetric(metricsMap, { id, lastAction: act, loadMs, ok: false, rolledBack: true, rollbackReason: reason });
              showBanner(`运行时操作失败（已自动隔离）：${reason}`, true);
            } else {
              recordPluginMetric(metricsMap, { id, lastAction: act, loadMs, ok: true, rolledBack: false });
              showBanner(`✓ plugins.${act}(${id}) 成功（耗时 ${fmtLatencyMs(loadMs)}）`);
            }
            void loadInstalled();
          });
        });
      }
    };
    const renderSources = () => {
      $("mk-src-count").textContent = String(sources.length);
      const listEl = $("mk-sources-list");
      listEl.innerHTML = sources.map((s) => `
        <div style="padding:8px 4px;border-bottom:1px solid var(--xm-border);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="min-width:0;flex:1">
            <div style="font-weight:600;font-size:13px">${escHtml(s.name)} ${s.builtin ? '<span class="badge done" style="font-size:10px;padding:0 6px">内置</span>' : ""}</div>
            <div style="font-family:var(--xm-mono);font-size:11.5px;color:var(--xm-muted);word-break:break-all">${escHtml(s.url)}</div>
          </div>
          <div class="row" style="gap:6px">
            <button class="btn" data-src-toggle="${escHtml(s.id)}" data-src-next="${s.enabled ? "0" : "1"}">${s.enabled ? "已启用" : "已停用"}</button>
            ${s.builtin ? "" : `<button class="btn" style="color:var(--xm-danger)" data-src-del="${escHtml(s.id)}">删除</button>`}
          </div>
        </div>
      `).join("");
      listEl.querySelectorAll("[data-src-toggle]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const res = await call("plugins.market.sources", {
            action: "toggle",
            id: btn.dataset.srcToggle,
            enabled: btn.dataset.srcNext === "1"
          });
          if (Array.isArray(res == null ? void 0 : res.sources)) {
            sources = res.sources;
            renderSources();
          }
        });
      });
      listEl.querySelectorAll("[data-src-del]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const res = await call("plugins.market.sources", {
            action: "remove",
            id: btn.dataset.srcDel
          });
          if (Array.isArray(res == null ? void 0 : res.sources)) {
            sources = res.sources;
            renderSources();
          }
        });
      });
    };
    const doSearch = async (refresh = false) => {
      searching = true;
      renderResults();
      try {
        const res = await call("plugins.market.search", {
          query,
          compat: compatFilter,
          category: categoryFilter,
          sort: sortMode,
          limit,
          refresh
        });
        if (res == null ? void 0 : res.error) {
          showBanner(`市场搜索失败：${res.error.message ?? JSON.stringify(res.error)}`, true);
          items = [];
          totalCount = 0;
        } else {
          items = Array.isArray(res == null ? void 0 : res.items) ? res.items : [];
          totalCount = typeof (res == null ? void 0 : res.total) === "number" ? res.total : items.length;
          if (Array.isArray(res == null ? void 0 : res.categories)) {
            categories = res.categories;
            renderCategorySelect();
          }
          sourceHealth = Array.isArray(res == null ? void 0 : res.sources) ? res.sources : [];
          const summary = sourceHealth.map((s) => s.ok ? `✓ ${s.name}(${s.count})` : `✗ ${s.name}: ${s.error ?? "失败"}`).join(" · ");
          $("mk-src-status").textContent = summary ? `展示 ${items.length} / ${totalCount} 项 · ${summary}` : `共找到 ${totalCount} 项`;
        }
      } finally {
        searching = false;
        renderResults();
      }
    };
    const renderCuaCard = () => {
      var _a, _b, _c, _d;
      const body = $("mk-cua-body");
      const btn = $("mk-cua-toggle");
      btn.disabled = cuaBusy;
      const cfgBar = `
        <div class="row" style="gap:14px;align-items:center;margin-top:8px;padding-top:8px;border-top:1px solid #eef1f5;font-size:12px">
          <label class="row" style="gap:5px;cursor:pointer">
            <input id="mk-cua-auto-connect" type="checkbox" ${cuaStatus.config.autoConnect ? "checked" : ""}>
            <span>启动宿主时自动连接</span>
          </label>
          <label class="row" style="gap:5px;cursor:pointer">
            <input id="mk-cua-auto-reconnect" type="checkbox" ${cuaStatus.config.autoReconnect ? "checked" : ""}>
            <span>异常退出自动重连</span>
          </label>
          ${cuaStatus.reconnecting ? `<span class="badge pause">🔄 自动重连中（第 ${cuaStatus.reconnectAttempts} 次）</span>` : ""}
        </div>
      `;
      if (cuaStatus.connected) {
        btn.textContent = cuaBusy ? "断开中…" : "断开连接";
        btn.className = "btn";
        const toolsHtml = cuaStatus.tools.length > 0 ? `<div class="row" style="gap:4px;margin-top:8px;flex-wrap:wrap">${cuaStatus.tools.map((t) => `<code style="font-size:11px;padding:1px 6px;border-radius:4px;background:${t.mutates ? "var(--xm-warn-soft)" : "var(--xm-accent-soft)"};color:${t.mutates ? "var(--xm-warn)" : "var(--xm-accent-strong)"}" title="${escHtml(t.description)}">${escHtml(t.name)}${t.mutates ? " 🛡" : ""}</code>`).join("")}</div>` : "";
        const firstTool = ((_a = cuaStatus.tools[0]) == null ? void 0 : _a.name) ?? "cua.list_apps";
        body.innerHTML = `
          <div class="row" style="justify-content:space-between;align-items:center;gap:8px">
            <div class="row" style="gap:6px;align-items:center">
              <span class="badge done">已连接 · PID ${cuaStatus.pid ?? "—"}</span>
              <code style="font-size:11.5px">${escHtml(cuaStatus.binary ?? "cua-driver")}</code>
              <span>已桥接 ${cuaStatus.tools.length} 个桌面工具（带 🛡 标记的交互动作自动触发 Copilot 写操作审批）</span>
            </div>
            <button id="mk-cua-try" class="btn cp-diag-btn">✨ Copilot 试用</button>
          </div>
          ${toolsHtml}
          <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center">
            <span class="label" style="font-size:11px">快捷场景：</span>
            ${CUA_QUICK_SCENARIOS.map((sc) => `<button type="button" class="btn" style="padding:3px 9px;font-size:11.5px" data-cua-scene="${escHtml(sc.id)}">${escHtml(sc.label)}</button>`).join("")}
          </div>
          ${cfgBar}
        `;
        (_b = body.querySelector("#mk-cua-try")) == null ? void 0 : _b.addEventListener("click", () => {
          var _a2;
          (_a2 = ctx.askCopilot) == null ? void 0 : _a2.call(ctx, `请直接调用 xmedia MCP 工具 \`${firstTool}\` 检查当前本机桌面状态（不要使用 shell/grep 搜索代码仓库）。`, true);
        });
        body.querySelectorAll("[data-cua-scene]").forEach((sBtn) => {
          sBtn.addEventListener("click", () => {
            var _a2;
            const sc = CUA_QUICK_SCENARIOS.find((x) => x.id === sBtn.dataset.cuaScene);
            if (sc) (_a2 = ctx.askCopilot) == null ? void 0 : _a2.call(ctx, sc.prompt, true);
          });
        });
      } else if (cuaStatus.installed) {
        btn.textContent = cuaBusy ? "连接中…" : "⚡ 连接 Cua Driver";
        btn.className = "btn primary";
        body.innerHTML = `
          <div class="row" style="gap:6px;align-items:center">
            <span class="badge run">已检测到本机程序</span>
            <code style="font-size:11.5px">${escHtml(cuaStatus.binary ?? "cua-driver")}</code>
            <span>点击右侧「连接 Cua Driver」通过 stdio MCP 挂入 Copilot 与 /mcp。</span>
          </div>
          ${cuaStatus.lastError ? `<div style="color:var(--xm-danger);margin-top:4px">上次错误：${escHtml(cuaStatus.lastError)}</div>` : ""}
          ${cfgBar}
        `;
      } else {
        btn.textContent = cuaBusy ? "连接中…" : "尝试连接";
        btn.className = "btn";
        body.innerHTML = `
          <div>尚未在本机检测到 <code>cua-driver</code>。在本机终端运行 <code>/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"</code> 并执行 <code>cua-driver permissions grant</code> 授权后，点击「刷新检测」即可一键接入。</div>
          ${cuaStatus.lastError ? `<div style="color:var(--xm-danger);margin-top:4px">${escHtml(cuaStatus.lastError)}</div>` : ""}
          ${cfgBar}
        `;
      }
      const updateCfg = async (patch) => {
        const res = await call("cua.config", patch);
        if (res == null ? void 0 : res.error) {
          showBanner(`更新 Cua Driver 策略失败：${res.error.message ?? JSON.stringify(res.error)}`, true);
        } else {
          showBanner("✓ 已更新 Cua Driver 自动连接/重连策略");
          await loadCuaStatus();
        }
      };
      (_c = body.querySelector("#mk-cua-auto-connect")) == null ? void 0 : _c.addEventListener("change", (e) => {
        void updateCfg({ autoConnect: e.target.checked });
      });
      (_d = body.querySelector("#mk-cua-auto-reconnect")) == null ? void 0 : _d.addEventListener("change", (e) => {
        void updateCfg({ autoReconnect: e.target.checked });
      });
    };
    const loadCuaStatus = async () => {
      var _a, _b, _c;
      const res = await call("cua.status").catch(() => null);
      if (res && !res.error) {
        cuaStatus = {
          installed: Boolean(res.installed),
          binary: res.binary ?? null,
          connected: Boolean(res.connected),
          reconnecting: Boolean(res.reconnecting),
          reconnectAttempts: typeof res.reconnectAttempts === "number" ? res.reconnectAttempts : 0,
          pid: typeof res.pid === "number" ? res.pid : null,
          tools: Array.isArray(res.tools) ? res.tools : [],
          config: {
            autoConnect: Boolean((_a = res.config) == null ? void 0 : _a.autoConnect),
            autoReconnect: ((_b = res.config) == null ? void 0 : _b.autoReconnect) !== false,
            ...((_c = res.config) == null ? void 0 : _c.binary) ? { binary: res.config.binary } : {}
          },
          ...res.lastError ? { lastError: res.lastError } : {}
        };
      }
      renderCuaCard();
    };
    const loadInstalled = async () => {
      const [instRes, rtRes] = await Promise.all([
        call("plugins.market.installed").catch(() => null),
        call("plugins.list").catch(() => null),
        loadCuaStatus()
      ]);
      installed = Array.isArray(instRes == null ? void 0 : instRes.items) ? instRes.items : [];
      pluginsDir = typeof (instRes == null ? void 0 : instRes.pluginsDir) === "string" ? instRes.pluginsDir : "";
      runtimePlugins = Array.isArray(rtRes) ? rtRes : [];
      renderInstalled();
    };
    const loadSources = async () => {
      const res = await call("plugins.market.sources", { action: "list" }).catch(() => null);
      sources = Array.isArray(res == null ? void 0 : res.sources) ? res.sources : [];
      renderSources();
    };
    const doInstall = async (packageName, source) => {
      var _a;
      if (installingPkg) return;
      installingPkg = packageName;
      renderResults();
      showBanner(`正在安全下载安装 ${packageName}（--ignore-scripts）…`, false);
      try {
        const t0 = performance.now();
        const res = await call("plugins.market.install", {
          packageName,
          ...source ? { source } : {}
        });
        const loadMs = performance.now() - t0;
        show(res);
        if (res == null ? void 0 : res.error) {
          const reason = res.error.message ?? JSON.stringify(res.error);
          recordPluginMetric(metricsMap, { id: packageName, lastAction: "install", loadMs, ok: false, rolledBack: true, rollbackReason: reason });
          showBanner(`安装失败：${reason}`, true);
        } else if (res == null ? void 0 : res.plugin) {
          const p = res.plugin;
          recordPluginMetric(metricsMap, {
            id: p.id,
            lastAction: "install",
            loadMs,
            ok: !res.loadError,
            rolledBack: Boolean(res.loadError),
            ...res.loadError ? { rollbackReason: res.loadError } : {}
          });
          const toolCount = Array.isArray(res.adaptedTools) ? res.adaptedTools.length : 0;
          const note = toolCount > 0 ? `已自动桥接 ${toolCount} 个工具到 AI Copilot 与 /mcp（${res.adaptedTools.slice(0, 3).join(", ")}）` : res.hotLoaded ? "已自动热加载到当前运行实例" : res.loadError ? `已下载但加载/桥接失败：${res.loadError}` : p.compatibility === "xmedia-native" ? "已下载（可在「已安装」中启用）" : "已下载到本机插件目录（未检测到可桥接的工具导出，已做静态权限扫描）";
          const clientNote = p.hasDshClient ? " · 已挂载前端浮层" : "";
          showBanner(`✓ 安装成功：${p.packageName}@${p.version}（${note}${clientNote}）`, Boolean(res.loadError));
          void ((_a = window.xmediaReloadDshClients) == null ? void 0 : _a.call(window));
          await loadInstalled();
          await doSearch(false);
        }
      } finally {
        installingPkg = "";
        renderResults();
      }
    };
    $("mk-tab-discover").addEventListener("click", () => switchTab("discover"));
    $("mk-tab-installed").addEventListener("click", () => switchTab("installed"));
    $("mk-tab-sources").addEventListener("click", () => switchTab("sources"));
    $("mk-search-btn").addEventListener("click", () => {
      limit = 24;
      query = $("mk-search").value.trim();
      void doSearch(false);
    });
    $("mk-refresh-btn").addEventListener("click", () => {
      limit = 24;
      query = $("mk-search").value.trim();
      void doSearch(true);
    });
    $("mk-search").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        limit = 24;
        query = $("mk-search").value.trim();
        void doSearch(false);
      }
    });
    $("mk-compat").addEventListener("change", (e) => {
      limit = 24;
      compatFilter = e.target.value;
      void doSearch(false);
    });
    $("mk-category").addEventListener("change", (e) => {
      limit = 24;
      categoryFilter = e.target.value;
      void doSearch(false);
    });
    $("mk-sort").addEventListener("change", (e) => {
      limit = 24;
      sortMode = e.target.value;
      void doSearch(false);
    });
    $("mk-load-more").addEventListener("click", () => {
      limit = Math.min(120, limit + 24);
      void doSearch(false);
    });
    const closeSettingsModal = () => {
      $("mk-settings-modal").style.display = "none";
      try {
        activeSettingsDispose == null ? void 0 : activeSettingsDispose();
      } catch {
      }
      activeSettingsDispose = null;
    };
    $("mk-s-close").addEventListener("click", closeSettingsModal);
    $("mk-settings-modal").addEventListener("click", (e) => {
      if (e.target === $("mk-settings-modal")) closeSettingsModal();
    });
    $("mk-check-updates").addEventListener("click", async () => {
      if (checkingUpdates) return;
      checkingUpdates = true;
      const btn = $("mk-check-updates");
      btn.disabled = true;
      btn.textContent = "检查中…";
      try {
        const res = await call("plugins.market.checkUpdates", { refresh: true });
        show(res);
        if (res == null ? void 0 : res.error) {
          showBanner(`检查更新失败：${res.error.message ?? JSON.stringify(res.error)}`, true);
        } else {
          updateMap = /* @__PURE__ */ new Map();
          const list = Array.isArray(res == null ? void 0 : res.items) ? res.items : [];
          let count = 0;
          for (const it of list) {
            updateMap.set(it.id, { hasUpdate: Boolean(it.hasUpdate), ...it.latestVersion ? { latestVersion: it.latestVersion } : {} });
            if (it.hasUpdate) count += 1;
          }
          showBanner(count > 0 ? `✓ 检测到 ${count} 个插件可升级` : "✓ 所有已安装插件均已是最新版本");
          renderInstalled();
        }
      } finally {
        checkingUpdates = false;
        btn.disabled = false;
        btn.textContent = "🔄 检查更新";
      }
    });
    const onDshSettingsChanged = () => {
      renderInstalled();
    };
    window.addEventListener("xmedia:dsh-settings-changed", onDshSettingsChanged);
    $("mk-d-close").addEventListener("click", () => {
      $("mk-detail-modal").style.display = "none";
    });
    $("mk-detail-modal").addEventListener("click", (e) => {
      if (e.target === $("mk-detail-modal")) $("mk-detail-modal").style.display = "none";
    });
    $("mk-quick-install").addEventListener("click", () => {
      const inp = $("mk-quick-pkg");
      const pkg = inp.value.trim();
      if (!pkg) return;
      inp.value = "";
      void doInstall(pkg, "manual");
    });
    $("mk-quick-pkg").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("mk-quick-install").click();
    });
    $("mk-rt-refresh").addEventListener("click", () => {
      void loadInstalled();
    });
    $("mk-cua-refresh").addEventListener("click", () => {
      void loadCuaStatus();
    });
    $("mk-cua-toggle").addEventListener("click", async () => {
      if (cuaBusy) return;
      cuaBusy = true;
      renderCuaCard();
      try {
        if (cuaStatus.connected) {
          const res = await call("cua.disconnect");
          show(res);
          showBanner("✓ 已断开 Cua Driver MCP 连接并卸载 cua.* 工具");
        } else {
          const res = await call("cua.connect");
          show(res);
          if (res == null ? void 0 : res.error) showBanner(`连接 Cua Driver 失败：${res.error.message ?? JSON.stringify(res.error)}`, true);
          else showBanner(`✓ Cua Driver 已连接，共桥接 ${Array.isArray(res == null ? void 0 : res.tools) ? res.tools.length : 0} 个桌面工具`);
        }
      } finally {
        cuaBusy = false;
        await loadCuaStatus();
      }
    });
    $("mk-src-add").addEventListener("click", async () => {
      const nameInp = $("mk-src-name");
      const urlInp = $("mk-src-url");
      const url = urlInp.value.trim();
      if (!url) return;
      const res = await call("plugins.market.sources", {
        action: "add",
        name: nameInp.value.trim(),
        url
      });
      show(res);
      if (res == null ? void 0 : res.error) {
        showBanner(`添加索引源失败：${res.error.message ?? JSON.stringify(res.error)}`, true);
      } else {
        nameInp.value = "";
        urlInp.value = "";
        if (Array.isArray(res == null ? void 0 : res.sources)) {
          sources = res.sources;
          renderSources();
        }
        showBanner("✓ 已添加自定义插件索引源");
      }
    });
    void loadSources();
    void loadInstalled();
    void doSearch(false);
    el.__mkCleanup = () => {
      window.removeEventListener("xmedia:dsh-settings-changed", onDshSettingsChanged);
      try {
        activeSettingsDispose == null ? void 0 : activeSettingsDispose();
      } catch {
      }
      activeSettingsDispose = null;
    };
  },
  unmount(el) {
    var _a;
    (_a = el.__mkCleanup) == null ? void 0 : _a.call(el);
  }
};
export {
  plugin as default
};
