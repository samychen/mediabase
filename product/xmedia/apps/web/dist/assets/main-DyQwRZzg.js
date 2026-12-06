(function polyfill() {
  const relList = document.createElement("link").relList;
  if (relList && relList.supports && relList.supports("modulepreload")) {
    return;
  }
  for (const link of document.querySelectorAll('link[rel="modulepreload"]')) {
    processPreload(link);
  }
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type !== "childList") {
        continue;
      }
      for (const node of mutation.addedNodes) {
        if (node.tagName === "LINK" && node.rel === "modulepreload")
          processPreload(node);
      }
    }
  }).observe(document, { childList: true, subtree: true });
  function getFetchOpts(link) {
    const fetchOpts = {};
    if (link.integrity) fetchOpts.integrity = link.integrity;
    if (link.referrerPolicy) fetchOpts.referrerPolicy = link.referrerPolicy;
    if (link.crossOrigin === "use-credentials")
      fetchOpts.credentials = "include";
    else if (link.crossOrigin === "anonymous") fetchOpts.credentials = "omit";
    else fetchOpts.credentials = "same-origin";
    return fetchOpts;
  }
  function processPreload(link) {
    if (link.ep)
      return;
    link.ep = true;
    const fetchOpts = getFetchOpts(link);
    fetch(link.href, fetchOpts);
  }
})();
const $ = (id) => document.getElementById(id);
const wsProtocol = location.protocol === "https:" ? "wss" : "ws";
const token = new URLSearchParams(location.search).get("token");
const query = token ? `?token=${encodeURIComponent(token)}` : "";
const ws = new WebSocket(`${wsProtocol}://${location.host}/rpc${query}`);
let nextId = 1;
const pending = /* @__PURE__ */ new Map();
const queued = [];
ws.addEventListener("message", (event) => {
  const res = JSON.parse(event.data);
  const slot = pending.get(res.id);
  if (!slot) return;
  pending.delete(res.id);
  slot(res.error ? { error: res.error } : res.result ?? {});
});
ws.addEventListener("open", () => {
  while (queued.length > 0) {
    const item = queued.shift();
    if (!item) continue;
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: item.id, method: item.method, params: item.params }));
  }
});
const call = (method, params = {}) => new Promise((resolve) => {
  const id = nextId++;
  const send = () => ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  pending.set(id, resolve);
  if (ws.readyState === WebSocket.OPEN) send();
  else queued.push({ id, method, params });
});
const show = (value) => {
  $("out").textContent = JSON.stringify(value, null, 2);
  const detail = document.getElementById("out-detail");
  if (detail) detail.textContent = JSON.stringify(value, null, 2);
  const chip = $("console-chip");
  if (value !== null && typeof value === "object" && "error" in value && value.error) {
    const errObj = value.error;
    chip.textContent = "✗ " + (errObj.message ?? JSON.stringify(errObj)).slice(0, 80);
    chip.style.color = "var(--xm-danger)";
  } else {
    chip.textContent = "✓ " + JSON.stringify(value).slice(0, 80);
    chip.style.color = "var(--xm-faint)";
  }
};
$("console-toggle").addEventListener("click", () => {
  $("console").classList.toggle("open");
});
const panels = [];
const listeners = /* @__PURE__ */ new Set();
let activeId = null;
const notify = () => listeners.forEach((l) => l());
const sortedPanels = () => [...panels].sort((a, b) => (a.def.order ?? a.def.seq ?? 0) - (b.def.order ?? b.def.seq ?? 0));
const ui = {
  /** Register a panel (UiPanel-aligned). Duplicate ids throw, like the base. */
  register(def) {
    if (typeof (def == null ? void 0 : def.id) !== "string" || typeof (def == null ? void 0 : def.mount) !== "function") {
      throw new Error("panel 契约不完整：需要 id 与 mount(el, ctx)");
    }
    if (panels.some((p) => p.def.id === def.id)) {
      throw new Error(`duplicate panel id: ${def.id}`);
    }
    const section = document.createElement("section");
    section.className = "view";
    section.id = "view-" + def.id;
    $("main").appendChild(section);
    panels.push({ def, el: section, mounted: false });
    notify();
    return () => ui.unregister(def.id);
  },
  unregister(id) {
    var _a;
    const i = panels.findIndex((p) => p.def.id === id);
    if (i < 0) return false;
    (_a = panels[i]) == null ? void 0 : _a.el.remove();
    panels.splice(i, 1);
    if (activeId === id) activeId = null;
    notify();
    return true;
  },
  list: () => panels.map((p) => ({ ...p.def })),
  subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
};
function renderNav() {
  const nav = $("nav");
  nav.innerHTML = "";
  const groupsSeen = /* @__PURE__ */ new Map();
  for (const p of sortedPanels()) {
    const group = p.def.group ?? "面板";
    if (!groupsSeen.has(group)) {
      groupsSeen.set(group, true);
      const g = document.createElement("div");
      g.className = "nav-group";
      g.textContent = group;
      nav.appendChild(g);
    }
    const btn = document.createElement("button");
    btn.className = "nav-item" + (p.def.id === activeId ? " active" : "");
    btn.dataset.view = p.def.id;
    btn.title = p.def.title;
    btn.innerHTML = `${p.def.icon ?? ""}<span>${p.def.title}</span>`;
    btn.addEventListener("click", () => activate(p.def.id));
    nav.appendChild(btn);
  }
}
function activate(id) {
  const entry = panels.find((p) => p.def.id === id);
  if (!entry) return;
  activeId = id;
  for (const p of panels) {
    p.el.classList.toggle("active", p.def.id === id);
  }
  if (!entry.mounted) {
    entry.mounted = true;
    try {
      entry.def.mount(entry.el, shellCtx);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      entry.el.innerHTML = `<div class="panel"><h2>${entry.def.title}</h2><pre>插件挂载失败: ${msg}</pre></div>`;
    }
  }
  for (const btn of $("nav").querySelectorAll(".nav-item")) {
    btn.classList.toggle("active", btn.dataset.view === id);
  }
  if (location.hash.slice(1) !== id) history.replaceState(null, "", "#" + id);
}
const refreshSideHealth = async () => {
  try {
    const res = await fetch(`/api/health${query}`);
    const health = await res.json();
    const engine = health.xmedia;
    const dot = $("side-dot");
    const label = $("side-engine");
    if (engine == null ? void 0 : engine.running) {
      dot.className = "dot ok";
      label.textContent = `引擎运行中 · pid ${engine.pid ?? ""}`;
    } else {
      dot.className = "dot bad";
      label.textContent = "引擎未运行";
    }
  } catch {
    $("side-dot").className = "dot bad";
    $("side-engine").textContent = "宿主不可达";
  }
};
async function loadPlugins() {
  const seqBase = 10;
  let manifest;
  try {
    manifest = await (await fetch("./plugins/manifest.json")).json();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    ui.register({
      id: "loader-error",
      title: "加载失败",
      area: "sidebar",
      icon: "⚠",
      mount(el) {
        el.innerHTML = `<div class="panel"><h2>插件清单加载失败</h2><pre>${msg}</pre></div>`;
      }
    });
    boot();
    return;
  }
  const files = Array.isArray(manifest == null ? void 0 : manifest.plugins) ? manifest.plugins : [];
  await Promise.allSettled(files.map(async (file, i) => {
    var _a;
    const id = file.replace(/\.js$/, "");
    const seq = seqBase * (i + 1);
    try {
      const pluginUrl = new URL(`./plugins/${file}`, document.baseURI).href;
      const mod = await import(
        /* @vite-ignore */
        pluginUrl
      );
      ui.register({ seq, group: ((_a = mod.default) == null ? void 0 : _a.group) ?? "面板", ...mod.default });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      ui.register({
        id,
        seq,
        title: id,
        group: "面板",
        icon: "⚠",
        mount(el) {
          el.innerHTML = `<div class="panel"><h2>插件 ${file} 加载失败</h2><pre>${msg}</pre></div>`;
        }
      });
    }
  }));
  boot();
}
const busListeners = /* @__PURE__ */ new Map();
const shellCtx = {
  call,
  show,
  ui,
  on(event, fn) {
    let set = busListeners.get(event);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      busListeners.set(event, set);
    }
    const wrapped = fn;
    set.add(wrapped);
    return () => {
      var _a;
      (_a = busListeners.get(event)) == null ? void 0 : _a.delete(wrapped);
    };
  },
  emit(event, payload) {
    for (const fn of busListeners.get(event) ?? []) {
      try {
        fn(payload);
      } catch {
      }
    }
  },
  activate
};
window.xmediaCtx = shellCtx;
ui.subscribe(renderNav);
void refreshSideHealth();
setInterval(() => {
  void refreshSideHealth();
}, 1e4);
const boot = () => {
  var _a;
  const wanted = location.hash.slice(1);
  const target = panels.some((p) => p.def.id === wanted) ? wanted : (_a = sortedPanels()[0]) == null ? void 0 : _a.def.id;
  if (target) activate(target);
};
void loadPlugins();
window.addEventListener("hashchange", () => {
  const wanted = location.hash.slice(1);
  if (panels.some((p) => p.def.id === wanted)) activate(wanted);
});
//# sourceMappingURL=main-DyQwRZzg.js.map
