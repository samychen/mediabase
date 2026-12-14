import { startWhep, nativeHlsSupported } from "../whep.js";
import { e as escHtml } from "../assets/agent-md-C3TdGbiK.js";
import { i as isHlsSupported, s as startHls } from "../assets/hls-DDIHzLDG.js";
import { d as diagnoseLiveError } from "../assets/live-diagnose-HnannHsp.js";
import { M as MiniChart } from "../assets/mini-chart-CfyW60J7.js";
import { s as setVisibleInterval } from "../assets/visible-interval-CLURG5pc.js";
import "../assets/preload-helper-BbOs9S9B.js";
const DEFAULT_OVERLAY_CONFIG = {
  enabled: false,
  mode: "builtin-ograf",
  externalUrl: "",
  theme: "esports-neon",
  matchTitle: "XMEDIA PRO LEAGUE",
  stageLabel: "GRAND FINALS",
  bestOf: "BO5",
  blueTeam: "AZURE DRAGONS",
  blueTag: "AZR",
  bluePlayer: "KAIRO",
  blueScore: 0,
  redTeam: "CRIMSON TITANS",
  redTag: "CRM",
  redPlayer: "VEXEN",
  redScore: 0,
  visible: true
};
function normalizeOverlayConfig(raw) {
  const base = DEFAULT_OVERLAY_CONFIG;
  if (!raw || typeof raw !== "object") return { ...base };
  const str = (v, fb) => typeof v === "string" ? v : fb;
  const num = (v, fb) => typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : fb;
  return {
    enabled: raw.enabled === true,
    mode: raw.mode === "external-url" ? "external-url" : "builtin-ograf",
    externalUrl: str(raw.externalUrl, base.externalUrl),
    theme: raw.theme === "minimal-dark" ? "minimal-dark" : "esports-neon",
    matchTitle: str(raw.matchTitle, base.matchTitle),
    stageLabel: str(raw.stageLabel, base.stageLabel),
    bestOf: str(raw.bestOf, base.bestOf),
    blueTeam: str(raw.blueTeam, base.blueTeam),
    blueTag: str(raw.blueTag, base.blueTag),
    bluePlayer: str(raw.bluePlayer, base.bluePlayer),
    blueScore: num(raw.blueScore, base.blueScore),
    redTeam: str(raw.redTeam, base.redTeam),
    redTag: str(raw.redTag, base.redTag),
    redPlayer: str(raw.redPlayer, base.redPlayer),
    redScore: num(raw.redScore, base.redScore),
    visible: raw.visible !== false
  };
}
function adjustOverlayScore(cfg, side, delta) {
  if (side === "blue") {
    return { ...cfg, blueScore: Math.max(0, cfg.blueScore + delta) };
  }
  return { ...cfg, redScore: Math.max(0, cfg.redScore + delta) };
}
function swapOverlaySides(cfg) {
  return {
    ...cfg,
    blueTeam: cfg.redTeam,
    blueTag: cfg.redTag,
    bluePlayer: cfg.redPlayer,
    blueScore: cfg.redScore,
    redTeam: cfg.blueTeam,
    redTag: cfg.blueTag,
    redPlayer: cfg.bluePlayer,
    redScore: cfg.blueScore
  };
}
function resetOverlayScores(cfg) {
  return { ...cfg, blueScore: 0, redScore: 0 };
}
function resolveOverlayUrl(cfg, origin) {
  if (cfg.mode === "external-url") {
    return cfg.externalUrl.trim();
  }
  const cleanOrigin = origin.replace(/\/+$/, "");
  return `${cleanOrigin}/api/overlay/ograf-host`;
}
function buildOverlayDataPayload(cfg) {
  return {
    matchTitle: cfg.matchTitle,
    stageLabel: cfg.stageLabel,
    bestOf: cfg.bestOf,
    blueTeam: cfg.blueTeam,
    blueTag: cfg.blueTag,
    bluePlayer: cfg.bluePlayer,
    blueScore: cfg.blueScore,
    redTeam: cfg.redTeam,
    redTag: cfg.redTag,
    redPlayer: cfg.redPlayer,
    redScore: cfg.redScore,
    visible: cfg.visible,
    theme: cfg.theme
  };
}
const BUILTIN_PRESETS = [
  { id: "passthrough", name: "直通 (无转码)", videoCodec: "copy", audioCodec: "copy", videoBitrate: 0, audioBitrate: 0, width: 0, height: 0, fps: 0, gop: 0, profile: "", desc: "原封不动转发，适合已是标准编码的源" },
  { id: "4k-hevc", name: "4K 超清 (HEVC)", videoCodec: "hevc", audioCodec: "aac", videoBitrate: 18e3, audioBitrate: 192, width: 3840, height: 2160, fps: 30, gop: 60, profile: "main", desc: "4K HEVC 硬编，18 Mbps，推荐搭配伴生 _proxy 监看" },
  { id: "1080p", name: "1080p 高清", videoCodec: "libx264", audioCodec: "aac", videoBitrate: 5e3, audioBitrate: 128, width: 1920, height: 1080, fps: 30, gop: 60, profile: "high", desc: "主流高清，5 Mbps，适合 PC/TV" },
  { id: "720p", name: "720p 标清", videoCodec: "libx264", audioCodec: "aac", videoBitrate: 2500, audioBitrate: 128, width: 1280, height: 720, fps: 30, gop: 60, profile: "high", desc: "移动端首选，2.5 Mbps" },
  { id: "480p", name: "480p 流畅", videoCodec: "libx264", audioCodec: "aac", videoBitrate: 1e3, audioBitrate: 96, width: 896, height: 480, fps: 30, gop: 60, profile: "main", desc: "弱网兜底，1 Mbps（128 字节对齐）" },
  { id: "360p", name: "360p 极速", videoCodec: "libx264", audioCodec: "aac", videoBitrate: 500, audioBitrate: 64, width: 640, height: 360, fps: 25, gop: 50, profile: "baseline", desc: "最低带宽，500 Kbps" },
  { id: "audio-only", name: "纯音频", videoCodec: "none", audioCodec: "aac", videoBitrate: 0, audioBitrate: 128, width: 0, height: 0, fps: 0, gop: 0, profile: "", desc: "仅转码音频，适合电台/播客" }
];
const ABR_LADDERS = {
  "live-standard": { name: "标准直播阶梯 (3档)", presets: ["1080p", "720p", "480p"], desc: "覆盖 PC/移动/弱网，最常用配置" },
  "live-full": { name: "全阶梯 (5档)", presets: ["1080p", "720p", "480p", "360p", "audio-only"], desc: "最大兼容性，含纯音频兜底" },
  "mobile-first": { name: "移动优先 (3档)", presets: ["720p", "480p", "360p"], desc: "移动端为主，省带宽" },
  "custom": { name: "自定义阶梯", presets: [], desc: "手动勾选预设组合" }
};
const WATERMARK_POSITIONS = [
  { value: "top-left", label: "左上", x: "10", y: "10" },
  { value: "top-center", label: "顶中", x: "(main_w-overlay_w)/2", y: "10" },
  { value: "top-right", label: "右上", x: "main_w-overlay_w-10", y: "10" },
  { value: "middle-left", label: "左中", x: "10", y: "(main_h-overlay_h)/2" },
  { value: "center", label: "正中", x: "(main_w-overlay_w)/2", y: "(main_h-overlay_h)/2" },
  { value: "middle-right", label: "右中", x: "main_w-overlay_w-10", y: "(main_h-overlay_h)/2" },
  { value: "bottom-left", label: "左下", x: "10", y: "main_h-overlay_h-10" },
  { value: "bottom-center", label: "底中", x: "(main_w-overlay_w)/2", y: "main_h-overlay_h-10" },
  { value: "bottom-right", label: "右下", x: "main_w-overlay_w-10", y: "main_h-overlay_h-10" }
];
const DEFAULT_CONFIG = {
  input: "",
  path: "",
  loop: false,
  autoProxy: false,
  transcodeMode: "preset",
  selectedPreset: "720p",
  abrLadder: "live-standard",
  customPresets: ["720p", "480p"],
  custom: {
    videoCodec: "libx264",
    audioCodec: "aac",
    videoBitrate: 2500,
    audioBitrate: 128,
    width: 1280,
    height: 720,
    fps: 30,
    gop: 60,
    profile: "high",
    preset: "veryfast",
    tune: "zerolatency"
  },
  watermark: {
    enabled: false,
    type: "image",
    imageUrl: "",
    text: "xmedia",
    fontSize: 24,
    fontColor: "#FFFFFF",
    opacity: 0.8,
    position: "top-right",
    margin: 10
  },
  auth: {
    enabled: false,
    token: "",
    tokenExpire: 3600,
    refererWhitelist: "",
    ipWhitelist: "",
    ipBlacklist: ""
  },
  record: {
    enabled: false,
    format: "fmp4",
    segmentDuration: 10,
    maxDuration: 0,
    backupEnabled: false,
    backupOut: ""
  },
  retry: {
    enabled: true,
    maxRetries: 3,
    retryInterval: 5,
    alertWebhook: ""
  },
  monitor: {
    enabled: true,
    interval: 2e3,
    showCharts: true
  },
  overlay: { ...DEFAULT_OVERLAY_CONFIG }
};
const STORAGE_KEY = "xmedia:live:config";
const fmtBitrate = (kbps) => kbps >= 1e3 ? (kbps / 1e3).toFixed(1) + " Mbps" : kbps + " Kbps";
const fmtResolution = (w, h) => w && h ? `${w}×${h}` : "—";
const genJobId = () => {
  var _a, _b;
  return ((_b = (_a = globalThis.crypto) == null ? void 0 : _a.randomUUID) == null ? void 0 : _b.call(_a)) ?? `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
};
const genPath = () => `live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const isLiveOutput = (output) => typeof output === "string" && /^[a-z][a-z0-9+.-]*:\/\//i.test(output);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
function poolPathOf(row) {
  var _a;
  try {
    const p = new URL(row.output ?? "").pathname.replace(/^\//, "");
    if (p) return p;
  } catch {
  }
  return ((_a = row.viewers) == null ? void 0 : _a.path) || "—";
}
function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        overlay: normalizeOverlayConfig(parsed.overlay)
      };
    }
  } catch {
  }
  return structuredClone(DEFAULT_CONFIG);
}
function saveConfig(cfg) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
  }
}
function applyPreset(cfg, presetId) {
  const preset = BUILTIN_PRESETS.find((p) => p.id === presetId);
  if (!preset) return cfg;
  if (preset.id === "passthrough") {
    return { ...cfg, custom: { ...cfg.custom, videoCodec: "copy", audioCodec: "copy" } };
  }
  if (preset.id === "audio-only") {
    return { ...cfg, custom: { ...cfg.custom, videoCodec: "none", audioCodec: preset.audioCodec, videoBitrate: 0, width: 0, height: 0, fps: 0, gop: 0 } };
  }
  return { ...cfg, custom: { ...cfg.custom, ...preset } };
}
function alignWidth(w) {
  return w > 0 ? Math.max(128, Math.round(w / 128) * 128) : 0;
}
function alignHeight(h) {
  return h > 0 ? Math.max(8, Math.round(h / 8) * 8) : 0;
}
function buildScaleFilter(outputWidth, outputHeight) {
  const w = alignWidth(outputWidth);
  const h = alignHeight(outputHeight);
  if (w > 0 && h > 0) {
    return `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
  }
  if (w > 0) return `scale=${w}:-2`;
  if (h > 0) return `scale=-2:${h}`;
  return "";
}
function hasActiveWatermark(wm) {
  if (!wm.enabled) return false;
  if (wm.type === "image") return wm.imageUrl.trim() !== "";
  if (wm.type === "text") return wm.text.trim() !== "";
  return false;
}
function renderTextWatermarkDataUrl(wm) {
  const text = wm.text.trim();
  if (!text || typeof document === "undefined") return "";
  const fontSize = Math.max(12, Math.min(200, Number(wm.fontSize) || 24));
  const padX = Math.ceil(fontSize * 0.45);
  const padY = Math.ceil(fontSize * 0.35);
  const font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`;
  const canvas = document.createElement("canvas");
  const ctx2d = canvas.getContext("2d");
  if (!ctx2d) return "";
  ctx2d.font = font;
  const metrics = ctx2d.measureText(text);
  const textW = Math.ceil(metrics.width);
  const textH = Math.ceil(fontSize * 1.25);
  canvas.width = Math.max(2, textW + padX * 2 + 1 & -2);
  canvas.height = Math.max(2, textH + padY * 2 + 1 & -2);
  ctx2d.font = font;
  ctx2d.textBaseline = "middle";
  ctx2d.fillStyle = wm.fontColor || "#FFFFFF";
  ctx2d.shadowColor = "rgba(0, 0, 0, 0.65)";
  ctx2d.shadowBlur = Math.max(3, Math.round(fontSize * 0.16));
  ctx2d.shadowOffsetX = 1;
  ctx2d.shadowOffsetY = 1;
  ctx2d.fillText(text, padX, canvas.height / 2);
  return canvas.toDataURL("image/png");
}
function resolveWatermarkImage(wm) {
  if (!hasActiveWatermark(wm)) return "";
  if (wm.type === "image") return wm.imageUrl.trim();
  return renderTextWatermarkDataUrl(wm);
}
function buildFilterComplex(cfg, outputWidth, outputHeight, outputFps = 0) {
  const scaleExpr = buildScaleFilter(outputWidth, outputHeight);
  const fpsExpr = outputFps > 0 ? `fps=${Math.round(outputFps)}` : "";
  const preChain = [scaleExpr, fpsExpr].filter(Boolean).join(",");
  const wm = cfg.watermark;
  if (hasActiveWatermark(wm)) {
    const pos = WATERMARK_POSITIONS.find((p) => p.value === wm.position) ?? WATERMARK_POSITIONS[2];
    const m = String(Math.max(0, Number(wm.margin ?? 10) || 0));
    const x = pos.x.replaceAll("10", m);
    const y = pos.y.replaceAll("10", m);
    const head = `[1:v]format=rgba,colorchannelmixer=aa=${wm.opacity}[wm]`;
    if (preChain) {
      return `${head};[0:v]${preChain}[base];[base][wm]overlay=${x}:${y},format=yuv420p`;
    }
    return `${head};[0:v][wm]overlay=${x}:${y},format=yuv420p`;
  }
  return preChain ? `[0:v]${preChain},format=yuv420p` : "";
}
function buildPublishParams(cfg, baseParams) {
  var _a;
  const params = { ...baseParams };
  if (cfg.transcodeMode === "preset") {
    const preset = BUILTIN_PRESETS.find((p) => p.id === cfg.selectedPreset);
    if (preset && preset.id !== "passthrough" && preset.id !== "audio-only") {
      params.videoCodec = preset.videoCodec;
      params.audioCodec = preset.audioCodec;
      params.format = "flv";
      params.width = alignWidth(preset.width) || void 0;
      params.height = alignHeight(preset.height) || void 0;
      params.fps = preset.fps || void 0;
      params.gop = preset.gop || void 0;
      params.profile = preset.profile || void 0;
      params.videoBitrate = preset.videoBitrate || void 0;
      params.ffmpegPreset = "veryfast";
      params.ffmpegTune = "zerolatency";
      params.filterComplex = buildFilterComplex(cfg, preset.width, preset.height, preset.fps);
    } else if ((preset == null ? void 0 : preset.id) === "passthrough") {
      params.videoCodec = "copy";
      params.audioCodec = "copy";
      params.format = "flv";
    } else if ((preset == null ? void 0 : preset.id) === "audio-only") {
      params.videoCodec = "none";
      params.audioCodec = preset.audioCodec;
      params.format = "flv";
    }
  } else if (cfg.transcodeMode === "abr") {
    const ladder = ABR_LADDERS[cfg.abrLadder] ?? ABR_LADDERS["live-standard"];
    const presets = ladder.presets.length ? ladder.presets : cfg.customPresets;
    const abrPresets = presets.map((pid) => BUILTIN_PRESETS.find((p) => p.id === pid)).filter((x) => !!x);
    const first = abrPresets[0];
    if (first) {
      params.videoCodec = first.videoCodec;
      params.audioCodec = first.audioCodec;
      params.videoBitrate = first.videoBitrate || void 0;
      params.format = "flv";
      params.filterComplex = buildFilterComplex(cfg, first.width, first.height, first.fps);
    }
  } else if (cfg.transcodeMode === "custom") {
    const cu = cfg.custom;
    params.videoCodec = cu.videoCodec;
    params.audioCodec = cu.audioCodec;
    params.videoBitrate = cu.videoBitrate > 0 ? cu.videoBitrate : void 0;
    params.format = "flv";
    params.width = alignWidth(cu.width) || void 0;
    params.height = alignHeight(cu.height) || void 0;
    params.fps = cu.fps || void 0;
    params.gop = cu.gop || void 0;
    params.profile = cu.profile || void 0;
    params.ffmpegPreset = cu.preset || void 0;
    params.ffmpegTune = cu.tune || void 0;
    params.filterComplex = cu.videoCodec !== "copy" && cu.videoCodec !== "none" ? buildFilterComplex(cfg, cu.width, cu.height, cu.fps) : "";
  }
  if (params.filterComplex && hasActiveWatermark(cfg.watermark)) {
    const wmImg = resolveWatermarkImage(cfg.watermark);
    if (wmImg) params.watermarkImage = wmImg;
  }
  if (cfg.auth.enabled) {
    params.authToken = cfg.auth.token || void 0;
    params.authExpire = cfg.auth.tokenExpire;
    params.refererWhitelist = cfg.auth.refererWhitelist || void 0;
    params.ipWhitelist = cfg.auth.ipWhitelist || void 0;
    params.ipBlacklist = cfg.auth.ipBlacklist || void 0;
  }
  if (cfg.record.enabled) {
    params.record = true;
    params.recordFormat = cfg.record.format;
    params.recordSegmentDuration = cfg.record.segmentDuration;
    params.recordMaxDuration = cfg.record.maxDuration || void 0;
  }
  if (cfg.record.backupEnabled && ((_a = cfg.record.backupOut) == null ? void 0 : _a.trim())) {
    params.backupOut = cfg.record.backupOut.trim();
  }
  if (cfg.retry.enabled) {
    params.maxRetries = cfg.retry.maxRetries;
    params.retryInterval = cfg.retry.retryInterval;
    params.alertWebhook = cfg.retry.alertWebhook || void 0;
  }
  if (cfg.autoProxy) {
    params.autoProxy = true;
  }
  return params;
}
function createLiveMonitor(deps) {
  const { el, call, getConfig, getWhep, getHlsHandle, activeView } = deps;
  let charts = {};
  let monLast = null;
  let monTs = 0;
  let monPath = "";
  let monBusy = false;
  let fpsFrames = 0;
  let lastDropFrames = null;
  let visibleDroppedFrames = 0;
  let lastJbDelay = 0;
  let lastJbCount = 0;
  const initCharts = () => {
    const wrap = el.querySelector("#charts");
    if (!wrap) return;
    wrap.innerHTML = `
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">推流码率</div><canvas id="chart-vbitrate" style="width:100%;height:80px"></canvas><div class="label" id="chart-vbitrate-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">出向码率</div><canvas id="chart-abitrate" style="width:100%;height:80px"></canvas><div class="label" id="chart-abitrate-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">播放帧率（实测）</div><canvas id="chart-fps" style="width:100%;height:80px"></canvas><div class="label" id="chart-fps-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">解码丢帧</div><canvas id="chart-drop" style="width:100%;height:80px"></canvas><div class="label" id="chart-drop-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">传输/播放延迟（实测）</div><canvas id="chart-latency" style="width:100%;height:80px"></canvas><div class="label" id="chart-latency-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">观看者数</div><canvas id="chart-viewers" style="width:100%;height:80px"></canvas><div class="label" id="chart-viewers-val" style="margin-top:4px">—</div></div>
    `;
    const c = (id) => el.querySelector("#" + id);
    charts = {
      vbitrate: new MiniChart(c("chart-vbitrate"), { color: "var(--xm-accent)", formatValue: fmtBitrate }),
      abitrate: new MiniChart(c("chart-abitrate"), { color: "#06b6d4", formatValue: fmtBitrate }),
      fps: new MiniChart(c("chart-fps"), { color: "var(--xm-ok)" }),
      drop: new MiniChart(c("chart-drop"), { color: "var(--xm-danger)" }),
      latency: new MiniChart(c("chart-latency"), { color: "var(--xm-warn)" }),
      viewers: new MiniChart(c("chart-viewers"), { color: "#a855f7" })
    };
  };
  const resetStats = () => {
    lastJbDelay = 0;
    lastJbCount = 0;
    lastDropFrames = null;
    visibleDroppedFrames = 0;
    monLast = null;
    monTs = 0;
    fpsFrames = 0;
  };
  const resizeAllCharts = () => {
    for (const ch of Object.values(charts)) ch.resize();
  };
  const ensureFpsMeter = (video) => {
    if (video.dataset.fpsMeter === "1" || !video.requestVideoFrameCallback) return;
    video.dataset.fpsMeter = "1";
    const tick = () => {
      var _a;
      fpsFrames++;
      (_a = video.requestVideoFrameCallback) == null ? void 0 : _a.call(video, tick);
    };
    video.requestVideoFrameCallback(tick);
  };
  const isVideoInViewport = (video) => {
    if (document.visibilityState !== "visible") return false;
    if (activeView && activeView() !== "live") return false;
    const rect = video.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
  };
  const updateCharts = (status) => {
    var _a;
    if (!getConfig().monitor.enabled || !status || monBusy) return;
    const path = (_a = status.viewers) == null ? void 0 : _a.path;
    if (!path) return;
    if (monPath !== path) {
      monPath = path;
      resetStats();
    }
    monBusy = true;
    void (async () => {
      var _a2, _b, _c, _d, _e, _f, _g;
      try {
        const stats = await call("xmedia.media.stats", { path });
        const val = (id, text) => {
          const n = el.querySelector("#" + id);
          if (n) n.textContent = text;
        };
        const now = Date.now();
        const dt = monTs > 0 ? (now - monTs) / 1e3 : 0;
        monTs = now;
        if (!stats || !stats.online) {
          monLast = null;
          val("chart-vbitrate-val", "流未在线");
          val("chart-abitrate-val", "—");
          return;
        }
        const inBytes = stats.inboundBytes ?? 0;
        const outBytes = stats.outboundBytes ?? 0;
        const inboundErr = stats.inboundFramesInError ?? 0;
        if (monLast && dt >= 0.5 && inBytes >= monLast.in && outBytes >= monLast.out) {
          const kbpsIn = Math.max(0, Math.round((inBytes - monLast.in) * 8 / dt / 1e3));
          const kbpsOut = Math.max(0, Math.round((outBytes - monLast.out) * 8 / dt / 1e3));
          (_a2 = charts.vbitrate) == null ? void 0 : _a2.push(kbpsIn);
          val("chart-vbitrate-val", fmtBitrate(kbpsIn) + "（视频+音频）");
          (_b = charts.abitrate) == null ? void 0 : _b.push(kbpsOut);
          val("chart-abitrate-val", fmtBitrate(kbpsOut));
          (_c = charts.viewers) == null ? void 0 : _c.push(stats.readerCount ?? 0);
          val("chart-viewers-val", String(stats.readerCount ?? 0));
        }
        monLast = { in: inBytes, out: outBytes };
        const video = el.querySelector("#video");
        if (video) {
          ensureFpsMeter(video);
          const videoVisible = isVideoInViewport(video);
          if (dt >= 0.5 && videoVisible && !video.paused && !video.ended && video.readyState >= 2) {
            const fps = fpsFrames / dt;
            fpsFrames = 0;
            (_d = charts.fps) == null ? void 0 : _d.push(fps);
            val("chart-fps-val", fps.toFixed(1) + " fps");
          } else {
            fpsFrames = 0;
          }
          if (typeof video.getVideoPlaybackQuality === "function") {
            const q = video.getVideoPlaybackQuality();
            const rawDropped = q.droppedVideoFrames;
            const rawDelta = lastDropFrames !== null && rawDropped >= lastDropFrames ? rawDropped - lastDropFrames : 0;
            lastDropFrames = rawDropped;
            const visibleDelta = videoVisible ? rawDelta : 0;
            visibleDroppedFrames += visibleDelta;
            (_e = charts.drop) == null ? void 0 : _e.push(visibleDelta);
            val(
              "chart-drop-val",
              videoVisible ? `本周期 ${visibleDelta} 帧 · 可见累计 ${visibleDroppedFrames} · 入流错帧 ${inboundErr}` : `画面隐藏中（暂停计丢帧）· 入流错帧 ${inboundErr}`
            );
          }
        } else {
          val("chart-fps-val", "未观看");
          val("chart-drop-val", `未观看 · 入流错帧 ${inboundErr}`);
        }
        const whep = getWhep();
        const hlsHandle = getHlsHandle();
        if ((whep == null ? void 0 : whep.pc) && typeof whep.pc.getStats === "function") {
          try {
            const report = await whep.pc.getStats();
            let rttMs = null;
            let jbMs = null;
            let jitterMs = null;
            report.forEach((stat) => {
              if (stat.type === "candidate-pair" && (stat.state === "succeeded" || stat.nominated === true)) {
                const rtt = Number(stat.currentRoundTripTime);
                if (Number.isFinite(rtt) && rtt >= 0) rttMs = Math.round(rtt * 1e3);
              }
              if (stat.type === "inbound-rtp" && stat.kind === "video") {
                const jbd = Number(stat.jitterBufferDelay);
                const jbc = Number(stat.jitterBufferEmittedCount);
                if (Number.isFinite(jbd) && Number.isFinite(jbc) && jbc > 0) {
                  const dDelay = jbd - lastJbDelay;
                  const dCount = jbc - lastJbCount;
                  if (dCount > 0 && dDelay >= 0) jbMs = dDelay / dCount * 1e3;
                  else jbMs = jbd / jbc * 1e3;
                  lastJbDelay = jbd;
                  lastJbCount = jbc;
                }
                const jit = Number(stat.jitter);
                if (Number.isFinite(jit) && jit >= 0) jitterMs = Math.round(jit * 1e3);
              }
            });
            if (rttMs !== null || jbMs !== null) {
              const oneWay = rttMs !== null ? rttMs / 2 : 0;
              const totalMs = Math.max(0, Math.round(oneWay + (jbMs ?? 0)));
              (_f = charts.latency) == null ? void 0 : _f.push(totalMs);
              const parts = [
                ...rttMs !== null ? [`RTT ${rttMs}ms`] : [],
                ...jbMs !== null ? [`缓冲 ${Math.round(jbMs)}ms`] : [],
                ...jitterMs !== null && jbMs === null ? [`抖动 ${jitterMs}ms`] : []
              ];
              val("chart-latency-val", `${totalMs} ms（WHEP · ${parts.join(" / ")}）`);
            } else {
              val("chart-latency-val", "WHEP 建连采样中…");
            }
          } catch {
            val("chart-latency-val", "WHEP 统计暂不可用");
          }
        } else if (hlsHandle == null ? void 0 : hlsHandle.getLatencyMs) {
          const ms = hlsHandle.getLatencyMs();
          if (ms !== null) {
            (_g = charts.latency) == null ? void 0 : _g.push(ms);
            val("chart-latency-val", `${ms >= 1e3 ? (ms / 1e3).toFixed(2) + " s" : ms + " ms"}（HLS 直播缓冲）`);
          } else {
            val("chart-latency-val", "HLS 缓冲采样中…");
          }
        } else {
          val("chart-latency-val", "未观看");
        }
      } catch {
      } finally {
        monBusy = false;
      }
    })();
  };
  return { initCharts, updateCharts, resetStats, resizeAllCharts };
}
function createOverlayController(deps) {
  const { el, call, getConfig, setConfig, saveConfig: saveConfig2, getJobInfo, pushStudioEvent, note } = deps;
  const pushOverlayCommand = async (command, payload) => {
    try {
      const { jobId, kind } = getJobInfo();
      const jobArg = kind === "compose" && jobId ? { jobId } : {};
      await call("xmedia.compose.overlay", { ...jobArg, command, payload });
      const cfg = getConfig();
      const label = command === "data" ? "更新赛事包装数据" : command === "visible" ? payload.visible ? "显示包装图层" : "隐藏包装图层" : command === "url" ? "热切包装 URL" : `执行动作 ${String(payload.action ?? "")}`;
      pushStudioEvent("overlay", "OVERLAY", label, `${cfg.overlay.blueTeam} ${cfg.overlay.blueScore}:${cfg.overlay.redScore} ${cfg.overlay.redTeam}`);
    } catch (e) {
      note(`包装热更新失败: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  };
  const renderOverlayPanel = (c = getConfig()) => {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m, _n;
    const o = c.overlay;
    const host = el.querySelector("#overlay-panel");
    if (!host) return;
    const previewSrc = resolveOverlayUrl(o, window.location.origin);
    host.innerHTML = `
      <div class="row" style="gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
        <label class="row" style="gap:6px;align-items:center;font-weight:600">
          <input id="ov-enabled" type="checkbox" ${o.enabled ? "checked" : ""}> 启用实时透明包装图层（CEF 实时合成）
        </label>
        <select id="ov-mode" style="min-width:210px">
          <option value="builtin-ograf" ${o.mode === "builtin-ograf" ? "selected" : ""}>内置电竞赛事模板（EBU OGraf v1）</option>
          <option value="external-url" ${o.mode === "external-url" ? "selected" : ""}>外部透明包装 URL（SPX-GC / NodeCG）</option>
        </select>
        <select id="ov-theme" style="min-width:130px;display:${o.mode === "builtin-ograf" ? "" : "none"}">
          <option value="esports-neon" ${o.theme === "esports-neon" ? "selected" : ""}>霓虹电竞主题</option>
          <option value="minimal-dark" ${o.theme === "minimal-dark" ? "selected" : ""}>极简暗色主题</option>
        </select>
      </div>
      <div id="ov-external-box" style="display:${o.mode === "external-url" ? "" : "none"};margin-bottom:10px">
        <div class="row" style="gap:8px;align-items:center">
          <label class="label" style="white-space:nowrap">包装页面 URL</label>
          <input id="ov-ext-url" class="grow" placeholder="例如 SPX-GC 或 NodeCG 透明渲染地址" value="${escHtml(o.externalUrl)}">
          <button type="button" class="btn" id="ov-apply-url">热切地址</button>
        </div>
        <p class="hint" style="margin-top:4px">支持任意透明背景 HTML 页面（SPX-GC Renderer、NodeCG Graphic、自建 OGraf 模板），推流中可直接热切地址不断流。</p>
      </div>
      <div id="ov-director-box" style="display:${o.mode === "builtin-ograf" ? "" : "none"}">
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px">
          <input id="ov-match-title" style="flex:1 1 180px" placeholder="赛事名称" value="${escHtml(o.matchTitle)}">
          <input id="ov-stage" style="flex:0 1 150px" placeholder="赛段（如 GRAND FINALS）" value="${escHtml(o.stageLabel)}">
          <input id="ov-bo" style="width:78px" placeholder="BO5" value="${escHtml(o.bestOf)}">
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-bottom:10px">
          <div style="padding:10px;border-radius:8px;border:1px solid rgba(59,130,246,0.35);background:rgba(37,99,235,0.08)">
            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px">
              <strong style="color:#60a5fa">蓝方（左侧）</strong>
              <div class="row" style="gap:6px;align-items:center">
                <button type="button" class="btn" id="ov-blue-minus">-1</button>
                <strong id="ov-blue-score" style="min-width:24px;text-align:center;font-size:18px">${o.blueScore}</strong>
                <button type="button" class="btn primary" id="ov-blue-plus">+1</button>
              </div>
            </div>
            <div class="row" style="gap:6px">
              <input id="ov-blue-tag" style="width:68px" placeholder="队标" value="${escHtml(o.blueTag)}">
              <input id="ov-blue-team" class="grow" placeholder="蓝方队名" value="${escHtml(o.blueTeam)}">
            </div>
            <input id="ov-blue-player" style="width:100%;margin-top:6px" placeholder="蓝方选手名" value="${escHtml(o.bluePlayer)}">
          </div>
          <div style="padding:10px;border-radius:8px;border:1px solid rgba(239,68,68,0.35);background:rgba(220,38,38,0.08)">
            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px">
              <strong style="color:#f87171">红方（右侧）</strong>
              <div class="row" style="gap:6px;align-items:center">
                <button type="button" class="btn" id="ov-red-minus">-1</button>
                <strong id="ov-red-score" style="min-width:24px;text-align:center;font-size:18px">${o.redScore}</strong>
                <button type="button" class="btn primary" id="ov-red-plus">+1</button>
              </div>
            </div>
            <div class="row" style="gap:6px">
              <input id="ov-red-tag" style="width:68px" placeholder="队标" value="${escHtml(o.redTag)}">
              <input id="ov-red-team" class="grow" placeholder="红方队名" value="${escHtml(o.redTeam)}">
            </div>
            <input id="ov-red-player" style="width:100%;margin-top:6px" placeholder="红方选手名" value="${escHtml(o.redPlayer)}">
          </div>
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <button type="button" class="btn primary" id="ov-push-data">⚡ 应用热更新</button>
          <button type="button" class="btn" id="ov-swap">⇄ 交换红蓝</button>
          <button type="button" class="btn" id="ov-reset-score">↺ 比分归零</button>
          <button type="button" class="btn" id="ov-toggle-vis">${o.visible ? "👁 隐藏图层" : "👁 显示图层"}</button>
          <button type="button" class="btn" id="ov-play-anim">▶ 进场动效</button>
          <button type="button" class="btn" id="ov-stop-anim">⏹ 退场动效</button>
        </div>
      </div>
      <div style="border:1px solid var(--xm-border,rgba(255,255,255,0.12));border-radius:8px;overflow:hidden;background:repeating-conic-gradient(#1e293b 0% 25%,#0f172a 0% 50%) 50%/16px 16px">
        <div style="font-size:11px;padding:4px 8px;background:rgba(15,23,42,0.85);color:#94a3b8">透明图层实时预览（棋盘格区域为镂空透明，开播时将直接透出底层游戏画面）</div>
        <iframe id="ov-preview" src="${escHtml(previewSrc || "about:blank")}" style="width:100%;height:210px;border:0;background:transparent;display:block"></iframe>
      </div>
    `;
    const readFields = () => {
      const cfg = getConfig();
      const v = (id, fb) => {
        var _a2;
        return ((_a2 = host.querySelector(`#${id}`)) == null ? void 0 : _a2.value) ?? fb;
      };
      const next = {
        ...cfg,
        overlay: {
          ...cfg.overlay,
          matchTitle: v("ov-match-title", cfg.overlay.matchTitle),
          stageLabel: v("ov-stage", cfg.overlay.stageLabel),
          bestOf: v("ov-bo", cfg.overlay.bestOf),
          blueTag: v("ov-blue-tag", cfg.overlay.blueTag),
          blueTeam: v("ov-blue-team", cfg.overlay.blueTeam),
          bluePlayer: v("ov-blue-player", cfg.overlay.bluePlayer),
          redTag: v("ov-red-tag", cfg.overlay.redTag),
          redTeam: v("ov-red-team", cfg.overlay.redTeam),
          redPlayer: v("ov-red-player", cfg.overlay.redPlayer),
          externalUrl: v("ov-ext-url", cfg.overlay.externalUrl)
        }
      };
      setConfig(next);
      saveConfig2(next);
      return next;
    };
    const syncAndPush = () => {
      const next = readFields();
      void pushOverlayCommand("data", buildOverlayDataPayload(next.overlay));
    };
    (_a = host.querySelector("#ov-enabled")) == null ? void 0 : _a.addEventListener("change", (e) => {
      const cfg = getConfig();
      cfg.overlay.enabled = e.target.checked;
      saveConfig2(cfg);
    });
    (_b = host.querySelector("#ov-mode")) == null ? void 0 : _b.addEventListener("change", (e) => {
      const cfg = getConfig();
      cfg.overlay.mode = e.target.value === "external-url" ? "external-url" : "builtin-ograf";
      saveConfig2(cfg);
      renderOverlayPanel(cfg);
    });
    (_c = host.querySelector("#ov-theme")) == null ? void 0 : _c.addEventListener("change", (e) => {
      const cfg = getConfig();
      cfg.overlay.theme = e.target.value === "minimal-dark" ? "minimal-dark" : "esports-neon";
      saveConfig2(cfg);
      void pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
    });
    (_d = host.querySelector("#ov-apply-url")) == null ? void 0 : _d.addEventListener("click", () => {
      const cfg = readFields();
      const nextUrl = resolveOverlayUrl(cfg.overlay, window.location.origin);
      if (!nextUrl) {
        note("请输入有效的透明包装 URL", true);
        return;
      }
      const iframe = host.querySelector("#ov-preview");
      if (iframe) iframe.src = nextUrl;
      void pushOverlayCommand("url", { url: nextUrl });
    });
    (_e = host.querySelector("#ov-push-data")) == null ? void 0 : _e.addEventListener("click", syncAndPush);
    (_f = host.querySelector("#ov-blue-plus")) == null ? void 0 : _f.addEventListener("click", () => {
      const cfg = readFields();
      cfg.overlay = adjustOverlayScore(cfg.overlay, "blue", 1);
      saveConfig2(cfg);
      const elScore = host.querySelector("#ov-blue-score");
      if (elScore) elScore.textContent = String(cfg.overlay.blueScore);
      void pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
    });
    (_g = host.querySelector("#ov-blue-minus")) == null ? void 0 : _g.addEventListener("click", () => {
      const cfg = readFields();
      cfg.overlay = adjustOverlayScore(cfg.overlay, "blue", -1);
      saveConfig2(cfg);
      const elScore = host.querySelector("#ov-blue-score");
      if (elScore) elScore.textContent = String(cfg.overlay.blueScore);
      void pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
    });
    (_h = host.querySelector("#ov-red-plus")) == null ? void 0 : _h.addEventListener("click", () => {
      const cfg = readFields();
      cfg.overlay = adjustOverlayScore(cfg.overlay, "red", 1);
      saveConfig2(cfg);
      const elScore = host.querySelector("#ov-red-score");
      if (elScore) elScore.textContent = String(cfg.overlay.redScore);
      void pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
    });
    (_i = host.querySelector("#ov-red-minus")) == null ? void 0 : _i.addEventListener("click", () => {
      const cfg = readFields();
      cfg.overlay = adjustOverlayScore(cfg.overlay, "red", -1);
      saveConfig2(cfg);
      const elScore = host.querySelector("#ov-red-score");
      if (elScore) elScore.textContent = String(cfg.overlay.redScore);
      void pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
    });
    (_j = host.querySelector("#ov-swap")) == null ? void 0 : _j.addEventListener("click", () => {
      const cfg = readFields();
      cfg.overlay = swapOverlaySides(cfg.overlay);
      saveConfig2(cfg);
      renderOverlayPanel(cfg);
      void pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
    });
    (_k = host.querySelector("#ov-reset-score")) == null ? void 0 : _k.addEventListener("click", () => {
      const cfg = readFields();
      cfg.overlay = resetOverlayScores(cfg.overlay);
      saveConfig2(cfg);
      renderOverlayPanel(cfg);
      void pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
    });
    (_l = host.querySelector("#ov-toggle-vis")) == null ? void 0 : _l.addEventListener("click", () => {
      const cfg = getConfig();
      cfg.overlay.visible = !cfg.overlay.visible;
      saveConfig2(cfg);
      const btn = host.querySelector("#ov-toggle-vis");
      if (btn) btn.textContent = cfg.overlay.visible ? "👁 隐藏图层" : "👁 显示图层";
      void pushOverlayCommand("visible", { visible: cfg.overlay.visible });
    });
    (_m = host.querySelector("#ov-play-anim")) == null ? void 0 : _m.addEventListener("click", () => {
      const cfg = getConfig();
      cfg.overlay.visible = true;
      saveConfig2(cfg);
      void pushOverlayCommand("action", { action: "play" });
    });
    (_n = host.querySelector("#ov-stop-anim")) == null ? void 0 : _n.addEventListener("click", () => {
      const cfg = getConfig();
      cfg.overlay.visible = false;
      saveConfig2(cfg);
      void pushOverlayCommand("action", { action: "stop" });
    });
  };
  return { pushOverlayCommand, renderOverlayPanel };
}
const STYLE_ID = "xm-live-studio-css";
function ensureLiveStudioStyles() {
  const existing = document.getElementById(STYLE_ID);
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
  `;
  if (existing) {
    existing.textContent = css;
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = css;
  document.head.appendChild(style);
}
function fmtClock(ts) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}
const RESTREAM_PLATFORMS = [
  { id: "bilibili", label: "哔哩哔哩 (Bilibili)", hint: "在 B站直播中心 → 开始直播 中复制「服务器地址」与「串流密钥」（支持 ? 开头参数密钥）" },
  { id: "douyin", label: "抖音直播", hint: "在抖音直播伴侣 / 开播页获取「推流地址」与「推流码」并粘贴" },
  { id: "kuaishou", label: "快手直播", hint: "在快手直播伴侣中获取 RTMP 推流地址与串流密钥" },
  { id: "wechat", label: "微信视频号", hint: "在视频号助手「直播管理」中获取动态 RTMP 推流地址与推流码" },
  { id: "youtube", label: "YouTube Live", hint: "在 YouTube Studio 直播控制台中复制 Stream URL 与 Stream Key" },
  { id: "twitch", label: "Twitch", hint: "在 Twitch 创作者仪表板中复制 Ingest Server 与 Stream Key" },
  { id: "custom", label: "自定义 RTMP / SRT", hint: "支持任意开源 MediaMTX / SRS / Nginx-RTMP 或私有流媒体服务器" }
];
const RESTREAM_STORAGE_KEY = "xmedia:live:restream-channels";
function loadRestreamChannels() {
  try {
    const raw = localStorage.getItem(RESTREAM_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((c) => !!c && typeof c.id === "string" && typeof c.serverUrl === "string");
  } catch {
    return [];
  }
}
function saveRestreamChannels(channels) {
  try {
    localStorage.setItem(RESTREAM_STORAGE_KEY, JSON.stringify(channels));
  } catch {
  }
}
function buildRestreamOutputUrl(serverUrl, streamKey) {
  const base = serverUrl.trim();
  const key = streamKey.trim();
  if (!base) return key;
  if (!key) return base;
  if (key.startsWith("?") || key.startsWith("&")) return `${base}${key}`;
  const cleanBase = base.replace(/\/+$/, "");
  const cleanKey = key.replace(/^\/+/, "");
  return `${cleanBase}/${cleanKey}`;
}
function maskStreamKey(key) {
  const k = key.trim();
  if (!k) return "（未填密钥）";
  if (k.length <= 8) return "••••••••";
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}
function createRestreamController(deps) {
  const { el, call, getViewers, refreshViewers, pushSystemEvent, refreshPool, updateRightCount, note } = deps;
  let restreamChannels = loadRestreamChannels();
  const restreamJobs = /* @__PURE__ */ new Map();
  const restreamErrors = /* @__PURE__ */ new Map();
  const revealedChannels = /* @__PURE__ */ new Set();
  let channelsFormPlatform = "bilibili";
  const startRestreamChannel = async (ch) => {
    var _a, _b;
    const outUrl = buildRestreamOutputUrl(ch.serverUrl, ch.streamKey);
    if (!outUrl) {
      restreamErrors.set(ch.id, "推流地址或密钥为空");
      renderChannelsPanel();
      return;
    }
    if (!((_a = getViewers()) == null ? void 0 : _a.publish)) {
      await refreshViewers();
    }
    const ingestUrl = (_b = getViewers()) == null ? void 0 : _b.publish;
    if (!ingestUrl) {
      restreamErrors.set(ch.id, "主画面尚未就绪，请先点「开播」");
      renderChannelsPanel();
      return;
    }
    restreamErrors.delete(ch.id);
    const jobId = `restream-${ch.id}-${Date.now().toString(36)}`;
    try {
      const res = await call("xmedia.publish.start", {
        input: ingestUrl,
        output: outUrl,
        jobId,
        format: "flv",
        realtime: false,
        videoCodec: ch.copyCodec ? "copy" : void 0,
        audioCodec: ch.copyCodec ? "copy" : void 0
      });
      if (res && !res.error) {
        restreamJobs.set(ch.id, res.jobId ?? jobId);
        pushSystemEvent("live", "RESTREAM", `开始转推 · ${ch.name}`, ch.platform);
        void refreshPool();
      } else {
        const err = typeof (res == null ? void 0 : res.error) === "string" ? res.error : JSON.stringify((res == null ? void 0 : res.error) ?? "启动失败");
        restreamErrors.set(ch.id, err);
        pushSystemEvent("error", "RESTREAM", `转推失败 · ${ch.name}`, err);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      restreamErrors.set(ch.id, msg);
      pushSystemEvent("error", "RESTREAM", `转推异常 · ${ch.name}`, msg);
    }
    renderChannelsPanel();
    updateRightCount();
  };
  const stopRestreamChannel = async (chId) => {
    const jobId = restreamJobs.get(chId);
    if (jobId) {
      try {
        await call("xmedia.publish.stop", { jobId });
      } catch {
      }
      restreamJobs.delete(chId);
      const ch = restreamChannels.find((c) => c.id === chId);
      pushSystemEvent("live", "RESTREAM", `停止转推 · ${(ch == null ? void 0 : ch.name) ?? chId}`);
    }
    renderChannelsPanel();
    updateRightCount();
    void refreshPool();
  };
  const startEnabledRestreams = async () => {
    const targets = restreamChannels.filter((c) => c.enabled && !restreamJobs.has(c.id));
    if (targets.length === 0) return;
    await Promise.all(targets.map((c) => startRestreamChannel(c)));
  };
  const stopAllRestreams = async () => {
    const entries = Array.from(restreamJobs.entries());
    if (entries.length === 0) return;
    await Promise.all(entries.map(([, jobId]) => call("xmedia.publish.stop", { jobId }).catch(() => null)));
    restreamJobs.clear();
    renderChannelsPanel();
    updateRightCount();
  };
  const syncPoolRows = (rows) => {
    let channelsChanged = false;
    for (const [chId, jid] of Array.from(restreamJobs.entries())) {
      const match = rows.find((r) => r.jobId === jid);
      if (match && !match.running) {
        restreamJobs.delete(chId);
        if (match.done && !match.ok && match.error) {
          restreamErrors.set(chId, String(match.error));
        }
        channelsChanged = true;
      }
    }
    if (channelsChanged) renderChannelsPanel();
  };
  const renderChannelsPanel = () => {
    var _a, _b, _c, _d, _e;
    const host = el.querySelector("#channels-panel");
    if (!host) return;
    const activePreset = RESTREAM_PLATFORMS.find((p) => p.id === channelsFormPlatform) ?? RESTREAM_PLATFORMS[0];
    const activeCount = restreamJobs.size;
    host.innerHTML = `
      <div style="padding:10px;border-radius:10px;background:var(--st-glass-soft);border:1px solid var(--st-border);margin-bottom:10px">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;flex-wrap:wrap">
          <strong style="font-size:12.5px">➕ 添加推流渠道（商业免费 · 本地零转码转发）</strong>
          <span class="badge ${activeCount > 0 ? "run" : "pause"}">${activeCount > 0 ? `正在转推 ${activeCount} 路` : "待机"}</span>
        </div>
        <div class="row" style="gap:6px;margin-bottom:6px;flex-wrap:wrap">
          <select id="rs-platform" style="flex:1 1 140px">
            ${RESTREAM_PLATFORMS.map((p) => `<option value="${p.id}" ${p.id === channelsFormPlatform ? "selected" : ""}>${escHtml(p.label)}</option>`).join("")}
          </select>
          <input id="rs-name" style="flex:1 1 120px" placeholder="渠道别名（如 主号）">
        </div>
        <input id="rs-server" style="width:100%;margin-bottom:6px" placeholder="RTMP 服务器地址（如 rtmp://...）">
        <div class="row" style="gap:6px;margin-bottom:6px">
          <input id="rs-key" type="password" class="grow" placeholder="串流密钥 / 推流码（支持 ? 参数）">
          <button type="button" class="btn" id="rs-key-eye" title="显示/隐藏密钥">👁</button>
        </div>
        <div class="row" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <label class="row" style="gap:5px;align-items:center;font-size:11.5px;cursor:pointer">
            <input id="rs-copy-codec" type="checkbox" checked> 零转码直推（copy，推荐）
          </label>
          <button type="button" class="btn primary" id="rs-add">＋ 添加渠道</button>
        </div>
        <div class="hint" style="margin-top:6px;font-size:11px">${escHtml(activePreset.hint)}</div>
      </div>
      <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;flex-wrap:wrap">
        <span class="label" style="font-size:12px">已配置渠道 (${restreamChannels.length})</span>
        <div class="row" style="gap:6px">
          <button type="button" class="btn" id="rs-start-all" ${restreamChannels.length === 0 ? "disabled" : ""}>▶ 全部开推</button>
          <button type="button" class="btn danger" id="rs-stop-all" ${activeCount === 0 ? "disabled" : ""}>■ 全部停止</button>
        </div>
      </div>
      <div id="rs-list">
        ${restreamChannels.length === 0 ? '<div class="hint" style="padding:10px;text-align:center">暂无推流渠道 —— 支持哔哩哔哩、抖音、快手、微信视频号及任意开源 RTMP 服务器，开播后自动同步转推</div>' : restreamChannels.map((ch) => {
      var _a2;
      const pLabel = ((_a2 = RESTREAM_PLATFORMS.find((p) => p.id === ch.platform)) == null ? void 0 : _a2.label) ?? ch.platform;
      const isLive = restreamJobs.has(ch.id);
      const err = restreamErrors.get(ch.id) ?? "";
      const revealed = revealedChannels.has(ch.id);
      const keyDisplay = revealed ? ch.streamKey : maskStreamKey(ch.streamKey);
      return `
                <div class="xm-clip-card" style="flex-direction:column;align-items:stretch;gap:6px">
                  <div class="row" style="justify-content:space-between;align-items:center;gap:6px">
                    <div class="xm-clip-badges" style="margin:0">
                      <span class="xm-clip-tag ${isLive ? "kind-live" : err ? "kind-error" : ""}">${escHtml(pLabel)}</span>
                      <strong class="xm-clip-title">${escHtml(ch.name)}</strong>
                      ${ch.copyCodec ? '<span class="badge pause" style="font-size:10px">copy</span>' : ""}
                    </div>
                    <label class="row" style="gap:4px;font-size:11px;cursor:pointer" title="主画面开播时自动同步推流">
                      <input type="checkbox" data-rs-enable="${escHtml(ch.id)}" ${ch.enabled ? "checked" : ""}> 自动随播
                    </label>
                  </div>
                  <div class="xm-clip-meta" style="word-break:break-all">${escHtml(ch.serverUrl || "（直填完整地址）")} · ${escHtml(keyDisplay)}</div>
                  ${err ? `<div style="font-size:11px;color:var(--st-red)">⚠ ${escHtml(err)}</div>` : ""}
                  <div class="row" style="gap:6px;flex-wrap:wrap">
                    ${isLive ? `<button type="button" class="btn danger" data-rs-stop="${escHtml(ch.id)}">■ 停止</button>` : `<button type="button" class="btn primary" data-rs-start="${escHtml(ch.id)}">▶ 推流</button>`}
                    <button type="button" class="btn" data-rs-reveal="${escHtml(ch.id)}">${revealed ? "🙈 隐藏" : "👁 密钥"}</button>
                    <button type="button" class="btn" data-rs-copy="${escHtml(ch.id)}">📋 复制</button>
                    <button type="button" class="btn" data-rs-del="${escHtml(ch.id)}" style="margin-left:auto">🗑 删除</button>
                  </div>
                </div>
              `;
    }).join("")}
      </div>
    `;
    (_a = host.querySelector("#rs-platform")) == null ? void 0 : _a.addEventListener("change", (e) => {
      channelsFormPlatform = e.target.value;
      renderChannelsPanel();
    });
    (_b = host.querySelector("#rs-key-eye")) == null ? void 0 : _b.addEventListener("click", () => {
      const keyInput = host.querySelector("#rs-key");
      if (keyInput) keyInput.type = keyInput.type === "password" ? "text" : "password";
    });
    (_c = host.querySelector("#rs-add")) == null ? void 0 : _c.addEventListener("click", () => {
      var _a2, _b2, _c2, _d2, _e2;
      const platform = channelsFormPlatform;
      const presetLabel = ((_a2 = RESTREAM_PLATFORMS.find((p) => p.id === platform)) == null ? void 0 : _a2.label) ?? platform;
      const name = ((_b2 = host.querySelector("#rs-name")) == null ? void 0 : _b2.value.trim()) || presetLabel;
      const serverUrl = ((_c2 = host.querySelector("#rs-server")) == null ? void 0 : _c2.value.trim()) || "";
      const streamKey = ((_d2 = host.querySelector("#rs-key")) == null ? void 0 : _d2.value.trim()) || "";
      const copyCodec = ((_e2 = host.querySelector("#rs-copy-codec")) == null ? void 0 : _e2.checked) ?? true;
      if (!serverUrl && !streamKey) {
        note("请至少填写推流服务器地址或串流密钥", true);
        return;
      }
      restreamChannels.push({
        id: `ch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        platform,
        name,
        serverUrl,
        streamKey,
        enabled: true,
        copyCodec
      });
      saveRestreamChannels(restreamChannels);
      renderChannelsPanel();
      updateRightCount();
    });
    (_d = host.querySelector("#rs-start-all")) == null ? void 0 : _d.addEventListener("click", () => {
      void Promise.all(restreamChannels.filter((c) => !restreamJobs.has(c.id)).map((c) => startRestreamChannel(c)));
    });
    (_e = host.querySelector("#rs-stop-all")) == null ? void 0 : _e.addEventListener("click", () => {
      void stopAllRestreams();
    });
    host.querySelectorAll("input[data-rs-enable]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const id = chk.dataset.rsEnable ?? "";
        const ch = restreamChannels.find((c) => c.id === id);
        if (ch) {
          ch.enabled = chk.checked;
          saveRestreamChannels(restreamChannels);
        }
      });
    });
    host.querySelectorAll("button[data-rs-start]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = restreamChannels.find((c) => c.id === btn.dataset.rsStart);
        if (ch) void startRestreamChannel(ch);
      });
    });
    host.querySelectorAll("button[data-rs-stop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.rsStop ?? "";
        if (id) void stopRestreamChannel(id);
      });
    });
    host.querySelectorAll("button[data-rs-reveal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.rsReveal ?? "";
        if (revealedChannels.has(id)) revealedChannels.delete(id);
        else revealedChannels.add(id);
        renderChannelsPanel();
      });
    });
    host.querySelectorAll("button[data-rs-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ch = restreamChannels.find((c) => c.id === btn.dataset.rsCopy);
        if (!ch) return;
        const full = buildRestreamOutputUrl(ch.serverUrl, ch.streamKey);
        try {
          await navigator.clipboard.writeText(full);
          btn.textContent = "✓ 已复制";
          setTimeout(() => {
            btn.textContent = "📋 复制";
          }, 1500);
        } catch {
          note("复制失败，请检查浏览器剪贴板权限", true);
        }
      });
    });
    host.querySelectorAll("button[data-rs-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.rsDel ?? "";
        if (restreamJobs.has(id)) await stopRestreamChannel(id);
        restreamChannels = restreamChannels.filter((c) => c.id !== id);
        restreamErrors.delete(id);
        revealedChannels.delete(id);
        saveRestreamChannels(restreamChannels);
        renderChannelsPanel();
        updateRightCount();
      });
    });
  };
  return {
    startRestreamChannel,
    stopRestreamChannel,
    startEnabledRestreams,
    stopAllRestreams,
    renderChannelsPanel,
    syncPoolRows,
    getActiveCount: () => restreamJobs.size,
    getTotalCount: () => restreamChannels.length
  };
}
function renderPresetDetail(c) {
  const preset = BUILTIN_PRESETS.find((p) => p.id === c.selectedPreset) ?? BUILTIN_PRESETS[2];
  if (preset.id === "passthrough") return '<span style="color:var(--xm-accent)">直通模式：不转码，原封不动转发。要求源已为标准编码（H.264 + AAC，关键帧间隔规律）。</span>';
  if (preset.id === "audio-only") return '<span style="color:var(--xm-accent)">纯音频模式：仅转码音频为 AAC，视频轨丢弃。适合电台/播客直播。</span>';
  return `
    <strong>${preset.name}</strong> · ${preset.desc}
    <br>编码器: <code>${preset.videoCodec}</code> / <code>${preset.audioCodec}</code> · 码率: <code>${fmtBitrate(preset.videoBitrate)}</code> / <code>${fmtBitrate(preset.audioBitrate)}</code>
    <br>分辨率: <code>${fmtResolution(preset.width, preset.height)}</code> · 帧率: <code>${preset.fps}fps</code> · GOP: <code>${preset.gop}</code> · Profile: <code>${preset.profile}</code>
    <br>FFmpeg preset: <code>veryfast</code> · tune: <code>zerolatency</code>
  `;
}
function renderABRDetail(c) {
  const ladder = ABR_LADDERS[c.abrLadder] ?? ABR_LADDERS["live-standard"];
  const presets = ladder.presets.length ? ladder.presets : c.customPresets;
  if (presets.length === 0) return '<span style="color:var(--xm-danger)">未选择任何预设，请至少勾选一个</span>';
  const rows = presets.map((pid) => {
    const p = BUILTIN_PRESETS.find((x) => x.id === pid);
    return p ? `<tr><td>${p.name}</td><td>${fmtBitrate(p.videoBitrate)}</td><td>${fmtResolution(p.width, p.height)}</td><td>${p.fps}fps</td><td>${p.gop}</td><td>${p.profile}</td></tr>` : "";
  }).join("");
  const totalKbps = presets.reduce((sum, pid) => {
    var _a;
    return sum + (((_a = BUILTIN_PRESETS.find((p) => p.id === pid)) == null ? void 0 : _a.videoBitrate) ?? 0);
  }, 0);
  return `
    <strong>${ladder.name}</strong> · 共 ${presets.length} 档 · ${ladder.desc}
    <table class="jobs" style="margin-top:8px;font-size:11px">
      <thead><tr><th>预设</th><th>视频码率</th><th>分辨率</th><th>帧率</th><th>GOP</th><th>Profile</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    总估算出流带宽: <strong>${fmtBitrate(totalKbps)}</strong> (不含音频/开销)
  `;
}
function renderPresetMode(c) {
  return `
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
      <span class="label">选择预设</span>
      <select id="preset-select" class="btn" style="min-width:200px;padding:6px 12px">
        ${BUILTIN_PRESETS.map((p) => `<option value="${p.id}" ${p.id === c.selectedPreset ? "selected" : ""}>${p.name} ${p.id !== "passthrough" && p.id !== "audio-only" ? `(${fmtBitrate(p.videoBitrate)} / ${fmtResolution(p.width, p.height)} @ ${p.fps}fps)` : ""}</option>`).join("")}
      </select>
    </div>
    <div id="preset-detail" style="margin-top:8px;padding:10px;background:var(--xm-panel-soft);border-radius:8px;font-size:12px;font-family:var(--xm-mono)">
      ${renderPresetDetail(c)}
    </div>
    <p class="hint">「直通」不转码直接转发；「纯音频」仅转码音频轨。其余预设均为重新编码，保证规律关键帧。如需调整参数，请切换到「完全自定义」模式。</p>
  `;
}
function renderABRMode(c) {
  const ladder = ABR_LADDERS[c.abrLadder] ?? ABR_LADDERS["live-standard"];
  const presets = ladder.presets.length ? ladder.presets : c.customPresets;
  return `
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
      <span class="label">阶梯预设</span>
      <select id="abr-ladder" class="btn" style="min-width:200px;padding:6px 12px">
        ${Object.entries(ABR_LADDERS).map(([k, v]) => `<option value="${k}" ${k === c.abrLadder ? "selected" : ""}>${v.name}</option>`).join("")}
      </select>
    </div>
    <div id="abr-custom-row" style="display:${c.abrLadder === "custom" ? "" : "none"};margin-bottom:8px">
      <span class="label">自定义勾选预设：</span>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-left:60px">
        ${BUILTIN_PRESETS.filter((p) => !["passthrough", "audio-only"].includes(p.id)).map((p) => `
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer">
            <input type="checkbox" class="abr-preset-check" data-preset="${p.id}" ${presets.includes(p.id) ? "checked" : ""}>
            ${p.name} (${fmtBitrate(p.videoBitrate)}/${fmtResolution(p.width, p.height)})
          </label>
        `).join("")}
      </div>
    </div>
    <div id="abr-detail" style="padding:10px;background:var(--xm-panel-soft);border-radius:8px;font-size:12px;font-family:var(--xm-mono)">
      ${renderABRDetail(c)}
    </div>
    <p class="hint">ABR 模式下，「开播」会并发启动 ${presets.length} 个编码任务，分别推向 <code>${escHtml(c.path || "live-xxx")}_1080p</code> / <code>_720p</code> 等子路径。播放端通过 hls.js 支持自适应码率切换。</p>
  `;
}
function renderCustomMode(c) {
  const cu = c.custom;
  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-bottom:8px">
      <div><label class="label">视频编码器</label><select id="vcodec" class="btn" style="width:100%"><option value="libx264" ${cu.videoCodec === "libx264" ? "selected" : ""}>libx264 (CPU)</option><option value="h264_nvenc" ${cu.videoCodec === "h264_nvenc" ? "selected" : ""}>h264_nvenc (NVIDIA 硬编)</option><option value="hevc_nvenc" ${cu.videoCodec === "hevc_nvenc" ? "selected" : ""}>hevc_nvenc (NVIDIA HEVC 硬编)</option><option value="h264_vaapi" ${cu.videoCodec === "h264_vaapi" ? "selected" : ""}>h264_vaapi (Linux VAAPI)</option><option value="hevc_vaapi" ${cu.videoCodec === "hevc_vaapi" ? "selected" : ""}>hevc_vaapi (Linux VAAPI HEVC)</option><option value="h264_qsv" ${cu.videoCodec === "h264_qsv" ? "selected" : ""}>h264_qsv (Intel QSV)</option><option value="hevc_qsv" ${cu.videoCodec === "hevc_qsv" ? "selected" : ""}>hevc_qsv (Intel QSV HEVC)</option><option value="h264_videotoolbox" ${cu.videoCodec === "h264_videotoolbox" ? "selected" : ""}>h264_videotoolbox (macOS 硬编)</option><option value="hevc" ${cu.videoCodec === "hevc" ? "selected" : ""}>hevc (HEVC 硬编优先)</option><option value="h264_amf" ${cu.videoCodec === "h264_amf" ? "selected" : ""}>h264_amf (AMD)</option><option value="libx265" ${cu.videoCodec === "libx265" ? "selected" : ""}>libx265 (HEVC CPU)</option><option value="copy" ${cu.videoCodec === "copy" ? "selected" : ""}>copy (直通)</option></select></div>
      <div><label class="label">音频编码器</label><select id="acodec" class="btn" style="width:100%"><option value="aac" ${cu.audioCodec === "aac" ? "selected" : ""}>aac</option><option value="libmp3lame" ${cu.audioCodec === "libmp3lame" ? "selected" : ""}>mp3</option><option value="copy" ${cu.audioCodec === "copy" ? "selected" : ""}>copy</option><option value="none" ${cu.audioCodec === "none" ? "selected" : ""}>无音频</option></select></div>
      <div><label class="label">视频码率</label><input id="vbitrate" type="number" class="grow" min="0" max="50000" step="100" value="${cu.videoBitrate}" placeholder="Kbps, 0=VBR"></div>
      <div><label class="label">音频码率</label><input id="abitrate" type="number" class="grow" min="0" max="512" step="8" value="${cu.audioBitrate}" placeholder="Kbps"></div>
      <div><label class="label">宽度</label><input id="width" type="number" class="grow" min="0" max="7680" step="2" value="${cu.width}"></div>
      <div><label class="label">高度</label><input id="height" type="number" class="grow" min="0" max="4320" step="2" value="${cu.height}"></div>
      <div><label class="label">帧率</label><input id="fps" type="number" class="grow" min="1" max="120" step="1" value="${cu.fps}"></div>
      <div><label class="label">GOP 大小</label><input id="gop" type="number" class="grow" min="0" max="500" step="1" value="${cu.gop}" placeholder="0=自动(2*fps)"></div>
      <div><label class="label">H.264 Profile</label><select id="profile" class="btn" style="width:100%"><option value="baseline" ${cu.profile === "baseline" ? "selected" : ""}>baseline（实时推流固定值）</option><option value="main" ${cu.profile === "main" ? "selected" : ""}>main（仅离线转码生效）</option><option value="high" ${cu.profile === "high" ? "selected" : ""}>high（仅离线转码生效）</option></select></div>
      <div><label class="label">FFmpeg preset</label><select id="ffmpeg-preset" class="btn" style="width:100%"><option value="ultrafast" ${cu.preset === "ultrafast" ? "selected" : ""}>ultrafast</option><option value="superfast" ${cu.preset === "superfast" ? "selected" : ""}>superfast</option><option value="veryfast" ${cu.preset === "veryfast" ? "selected" : ""}>veryfast</option><option value="faster" ${cu.preset === "faster" ? "selected" : ""}>faster</option><option value="fast" ${cu.preset === "fast" ? "selected" : ""}>fast</option><option value="medium" ${cu.preset === "medium" ? "selected" : ""}>medium</option></select></div>
      <div><label class="label">FFmpeg tune</label><select id="ffmpeg-tune" class="btn" style="width:100%"><option value="zerolatency" ${cu.tune === "zerolatency" ? "selected" : ""}>zerolatency</option><option value="fastdecode" ${cu.tune === "fastdecode" ? "selected" : ""}>fastdecode</option><option value="film" ${cu.tune === "film" ? "selected" : ""}>film</option><option value="animation" ${cu.tune === "animation" ? "selected" : ""}>animation</option><option value="" ${cu.tune === "" ? "selected" : ""}>无</option></select></div>
    </div>
    <p class="hint">完全自定义模式：所有参数直接透传给 FFmpeg。建议保持 <code>zerolatency</code> tune 以获得最低延迟。</p>
  `;
}
function renderTranscodePanel(el, c) {
  const panel = el.querySelector("#transcode-panel");
  if (!panel) return;
  const mode = c.transcodeMode;
  panel.innerHTML = `
    <div class="row" style="margin-bottom:12px;gap:16px;align-items:center;flex-wrap:wrap">
      <span class="label">转码模式</span>
      <select id="transcode-mode" class="btn" style="padding:6px 12px;min-width:160px">
        <option value="preset" ${mode === "preset" ? "selected" : ""}>单预设</option>
        <option value="abr" ${mode === "abr" ? "selected" : ""}>ABR 多码率阶梯</option>
        <option value="custom" ${mode === "custom" ? "selected" : ""}>完全自定义</option>
      </select>
      <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer" title="同步生成 360p H.264 伴生代理流 (<path>_proxy)，用于多画面墙低开销监看">
        <input id="auto-proxy" type="checkbox" ${c.autoProxy ? "checked" : ""}>
        <span>伴生代理流 (<code>_proxy</code> 360p)</span>
      </label>
    </div>
    <div id="mode-preset" style="display:${mode === "preset" ? "" : "none"}">${renderPresetMode(c)}</div>
    <div id="mode-abr" style="display:${mode === "abr" ? "" : "none"}">${renderABRMode(c)}</div>
    <div id="mode-custom" style="display:${mode === "custom" ? "" : "none"}">${renderCustomMode(c)}</div>
  `;
}
function renderWatermarkPanel(el, c) {
  const host = el.querySelector("#watermark-panel");
  if (!host) return;
  const wm = c.watermark;
  host.innerHTML = `
    <div class="row" style="gap:12px;align-items:center;margin-bottom:8px">
      <span class="label">启用水印</span>
      <input id="wm-enabled" type="checkbox" ${wm.enabled ? "checked" : ""}>
      <span class="label">类型</span>
      <select id="wm-type" class="btn" style="min-width:140px"><option value="image" ${wm.type === "image" ? "selected" : ""}>图片水印</option><option value="text" ${wm.type === "text" ? "selected" : ""}>文字水印（支持中文）</option></select>
    </div>
    <div id="wm-panel" style="display:${wm.enabled ? "" : "none"}">
      <div id="wm-image-row" style="display:${wm.type === "image" ? "" : "none"}">
        <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">图片 URL</span><input id="wm-image" class="grow" placeholder="https://example.com/logo.png" value="${escHtml(wm.imageUrl)}"></div>
      </div>
      <div id="wm-text-row" style="display:${wm.type === "text" ? "" : "none"}">
        <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">文字内容</span><input id="wm-text" class="grow" value="${escHtml(wm.text)}"></div>
        <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">字号</span><input id="wm-fontsize" type="number" min="8" max="200" value="${wm.fontSize}" style="width:80px"><span class="label">颜色</span><input id="wm-color" type="color" value="${escHtml(wm.fontColor)}" style="width:40px;height:32px;border-radius:6px"></div>
      </div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">透明度</span><input id="wm-opacity" type="range" min="0" max="1" step="0.05" value="${wm.opacity}" style="flex:1 1 200px"><span id="wm-opacity-val" class="label">${(wm.opacity * 100).toFixed(0)}%</span></div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">位置</span><select id="wm-position" class="btn" style="min-width:140px">${WATERMARK_POSITIONS.map((p) => `<option value="${p.value}" ${p.value === wm.position ? "selected" : ""}>${p.label}</option>`).join("")}</select><span class="label">边距</span><input id="wm-margin" type="number" min="0" max="100" value="${wm.margin}" style="width:80px">px</div>
    </div>
    <p class="hint">图片水印推荐透明 PNG/WebP；文字水印自动渲染为透明抗锯齿 PNG 后通过 <code>overlay</code> 叠加（支持中文与透明度）。</p>
  `;
  const opacityEl = el.querySelector("#wm-opacity");
  const opacityVal = el.querySelector("#wm-opacity-val");
  if (opacityEl && opacityVal) {
    opacityEl.addEventListener("input", () => {
      opacityVal.textContent = (parseFloat(opacityEl.value) * 100).toFixed(0) + "%";
    });
  }
}
function renderAuthPanel(el, c) {
  const host = el.querySelector("#auth-panel");
  if (!host) return;
  const auth = c.auth;
  host.innerHTML = `
    <div class="row" style="gap:12px;align-items:center;margin-bottom:8px">
      <span class="label">启用鉴权</span>
      <input id="auth-enabled" type="checkbox" ${auth.enabled ? "checked" : ""}>
    </div>
    <div id="auth-panel-inner" style="display:${auth.enabled ? "" : "none"}">
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">Token</span><input id="auth-token" class="grow" placeholder="留空则不校验 Token" value="${escHtml(auth.token)}"><span class="label">过期(秒)</span><input id="auth-expire" type="number" min="60" max="86400" value="${auth.tokenExpire}" style="width:100px"></div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">Referer 白名单</span><input id="auth-referer" class="grow" placeholder="每行一个域名" value="${escHtml(auth.refererWhitelist)}"></div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">IP 白名单</span><input id="auth-ip-white" class="grow" placeholder="每行一个 CIDR" value="${escHtml(auth.ipWhitelist)}"></div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">IP 黑名单</span><input id="auth-ip-black" class="grow" placeholder="每行一个 CIDR" value="${escHtml(auth.ipBlacklist)}"></div>
    </div>
  `;
}
function renderRecordPanel(el, c) {
  const host = el.querySelector("#record-panel");
  if (!host) return;
  const rec = c.record;
  host.innerHTML = `
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
      <span class="label">启用录制</span>
      <input id="rec-enabled" type="checkbox" ${rec.enabled ? "checked" : ""}>
      <span class="label">格式</span>
      <select id="rec-format" class="btn" style="min-width:120px"><option value="fmp4" ${rec.format === "fmp4" ? "selected" : ""}>fMP4 (推荐，可Seek)</option><option value="mp4" ${rec.format === "mp4" ? "selected" : ""}>MP4</option><option value="flv" ${rec.format === "flv" ? "selected" : ""}>FLV</option><option value="hls" ${rec.format === "hls" ? "selected" : ""}>HLS</option></select>
      <span class="label">分段时长</span><input id="rec-seg" type="number" min="2" max="600" value="${rec.segmentDuration}" style="width:80px">秒
      <span class="label">最大时长</span><input id="rec-max" type="number" min="0" max="86400" value="${rec.maxDuration}" style="width:80px">秒 (0=不限)
    </div>
    <div class="row" style="gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px;padding-top:10px;border-top:1px solid var(--xm-border,#222632)">
      <label class="row" for="rec-backup-enabled" style="gap:6px;align-items:center;cursor:pointer">
        <input id="rec-backup-enabled" type="checkbox" aria-label="一源多目标冗余备份" ${rec.backupEnabled ? "checked" : ""}>
        <span class="label">一源多目标冗余备份</span>
      </label>
      <input id="rec-backup-out" class="grow" aria-label="冗余备份输出地址" value="${escHtml(rec.backupOut ?? "")}" placeholder="本地 MP4 路径（如 /tmp/pgm-backup.mp4）或备用 RTMP URL" style="min-width:260px;font-family:var(--xm-mono)">
      <span class="hint" style="margin:0">合成模式零额外编码开销；备份失败不中断主路</span>
    </div>
  `;
}
function renderRetryPanel(el, c) {
  const host = el.querySelector("#retry-panel");
  if (!host) return;
  const retry = c.retry;
  host.innerHTML = `
    <div class="row" style="gap:12px;align-items:center;margin-bottom:10px">
      <label class="row" style="gap:6px;align-items:center;cursor:pointer">
        <span class="label">启用自动重试</span>
        <input id="retry-enabled" type="checkbox" ${retry.enabled ? "checked" : ""}>
      </label>
    </div>
    <div style="display:grid;grid-template-columns:minmax(140px,1fr) minmax(140px,1fr) minmax(240px,2fr);gap:12px;align-items:end">
      <div style="display:flex;flex-direction:column;gap:4px">
        <label class="label" for="retry-max">最大重试次数</label>
        <input id="retry-max" type="number" min="0" max="10" value="${retry.maxRetries}" style="width:100%">
      </div>
      <div style="display:flex;flex-direction:column;gap:4px">
        <label class="label" for="retry-interval">重试间隔（秒）</label>
        <input id="retry-interval" type="number" min="1" max="300" value="${retry.retryInterval}" style="width:100%">
      </div>
      <div style="display:flex;flex-direction:column;gap:4px">
        <label class="label" for="retry-webhook">告警 Webhook</label>
        <input id="retry-webhook" placeholder="https://..." value="${escHtml(retry.alertWebhook)}" style="width:100%">
      </div>
    </div>
  `;
}
const plugin = {
  id: "live",
  title: "实时转码推流",
  area: "sidebar",
  group: "媒体面",
  order: 10,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8M12 18v3"/></svg>',
  mount(el, ctx) {
    var _a, _b, _c;
    ensureLiveStudioStyles();
    const { call, show } = ctx;
    let cfg = loadConfig();
    let viewers = null;
    let whep = null;
    let hlsHandle = null;
    let statusTimer = null;
    let playbackError = "";
    let watchSeq = 0;
    let currentJobId = null;
    let currentJobKind = "publish";
    let currentMultiJobIds = [];
    let loopIntent = false;
    let wantPlaying = false;
    let watchingBusy = false;
    let autoRepublishBusy = false;
    let consecutiveAutoRepublishFailures = 0;
    let engineStale = false;
    let studioEvents = [];
    let systemEvents = [];
    let lastMtxOnline = null;
    let rightTab = "overlay";
    let tlWindowMin = 10;
    let lastPoolRows = [];
    let lastMtxPaths = /* @__PURE__ */ new Set();
    const $ = (id) => el.querySelector("#" + id);
    const renderHTML = (c) => `
      <div class="xm-studio">
        <div class="xm-st-topbar">
          <div class="xm-st-toprow">
            <div class="xm-st-input-group">
              <input id="input" list="live-presets" placeholder="本地文件、https://… 或 FFmpeg 设备 URI (v4l2/x11grab/avfoundation/gdigrab)" value="${escHtml(c.input)}">
              <button id="pick-file" class="btn" title="选择本地文件" style="white-space:nowrap">📁 选文件</button>
              <button id="srv-files-btn" class="btn" title="列出服务器媒体目录（XMEDIA_MEDIA_DIR）下的文件" style="white-space:nowrap">🗂 服务器文件</button>
              <datalist id="live-presets">
                <option value="/path/to/video.mp4">
                <option value="https://example.com/live.m3u8">
                <option value="rtsp://camera.local:554/stream">
                <option value="v4l2:/dev/video0">
                <option value="x11grab::0:0">
                <option value="avfoundation:0:0">
              </datalist>
            </div>
            <div class="xm-st-actions">
              <label class="label" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;cursor:pointer">
                <input id="loop" type="checkbox" ${c.loop ? "checked" : ""}>循环推流
              </label>
              <label class="label" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;cursor:pointer" title="自动伴随推送 360p 代理流到 <path>_proxy，供导播台低带宽多画面监看">
                <input id="live-auto-proxy" type="checkbox" ${c.autoProxy ? "checked" : ""}>代理流 (_proxy)
              </label>
              <button id="go" class="btn primary" style="padding:7px 18px;font-size:13.5px">▶ 开播</button>
              <button id="stop" class="btn danger" style="display:none;padding:7px 16px">■ 停播</button>
              <button id="hls" class="btn">HLS 回退</button>
              <button id="studio-settings-btn" type="button" class="btn">⚙ 高级设置</button>
            </div>
          </div>

          <div class="xm-st-subrow">
            <span class="label">快捷预设</span>
            <button type="button" class="xm-chip ${c.transcodeMode === "preset" && c.selectedPreset === "720p" && !c.loop ? "active" : ""}" data-quick-preset="smooth">🚀 直播流畅 (720p)</button>
            <button type="button" class="xm-chip ${c.transcodeMode === "preset" && c.selectedPreset === "1080p" && c.record.enabled ? "active" : ""}" data-quick-preset="hd-rec">🎬 高清录制 (1080p)</button>
            <button type="button" class="xm-chip ${c.transcodeMode === "preset" && c.selectedPreset === "4k-hevc" ? "active" : ""}" data-quick-preset="uhd-4k">✨ 4K 超清 (2160p HEVC)</button>
            <button type="button" class="xm-chip ${c.transcodeMode === "preset" && c.selectedPreset === "480p" && c.loop ? "active" : ""}" data-quick-preset="loop-test">🔁 循环压测 (480p)</button>
            <span class="xm-st-mtx">
              <span id="mtx-badge" class="badge pause" title="MediaMTX 流服务状态">流服务检测中…</span>
              <button id="mtx-start" class="btn" style="display:none;padding:3px 10px;font-size:12px">启动流服务</button>
              <button id="mtx-check" class="btn" style="padding:3px 10px;font-size:12px">检测</button>
              <span id="mtx-detail" class="label" style="font-size:11.5px"></span>
            </span>
          </div>
        </div>

        <div class="xm-st-grid">
          <div class="xm-st-col-left">
            <div class="xm-st-stage">
              <div class="xm-st-hud-top">
                <div class="xm-st-hud-left">
                  <span id="live-badge" class="badge cancel">未开播</span>
                  <span id="live-codec" class="badge pause" style="display:none"></span>
                  <span id="live-metric" class="xm-st-pill-dark"></span>
                </div>
                <div class="xm-st-hud-right">
                  <button id="live-vision-diag" class="cp-diag-btn" type="button" title="让 AI Copilot 截屏查看当前画面并排查黑屏/卡顿/异常">🔍 AI 看图诊断</button>
                  <button id="live-ai-diag" class="cp-diag-btn" type="button" style="display:none" title="让 AI Copilot 自动检查流服务与推流日志">✨ 问 AI 诊断</button>
                </div>
              </div>
              <video id="video" controls autoplay playsinline muted></video>
              <div class="xm-st-stage-foot">
                <div class="bar"><i id="live-progress"></i></div>
                <div class="xm-st-stage-meta">
                  <div id="player-state" class="hint" style="margin:0;flex:1 1 240px">点「开播」后将自动等待首帧并接通画面</div>
                </div>
                <div id="live-fix-bar" class="xm-fix-bar"></div>
              </div>
            </div>

            <div class="xm-st-modebar">
              <button type="button" id="studio-ov-quick-toggle" class="xm-st-icon-toggle ${c.overlay.enabled && c.overlay.visible ? "active" : ""}" title="快捷切换透明包装图层显隐">🎭</button>
              <div class="xm-st-segmented">
                <button type="button" class="xm-st-seg-btn active" data-studio-mode="live">📺 直播画面</button>
                <button type="button" class="xm-st-seg-btn" data-studio-mode="monitor">📊 监控大盘</button>
                <button type="button" class="xm-st-seg-btn" data-studio-mode="urls">🔗 推流地址</button>
                <button type="button" class="xm-st-seg-btn" data-studio-mode="tips">💡 排查</button>
              </div>
              <button type="button" class="btn" data-studio-jump="stream" title="查看各路径录制文件与回放窗口" style="margin-left:auto;white-space:nowrap">📹 录制管理</button>
            </div>

            <div id="studio-pane-monitor" class="xm-st-subpane" style="display:none">
              <div class="row" style="gap:12px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
                <label class="row" style="gap:6px;align-items:center"><input id="mon-enabled" type="checkbox" ${c.monitor.enabled ? "checked" : ""}> 启用实时监控</label>
                <label class="row" style="gap:6px;align-items:center"><span class="label">采样间隔</span><input id="mon-interval" type="number" min="500" max="10000" step="500" value="${c.monitor.interval}" style="width:100px"> 毫秒</label>
              </div>
              <div id="charts" style="display:${c.monitor.enabled ? "grid" : "none"};grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px"></div>
            </div>

            <div id="studio-pane-urls" class="xm-st-subpane" style="display:none">
              <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px;flex-wrap:wrap;gap:6px">
                <strong style="font-size:13px">推流与播放地址（含 SRT 远程回传）</strong>
                <div class="row" style="gap:6px;flex-wrap:wrap">
                  <button id="copy" class="btn">复制 WHEP</button>
                  <button id="copy-srt-pub" class="btn">复制 SRT 推流</button>
                  <button id="copy-srt-read" class="btn">复制 SRT 拉流</button>
                </div>
              </div>
              <div id="urls" style="font-family:var(--xm-mono);font-size:11.5px;color:var(--st-muted);word-break:break-all;white-space:pre-wrap">观看地址读取中…</div>
            </div>

            <div id="studio-pane-tips" class="xm-st-subpane" style="display:none">
              <p class="hint" style="margin:0">
                实时推流<strong>默认重新编码（libx264）</strong>，保证规律关键帧。
                有限片源按实时配速推完会断开推流；<strong>默认不循环</strong>，勾选「循环推流」后才会自动重新发布并重连。
                HLS 回退已接入 <code>hls.js</code>，Chrome / Firefox / Safari 均可播放。
              </p>
            </div>

            <div class="xm-st-sources">
              <div id="studio-stream-pills" class="xm-st-source-list">
                <span class="xm-st-src-pill active"><span class="xm-st-dot"></span>主画面（未开播）</span>
              </div>
              <button type="button" id="studio-refresh-pool" class="btn" title="刷新多流池" style="padding:4px 10px">↻</button>
            </div>
          </div>

          <div class="xm-st-card">
            <div class="xm-st-card-head">
              <span class="xm-st-card-title">Timeline</span>
              <div class="row" style="gap:4px">
                <button type="button" id="studio-tl-10m" class="btn primary" style="padding:3px 9px;font-size:11px">10m</button>
                <button type="button" id="studio-tl-30m" class="btn" style="padding:3px 9px;font-size:11px">30m</button>
                <button type="button" id="studio-tl-clear" class="btn" style="padding:3px 9px;font-size:11px" title="清空时间线">清空</button>
              </div>
            </div>
            <div class="xm-tl-body">
              <div class="xm-tl-canvas">
                <div class="xm-tl-now-row">
                  <span class="xm-tl-now-orb"></span>
                  <span id="studio-tl-clock" class="xm-tl-time-pill">--:--:--</span>
                  <span class="xm-tl-live-pill">LIVE</span>
                </div>
                <div id="studio-tl-axis" class="xm-tl-axis"></div>
              </div>
              <div class="xm-tl-tags">
                <button type="button" class="xm-tl-tag-btn" data-tl-action="blue+1">🔵 蓝方 +1</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="red+1">🔴 红方 +1</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="toggle-vis">👁 显隐包装</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="push-data">⚡ 热更新</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="play-anim">▶ 进场</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="stop-anim">⏹ 退场</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="bookmark">⭐ 打点</button>
                <button type="button" id="studio-rec-pill" class="xm-tl-tag-btn ${c.record.enabled ? "active" : ""}" data-tl-action="toggle-rec">● Rec</button>
              </div>
            </div>
          </div>

          <div class="xm-st-card xm-st-col-right">
            <div class="xm-st-card-head">
              <div class="xm-st-segmented">
                <button type="button" class="xm-st-seg-btn active" data-right-tab="overlay">🎭 包装</button>
                <button type="button" class="xm-st-seg-btn" data-right-tab="channels">🚀 推流渠道</button>
                <button type="button" class="xm-st-seg-btn" data-right-tab="pool">📡 多流池</button>
                <button type="button" class="xm-st-seg-btn" data-right-tab="events">🕒 事件</button>
              </div>
              <span id="studio-right-count" class="xm-st-count">0</span>
            </div>
            <div class="xm-st-right-body">
              <div id="studio-tab-overlay">
                <div id="overlay-panel"></div>
              </div>
              <div id="studio-tab-channels" style="display:none">
                <div id="channels-panel"></div>
              </div>
              <div id="studio-tab-pool" style="display:none">
                <div id="pool-body"><div class="hint" style="padding:12px">读取中…</div></div>
              </div>
              <div id="studio-tab-events" style="display:none">
                <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
                  <span class="hint" style="margin:0;font-size:11.5px">引擎任务、流服务与传输异常日志</span>
                  <button type="button" id="studio-events-clear" class="btn" style="padding:3px 9px;font-size:11px">清空</button>
                </div>
                <div id="studio-events-list"></div>
              </div>
            </div>
          </div>
        </div>

        <div id="studio-settings-drawer" class="xm-st-drawer-backdrop">
          <div class="xm-st-drawer">
            <div class="xm-st-drawer-head">
              <strong style="font-size:15px">⚙ 高级设置 · 转码 / 水印 / 鉴权 / 录制 / 重试</strong>
              <button type="button" id="studio-settings-close" class="btn">✕</button>
            </div>
            <div class="xm-st-drawer-body">
              <div class="panel">
                <div class="row" style="gap:8px;align-items:center;margin-bottom:10px">
                  <label class="label" for="path">自定义流路径</label>
                  <input id="path" style="min-width:220px;flex:1" size="24" placeholder="留空自动生成（多路必填不同）" value="${escHtml(c.path)}">
                </div>
                <div id="transcode-panel"></div>
              </div>
              <details class="panel" open>
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🖼 水印/Logo 叠加</summary>
                <div id="watermark-panel" style="margin-top:12px"></div>
              </details>
              <details class="panel">
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🔐 推流鉴权/防盗链</summary>
                <div id="auth-panel" style="margin-top:12px"></div>
              </details>
              <details class="panel">
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">💾 录制配置</summary>
                <div id="record-panel" style="margin-top:12px"></div>
              </details>
              <details class="panel">
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🔁 失败重试与告警</summary>
                <div id="retry-panel" style="margin-top:12px"></div>
              </details>
            </div>
          </div>
        </div>
      </div>
    `;
    const renderTimeline = () => {
      const axis = el.querySelector("#studio-tl-axis");
      if (!axis) return;
      const cutoff = Date.now() - tlWindowMin * 6e4;
      const visible = studioEvents.filter((ev) => ev.ts >= cutoff).slice(0, 30);
      if (visible.length === 0) {
        axis.innerHTML = '<div class="hint" style="font-size:11.5px;padding:6px 4px">暂无时间线事件 —— 开播、加分、热更新或点击下方快捷标签即可打点</div>';
        return;
      }
      axis.innerHTML = visible.map((ev) => `
        <div class="xm-tl-node ${ev.kind}" data-tl-id="${ev.id}">
          <div class="xm-tl-node-head">
            <span>${escHtml(ev.title)}</span>
            <span class="xm-tl-node-time">${fmtClock(ev.ts)}</span>
          </div>
          ${ev.detail ? `<div class="xm-tl-node-sub">${escHtml(ev.detail)}</div>` : ""}
        </div>
      `).join("");
    };
    const renderEventsList = () => {
      const list = el.querySelector("#studio-events-list");
      if (!list) return;
      if (systemEvents.length === 0) {
        list.innerHTML = '<div class="hint" style="padding:12px">暂无系统事件记录</div>';
        return;
      }
      list.innerHTML = systemEvents.slice(0, 60).map((ev) => `
        <div class="xm-clip-card">
          <div class="xm-clip-main">
            <div class="xm-clip-badges">
              <span class="xm-clip-tag kind-${ev.kind}">${escHtml(ev.tag)}</span>
              <span class="xm-clip-meta">${fmtClock(ev.ts)}</span>
            </div>
            <div class="xm-clip-title">${escHtml(ev.title)}</div>
            ${ev.detail ? `<div class="xm-clip-meta">${escHtml(ev.detail)}</div>` : ""}
          </div>
        </div>
      `).join("");
    };
    const pushStudioEvent = (kind, tag, title, detail = "") => {
      studioEvents.unshift({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
        kind,
        tag,
        title,
        detail
      });
      if (studioEvents.length > 100) studioEvents = studioEvents.slice(0, 100);
      renderTimeline();
    };
    const pushSystemEvent = (kind, tag, title, detail = "") => {
      systemEvents.unshift({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
        kind,
        tag,
        title,
        detail
      });
      if (systemEvents.length > 100) systemEvents = systemEvents.slice(0, 100);
      renderEventsList();
      updateRightCount();
    };
    const renderFixBar = (text, isError) => {
      const bar = el.querySelector("#live-fix-bar");
      if (!bar) return;
      if (!isError) {
        bar.classList.remove("show");
        bar.innerHTML = "";
        return;
      }
      const diag = diagnoseLiveError(text, { loopEnabled: loopIntent });
      if (!diag) {
        bar.classList.remove("show");
        bar.innerHTML = "";
        return;
      }
      bar.innerHTML = `<span>${diag.summary}</span>` + diag.actions.map((a) => `<button type="button" class="btn" data-live-fix="${a.id}">${a.label}</button>`).join("");
      bar.classList.add("show");
    };
    const note = (text, isError) => {
      playbackError = isError ? text : "";
      const elState = el.querySelector("#player-state");
      if (elState) {
        elState.textContent = text;
        elState.style.color = isError ? "var(--xm-danger)" : "";
      }
      const diagBtn = el.querySelector("#live-ai-diag");
      if (diagBtn) diagBtn.style.display = isError ? "" : "none";
      renderFixBar(text, isError);
      if (isError && text) pushSystemEvent("error", "ERROR", text, (viewers == null ? void 0 : viewers.path) || "");
    };
    const renderUrls = () => {
      if (!viewers) {
        $("urls").textContent = "观看地址读取中…";
        return;
      }
      const lines = [
        `RTMP 推流  ${viewers.publish ?? ""}`,
        `WHEP 观看  ${viewers.whep ?? ""}`,
        `HLS  观看  ${viewers.hls ?? ""}`
      ];
      if (viewers.srtPublish) lines.push(`SRT  推流  ${viewers.srtPublish}`);
      if (viewers.srtRead) lines.push(`SRT  拉流  ${viewers.srtRead}`);
      $("urls").textContent = lines.join("\n");
    };
    const refreshViewers = async () => {
      const value = await call("xmedia.publish.viewers", (viewers == null ? void 0 : viewers.path) ? { path: viewers.path } : {});
      if (value && !value.error) {
        viewers = value;
        renderUrls();
      }
      return value;
    };
    const overlayCtrl = createOverlayController({
      el,
      call,
      getConfig: () => cfg,
      setConfig: (next) => {
        cfg = next;
      },
      saveConfig,
      getJobInfo: () => ({ jobId: currentJobId, kind: currentJobKind }),
      pushStudioEvent,
      note
    });
    const monitor = createLiveMonitor({
      el,
      call,
      getConfig: () => cfg,
      getWhep: () => whep,
      getHlsHandle: () => hlsHandle,
      activeView: ctx.activeView
    });
    let restreamCtrl;
    const updateRightCount = () => {
      const cnt = el.querySelector("#studio-right-count");
      if (!cnt) return;
      if (rightTab === "channels") cnt.textContent = `${restreamCtrl.getActiveCount()}/${restreamCtrl.getTotalCount()}`;
      else if (rightTab === "pool") cnt.textContent = String(lastPoolRows.length);
      else if (rightTab === "events") cnt.textContent = String(systemEvents.length);
      else cnt.textContent = cfg.overlay.enabled ? cfg.overlay.visible ? "ON" : "HIDE" : "OFF";
    };
    const renderStreamPills = () => {
      const host = el.querySelector("#studio-stream-pills");
      if (!host) return;
      const byPath = /* @__PURE__ */ new Map();
      for (const r of lastPoolRows) {
        const p = poolPathOf(r);
        if (p === "—") continue;
        if (!r.running && !lastMtxPaths.has(p)) continue;
        const existing = byPath.get(p);
        if (!existing || r.running && !existing.r.running) {
          byPath.set(p, { r, p });
        }
      }
      const pillRows = Array.from(byPath.values()).sort((a, b) => Number(b.r.running === true) - Number(a.r.running === true));
      if (pillRows.length === 0) {
        host.innerHTML = '<span class="xm-st-src-pill active"><span class="xm-st-dot"></span>主画面（未开播）</span>';
        return;
      }
      host.innerHTML = pillRows.map(({ r, p }) => {
        const jid = String(r.jobId ?? "");
        const jobKind = r.kind === "compose" ? "compose" : r.kind === "external" ? "external" : "publish";
        const active = (currentJobId ? jid === currentJobId : false) || (viewers == null ? void 0 : viewers.path) === p;
        const dotCls = r.running ? "live" : "";
        const title = r.running ? "直播中" : r.done && !r.ok ? "已失败" : "未就绪";
        return `<button type="button" class="xm-st-src-pill ${active ? "active" : ""}" data-stream-path="${escHtml(p)}" data-stream-job="${escHtml(jid)}" data-stream-kind="${jobKind}" data-stream-running="${r.running ? "1" : "0"}" title="${title}"><span class="xm-st-dot ${dotCls}"></span>${escHtml(p)}</button>`;
      }).join("");
    };
    const renderPool = (rows) => {
      const body = $("pool-body");
      if (!Array.isArray(rows)) {
        lastPoolRows = [];
        renderStreamPills();
        body.innerHTML = `<div class="hint" style="padding:12px;color:var(--st-red)">任务池读取失败：${escHtml(JSON.stringify((rows == null ? void 0 : rows.error) ?? rows))}</div>`;
        return;
      }
      lastPoolRows = rows;
      restreamCtrl.syncPoolRows(rows);
      renderStreamPills();
      updateRightCount();
      if (rows.length === 0) {
        body.innerHTML = '<div class="hint" style="padding:12px;text-align:center">暂无任务 —— 点「开播」推一路</div>';
        return;
      }
      body.innerHTML = rows.map((r) => {
        const path = poolPathOf(r);
        const jobKind = r.kind === "compose" ? "compose" : r.kind === "external" ? "external" : "publish";
        const state = r.running ? r.paused ? "已暂停" : "直播中" : jobKind === "external" ? "未就绪" : r.done ? r.ok ? "已完成" : "失败" : "空闲";
        const kind = r.running ? r.paused ? "pause" : "done" : r.done ? r.ok ? "done" : "fail" : "cancel";
        const job = String(r.jobId ?? "");
        const short = job.length > 12 ? job.slice(0, 12) + "…" : job;
        const inputName = (r.input ?? "").split("/").pop() ?? "";
        let modeLabel = jobKind === "compose" ? "包装合成" : jobKind === "external" ? r.running ? "在线接管" : "流配置" : "单路";
        if (r._abrIndex !== void 0) modeLabel = `ABR-${r._abrIndex + 1}`;
        else if (r._isAbrChild) modeLabel = "ABR子任务";
        const progressText = r.running ? jobKind === "compose" && typeof r.framesEncoded === "number" ? `${r.framesEncoded} 帧` : jobKind === "external" ? `观看 ${r._mtxReaders ?? 0}` : `${r.progress ?? 0}%` : r.done ? r.ok ? "已完成" : "失败" : "";
        const specParts = [
          r.videoBitrate ? fmtBitrate(r.videoBitrate) : "",
          r.width && r.height ? `${r.width}×${r.height}` : "",
          r.fps ? `${r.fps}fps` : ""
        ].filter(Boolean);
        const specText = specParts.length ? specParts.join(" · ") : jobKind === "external" ? "MediaMTX 在线流" : "默认参数";
        const isCurrent = currentJobId === job || jobKind === "external" && (viewers == null ? void 0 : viewers.path) === path;
        return `
          <div class="xm-clip-card" style="flex-direction:column;align-items:stretch;gap:6px">
            <div class="row" style="justify-content:space-between;align-items:center;gap:6px;flex-wrap:nowrap">
              <div class="xm-clip-badges" style="margin:0;flex-wrap:nowrap">
                <span class="badge ${kind}" style="white-space:nowrap">${state}</span>
                <span class="badge pause" style="white-space:nowrap">${modeLabel}</span>
                ${isCurrent ? '<span class="xm-clip-tag" style="white-space:nowrap">当前</span>' : ""}
              </div>
              ${progressText ? `<span class="xm-clip-meta" style="margin:0;white-space:nowrap">${escHtml(progressText)}</span>` : ""}
            </div>
            <div class="xm-clip-title" style="font-family:var(--xm-mono);font-size:12px;word-break:break-all">${escHtml(path)}</div>
            <div class="xm-clip-meta" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml((inputName ? inputName + " · " : "") + job)}">${escHtml(inputName || short)} · ${escHtml(specText)}</div>
            ${r.error ? `<div style="font-size:11px;color:var(--st-red);word-break:break-word">⚠ ${escHtml(String(r.error))}</div>` : ""}
            <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
              <button type="button" class="btn ${isCurrent ? "primary" : ""}" style="white-space:nowrap" data-pool-watch="${escHtml(path)}" data-pool-job="${escHtml(job)}" data-pool-kind="${jobKind}" title="把这一路接到上方画面">▶ 观看</button>
              ${r.running ? `<button type="button" class="btn danger" style="white-space:nowrap" data-pool-stop="${escHtml(job)}" data-pool-kind="${jobKind}" data-pool-path="${escHtml(path)}">■ 停播</button>` : ""}
              ${!r.running && (r.done && !r.ok || r.error) ? `<button type="button" class="btn cp-diag-btn" style="white-space:nowrap" data-pool-diag="${escHtml(job)}" data-pool-path="${escHtml(path)}" data-pool-err="${escHtml(String(r.error ?? "任务失败"))}">✨ 诊断</button>` : ""}
              <span class="xm-clip-meta" style="margin:0 0 0 auto;font-size:10.5px;white-space:nowrap" title="${escHtml(job)}">${escHtml(short)}</span>
            </div>
          </div>
        `;
      }).join("");
    };
    const refreshPool = async () => {
      var _a2;
      try {
        const [pubRes, compRes, evRes, mtxRes] = await Promise.allSettled([
          call("xmedia.publish.jobs"),
          call("xmedia.compose.jobs"),
          call("xmedia.events"),
          lastMtxOnline === true ? call("mediamtx.paths.list") : Promise.resolve({ paths: [] })
        ]);
        if (evRes.status === "fulfilled" && Array.isArray(evRes.value)) {
          for (const ev of evRes.value) {
            if (ev.type === "PublishDone" || ev.type === "ComposeDone") {
              const ok = ev.ok === true;
              const label = ev.type === "ComposeDone" ? "合成任务结束" : "推流任务结束";
              pushSystemEvent(ok ? "live" : "error", ev.type === "ComposeDone" ? "COMPOSE" : "PUBLISH", label, ev.error || (ev.jobId ?? ""));
            } else if (ev.type === "PublishPaused") {
              pushSystemEvent("live", "PUBLISH", "推流任务已暂停", ev.jobId ?? "");
            } else if (ev.type === "PublishResumed") {
              pushSystemEvent("live", "PUBLISH", "推流任务已恢复", ev.jobId ?? "");
            }
          }
        }
        if (pubRes.status === "rejected" && compRes.status === "rejected" && mtxRes.status === "rejected") {
          const msg = pubRes.reason instanceof Error ? pubRes.reason.message : String(pubRes.reason);
          renderPool({ error: msg });
          return;
        }
        const pubRows = pubRes.status === "fulfilled" && Array.isArray(pubRes.value) ? pubRes.value.filter((r) => isLiveOutput(r.output)).map((r) => ({ ...r, kind: "publish" })) : [];
        const compRows = compRes.status === "fulfilled" && Array.isArray(compRes.value) ? compRes.value.map((r) => ({ ...r, kind: "compose" })) : [];
        const engineKnownPaths = new Set(
          [...pubRows, ...compRows].map((r) => poolPathOf(r)).filter((p) => p !== "—")
        );
        const mtxPaths = mtxRes.status === "fulfilled" && Array.isArray((_a2 = mtxRes.value) == null ? void 0 : _a2.paths) ? mtxRes.value.paths : [];
        lastMtxPaths = new Set(mtxPaths.map((p) => p.name).filter((n) => Boolean(n)));
        const extRows = mtxPaths.filter((p) => p.name && !engineKnownPaths.has(p.name)).map((p) => ({
          kind: "external",
          jobId: `mtx:${p.name}`,
          running: p.ready === true,
          done: false,
          ok: p.ready === true,
          input: p.source || (p.ready === true ? "MediaMTX 在线流" : "未就绪路径"),
          output: `rtmp://127.0.0.1:1935/${p.name}`,
          viewers: { path: p.name },
          _mtxReaders: p.readers ?? 0,
          _mtxRecord: p.record === true
        }));
        renderPool([...pubRows, ...compRows, ...extRows]);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        renderPool({ error: msg });
      }
    };
    restreamCtrl = createRestreamController({
      el,
      call,
      getViewers: () => viewers,
      refreshViewers,
      pushSystemEvent,
      refreshPool,
      updateRightCount,
      note
    });
    el.innerHTML = renderHTML(cfg);
    renderTranscodePanel(el, cfg);
    overlayCtrl.renderOverlayPanel(cfg);
    restreamCtrl.renderChannelsPanel();
    renderWatermarkPanel(el, cfg);
    renderAuthPanel(el, cfg);
    renderRecordPanel(el, cfg);
    renderRetryPanel(el, cfg);
    const askVisionDiagnose = () => {
      var _a2, _b2, _c2, _d, _e, _f;
      const curPath = ((_b2 = (_a2 = el.querySelector("#path")) == null ? void 0 : _a2.value) == null ? void 0 : _b2.trim()) || (viewers == null ? void 0 : viewers.path) || "未指定";
      const curInput = ((_d = (_c2 = el.querySelector("#input")) == null ? void 0 : _c2.value) == null ? void 0 : _d.trim()) || "未指定";
      (_f = ctx.askCopilot) == null ? void 0 : _f.call(ctx, `请先用 Cua 截图查看当前直播台视频画面，帮我视觉排查是否存在黑屏、绿屏、花屏、卡顿或报错提示，并结合流服务与推流状态给出修复建议：
- 当前状态：${playbackError || ((_e = el.querySelector("#player-state")) == null ? void 0 : _e.textContent) || "未知"}
- 流路径：${curPath}
- 输入源：${curInput}`, true);
    };
    (_a = el.querySelector("#live-ai-diag")) == null ? void 0 : _a.addEventListener("click", () => {
      var _a2, _b2, _c2, _d, _e;
      if (!playbackError) return;
      const curPath = ((_b2 = (_a2 = el.querySelector("#path")) == null ? void 0 : _a2.value) == null ? void 0 : _b2.trim()) || (viewers == null ? void 0 : viewers.path) || "未指定";
      const curInput = ((_d = (_c2 = el.querySelector("#input")) == null ? void 0 : _c2.value) == null ? void 0 : _d.trim()) || "未指定";
      (_e = ctx.askCopilot) == null ? void 0 : _e.call(ctx, `实时推流/播放出现异常，请帮我排查原因并给出修复方案：
- 报错信息：${playbackError}
- 流路径：${curPath}
- 输入源：${curInput}`, true);
    });
    (_b = el.querySelector("#live-vision-diag")) == null ? void 0 : _b.addEventListener("click", askVisionDiagnose);
    (_c = el.querySelector("#live-fix-bar")) == null ? void 0 : _c.addEventListener("click", (e) => {
      var _a2;
      const btn = (_a2 = e.target) == null ? void 0 : _a2.closest("button[data-live-fix]");
      const action = btn == null ? void 0 : btn.dataset.liveFix;
      if (!action) return;
      if (action === "restart-mtx") {
        void (async () => {
          await call("mediamtx.start");
          await goLive();
        })();
      } else if (action === "enable-loop-go") {
        const loopEl = $("loop");
        loopEl.checked = true;
        cfg.loop = true;
        loopIntent = true;
        saveConfig(cfg);
        void goLive();
      } else if (action === "retry-go") {
        void goLive();
      } else if (action === "switch-hls") {
        watchHls();
      } else if (action === "ai-vision") {
        askVisionDiagnose();
      }
    });
    const freshVideo = () => {
      const old = el.querySelector("#video");
      const video = document.createElement("video");
      video.id = "video";
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.muted = true;
      video.style.cssText = "width:100%;aspect-ratio:16/9;background:#000";
      old.replaceWith(video);
      return video;
    };
    const stopViewer = () => {
      if (whep) {
        void whep.close();
        whep = null;
      }
      if (hlsHandle) {
        hlsHandle.dispose();
        hlsHandle = null;
      }
      monitor.resetStats();
      const v = el.querySelector("#video");
      if (v) {
        v.srcObject = null;
        v.removeAttribute("src");
        v.load();
      }
      note("已停止观看", false);
    };
    const hasDecodableVideo = (video) => !!video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
    const waitForFrames = async (video, timeoutMs, stillActive) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && stillActive()) {
        if (hasDecodableVideo(video)) return true;
        await wait(250);
      }
      return hasDecodableVideo(video);
    };
    const jobParam = () => currentJobId ? { jobId: currentJobId } : {};
    const syncLoopIntent = () => {
      var _a2;
      loopIntent = ((_a2 = el.querySelector("#loop")) == null ? void 0 : _a2.checked) ?? false;
    };
    const checkEngineStale = async () => {
      try {
        const state = await call("xmedia.engine.state");
        engineStale = (state == null ? void 0 : state.binaryStale) === true;
      } catch {
        engineStale = false;
      }
    };
    const renderMtx = (s) => {
      const badge = $("mtx-badge");
      if (!s) {
        lastMtxOnline = false;
        badge.className = "badge fail";
        badge.textContent = "流服务状态未知";
        $("mtx-start").style.display = "";
        return;
      }
      const nextOnline = s.online === true;
      if (lastMtxOnline !== null ? nextOnline !== lastMtxOnline : !nextOnline) {
        pushSystemEvent(nextOnline ? "live" : "error", "MTX", nextOnline ? "MediaMTX 流服务已就绪" : "MediaMTX 流服务未运行", s.api ?? "");
      }
      lastMtxOnline = nextOnline;
      badge.className = s.online ? "badge run" : "badge cancel";
      badge.textContent = s.online ? s.managed ? "流服务运行中" : "流服务运行中（外部）" : "流服务未运行";
      $("mtx-start").style.display = s.online ? "none" : "";
      const detail = s.online ? `${s.api ?? ""}${s.pid ? " · PID " + s.pid : ""}` : s.error || `未检测到服务：${s.api ?? ""}`;
      $("mtx-detail").textContent = engineStale ? `${detail} · ⚠ bridge 已重建，请重启宿主服务后再开播` : detail;
      $("mtx-detail").style.color = engineStale ? "var(--xm-danger)" : "";
    };
    const checkMtx = async () => {
      await checkEngineStale();
      try {
        const value = await call("mediamtx.status");
        renderMtx((value == null ? void 0 : value.status) ?? null);
        return (value == null ? void 0 : value.status) ?? null;
      } catch (e) {
        renderMtx(null);
        const msg = e instanceof Error ? e.message : String(e);
        $("mtx-detail").textContent = msg.slice(0, 120);
        return null;
      }
    };
    async function startPublish(isAbrChild = false, abrPreset = null) {
      var _a2;
      await checkEngineStale();
      if (engineStale) {
        const error = "引擎程序已重建但宿主仍在运行旧 bridge，请重启宿主服务后再开播";
        note(error, true);
        show({ error });
        return { error };
      }
      const input = $("input").value.trim();
      if (!input) {
        show({ error: "请输入输入源" });
        return { error: "请输入输入源" };
      }
      const jobId = genJobId();
      const basePath = $("path").value.trim() || genPath();
      const path = isAbrChild && abrPreset ? `${basePath}_${abrPreset.id}` : basePath;
      const params = buildPublishParams(cfg, { input, jobId, path });
      if (isAbrChild && abrPreset) {
        params.videoCodec = abrPreset.videoCodec;
        params.audioCodec = abrPreset.audioCodec;
        params.videoBitrate = abrPreset.videoBitrate || void 0;
        params.width = alignWidth(abrPreset.width) || void 0;
        params.height = alignHeight(abrPreset.height) || void 0;
        params.fps = abrPreset.fps || void 0;
        params.gop = abrPreset.gop || void 0;
        params.profile = abrPreset.profile || void 0;
        params.filterComplex = buildFilterComplex(cfg, abrPreset.width, abrPreset.height, abrPreset.fps);
        if (params.filterComplex && hasActiveWatermark(cfg.watermark)) {
          const wmImg = resolveWatermarkImage(cfg.watermark);
          if (wmImg) params.watermarkImage = wmImg;
        }
      }
      let result;
      if (!isAbrChild && cfg.overlay.enabled) {
        const overlayUrl = resolveOverlayUrl(cfg.overlay, window.location.origin);
        if (!overlayUrl) {
          const error = "已启用外部包装模式，但未填写包装页面 URL";
          note(error, true);
          show({ error });
          return { error };
        }
        currentJobKind = "compose";
        result = await call("xmedia.compose.start", {
          input,
          overlayUrl,
          jobId,
          path,
          width: params.width ?? 1280,
          height: params.height ?? 720,
          fps: params.fps ?? 30,
          gop: params.gop ?? 60,
          bitrateKbps: Number(params.videoBitrate) || 2500,
          videoCodec: typeof params.videoCodec === "string" ? params.videoCodec : void 0,
          overlayVisible: cfg.overlay.visible,
          data: buildOverlayDataPayload(cfg.overlay),
          ...cfg.record.enabled ? {
            record: true,
            recordFormat: cfg.record.format,
            recordSegmentDuration: cfg.record.segmentDuration,
            recordMaxDuration: cfg.record.maxDuration || void 0
          } : {},
          ...cfg.record.backupEnabled && ((_a2 = cfg.record.backupOut) == null ? void 0 : _a2.trim()) ? {
            backupOut: cfg.record.backupOut.trim()
          } : {}
        });
      } else {
        if (!isAbrChild) currentJobKind = "publish";
        result = await call("xmedia.publish.start", params);
      }
      if (result && !result.error && result.jobId) {
        if (!isAbrChild) {
          currentJobId = result.jobId;
          if (result.viewers) {
            viewers = result.viewers;
            renderUrls();
          }
        } else {
          currentMultiJobIds.push(result.jobId);
        }
      }
      show(result);
      return result;
    }
    function playHls(text, isError, _keepLoop = false) {
      watchSeq += 1;
      if (whep) {
        void whep.close();
        whep = null;
      }
      if (hlsHandle) {
        hlsHandle.dispose();
        hlsHandle = null;
      }
      note(text, isError);
      pushSystemEvent("live", "HLS", "切换至 HLS 播放", (viewers == null ? void 0 : viewers.path) || "");
      const video = freshVideo();
      if (!(viewers == null ? void 0 : viewers.hls)) {
        note("HLS 地址尚未就绪", true);
        return;
      }
      hlsHandle = startHls(viewers.hls, video, (err) => {
        note(`HLS 加载失败: ${err}`, true);
      });
    }
    function watchHls() {
      if (!viewers) {
        note("观看地址尚未就绪", true);
        return;
      }
      wantPlaying = true;
      stopViewer();
      if (!isHlsSupported()) {
        note("此浏览器不支持 HLS 播放", true);
        return;
      }
      playHls(`HLS 播放（hls.js / 原生，延迟高于 WHEP）· ${viewers.hls ?? ""} · 若提示无流，请先重新「开播」`, false);
    }
    async function ensurePublishing() {
      var _a2;
      const statusVerb = currentJobKind === "compose" ? "xmedia.compose.status" : "xmedia.publish.status";
      const status = await call(statusVerb, jobParam());
      if (status && !status.error && status.running) return { running: true };
      if (!$("input").value.trim()) {
        return { running: false, reason: "请先填输入源再点「开播」。" };
      }
      note("当前无活跃流，正在自动重新发布输入源…", false);
      const result = await startPublish();
      if (!result || result.error) {
        return { running: false, reason: `自动发布失败: ${JSON.stringify((result == null ? void 0 : result.error) ?? result)}` };
      }
      pushStudioEvent("live", "LIVE", "自动重推已启动", ((_a2 = result.viewers) == null ? void 0 : _a2.path) || "");
      return { running: true, auto: true };
    }
    async function watch(path, isAutoRepublish = false) {
      const seq = ++watchSeq;
      const live = () => seq === watchSeq;
      wantPlaying = true;
      watchingBusy = true;
      try {
        const external = typeof path === "string" && path !== "";
        if (external) {
          const v = await call("xmedia.publish.viewers", { path });
          if (!v || v.error) {
            note(`观看地址获取失败: ${JSON.stringify((v == null ? void 0 : v.error) ?? v)}`, true);
            return false;
          }
          viewers = v;
          renderUrls();
        }
        if (!viewers) {
          note("观看地址尚未就绪", true);
          return false;
        }
        stopViewer();
        let ready = { running: true };
        if (!external) {
          ready = await ensurePublishing();
          if (!ready.running) {
            note(ready.reason ?? "未开播", true);
            return false;
          }
        }
        note(`等待首帧并连接 WHEP… ${viewers.whep ?? ""}`, false);
        const deadline = Date.now() + 12e3;
        const startGrace = ready.auto ? Date.now() + 3e3 : 0;
        let detail = "";
        while (Date.now() < deadline && live()) {
          try {
            const handle = await startWhep(viewers.whep ?? "", $("video"), { audio: false });
            if (!live()) {
              void handle.close();
              return false;
            }
            whep = handle;
            consecutiveAutoRepublishFailures = 0;
            note(`直播中（低延迟，媒体直连 MediaMTX）· ${viewers.path ?? path ?? ""}${ready.auto ? " · 已自动重启发布" : ""}`, false);
            pushSystemEvent("live", "WHEP", "WHEP 已连接", viewers.path ?? path ?? "");
            const observed = handle;
            void waitForFrames($("video"), 12e3, () => live() && whep === observed).then((ok) => {
              if (ok || !live() || whep !== observed) return;
              note("已连接但迟迟未出现画面（>12s）：请确认浏览器允许本地 WebRTC/UDP。", true);
            });
            return true;
          } catch (e) {
            whep = null;
            detail = e instanceof Error ? e.message : String(e);
            if (!/no stream/i.test(detail)) break;
            if (external) break;
            const statusVerb = currentJobKind === "compose" ? "xmedia.compose.status" : "xmedia.publish.status";
            const status = await call(statusVerb, jobParam());
            if (!live()) return false;
            if ((!status || status.error || !status.running) && Date.now() >= startGrace) {
              detail = "推流已结束（片源播完）";
              break;
            }
            note(`等待首帧到达 MediaMTX… ${detail}`, false);
            await wait(400);
          }
        }
        if (!live()) return false;
        const streamEnded = /推流已结束|播完/.test(detail);
        if ((isHlsSupported() || nativeHlsSupported()) && !streamEnded) {
          consecutiveAutoRepublishFailures = 0;
          playHls(`${external ? "WHEP 失败" : "WHEP 无可用流"}：${detail} · 自动回退 HLS（hls.js / 原生）· ${viewers.hls ?? ""}`, false, true);
          return true;
        }
        if (streamEnded && loopIntent && !external) {
          consecutiveAutoRepublishFailures += 1;
          if (isAutoRepublish || consecutiveAutoRepublishFailures >= 2) {
            if (statusTimer !== null) {
              statusTimer.dispose();
              statusTimer = null;
            }
            note("片源过短或推流在首帧接通前已结束，已停止自动重推。请更换较长片源或检查输入源后重新「开播」。", true);
            return false;
          }
        }
        const hint = external ? "该路径可能已断开。" : "片源播完后 MediaMTX 会移除该 path，请重新点「开播」。";
        note(`WHEP 无可用流/失败：${detail}。${hint}`, true);
        return false;
      } finally {
        watchingBusy = false;
      }
    }
    const setBadge = (text, kind) => {
      const badge = el.querySelector("#live-badge");
      if (badge) {
        badge.className = "badge " + kind;
        badge.textContent = text;
      }
    };
    const renderPublishState = (value) => {
      if (!value) {
        setBadge("状态未知", "fail");
        $("live-metric").textContent = "";
        return;
      }
      if (value.input && !$("input").value.trim()) $("input").value = value.input;
      if (value.error) {
        const errMsg = typeof value.error === "string" ? value.error : JSON.stringify(value.error);
        const cancelled = /cancel/i.test(errMsg);
        setBadge(cancelled ? "已取消" : value.done ? "失败" : "异常", cancelled ? "cancel" : "fail");
        $("live-progress").style.width = `${value.progress ?? 0}%`;
        $("live-metric").textContent = cancelled ? `${((value.elapsedMs ?? 0) / 1e3).toFixed(1)}s · 已取消` : `${((value.elapsedMs ?? 0) / 1e3).toFixed(1)}s · ${errMsg}`;
        $("stop").style.display = value.running ? "" : "none";
        $("live-codec").style.display = "none";
        monitor.updateCharts(null);
        return;
      }
      const phase = value.running ? "直播中" : value.done ? value.ok ? "已完成" : "失败" : "未开播";
      if (value.running && playbackError) setBadge("画面未接通", "fail");
      else setBadge(phase, value.running ? "done" : value.done ? value.ok ? "done" : "fail" : "cancel");
      $("live-progress").style.width = `${value.progress ?? 0}%`;
      $("live-metric").textContent = value.running ? `进度 ${value.progress ?? 0}% · ${((value.elapsedMs ?? 0) / 1e3).toFixed(1)}s · ${value.videoCodec || "—"}` : value.done ? `${((value.elapsedMs ?? 0) / 1e3).toFixed(1)}s · ${value.videoCodec || ""}` : "";
      $("stop").style.display = value.running ? "" : "none";
      const codecBadge = $("live-codec");
      if (value.videoCodec) {
        codecBadge.style.display = "";
        codecBadge.textContent = `${value.videoCodec} ${value.width ? `· ${value.width}×${value.height ?? ""}` : ""} ${value.fps ? `· ${value.fps}fps` : ""}`;
        codecBadge.className = "badge " + (value.running ? "run" : "done");
      }
      monitor.updateCharts(value);
    };
    const refreshPublish = async () => {
      var _a2;
      if (currentJobKind === "external") {
        const activePath = (viewers == null ? void 0 : viewers.path) || "";
        if (!activePath) {
          renderPublishState({ running: false, done: false });
          if (statusTimer !== null) {
            statusTimer.dispose();
            statusTimer = null;
          }
          return null;
        }
        const stats = await call("xmedia.media.stats", { path: activePath });
        if (stats == null ? void 0 : stats.online) {
          setBadge(playbackError ? "画面未接通" : "直播中（在线接管）", playbackError ? "fail" : "done");
          $("live-progress").style.width = "100%";
          $("live-metric").textContent = `在线接管 · ${activePath} · 观看 ${stats.readerCount ?? 0}`;
          $("stop").style.display = "";
          $("live-codec").style.display = "none";
          const synthetic = {
            kind: "external",
            jobId: currentJobId ?? `mtx:${activePath}`,
            running: true,
            done: false,
            ok: true,
            viewers: viewers ?? { path: activePath }
          };
          monitor.updateCharts(synthetic);
          return synthetic;
        }
        setBadge("已下线", "cancel");
        $("live-progress").style.width = "0%";
        $("live-metric").textContent = `${activePath} · 已下线`;
        $("stop").style.display = "none";
        if (statusTimer !== null) {
          statusTimer.dispose();
          statusTimer = null;
        }
        monitor.updateCharts(null);
        return { kind: "external", running: false, done: true, ok: true };
      }
      const statusVerb = currentJobKind === "compose" ? "xmedia.compose.status" : "xmedia.publish.status";
      const value = await call(statusVerb, jobParam());
      if (!value) {
        renderPublishState(value);
        return value;
      }
      if (currentJobKind === "publish" && value.output && !isLiveOutput(value.output)) {
        if (currentJobId && value.jobId === currentJobId) currentJobId = null;
        return null;
      }
      const jobPath = ((_a2 = value.viewers) == null ? void 0 : _a2.path) || poolPathOf(value);
      const watchingOtherLivePath = Boolean(
        (viewers == null ? void 0 : viewers.path) && jobPath && jobPath !== "—" && viewers.path !== jobPath && (whep || hlsHandle || lastMtxPaths.has(viewers.path))
      );
      if (watchingOtherLivePath) {
        if (lastMtxPaths.has(viewers.path)) {
          currentJobKind = "external";
          currentJobId = `mtx:${viewers.path}`;
        }
        return null;
      }
      if (!value.error && value.jobId && (currentJobId !== null || value.running)) {
        currentJobId = value.jobId;
      }
      renderPublishState(value);
      if (value.done && !value.ok && !value.running) {
        if (statusTimer !== null) {
          statusTimer.dispose();
          statusTimer = null;
        }
        note(`推流已中断：${value.error || "编码/写包失败"}。请重新开播。`, true);
        return value;
      }
      if (!value.error) {
        if (value.viewers && (value.running || !(viewers == null ? void 0 : viewers.path))) {
          viewers = value.viewers;
          renderUrls();
        }
        if (!value.running && value.done && value.ok) {
          if (!loopIntent || currentJobKind !== "publish") {
            if (statusTimer !== null) {
              statusTimer.dispose();
              statusTimer = null;
            }
            wantPlaying = false;
            stopViewer();
            note(currentJobKind === "compose" ? "包装合成推流已结束。" : "片源已播完（未开启循环推流）。如需反复播放，请勾选「循环推流」后重新开播。", false);
            return value;
          }
          if (watchingBusy || autoRepublishBusy) return value;
          autoRepublishBusy = true;
          note("片源已播完，自动重新发布并重连画面…", false);
          if (whep) {
            void whep.close();
            whep = null;
          }
          void (async () => {
            try {
              await watch(void 0, true);
            } finally {
              autoRepublishBusy = false;
            }
          })();
          return value;
        }
        if (!value.running && !value.done && statusTimer !== null) {
          statusTimer.dispose();
          statusTimer = null;
        }
      }
      return value;
    };
    const restartStatusTimer = () => {
      if (statusTimer !== null) {
        statusTimer.dispose();
        statusTimer = null;
      }
      if (cfg.monitor.enabled) statusTimer = setVisibleInterval(() => {
        void refreshPublish();
      }, cfg.monitor.interval);
    };
    const ensureMtxReady = async () => {
      var _a2;
      const cur = await checkMtx();
      if (cur == null ? void 0 : cur.online) return true;
      note("步骤 1/3：检测到 MediaMTX 流服务未启动，正在自动拉起…", false);
      $("mtx-detail").textContent = "正在自动拉起流服务…";
      try {
        const res = await call("mediamtx.start");
        const st = (res == null ? void 0 : res.status) ?? null;
        renderMtx(st);
        if (st == null ? void 0 : st.online) {
          await refreshViewers();
          note("步骤 2/3：流服务已就绪，正在启动编码推流…", false);
          return true;
        }
        const errText = ((_a2 = res == null ? void 0 : res.error) == null ? void 0 : _a2.message) ?? (st == null ? void 0 : st.error) ?? "MediaMTX 启动后未响应";
        note(`自动启动流服务失败：${errText}`, true);
        return false;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        note(`自动启动流服务异常：${msg}`, true);
        return false;
      }
    };
    const goLive = async () => {
      syncLoopIntent();
      consecutiveAutoRepublishFailures = 0;
      const input = $("input").value.trim();
      if (!input) {
        note("请先选择本地视频文件或填写输入流地址", true);
        show({ error: "请输入输入源" });
        return;
      }
      if (!await ensureMtxReady()) return;
      const mode = cfg.transcodeMode;
      if (mode === "abr") {
        const ladder = ABR_LADDERS[cfg.abrLadder] ?? ABR_LADDERS["live-standard"];
        const presets = ladder.presets.length ? ladder.presets : cfg.customPresets;
        if (presets.length === 0) {
          show({ error: "请至少选择一个 ABR 预设" });
          return;
        }
        currentMultiJobIds = [];
        note(`正在启动 ABR ${presets.length} 路编码任务…`, false);
        const results = await Promise.all(presets.map((pid) => {
          const preset = BUILTIN_PRESETS.find((p) => p.id === pid) ?? null;
          return startPublish(true, preset);
        }));
        const failed = results.filter((r) => r.error);
        if (failed.length) {
          note(`ABR 启动部分失败: ${failed.map((f) => String(f.error)).join("; ")}`, true);
        } else {
          note(`ABR ${results.length} 路任务已启动，正在接通画面…`, false);
        }
        if (statusTimer === null) statusTimer = setVisibleInterval(() => {
          void refreshPublish();
        }, cfg.monitor.interval);
        await watch();
        void refreshPool();
        void restreamCtrl.startEnabledRestreams();
      } else {
        const started = await startPublish();
        if (started && !started.error) {
          pushStudioEvent("live", "LIVE", "开始推流", input);
          if (statusTimer === null) statusTimer = setVisibleInterval(() => {
            void refreshPublish();
          }, cfg.monitor.interval);
          await watch();
          void restreamCtrl.startEnabledRestreams();
        }
      }
    };
    const kickMtxPublisher = async (path) => {
      if (!path || path === "—") return;
      try {
        const res = await call("mediamtx.sessions.list");
        const pubs = ((res == null ? void 0 : res.sessions) ?? []).filter((s) => s.path === path && /\bpublish\b/i.test(String(s.detail ?? "")));
        for (const s of pubs) {
          if (s.kind && s.id) {
            try {
              await call("mediamtx.sessions.kick", { kind: s.kind, id: s.id });
            } catch {
            }
          }
        }
      } catch {
      }
    };
    const stopAll = async () => {
      watchSeq += 1;
      wantPlaying = false;
      consecutiveAutoRepublishFailures = 0;
      $("loop").checked = false;
      syncLoopIntent();
      stopViewer();
      await restreamCtrl.stopAllRestreams();
      if (currentJobKind === "external") {
        if (viewers == null ? void 0 : viewers.path) await kickMtxPublisher(viewers.path);
      } else {
        const jobsToStop = [currentJobId, ...currentMultiJobIds].filter((j) => typeof j === "string" && j !== "");
        for (const jid of jobsToStop) {
          const stopVerb = jid === currentJobId && currentJobKind === "compose" ? "xmedia.compose.stop" : "xmedia.publish.stop";
          try {
            await call(stopVerb, { jobId: jid });
          } catch {
          }
        }
      }
      currentJobId = null;
      currentJobKind = "publish";
      currentMultiJobIds = [];
      pushStudioEvent("live", "STOP", "已停止推流", (viewers == null ? void 0 : viewers.path) || "");
      void refreshPublish();
      void refreshPool();
    };
    const copyUrlToClipboard = async (url, btnId, label) => {
      if (!url) {
        note(`${label}尚未就绪`, true);
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        const btn = $(btnId);
        btn.textContent = "✓ 已复制";
        setTimeout(() => {
          btn.textContent = label;
        }, 1500);
      } catch {
        note("复制失败：浏览器未授权剪贴板，请展开地址手动复制", true);
      }
    };
    $("pool-body").addEventListener("click", async (event) => {
      var _a2;
      const target = event.target;
      const stopBtn = target == null ? void 0 : target.closest("button[data-pool-stop]");
      if (stopBtn) {
        const job = stopBtn.dataset.poolStop ?? "";
        if (stopBtn.dataset.poolKind === "external") {
          const p = stopBtn.dataset.poolPath ?? "";
          await kickMtxPublisher(p);
          show({ ok: true, kicked: p });
        } else {
          const stopVerb = stopBtn.dataset.poolKind === "compose" ? "xmedia.compose.stop" : "xmedia.publish.stop";
          show(await call(stopVerb, { jobId: job }));
        }
        if (currentJobId === job || stopBtn.dataset.poolKind === "external" && (viewers == null ? void 0 : viewers.path) === stopBtn.dataset.poolPath) {
          wantPlaying = false;
          stopViewer();
          currentJobId = null;
          currentJobKind = "publish";
          void refreshPublish();
        }
        currentMultiJobIds = currentMultiJobIds.filter((j) => j !== job);
        void refreshPool();
        return;
      }
      const diagBtn = target == null ? void 0 : target.closest("button[data-pool-diag]");
      if (diagBtn) {
        const jid = diagBtn.dataset.poolDiag ?? "";
        const p = diagBtn.dataset.poolPath ?? "—";
        const err = diagBtn.dataset.poolErr ?? "推流任务失败";
        (_a2 = ctx.askCopilot) == null ? void 0 : _a2.call(ctx, `推流任务失败，请帮我排查：
- 任务 ID：${jid}
- 流路径：${p}
- 错误信息：${err}`, true);
        return;
      }
      const watchBtn = target == null ? void 0 : target.closest("button[data-pool-watch]");
      if (watchBtn) {
        currentJobId = watchBtn.dataset.poolJob || null;
        currentJobKind = watchBtn.dataset.poolKind === "compose" ? "compose" : watchBtn.dataset.poolKind === "external" ? "external" : "publish";
        const watchPath = watchBtn.dataset.poolWatch ?? "";
        const v = await call("xmedia.publish.viewers", { path: watchPath });
        if (v && !v.error) {
          viewers = v;
          renderUrls();
        }
        if (statusTimer === null && cfg.monitor.enabled) {
          statusTimer = setVisibleInterval(() => {
            void refreshPublish();
          }, cfg.monitor.interval);
        }
        void watch(watchPath);
        void refreshPublish();
      }
    });
    const syncCustomInputs = () => {
      const c = cfg.custom;
      const map = {
        vcodec: c.videoCodec,
        acodec: c.audioCodec,
        vbitrate: c.videoBitrate,
        abitrate: c.audioBitrate,
        width: c.width,
        height: c.height,
        fps: c.fps,
        gop: c.gop,
        profile: c.profile,
        "ffmpeg-preset": c.preset,
        "ffmpeg-tune": c.tune
      };
      for (const [id, val] of Object.entries(map)) {
        const node = el.querySelector("#" + id);
        if (node) node.value = String(val);
      }
    };
    const syncCustomToConfig = () => {
      cfg.custom = {
        videoCodec: $("vcodec").value,
        audioCodec: $("acodec").value,
        videoBitrate: parseInt($("vbitrate").value, 10) || 0,
        audioBitrate: parseInt($("abitrate").value, 10) || 0,
        width: parseInt($("width").value, 10) || 0,
        height: parseInt($("height").value, 10) || 0,
        fps: parseInt($("fps").value, 10) || 0,
        gop: parseInt($("gop").value, 10) || 0,
        profile: $("profile").value,
        preset: $("ffmpeg-preset").value,
        tune: $("ffmpeg-tune").value
      };
      saveConfig(cfg);
    };
    const toggleWatermarkPanel = () => {
      $("wm-panel").style.display = cfg.watermark.enabled ? "" : "none";
      if (cfg.watermark.enabled) {
        $("wm-image-row").style.display = cfg.watermark.type === "image" ? "" : "none";
        $("wm-text-row").style.display = cfg.watermark.type === "text" ? "" : "none";
      }
    };
    $("pick-file").addEventListener("click", async () => {
      const result = await call("xmedia.files.pick");
      if (result == null ? void 0 : result.error) {
        show(result);
        return;
      }
      if (result == null ? void 0 : result.path) {
        $("input").value = result.path;
        $("input").dispatchEvent(new Event("input"));
      } else if (!result || Object.keys(result).length === 0) {
        show({ error: "文件选择没有返回结果，宿主可能未运行或版本过旧，请刷新页面重试" });
      }
    });
    const srvBtn = $("srv-files-btn");
    let srvPanel = null;
    let srvOpen = false;
    const srvReposition = () => {
      if (!srvOpen || !srvPanel) return;
      const r = srvBtn.getBoundingClientRect();
      srvPanel.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 556)) + "px";
      srvPanel.style.top = Math.min(r.bottom + 6, window.innerHeight - 120) + "px";
    };
    const srvClose = () => {
      if (!srvOpen || !srvPanel) return;
      srvPanel.remove();
      srvPanel = null;
      srvOpen = false;
      window.removeEventListener("scroll", srvReposition, true);
      window.removeEventListener("resize", srvReposition);
      document.removeEventListener("click", srvDocClick, true);
      document.removeEventListener("keydown", srvKeyClose);
    };
    const srvDocClick = (e) => {
      const t = e.target;
      if (srvOpen && t && !t.closest(".xm-srv-files") && !t.closest("#srv-files-btn")) srvClose();
    };
    const srvKeyClose = (e) => {
      if (e.key === "Escape") srvClose();
    };
    const humanSize = (n) => {
      if (!Number.isFinite(n) || n <= 0) return "";
      if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(1) + " GB";
      if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(0) + " MB";
      if (n >= 1024) return (n / 1024).toFixed(0) + " KB";
      return n + " B";
    };
    srvBtn.addEventListener("click", async (e) => {
      var _a2;
      e.stopPropagation();
      if (srvOpen) {
        srvClose();
        return;
      }
      srvOpen = true;
      const rect = srvBtn.getBoundingClientRect();
      const panel = document.createElement("div");
      panel.className = "xm-srv-files";
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 556)) + "px";
      panel.style.top = Math.min(rect.bottom + 6, window.innerHeight - 120) + "px";
      panel.innerHTML = '<div class="xm-srv-files-head"><span>读取服务器目录中…</span><button class="xm-srv-files-close" type="button" title="关闭">✕</button></div>';
      srvPanel = panel;
      document.body.appendChild(panel);
      (_a2 = panel.querySelector(".xm-srv-files-close")) == null ? void 0 : _a2.addEventListener("click", srvClose);
      window.addEventListener("scroll", srvReposition, true);
      window.addEventListener("resize", srvReposition);
      document.addEventListener("click", srvDocClick, true);
      document.addEventListener("keydown", srvKeyClose);
      const res = await call("xmedia.files.list");
      if (!srvOpen || !srvPanel) return;
      if (res == null ? void 0 : res.error) {
        show(res);
        srvClose();
        return;
      }
      const entries = (res == null ? void 0 : res.entries) ?? [];
      const root = ((res == null ? void 0 : res.root) ?? "").replace(/\/$/, "");
      const head = panel.querySelector(".xm-srv-files-head span");
      if (head) head.innerHTML = `服务器目录：<span class="xm-srv-root">${escHtml(root)}</span>${(res == null ? void 0 : res.note) ? " · " + escHtml(res.note) : ""}`;
      if (!entries.length) {
        const empty = document.createElement("div");
        empty.className = "xm-srv-files-empty";
        empty.textContent = (res == null ? void 0 : res.note) ? `目录不可读：${res.note}` : "目录为空。把文件放到宿主机 media/ 目录即可出现在这里。";
        panel.appendChild(empty);
        return;
      }
      for (const it of entries) {
        const item = document.createElement("div");
        item.className = "xm-srv-file-item";
        const ext = it.name.slice(it.name.lastIndexOf(".")).toLowerCase();
        const icon = [".mp4", ".mkv", ".mov", ".avi", ".ts", ".flv", ".webm"].includes(ext) ? "🎬" : [".mp3", ".aac", ".wav", ".m4a", ".flac"].includes(ext) ? "🎵" : [".m3u8", ".mpd"].includes(ext) ? "📡" : "📄";
        item.innerHTML = `<span class="xm-srv-icon">${icon}</span><span class="xm-srv-name" title="${escHtml(it.name)}">${escHtml(it.name)}</span><span class="xm-srv-size">${humanSize(it.size)}</span>`;
        item.addEventListener("click", () => {
          $("input").value = root + "/" + it.name;
          $("input").dispatchEvent(new Event("input"));
          srvClose();
        });
        panel.appendChild(item);
      }
    });
    $("path").addEventListener("input", (e) => {
      cfg.path = e.target.value;
      saveConfig(cfg);
    });
    const syncAutoProxyCheckboxes = (checked) => {
      const top = el.querySelector("#live-auto-proxy");
      if (top) top.checked = checked;
      const drawerChk = el.querySelector("#auto-proxy");
      if (drawerChk) drawerChk.checked = checked;
    };
    $("loop").addEventListener("change", (e) => {
      const checked = e.target.checked;
      cfg.loop = checked;
      loopIntent = checked;
      saveConfig(cfg);
    });
    $("live-auto-proxy").addEventListener("change", (e) => {
      const checked = e.target.checked;
      cfg.autoProxy = checked;
      syncAutoProxyCheckboxes(checked);
      saveConfig(cfg);
    });
    const CUSTOM_INPUT_IDS = ["vcodec", "acodec", "vbitrate", "abitrate", "width", "height", "fps", "gop", "profile", "ffmpeg-preset", "ffmpeg-tune"];
    el.addEventListener("change", (e) => {
      const t = e.target;
      const id = t.id;
      if (id === "auto-proxy") {
        cfg.autoProxy = t.checked;
        syncAutoProxyCheckboxes(cfg.autoProxy);
        saveConfig(cfg);
      } else if (id === "transcode-mode") {
        cfg.transcodeMode = t.value;
        saveConfig(cfg);
        renderTranscodePanel(el, cfg);
        toggleWatermarkPanel();
        $("abr-detail").innerHTML = renderABRDetail(cfg);
        syncCustomInputs();
        $("preset-detail").innerHTML = renderPresetDetail(cfg);
      } else if (id === "preset-select") {
        cfg.selectedPreset = t.value;
        cfg = applyPreset(cfg, t.value);
        saveConfig(cfg);
        $("preset-detail").innerHTML = renderPresetDetail(cfg);
        syncCustomInputs();
      } else if (id === "abr-ladder") {
        cfg.abrLadder = t.value;
        $("abr-custom-row").style.display = t.value === "custom" ? "" : "none";
        saveConfig(cfg);
        $("abr-detail").innerHTML = renderABRDetail(cfg);
      } else if (CUSTOM_INPUT_IDS.includes(id)) {
        syncCustomToConfig();
      } else if (t.matches(".abr-preset-check")) {
        const presetId = t.dataset.preset ?? "";
        if (t.checked) {
          if (!cfg.customPresets.includes(presetId)) cfg.customPresets.push(presetId);
        } else {
          cfg.customPresets = cfg.customPresets.filter((p) => p !== presetId);
        }
        saveConfig(cfg);
        $("abr-detail").innerHTML = renderABRDetail(cfg);
      }
    });
    $("wm-enabled").addEventListener("change", (e) => {
      cfg.watermark.enabled = e.target.checked;
      saveConfig(cfg);
      toggleWatermarkPanel();
    });
    $("wm-type").addEventListener("change", (e) => {
      cfg.watermark.type = e.target.value;
      saveConfig(cfg);
      toggleWatermarkPanel();
    });
    $("wm-image").addEventListener("input", (e) => {
      cfg.watermark.imageUrl = e.target.value;
      saveConfig(cfg);
    });
    $("wm-text").addEventListener("input", (e) => {
      cfg.watermark.text = e.target.value;
      saveConfig(cfg);
    });
    $("wm-fontsize").addEventListener("input", (e) => {
      cfg.watermark.fontSize = parseInt(e.target.value, 10) || 24;
      saveConfig(cfg);
    });
    $("wm-color").addEventListener("input", (e) => {
      cfg.watermark.fontColor = e.target.value;
      saveConfig(cfg);
    });
    $("wm-opacity").addEventListener("input", (e) => {
      cfg.watermark.opacity = parseFloat(e.target.value) || 0.8;
      saveConfig(cfg);
    });
    $("wm-position").addEventListener("change", (e) => {
      cfg.watermark.position = e.target.value;
      saveConfig(cfg);
    });
    $("wm-margin").addEventListener("input", (e) => {
      cfg.watermark.margin = parseInt(e.target.value, 10) || 0;
      saveConfig(cfg);
    });
    $("auth-enabled").addEventListener("change", (e) => {
      const checked = e.target.checked;
      cfg.auth.enabled = checked;
      saveConfig(cfg);
      const inner = el.querySelector("#auth-panel-inner");
      if (inner) inner.style.display = checked ? "" : "none";
    });
    $("auth-token").addEventListener("input", (e) => {
      cfg.auth.token = e.target.value;
      saveConfig(cfg);
    });
    $("auth-expire").addEventListener("input", (e) => {
      cfg.auth.tokenExpire = parseInt(e.target.value, 10) || 3600;
      saveConfig(cfg);
    });
    $("auth-referer").addEventListener("input", (e) => {
      cfg.auth.refererWhitelist = e.target.value;
      saveConfig(cfg);
    });
    $("auth-ip-white").addEventListener("input", (e) => {
      cfg.auth.ipWhitelist = e.target.value;
      saveConfig(cfg);
    });
    $("auth-ip-black").addEventListener("input", (e) => {
      cfg.auth.ipBlacklist = e.target.value;
      saveConfig(cfg);
    });
    const syncLiveRecording = async (enabled) => {
      var _a2;
      const recChk = el.querySelector("#rec-enabled");
      if (recChk) recChk.checked = enabled;
      (_a2 = el.querySelector("#studio-rec-pill")) == null ? void 0 : _a2.classList.toggle("active", enabled);
      const activePath = (viewers == null ? void 0 : viewers.path) || "";
      if (!activePath) return;
      try {
        const patchRes = await call("mediamtx.config.paths.patch", { name: activePath, record: enabled });
        if (patchRes == null ? void 0 : patchRes.error) {
          await call("mediamtx.config.paths.add", { name: activePath, record: enabled });
        }
      } catch {
        await call("mediamtx.config.paths.add", { name: activePath, record: enabled }).catch(() => void 0);
      }
    };
    $("rec-enabled").addEventListener("change", (e) => {
      cfg.record.enabled = e.target.checked;
      saveConfig(cfg);
      void syncLiveRecording(cfg.record.enabled);
      pushStudioEvent("record", "REC", cfg.record.enabled ? "已开启录制" : "已关闭录制", cfg.record.format);
    });
    $("rec-format").addEventListener("change", (e) => {
      cfg.record.format = e.target.value;
      saveConfig(cfg);
    });
    $("rec-seg").addEventListener("input", (e) => {
      cfg.record.segmentDuration = parseInt(e.target.value, 10) || 10;
      saveConfig(cfg);
    });
    $("rec-max").addEventListener("input", (e) => {
      cfg.record.maxDuration = parseInt(e.target.value, 10) || 0;
      saveConfig(cfg);
    });
    $("rec-backup-enabled").addEventListener("change", (e) => {
      cfg.record.backupEnabled = e.target.checked;
      saveConfig(cfg);
    });
    $("rec-backup-out").addEventListener("input", (e) => {
      cfg.record.backupOut = e.target.value;
      saveConfig(cfg);
    });
    $("retry-enabled").addEventListener("change", (e) => {
      cfg.retry.enabled = e.target.checked;
      saveConfig(cfg);
    });
    $("retry-max").addEventListener("input", (e) => {
      cfg.retry.maxRetries = parseInt(e.target.value, 10) || 3;
      saveConfig(cfg);
    });
    $("retry-interval").addEventListener("input", (e) => {
      cfg.retry.retryInterval = parseInt(e.target.value, 10) || 5;
      saveConfig(cfg);
    });
    $("retry-webhook").addEventListener("input", (e) => {
      cfg.retry.alertWebhook = e.target.value;
      saveConfig(cfg);
    });
    $("mon-enabled").addEventListener("change", (e) => {
      const checked = e.target.checked;
      cfg.monitor.enabled = checked;
      saveConfig(cfg);
      $("charts").style.display = checked ? "grid" : "none";
    });
    $("mon-interval").addEventListener("input", (e) => {
      cfg.monitor.interval = clamp(parseInt(e.target.value, 10) || 2e3, 500, 1e4);
      saveConfig(cfg);
      restartStatusTimer();
    });
    $("go").addEventListener("click", () => {
      void goLive();
    });
    $("stop").addEventListener("click", () => {
      void stopAll();
    });
    $("hls").addEventListener("click", watchHls);
    $("copy").addEventListener("click", () => {
      void copyUrlToClipboard(viewers == null ? void 0 : viewers.whep, "copy", "复制 WHEP");
    });
    $("copy-srt-pub").addEventListener("click", () => {
      void copyUrlToClipboard(viewers == null ? void 0 : viewers.srtPublish, "copy-srt-pub", "复制 SRT 推流");
    });
    $("copy-srt-read").addEventListener("click", () => {
      void copyUrlToClipboard(viewers == null ? void 0 : viewers.srtRead, "copy-srt-read", "复制 SRT 拉流");
    });
    $("mtx-check").addEventListener("click", async () => {
      show(await checkMtx());
    });
    $("mtx-start").addEventListener("click", async () => {
      $("mtx-detail").textContent = "正在启动流服务…";
      try {
        const value = await call("mediamtx.start");
        renderMtx((value == null ? void 0 : value.status) ?? null);
        note("流服务已就绪，点「开播」即可推流", false);
        await refreshViewers();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        $("mtx-detail").textContent = msg.slice(0, 160);
        note("流服务启动失败", true);
      }
    });
    const syncQuickPresetChips = (activeKey) => {
      el.querySelectorAll("button[data-quick-preset]").forEach((b) => {
        b.classList.toggle("active", b.dataset.quickPreset === activeKey);
      });
    };
    el.querySelectorAll("button[data-quick-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        var _a2, _b2;
        const key = btn.dataset.quickPreset ?? "";
        cfg.transcodeMode = "preset";
        if (key === "smooth") {
          cfg.selectedPreset = "720p";
          cfg = applyPreset(cfg, "720p");
          cfg.loop = false;
          cfg.record.enabled = false;
        } else if (key === "hd-rec") {
          cfg.selectedPreset = "1080p";
          cfg = applyPreset(cfg, "1080p");
          cfg.loop = false;
          cfg.record.enabled = true;
        } else if (key === "uhd-4k") {
          cfg.selectedPreset = "4k-hevc";
          cfg = applyPreset(cfg, "4k-hevc");
          cfg.loop = false;
          cfg.autoProxy = true;
        } else if (key === "loop-test") {
          cfg.selectedPreset = "480p";
          cfg = applyPreset(cfg, "480p");
          cfg.loop = true;
          cfg.record.enabled = false;
        }
        loopIntent = cfg.loop;
        $("loop").checked = cfg.loop;
        syncAutoProxyCheckboxes(cfg.autoProxy);
        const recChk = el.querySelector("#rec-enabled");
        if (recChk) recChk.checked = cfg.record.enabled;
        (_a2 = el.querySelector("#studio-rec-pill")) == null ? void 0 : _a2.classList.toggle("active", cfg.record.enabled);
        saveConfig(cfg);
        renderTranscodePanel(el, cfg);
        syncCustomInputs();
        syncQuickPresetChips(key);
        note(`已应用快捷预设：${((_b2 = btn.textContent) == null ? void 0 : _b2.trim()) ?? key}`, false);
      });
    });
    const offWatch = ctx.on("xmedia:watch", ({ path }) => {
      if (!path) return;
      const matched = lastPoolRows.find((r) => {
        var _a2;
        return poolPathOf(r) === path || ((_a2 = r.viewers) == null ? void 0 : _a2.path) === path;
      });
      if (matched) {
        currentJobId = matched.jobId ?? null;
        currentJobKind = matched.kind === "compose" ? "compose" : matched.kind === "external" ? "external" : "publish";
      } else {
        currentJobId = null;
        currentJobKind = "external";
      }
      renderStreamPills();
      if (statusTimer === null && cfg.monitor.enabled) {
        statusTimer = setVisibleInterval(() => {
          void refreshPublish();
        }, cfg.monitor.interval);
      }
      void (async () => {
        await watch(path);
        await refreshPublish();
      })();
    });
    const offUseInput = ctx.on("xmedia:use-input", ({ input, path, autoStart }) => {
      if (typeof input === "string" && input.trim() !== "") {
        cfg.input = input.trim();
        $("input").value = cfg.input;
      }
      if (typeof path === "string" && path.trim() !== "") {
        cfg.path = path.trim();
        $("path").value = cfg.path;
      }
      saveConfig(cfg);
      note(`已载入输入源：${cfg.input}，点「▶ 开播」即可推流`, false);
      if (autoStart) void goLive();
    });
    const drawer = el.querySelector("#studio-settings-drawer");
    $("studio-settings-btn").addEventListener("click", () => {
      drawer == null ? void 0 : drawer.classList.add("open");
    });
    $("studio-settings-close").addEventListener("click", () => {
      drawer == null ? void 0 : drawer.classList.remove("open");
    });
    drawer == null ? void 0 : drawer.addEventListener("click", (e) => {
      if (e.target === drawer) drawer.classList.remove("open");
    });
    const ovQuickToggle = $("studio-ov-quick-toggle");
    ovQuickToggle.addEventListener("click", () => {
      if (!cfg.overlay.enabled) {
        cfg.overlay.enabled = true;
        cfg.overlay.visible = true;
      } else {
        cfg.overlay.visible = !cfg.overlay.visible;
      }
      saveConfig(cfg);
      ovQuickToggle.classList.toggle("active", cfg.overlay.enabled && cfg.overlay.visible);
      overlayCtrl.renderOverlayPanel(cfg);
      updateRightCount();
      void overlayCtrl.pushOverlayCommand("visible", { visible: cfg.overlay.visible });
    });
    el.querySelectorAll("button[data-studio-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.studioMode ?? "live";
        el.querySelectorAll("button[data-studio-mode]").forEach((b) => {
          b.classList.toggle("active", b.dataset.studioMode === mode);
        });
        $("studio-pane-monitor").style.display = mode === "monitor" ? "" : "none";
        $("studio-pane-urls").style.display = mode === "urls" ? "" : "none";
        $("studio-pane-tips").style.display = mode === "tips" ? "" : "none";
        if (mode === "monitor") requestAnimationFrame(monitor.resizeAllCharts);
      });
    });
    el.querySelectorAll("button[data-studio-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const viewId = btn.dataset.studioJump;
        if (viewId) ctx.activate(viewId);
      });
    });
    el.querySelectorAll("button[data-right-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.rightTab ?? "overlay";
        rightTab = tab;
        el.querySelectorAll("button[data-right-tab]").forEach((b) => {
          b.classList.toggle("active", b.dataset.rightTab === tab);
        });
        $("studio-tab-overlay").style.display = tab === "overlay" ? "" : "none";
        $("studio-tab-channels").style.display = tab === "channels" ? "" : "none";
        $("studio-tab-pool").style.display = tab === "pool" ? "" : "none";
        $("studio-tab-events").style.display = tab === "events" ? "" : "none";
        updateRightCount();
      });
    });
    $("studio-tl-10m").addEventListener("click", () => {
      tlWindowMin = 10;
      $("studio-tl-10m").classList.add("primary");
      $("studio-tl-30m").classList.remove("primary");
      renderTimeline();
    });
    $("studio-tl-30m").addEventListener("click", () => {
      tlWindowMin = 30;
      $("studio-tl-30m").classList.add("primary");
      $("studio-tl-10m").classList.remove("primary");
      renderTimeline();
    });
    $("studio-tl-clear").addEventListener("click", () => {
      studioEvents = [];
      renderTimeline();
    });
    $("studio-events-clear").addEventListener("click", () => {
      systemEvents = [];
      renderEventsList();
      updateRightCount();
    });
    el.querySelectorAll("button[data-tl-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.tlAction ?? "";
        if (act === "blue+1") {
          cfg.overlay = adjustOverlayScore(cfg.overlay, "blue", 1);
          saveConfig(cfg);
          overlayCtrl.renderOverlayPanel(cfg);
          pushStudioEvent("score", "SCORE", `${cfg.overlay.blueTeam} +1 (${cfg.overlay.blueScore}:${cfg.overlay.redScore})`, cfg.overlay.matchTitle);
          void overlayCtrl.pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
        } else if (act === "red+1") {
          cfg.overlay = adjustOverlayScore(cfg.overlay, "red", 1);
          saveConfig(cfg);
          overlayCtrl.renderOverlayPanel(cfg);
          pushStudioEvent("score", "SCORE", `${cfg.overlay.redTeam} +1 (${cfg.overlay.blueScore}:${cfg.overlay.redScore})`, cfg.overlay.matchTitle);
          void overlayCtrl.pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
        } else if (act === "toggle-vis") {
          cfg.overlay.visible = !cfg.overlay.visible;
          saveConfig(cfg);
          ovQuickToggle.classList.toggle("active", cfg.overlay.enabled && cfg.overlay.visible);
          overlayCtrl.renderOverlayPanel(cfg);
          updateRightCount();
          void overlayCtrl.pushOverlayCommand("visible", { visible: cfg.overlay.visible });
        } else if (act === "push-data") {
          void overlayCtrl.pushOverlayCommand("data", buildOverlayDataPayload(cfg.overlay));
        } else if (act === "play-anim") {
          cfg.overlay.visible = true;
          saveConfig(cfg);
          ovQuickToggle.classList.toggle("active", cfg.overlay.enabled && cfg.overlay.visible);
          void overlayCtrl.pushOverlayCommand("action", { action: "play" });
        } else if (act === "stop-anim") {
          cfg.overlay.visible = false;
          saveConfig(cfg);
          ovQuickToggle.classList.toggle("active", cfg.overlay.enabled && cfg.overlay.visible);
          void overlayCtrl.pushOverlayCommand("action", { action: "stop" });
        } else if (act === "bookmark") {
          pushStudioEvent("bookmark", "MARK", "人工打点标记", `${(viewers == null ? void 0 : viewers.path) || "主画面"} · ${cfg.overlay.blueScore}:${cfg.overlay.redScore}`);
        } else if (act === "toggle-rec") {
          cfg.record.enabled = !cfg.record.enabled;
          saveConfig(cfg);
          void syncLiveRecording(cfg.record.enabled);
          pushStudioEvent("record", "REC", cfg.record.enabled ? "已开启录制" : "已关闭录制", cfg.record.format);
        }
      });
    });
    $("studio-refresh-pool").addEventListener("click", () => {
      void refreshPool();
    });
    $("studio-stream-pills").addEventListener("click", (e) => {
      var _a2;
      const pill = (_a2 = e.target) == null ? void 0 : _a2.closest("button[data-stream-path]");
      if (!pill) return;
      const watchPath = pill.dataset.streamPath ?? "";
      const jobId = pill.dataset.streamJob ?? "";
      const isRunning = pill.dataset.streamRunning === "1";
      if (!watchPath || watchPath === "—") return;
      currentJobId = jobId || null;
      currentJobKind = pill.dataset.streamKind === "compose" ? "compose" : pill.dataset.streamKind === "external" ? "external" : "publish";
      renderStreamPills();
      void (async () => {
        const v = await call("xmedia.publish.viewers", { path: watchPath });
        if (v && !v.error) {
          viewers = v;
          renderUrls();
        }
        if (!isRunning) {
          wantPlaying = false;
          if (statusTimer !== null) {
            statusTimer.dispose();
            statusTimer = null;
          }
          stopViewer();
          setBadge("未就绪", "cancel");
          $("live-progress").style.width = "0%";
          $("live-metric").textContent = `${watchPath} · 未就绪`;
          $("stop").style.display = "none";
          note(`${watchPath} 当前未就绪或已结束，无可用画面。`, false);
          return;
        }
        if (statusTimer === null && cfg.monitor.enabled) {
          statusTimer = setVisibleInterval(() => {
            void refreshPublish();
          }, cfg.monitor.interval);
        }
        await watch(watchPath);
        await refreshPublish();
      })();
    });
    const updateTlClock = () => {
      const clk = el.querySelector("#studio-tl-clock");
      if (clk) clk.textContent = fmtClock(Date.now());
    };
    updateTlClock();
    const clockTimer = setVisibleInterval(updateTlClock, 1e3);
    toggleWatermarkPanel();
    syncCustomInputs();
    monitor.initCharts();
    renderTimeline();
    renderEventsList();
    renderStreamPills();
    updateRightCount();
    const isLiveVisible = () => {
      var _a2;
      return document.visibilityState === "visible" && ((_a2 = ctx.activeView) == null ? void 0 : _a2.call(ctx)) === "live";
    };
    const ensureActivePlayback = () => {
      var _a2, _b2;
      if (watchingBusy || !wantPlaying || !(viewers == null ? void 0 : viewers.path)) return;
      const video = el.querySelector("#video");
      if (whep) {
        const st = (_a2 = whep.pc) == null ? void 0 : _a2.connectionState;
        const ice = (_b2 = whep.pc) == null ? void 0 : _b2.iceConnectionState;
        if (st === "failed" || st === "closed" || st === "disconnected" || ice === "failed" || ice === "closed" || ice === "disconnected") {
          void watch(viewers.path);
          return;
        }
        if (video && video.paused && video.srcObject) {
          void video.play().catch(() => {
            if (viewers == null ? void 0 : viewers.path) void watch(viewers.path);
          });
        }
        return;
      }
      if (hlsHandle) {
        if (video && video.paused) {
          void video.play().catch(() => void 0);
        }
        return;
      }
      if (lastMtxPaths.has(viewers.path)) {
        void watch(viewers.path);
      }
    };
    const initialize = async () => {
      await checkMtx();
      await refreshViewers();
      await refreshPool();
      syncLoopIntent();
      const status = await refreshPublish();
      if (status && !status.error && status.running) {
        if (statusTimer === null) statusTimer = setVisibleInterval(() => {
          void refreshPublish();
        }, cfg.monitor.interval);
        await watch();
      } else {
        const firstLive = lastPoolRows.find((r) => r.running);
        if (firstLive) {
          currentJobId = firstLive.jobId ?? null;
          currentJobKind = firstLive.kind === "compose" ? "compose" : firstLive.kind === "external" ? "external" : "publish";
          const watchPath = poolPathOf(firstLive);
          if (statusTimer === null && cfg.monitor.enabled) {
            statusTimer = setVisibleInterval(() => {
              void refreshPublish();
            }, cfg.monitor.interval);
          }
          renderStreamPills();
          if (watchPath && watchPath !== "—") {
            const v = await call("xmedia.publish.viewers", { path: watchPath });
            if (v && !v.error) {
              viewers = v;
              renderUrls();
            }
            await watch(watchPath);
            await refreshPublish();
          }
        }
      }
      if (unmounted) return;
      mtxPollTimer = setVisibleInterval(() => {
        if (isLiveVisible()) void checkMtx();
      }, 5e3, { catchUpOnVisible: false });
      poolPollTimer = setVisibleInterval(() => {
        if (isLiveVisible()) void refreshPool();
      }, 2500, { catchUpOnVisible: false });
      offViewActivated = ctx.on("xmedia:view-activated", ({ id }) => {
        if (id === "live") {
          void checkMtx();
          void refreshPool();
          requestAnimationFrame(() => {
            monitor.resizeAllCharts();
            ensureActivePlayback();
          });
        }
      });
      document.addEventListener("visibilitychange", onVisibilityChange);
    };
    let unmounted = false;
    let mtxPollTimer = null;
    let poolPollTimer = null;
    let offViewActivated = null;
    const onVisibilityChange = () => {
      if (isLiveVisible()) {
        void checkMtx();
        void refreshPool();
        ensureActivePlayback();
      }
    };
    void initialize();
    el.__liveCleanup = () => {
      unmounted = true;
      watchSeq += 1;
      wantPlaying = false;
      stopViewer();
      clockTimer.dispose();
      mtxPollTimer == null ? void 0 : mtxPollTimer.dispose();
      mtxPollTimer = null;
      poolPollTimer == null ? void 0 : poolPollTimer.dispose();
      poolPollTimer = null;
      if (statusTimer !== null) {
        statusTimer.dispose();
        statusTimer = null;
      }
      offWatch();
      offUseInput();
      offViewActivated == null ? void 0 : offViewActivated();
      offViewActivated = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  },
  unmount(el) {
    var _a;
    (_a = el.__liveCleanup) == null ? void 0 : _a.call(el);
  }
};
export {
  plugin as default
};
