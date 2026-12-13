function escHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function setBadgeStatus(el, cls, text) {
  el.innerHTML = "";
  const span = document.createElement("span");
  span.className = `badge ${cls}`;
  span.textContent = text;
  el.appendChild(span);
}
const STORAGE_MARKERS = "xmedia:replay:markers";
function loadClipMarkers() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_MARKERS) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((item) => item !== null && typeof item === "object" && typeof item.id === "string" && typeof item.path === "string" && typeof item.startMs === "number" && typeof item.endMs === "number");
  } catch {
    return [];
  }
}
function saveClipMarkers(markers) {
  try {
    localStorage.setItem(STORAGE_MARKERS, JSON.stringify(markers));
  } catch {
  }
}
function addClipMarker(input) {
  const markers = loadClipMarkers();
  const marker = {
    ...input,
    id: `mk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const next = [marker, ...markers].slice(0, 200);
  saveClipMarkers(next);
  return next;
}
function removeClipMarker(id) {
  const next = loadClipMarkers().filter((m) => m.id !== id);
  saveClipMarkers(next);
  return next;
}
function isTypingTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}
function attachPanZoom(container, target, onScaleChange) {
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let baseTx = 0;
  let baseTy = 0;
  container.style.overflow = "hidden";
  target.style.transformOrigin = "center center";
  target.style.willChange = "transform";
  const clampPan = () => {
    if (scale <= 1) {
      tx = 0;
      ty = 0;
      return;
    }
    const maxX = container.clientWidth * (scale - 1) / 2;
    const maxY = container.clientHeight * (scale - 1) / 2;
    tx = Math.max(-maxX, Math.min(maxX, tx));
    ty = Math.max(-maxY, Math.min(maxY, ty));
  };
  const apply = () => {
    clampPan();
    target.style.transform = scale <= 1.001 ? "" : `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${scale.toFixed(3)})`;
    target.style.cursor = scale > 1.001 ? dragging ? "grabbing" : "grab" : "";
    onScaleChange == null ? void 0 : onScaleChange(scale);
  };
  const reset = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    dragging = false;
    apply();
  };
  const onWheel = (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    scale = Math.max(1, Math.min(4, scale * factor));
    if (scale < 1.02) scale = 1;
    apply();
  };
  const onMouseDown = (e) => {
    if (e.button !== 0 || scale <= 1.001) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    baseTx = tx;
    baseTy = ty;
    apply();
    e.preventDefault();
  };
  const onMouseMove = (e) => {
    if (!dragging) return;
    tx = baseTx + (e.clientX - startX);
    ty = baseTy + (e.clientY - startY);
    apply();
  };
  const onMouseUp = () => {
    if (!dragging) return;
    dragging = false;
    apply();
  };
  const onDblClick = () => {
    reset();
  };
  container.addEventListener("wheel", onWheel, { passive: false });
  container.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
  container.addEventListener("dblclick", onDblClick);
  return {
    reset,
    dispose: () => {
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      container.removeEventListener("dblclick", onDblClick);
      target.style.transform = "";
      target.style.cursor = "";
    }
  };
}
const PROXY_STREAM_SUFFIX = "_proxy";
function resolveMultiviewPath(path, readyPaths) {
  if (!path || path.endsWith(PROXY_STREAM_SUFFIX) || !readyPaths) {
    return { path, isProxy: false };
  }
  const proxyPath = `${path}${PROXY_STREAM_SUFFIX}`;
  const hasProxy = readyPaths instanceof Set ? readyPaths.has(proxyPath) : Array.isArray(readyPaths) && readyPaths.includes(proxyPath);
  return hasProxy ? { path: proxyPath, isProxy: true } : { path, isProxy: false };
}
async function runClipExportFlow(opts) {
  const { call, markers, preset, statusEl, activate } = opts;
  const valid = markers.filter((m) => typeof m.startIso === "string" && m.startIso !== "" && m.path !== "");
  if (valid.length === 0) {
    statusEl.textContent = "所选打点缺少录像时间戳（startIso），无法从 MediaMTX 拉取片段。";
    statusEl.style.color = "var(--xm-danger)";
    return;
  }
  statusEl.style.color = "";
  setBadgeStatus(statusEl, "run", `正在提交 ${valid.length} 段导出（${preset}）…`);
  const clips = valid.map((m) => ({
    path: m.path.split("+")[0] || m.path,
    startIso: m.startIso,
    durationSec: Math.max(0.5, m.durationSec)
  }));
  let startRes;
  try {
    startRes = await call("xmedia.clip.export", { clips, preset });
    if (startRes && typeof startRes.error === "object" && startRes.error !== null) {
      throw new Error(startRes.error.message ?? JSON.stringify(startRes.error));
    }
  } catch (e) {
    statusEl.textContent = `导出启动失败：${e instanceof Error ? e.message : String(e)}`;
    statusEl.style.color = "var(--xm-danger)";
    return;
  }
  const jobId = startRes.jobId ?? "";
  if (jobId === "") {
    statusEl.textContent = "导出启动失败：未返回 jobId";
    statusEl.style.color = "var(--xm-danger)";
    return;
  }
  const poll = async () => {
    try {
      const st = await call("xmedia.clip.status", { jobId });
      if (!st.done) {
        statusEl.innerHTML = "";
        const badge = document.createElement("span");
        badge.className = "badge run";
        badge.textContent = `导出中 (${st.stage || "working"}) · ${st.progress ?? 0}%`;
        const cancelBtn = document.createElement("button");
        cancelBtn.className = "btn";
        cancelBtn.textContent = "取消";
        cancelBtn.style.marginLeft = "8px";
        cancelBtn.addEventListener("click", () => {
          void call("xmedia.clip.cancel", { jobId });
        });
        statusEl.append(badge, cancelBtn);
        window.setTimeout(() => void poll(), 600);
        return;
      }
      if (st.ok) {
        statusEl.innerHTML = "";
        const okBadge = document.createElement("span");
        okBadge.className = "badge done";
        okBadge.textContent = `导出完成 · ${valid.length} 段 (${preset})`;
        statusEl.appendChild(okBadge);
        if (st.url) {
          const dl = document.createElement("a");
          dl.className = "btn";
          dl.href = st.url;
          dl.download = `${jobId}.mp4`;
          dl.textContent = "⬇️ 下载 MP4";
          dl.style.marginLeft = "8px";
          statusEl.appendChild(dl);
        }
        if (st.output) {
          const pushBtn = document.createElement("button");
          pushBtn.className = "btn primary";
          pushBtn.textContent = "📡 一键送到直播台推流";
          pushBtn.style.marginLeft = "8px";
          pushBtn.addEventListener("click", async () => {
            pushBtn.disabled = true;
            pushBtn.textContent = "正在推入 pgm-replay…";
            try {
              const pub = await call("xmedia.publish.start", {
                input: st.output,
                path: "pgm-replay",
                realtime: true
              });
              if (pub && pub.error) throw new Error(pub.error.message ?? JSON.stringify(pub.error));
              pushBtn.textContent = "✅ 已推入 pgm-replay";
              activate("live");
            } catch (err) {
              pushBtn.disabled = false;
              pushBtn.textContent = "📡 一键送到直播台推流";
              const errSpan = document.createElement("span");
              errSpan.style.cssText = "color:var(--xm-danger); margin-left:8px";
              errSpan.textContent = `推流失败：${err instanceof Error ? err.message : String(err)}`;
              statusEl.appendChild(errSpan);
            }
          });
          statusEl.appendChild(pushBtn);
        }
      } else {
        const msg = typeof st.error === "string" && st.error ? st.error : st.cancelled ? "已取消" : "导出失败";
        setBadgeStatus(statusEl, "fail", msg);
      }
    } catch (e) {
      statusEl.textContent = `查询导出进度失败：${e instanceof Error ? e.message : String(e)}`;
      statusEl.style.color = "var(--xm-danger)";
    }
  };
  window.setTimeout(() => void poll(), 400);
}
async function pushPlaybackToLive(opts) {
  var _a, _b, _c;
  const { call, statusEl, activate, emit } = opts;
  const targetPath = (opts.targetPath || "pgm-replay").replace(/^\/+/, "").trim() || "pgm-replay";
  let input = ((_a = opts.sourceUrl) == null ? void 0 : _a.trim()) ?? "";
  if (input === "" && opts.marker) {
    const mk = opts.marker;
    if (!mk.startIso || !mk.path) {
      const msg = "该打点缺少录像时间戳（startIso），无法直接推入播出通道。";
      if (statusEl) setBadgeStatus(statusEl, "fail", msg);
      return { ok: false, error: msg };
    }
    let playbackBase = "";
    try {
      const epRes = await call("mediamtx.endpoints");
      const pb = (_b = epRes == null ? void 0 : epRes.endpoints) == null ? void 0 : _b.playback;
      if (typeof pb === "string" && pb.trim() !== "") {
        playbackBase = pb.replace(/\/+$/, "");
      }
    } catch {
    }
    if (playbackBase === "") {
      const host = typeof window !== "undefined" && ((_c = window.location) == null ? void 0 : _c.hostname) ? window.location.hostname : "127.0.0.1";
      playbackBase = `http://${host}:9996`;
    }
    const cleanPath = (mk.path.split("+")[0] || mk.path).replace(/^\/+/, "");
    const qs = new URLSearchParams({
      path: cleanPath,
      start: mk.startIso,
      duration: String(Number(Math.max(0.5, mk.durationSec).toFixed(3))),
      format: "fmp4"
    });
    input = `${playbackBase}/get?${qs.toString()}`;
  }
  if (input === "") {
    const msg = "缺少可推流的媒体源地址";
    if (statusEl) setBadgeStatus(statusEl, "fail", msg);
    return { ok: false, error: msg };
  }
  if (statusEl) {
    statusEl.style.color = "";
    setBadgeStatus(statusEl, "run", `正在推入播出通道 ${targetPath}…`);
  }
  try {
    const pub = await call("xmedia.publish.start", {
      input,
      path: targetPath,
      realtime: true
    });
    if (pub && pub.error) {
      throw new Error(pub.error.message ?? JSON.stringify(pub.error));
    }
    if (statusEl) {
      statusEl.innerHTML = "";
      const badge = document.createElement("span");
      badge.className = "badge done";
      badge.textContent = `✅ 已推入播出通道 ${targetPath}`;
      const watchBtn = document.createElement("button");
      watchBtn.className = "btn primary";
      watchBtn.textContent = `📺 切到直播台监看 (${targetPath})`;
      watchBtn.style.marginLeft = "8px";
      watchBtn.addEventListener("click", () => {
        activate("live");
        emit == null ? void 0 : emit("xmedia:watch", { path: targetPath });
      });
      statusEl.append(badge, watchBtn);
    }
    activate("live");
    emit == null ? void 0 : emit("xmedia:watch", { path: targetPath });
    return { ok: true, path: targetPath };
  } catch (err) {
    const msg = `推入播出通道失败：${err instanceof Error ? err.message : String(err)}`;
    if (statusEl) {
      setBadgeStatus(statusEl, "fail", msg);
    }
    return { ok: false, error: msg };
  }
}
export {
  PROXY_STREAM_SUFFIX as P,
  addClipMarker as a,
  attachPanZoom as b,
  removeClipMarker as c,
  resolveMultiviewPath as d,
  escHtml as e,
  isTypingTarget as i,
  loadClipMarkers as l,
  pushPlaybackToLive as p,
  runClipExportFlow as r
};
