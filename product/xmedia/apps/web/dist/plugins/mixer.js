import { e as escHtml } from "../assets/agent-md-C3TdGbiK.js";
import { M as MediaSlot } from "../assets/media-slot-Cf9VXe2O.js";
import { r as resolveMultiviewPath } from "../assets/replay-tools-D2NRgFXX.js";
import "../whep.js";
import "./lib/mse.js";
import "../assets/preload-helper-BbOs9S9B.js";
import "../assets/hls-DDIHzLDG.js";
import "./lib/chain.js";
import "../assets/_lib-Bu1zt2Zh.js";
import "./lib/sync-math.js";
const VISION_LAYOUTS = [
  { id: "single", label: "单画面", inputs: 1, description: "全屏输出主 PGM 信号" },
  { id: "pip-br", label: "画中画 · 右下", inputs: 2, description: "PGM 主画 + PVW 右下小窗" },
  { id: "pip-bl", label: "画中画 · 左下", inputs: 2, description: "PGM 主画 + PVW 左下小窗" },
  { id: "pip-tr", label: "画中画 · 右上", inputs: 2, description: "PGM 主画 + PVW 右上小窗" },
  { id: "pip-tl", label: "画中画 · 左上", inputs: 2, description: "PGM 主画 + PVW 左上小窗" },
  { id: "split-2", label: "双分屏", inputs: 2, description: "PGM 与 PVW 左右并排对比" },
  { id: "quad-4", label: "四分屏", inputs: 4, description: "2×2 四路多机位同步监看/合成" }
];
const TRANSITION_KINDS = [
  { id: "cut", label: "硬切 CUT" },
  { id: "fade", label: "淡入淡出 FADE" },
  { id: "dissolve", label: "叠化 DISSOLVE" },
  { id: "wipeleft", label: "左划像 WIPE L" },
  { id: "wiperight", label: "右划像 WIPE R" }
];
const MIXER_PROXY_SUFFIX = "_proxy";
function collectReadyProxyPaths(paths) {
  const out = /* @__PURE__ */ new Set();
  for (const p of paths) {
    if (p.ready && p.name.endsWith(MIXER_PROXY_SUFFIX)) out.add(p.name);
  }
  return out;
}
function normalizeMixerSources(paths) {
  return paths.filter((p) => !p.name.endsWith(MIXER_PROXY_SUFFIX)).map((p, idx) => {
    const readers = Array.isArray(p.readers) ? p.readers.length : typeof p.readers === "number" ? p.readers : 0;
    const isReplay = p.name === "pgm-replay" || p.name.includes("replay");
    return {
      id: `cam-${idx + 1}`,
      label: isReplay ? `慢动作 (${p.name})` : `CAM ${idx + 1} · ${p.name}`,
      path: p.name,
      ready: Boolean(p.ready),
      readers,
      ...isReplay ? { isReplay: true } : {}
    };
  });
}
function createInitialMixerState(paths, outputPath = "pgm-live") {
  var _a, _b, _c, _d, _e;
  const sources = normalizeMixerSources(paths);
  const nonReplay = sources.filter((s) => !s.isReplay && s.path !== outputPath);
  const readyFirst = [...nonReplay].sort((a, b) => Number(b.ready) - Number(a.ready));
  const pgmPath = ((_a = readyFirst[0]) == null ? void 0 : _a.path) ?? ((_b = sources[0]) == null ? void 0 : _b.path) ?? "cam1";
  const pvwPath = ((_c = readyFirst[1]) == null ? void 0 : _c.path) ?? ((_d = readyFirst[0]) == null ? void 0 : _d.path) ?? ((_e = sources[1]) == null ? void 0 : _e.path) ?? pgmPath;
  return {
    sources,
    pvwPath,
    pgmPath,
    prevPgmPath: pgmPath,
    layout: "single",
    transition: "fade",
    transitionMs: 450,
    inReplay: pgmPath === "pgm-replay",
    outputPath,
    pipScale: 0.28
  };
}
function syncMixerSources(state, paths) {
  var _a, _b;
  const sources = normalizeMixerSources(paths);
  if (sources.length === 0) return { ...state, sources };
  const names = new Set(sources.map((s) => s.path));
  const nonOutput = sources.filter((s) => s.path !== state.outputPath);
  const pgmPath = names.has(state.pgmPath) ? state.pgmPath : ((_a = nonOutput[0]) == null ? void 0 : _a.path) ?? sources[0].path;
  const pvwPath = names.has(state.pvwPath) ? state.pvwPath : ((_b = nonOutput.find((s) => s.path !== pgmPath)) == null ? void 0 : _b.path) ?? pgmPath;
  return {
    ...state,
    sources,
    pgmPath,
    pvwPath
  };
}
function selectPreview(state, path) {
  if (!path) return state;
  return { ...state, pvwPath: path };
}
function takePreviewToProgram(state) {
  if (!state.pvwPath || state.pvwPath === state.pgmPath) return state;
  return {
    ...state,
    prevPgmPath: state.pgmPath,
    pgmPath: state.pvwPath,
    pvwPath: state.pgmPath,
    inReplay: state.pvwPath === "pgm-replay" || state.pvwPath.includes("replay")
  };
}
function cutDirectlyToProgram(state, path) {
  if (!path || path === state.pgmPath) return state;
  return {
    ...state,
    prevPgmPath: state.pgmPath,
    pgmPath: path,
    inReplay: path === "pgm-replay" || path.includes("replay")
  };
}
function cutToReplay(state, replayPath = "pgm-replay") {
  if (state.inReplay && state.pgmPath === replayPath) return state;
  return {
    ...state,
    prevPgmPath: state.inReplay ? state.prevPgmPath : state.pgmPath,
    pgmPath: replayPath,
    inReplay: true
  };
}
function returnFromReplay(state) {
  if (!state.inReplay) return state;
  const target = state.prevPgmPath || state.pvwPath;
  return {
    ...state,
    pgmPath: target,
    inReplay: false
  };
}
function buildVisionFilterComplex(layout, width = 1920, height = 1080, opts = {}) {
  const w = Math.max(320, Math.round(width / 2) * 2);
  const h = Math.max(180, Math.round(height / 2) * 2);
  if (layout === "single") {
    return `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[vout]`;
  }
  if (layout === "split-2") {
    const halfW = Math.round(w / 4) * 2;
    return [
      `[0:v]scale=${halfW}:${h}:force_original_aspect_ratio=decrease,pad=${halfW}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[v0]`,
      `[1:v]scale=${halfW}:${h}:force_original_aspect_ratio=decrease,pad=${halfW}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[v1]`,
      `[v0][v1]hstack=inputs=2[vout]`
    ].join(";");
  }
  if (layout === "quad-4") {
    const qw = Math.round(w / 4) * 2;
    const qh = Math.round(h / 4) * 2;
    return [
      `[0:v]scale=${qw}:${qh}:force_original_aspect_ratio=decrease,pad=${qw}:${qh}:(ow-iw)/2:(oh-ih)/2,setsar=1[q0]`,
      `[1:v]scale=${qw}:${qh}:force_original_aspect_ratio=decrease,pad=${qw}:${qh}:(ow-iw)/2:(oh-ih)/2,setsar=1[q1]`,
      `[2:v]scale=${qw}:${qh}:force_original_aspect_ratio=decrease,pad=${qw}:${qh}:(ow-iw)/2:(oh-ih)/2,setsar=1[q2]`,
      `[3:v]scale=${qw}:${qh}:force_original_aspect_ratio=decrease,pad=${qw}:${qh}:(ow-iw)/2:(oh-ih)/2,setsar=1[q3]`,
      `[q0][q1][q2][q3]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0[vout]`
    ].join(";");
  }
  const scale = Math.min(0.45, Math.max(0.18, opts.pipScale ?? 0.28));
  const pipW = Math.round(w * scale / 2) * 2;
  const pipH = Math.round(h * scale / 2) * 2;
  const margin = Math.max(0, Math.round(opts.marginPx ?? 28));
  const border = Math.max(0, Math.round(opts.borderPx ?? 3));
  const borderColor = opts.borderColor ?? "0x00d4ff";
  const posMap = {
    "pip-br": `W-w-${margin}:H-h-${margin}`,
    "pip-bl": `${margin}:H-h-${margin}`,
    "pip-tr": `W-w-${margin}:${margin}`,
    "pip-tl": `${margin}:${margin}`
  };
  const pos = posMap[layout];
  const pipPad = border > 0 ? `,pad=${pipW + border * 2}:${pipH + border * 2}:${border}:${border}:${borderColor}` : "";
  return [
    `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[bg]`,
    `[1:v]scale=${pipW}:${pipH}:force_original_aspect_ratio=decrease,pad=${pipW}:${pipH}:(ow-iw)/2:(oh-ih)/2${pipPad},setsar=1[pip]`,
    `[bg][pip]overlay=${pos}:shortest=1[vout]`
  ].join(";");
}
function resolveCompositeInputs(state) {
  var _a;
  const meta = VISION_LAYOUTS.find((l) => l.id === state.layout);
  const needed = (meta == null ? void 0 : meta.inputs) ?? 1;
  const pgm = state.pgmPath || ((_a = state.sources[0]) == null ? void 0 : _a.path) || "cam1";
  const pvw = state.pvwPath || pgm;
  const ordered = [pgm];
  if (needed >= 2) ordered.push(pvw);
  if (needed > 2) {
    for (const s of state.sources) {
      if (ordered.length >= needed) break;
      if (s.path !== state.outputPath && !ordered.includes(s.path)) {
        ordered.push(s.path);
      }
    }
    while (ordered.length < needed) {
      ordered.push(ordered[ordered.length % Math.max(1, ordered.length)] ?? pgm);
    }
  }
  return ordered.slice(0, needed);
}
const OBS_OP = {
  Hello: 0,
  Identify: 1,
  Identified: 2,
  Reidentify: 3,
  Event: 5,
  Request: 6,
  RequestResponse: 7
};
function buildObsIdentify(authentication) {
  const d = { rpcVersion: 1 };
  if (authentication) d["authentication"] = authentication;
  return { op: OBS_OP.Identify, d };
}
function buildObsRequest(requestType, requestData, requestId = `xm-${Date.now()}`) {
  const d = { requestType, requestId };
  if (requestData) d["requestData"] = requestData;
  return { op: OBS_OP.Request, d };
}
function parseObsMessage(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed.op !== "number" || !parsed.d || typeof parsed.d !== "object") {
      return null;
    }
    return { op: parsed.op, d: parsed.d };
  } catch {
    return null;
  }
}
async function sha256Base64(text) {
  const buf = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const bytes = new Uint8Array(digest);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
async function computeObsAuthChallenge(password, salt, challenge) {
  const secret = await sha256Base64(password + salt);
  return sha256Base64(secret + challenge);
}
const LOUDNESS_STANDARDS = {
  "ebu-r128": {
    id: "ebu-r128",
    label: "EBU R128 广电 (-23 LUFS)",
    targetLufs: -23,
    toleranceLu: 1,
    maxTruePeakDbtp: -1
  },
  streaming: {
    id: "streaming",
    label: "流媒体 / YouTube (-14 LUFS)",
    targetLufs: -14,
    toleranceLu: 1.5,
    maxTruePeakDbtp: -1
  },
  "atsc-a85": {
    id: "atsc-a85",
    label: "ATSC A/85 美标 (-24 LUFS)",
    targetLufs: -24,
    toleranceLu: 2,
    maxTruePeakDbtp: -2
  }
};
const MIN_DB = -96;
const FADER_MIN_DB = -60;
const FADER_MAX_DB = 12;
function gainDbToLinear(db) {
  if (!Number.isFinite(db) || db <= FADER_MIN_DB) return 0;
  const clamped = Math.min(FADER_MAX_DB, db);
  return Math.pow(10, clamped / 20);
}
function linearToDb(linear) {
  if (!Number.isFinite(linear) || linear <= 0) return MIN_DB;
  const db = 20 * Math.log10(linear);
  return Math.max(MIN_DB, db);
}
function computeRmsDb(samples) {
  if (samples.length === 0) return MIN_DB;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i] ?? 0;
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return linearToDb(rms);
}
function computeTruePeakDbtp(samples) {
  const n = samples.length;
  if (n === 0) return MIN_DB;
  let maxAbs = 0;
  for (let i = 0; i < n; i += 1) {
    const cur = samples[i] ?? 0;
    const absCur = Math.abs(cur);
    if (absCur > maxAbs) maxAbs = absCur;
    if (i > 0 && i < n - 2) {
      const s0 = samples[i - 1] ?? 0;
      const s1 = cur;
      const s2 = samples[i + 1] ?? 0;
      const s3 = samples[i + 2] ?? 0;
      const mid = Math.abs((-s0 + 9 * s1 + 9 * s2 - s3) / 16);
      if (mid > maxAbs) maxAbs = mid;
    }
  }
  return linearToDb(maxAbs);
}
function computeMomentaryLufs(left, right) {
  if (left.length === 0) return MIN_DB;
  let sumL = 0;
  for (let i = 0; i < left.length; i += 1) {
    const s = left[i] ?? 0;
    sumL += s * s;
  }
  const meanL = sumL / left.length;
  let meanR = meanL;
  const energy = meanL + meanR;
  if (energy <= 1e-12) return MIN_DB;
  return Math.max(MIN_DB, -0.691 + 10 * Math.log10(energy));
}
function classifyLoudnessZone(lufs, peakDbtp, standardId = "ebu-r128") {
  const std = LOUDNESS_STANDARDS[standardId];
  if (peakDbtp > std.maxTruePeakDbtp || lufs > std.targetLufs + std.toleranceLu + 3) {
    return "clip";
  }
  if (lufs > std.targetLufs + std.toleranceLu) {
    return "hot";
  }
  if (lufs < std.targetLufs - std.toleranceLu - 8) {
    return "quiet";
  }
  return "ok";
}
function resolveEffectiveChannelGain(strip, allStrips, activePgmPath) {
  if (strip.muted) return 0;
  const anySolo = allStrips.some((s) => s.solo);
  if (anySolo && !strip.solo) return 0;
  if (strip.afv && strip.sourcePath && activePgmPath && strip.sourcePath !== activePgmPath) {
    return 0;
  }
  return gainDbToLinear(strip.gainDb);
}
function createDefaultAudioStrips(paths) {
  const list = paths.length > 0 ? paths.slice(0, 6) : ["cam1", "cam2", "pgm-replay"];
  return list.map((p, idx) => ({
    id: `ch-${idx + 1}`,
    label: p === "pgm-replay" ? "慢动作音轨" : `CH ${idx + 1} · ${p}`,
    sourcePath: p,
    gainDb: 0,
    pan: 0,
    muted: false,
    solo: false,
    afv: p !== "pgm-replay",
    peakDb: MIN_DB,
    rmsDb: MIN_DB
  }));
}
function formatDb(db) {
  if (!Number.isFinite(db) || db <= FADER_MIN_DB) return "-∞ dB";
  return `${db >= 0 ? "+" : ""}${db.toFixed(1)} dB`;
}
function formatLufs(lufs) {
  if (!Number.isFinite(lufs) || lufs <= -70) return "-∞ LUFS";
  return `${lufs.toFixed(1)} LUFS`;
}
const LUFS_WORKLET_CODE = `
class XMediaLufsProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // ITU-R BS.1770-4 K-weighting stage 1 (high-shelf +4dB) & stage 2 (high-pass 38Hz) at 48kHz
    this.b1 = [1.53512485958697, -2.69169618940638, 1.19839281085285];
    this.a1 = [1.0, -1.69065929318241, 0.73248077421585];
    this.b2 = [1.0, -2.0, 1.0];
    this.a2 = [1.0, -1.99004745483398, 0.99007225036621];
    this.z1 = [[0, 0], [0, 0]];
    this.z2 = [[0, 0], [0, 0]];
    this.blockSamples = Math.max(128, Math.round(sampleRate * 0.1)); // 100ms hops
    this.accL = 0;
    this.accR = 0;
    this.accCount = 0;
    this.ring = []; // up to 30 blocks (3.0s)
    this.intSum = 0;
    this.intCount = 0;
    this.peak = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.type === 'reset') {
        this.ring = [];
        this.intSum = 0;
        this.intCount = 0;
        this.peak = 0;
      }
    };
  }
  filterSample(x, ch) {
    const s1 = this.z1[ch];
    const y1 = this.b1[0] * x + s1[0];
    s1[0] = this.b1[1] * x - this.a1[1] * y1 + s1[1];
    s1[1] = this.b1[2] * x - this.a1[2] * y1;
    const s2 = this.z2[ch];
    const y2 = this.b2[0] * y1 + s2[0];
    s2[0] = this.b2[1] * y1 - this.a2[1] * y2 + s2[1];
    s2[1] = this.b2[2] * y1 - this.a2[2] * y2;
    return y2;
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;
    const chL = input[0];
    const chR = input[1] || chL;
    for (let i = 0; i < chL.length; i += 1) {
      const sl = chL[i] || 0;
      const sr = chR[i] || 0;
      if (output && output[0]) output[0][i] = sl;
      if (output && output[1]) output[1][i] = sr;
      const a = Math.max(Math.abs(sl), Math.abs(sr));
      if (a > this.peak) this.peak = a;
      const kl = this.filterSample(sl, 0);
      const kr = this.filterSample(sr, 1);
      this.accL += kl * kl;
      this.accR += kr * kr;
      this.accCount += 1;
      if (this.accCount >= this.blockSamples) {
        const blockEnergy = (this.accL + this.accR) / this.accCount;
        this.ring.push(blockEnergy);
        if (this.ring.length > 30) this.ring.shift();
        const mBlocks = this.ring.slice(-4);
        const mMean = mBlocks.reduce((a, b) => a + b, 0) / mBlocks.length;
        const sMean = this.ring.reduce((a, b) => a + b, 0) / this.ring.length;
        const mLufs = mMean > 1e-12 ? -0.691 + 10 * Math.log10(mMean) : -96;
        const sLufs = sMean > 1e-12 ? -0.691 + 10 * Math.log10(sMean) : -96;
        // BS.1770 absolute gate at -70 LUFS
        if (mLufs > -70) {
          this.intSum += mMean;
          this.intCount += 1;
        }
        const iLufs = this.intCount > 0 ? -0.691 + 10 * Math.log10(this.intSum / this.intCount) : -96;
        const peakDb = this.peak > 1e-6 ? 20 * Math.log10(this.peak) : -96;
        this.port.postMessage({
          momentaryLufs: mLufs,
          shortTermLufs: sLufs,
          integratedLufs: iLufs,
          truePeakDbtp: peakDb,
        });
        this.accL = 0;
        this.accR = 0;
        this.accCount = 0;
        this.peak *= 0.82;
      }
    }
    return true;
  }
}
registerProcessor('xmedia-lufs-processor', XMediaLufsProcessor);
`;
const MIXER_STYLES = `
#view-mixer .xm-mx-wrap { display:flex; flex-direction:column; gap:12px; }
#view-mixer .xm-mx-head { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px; }
#view-mixer .xm-mx-tally { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:12px; }
#view-mixer .xm-mx-pill { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; font-weight:600; font-family:var(--xm-mono, monospace); font-size:11px; border:1px solid var(--xm-border); background:var(--xm-surface-2); }
#view-mixer .xm-mx-pill.pvw { border-color:rgba(34,197,94,.45); color:#22c55e; background:rgba(34,197,94,.08); }
#view-mixer .xm-mx-pill.pgm { border-color:rgba(239,68,68,.55); color:#ef4444; background:rgba(239,68,68,.1); }
#view-mixer .xm-mx-pill.replay { border-color:rgba(245,158,11,.55); color:#f59e0b; background:rgba(245,158,11,.12); }
#view-mixer .xm-mx-feedback { display:none; padding:7px 12px; border-radius:8px; font-size:12px; border:1px solid var(--xm-border); background:var(--xm-surface-2); color:var(--xm-text); }
#view-mixer .xm-mx-feedback.show { display:block; }
#view-mixer .xm-mx-feedback.ok { border-color:rgba(34,197,94,.45); background:rgba(34,197,94,.08); color:#22c55e; }
#view-mixer .xm-mx-feedback.warn { border-color:rgba(245,158,11,.5); background:rgba(245,158,11,.1); color:#f59e0b; }

#view-mixer .xm-mx-tabs { display:inline-flex; gap:4px; padding:4px; border-radius:10px; background:var(--xm-surface-2); border:1px solid var(--xm-border); align-self:flex-start; }
#view-mixer .xm-mx-tab { border:none; background:transparent; color:var(--xm-muted); padding:6px 14px; border-radius:7px; font-size:12px; font-weight:600; cursor:pointer; transition:all .15s; }
#view-mixer .xm-mx-tab.active { background:var(--xm-accent); color:#fff; }

#view-mixer .xm-mx-pane { display:none; flex-direction:column; gap:12px; }
#view-mixer .xm-mx-pane.active { display:flex; }

#view-mixer .xm-mx-monitors { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px; }
@media (max-width: 960px) { #view-mixer .xm-mx-monitors { grid-template-columns:1fr; } }

#view-mixer .xm-mx-mon { position:relative; border-radius:12px; overflow:hidden; background:#090b10; border:2px solid var(--xm-border); display:flex; flex-direction:column; }
#view-mixer .xm-mx-mon.pvw { border-color:#22c55e; box-shadow:0 0 0 1px rgba(34,197,94,.25); }
#view-mixer .xm-mx-mon.pgm { border-color:#ef4444; box-shadow:0 0 0 1px rgba(239,68,68,.28); }
#view-mixer .xm-mx-mon-bar { display:flex; align-items:center; justify-content:space-between; padding:6px 10px; background:rgba(15,18,26,.92); font-size:12px; color:#e5e7eb; border-bottom:1px solid rgba(255,255,255,.08); }
#view-mixer .xm-mx-mon-tag { font-weight:700; letter-spacing:.04em; padding:2px 7px; border-radius:4px; font-size:11px; }
#view-mixer .xm-mx-mon.pvw .xm-mx-mon-tag { background:#16a34a; color:#fff; }
#view-mixer .xm-mx-mon.pgm .xm-mx-mon-tag { background:#dc2626; color:#fff; }
#view-mixer .xm-mx-stage { position:relative; aspect-ratio:16/9; background:#05070c; display:flex; align-items:center; justify-content:center; overflow:hidden; }
#view-mixer .xm-mx-stage video { width:100%; height:100%; object-fit:contain; display:block; }
#view-mixer .xm-mx-empty { color:#64748b; font-size:12px; text-align:center; padding:12px; }
#view-mixer .xm-mx-pip-ghost { position:absolute; width:28%; aspect-ratio:16/9; border:2px dashed #38bdf8; background:rgba(56,189,248,.14); border-radius:4px; pointer-events:none; display:none; align-items:center; justify-content:center; font-size:10px; font-weight:700; color:#e0f2fe; }
#view-mixer .xm-mx-pip-ghost.show { display:flex; }

#view-mixer .xm-mx-ctrl { display:grid; grid-template-columns:1.2fr 1fr 1.2fr; gap:12px; align-items:center; }
@media (max-width: 1080px) { #view-mixer .xm-mx-ctrl { grid-template-columns:1fr; } }
#view-mixer .xm-mx-btn-row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
#view-mixer .xm-mx-cut { background:#dc2626; color:#fff; border-color:#dc2626; font-weight:700; min-width:96px; }
#view-mixer .xm-mx-auto { background:#2563eb; color:#fff; border-color:#2563eb; font-weight:700; min-width:110px; }
#view-mixer .xm-mx-tbar { display:flex; flex-direction:column; gap:4px; }
#view-mixer .xm-mx-tbar input[type=range] { width:100%; accent-color:var(--xm-accent); }

#view-mixer .xm-mx-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(195px, 1fr)); gap:10px; }
#view-mixer .xm-mx-src { padding:10px 12px; border-radius:10px; border:1px solid var(--xm-border); background:var(--xm-surface-2); display:flex; flex-direction:column; gap:8px; cursor:pointer; transition:border-color .15s, transform .1s; }
#view-mixer .xm-mx-src:hover { border-color:var(--xm-accent); }
#view-mixer .xm-mx-src.is-pvw { border-color:#22c55e; box-shadow:inset 0 0 0 1px rgba(34,197,94,.4); }
#view-mixer .xm-mx-src.is-pgm { border-color:#ef4444; box-shadow:inset 0 0 0 1px rgba(239,68,68,.5); }
#view-mixer .xm-mx-src-top { display:flex; align-items:center; justify-content:space-between; gap:6px; font-size:12px; font-weight:600; }
#view-mixer .xm-mx-src-meta { font-size:11px; color:var(--xm-muted); display:flex; justify-content:space-between; }

#view-mixer .xm-mx-layouts { display:flex; flex-wrap:wrap; gap:6px; }
#view-mixer .xm-mx-layout-btn { padding:5px 10px; font-size:12px; border-radius:7px; border:1px solid var(--xm-border); background:var(--xm-surface-2); color:var(--xm-text); cursor:pointer; }
#view-mixer .xm-mx-layout-btn.active { border-color:var(--xm-accent); background:rgba(59,130,246,.16); color:var(--xm-accent); font-weight:600; }
#view-mixer .xm-mx-code { font-family:var(--xm-mono, monospace); font-size:11px; background:var(--xm-surface-2); border:1px solid var(--xm-border); border-radius:8px; padding:8px 10px; overflow-x:auto; white-space:pre-wrap; word-break:break-all; color:var(--xm-text); }

/* Audio Mixer & LUFS */
#view-mixer .xm-au-top { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:10px; }
@media (max-width: 820px) { #view-mixer .xm-au-top { grid-template-columns:repeat(2, minmax(0, 1fr)); } }
#view-mixer .xm-au-kpi { padding:10px 12px; border-radius:10px; border:1px solid var(--xm-border); background:var(--xm-surface-2); display:flex; flex-direction:column; gap:4px; }
#view-mixer .xm-au-kpi-lbl { font-size:11px; color:var(--xm-muted); }
#view-mixer .xm-au-kpi-val { font-family:var(--xm-mono, monospace); font-size:18px; font-weight:700; }
#view-mixer .xm-au-zone-ok { color:#22c55e; }
#view-mixer .xm-au-zone-hot { color:#f59e0b; }
#view-mixer .xm-au-zone-clip { color:#ef4444; }
#view-mixer .xm-au-zone-quiet { color:#64748b; }

#view-mixer .xm-au-meter-bar { height:12px; border-radius:6px; background:var(--xm-surface-2); border:1px solid var(--xm-border); overflow:hidden; position:relative; }
#view-mixer .xm-au-meter-fill { height:100%; width:0%; background:linear-gradient(90deg, #22c55e 0%, #84cc16 65%, #f59e0b 82%, #ef4444 96%); transition:width 80ms linear; }

#view-mixer .xm-au-console { display:grid; grid-template-columns:repeat(auto-fill, minmax(152px, 1fr)); gap:10px; }
#view-mixer .xm-au-strip { padding:10px; border-radius:10px; border:1px solid var(--xm-border); background:var(--xm-surface-2); display:flex; flex-direction:column; gap:8px; }
#view-mixer .xm-au-strip.is-active { border-color:rgba(34,197,94,.5); }
#view-mixer .xm-au-strip.is-muted { opacity:.72; }
#view-mixer .xm-au-strip-head { display:flex; justify-content:space-between; align-items:center; gap:4px; font-size:12px; font-weight:600; }
#view-mixer .xm-au-vbar { height:6px; border-radius:3px; background:rgba(148,163,184,.18); overflow:hidden; }
#view-mixer .xm-au-vbar > i { display:block; height:100%; width:0%; background:#22c55e; transition:width 80ms linear; }
#view-mixer .xm-au-flags { display:flex; gap:4px; }
#view-mixer .xm-au-flag { flex:1; padding:4px 0; font-size:11px; font-weight:700; border-radius:6px; border:1px solid var(--xm-border); background:transparent; color:var(--xm-muted); cursor:pointer; }
#view-mixer .xm-au-flag.on-mute { background:#dc2626; color:#fff; border-color:#dc2626; }
#view-mixer .xm-au-flag.on-solo { background:#f59e0b; color:#111827; border-color:#f59e0b; }
#view-mixer .xm-au-flag.on-afv { background:#16a34a; color:#fff; border-color:#16a34a; }

/* OBS Sync */
#view-mixer .xm-obs-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
#view-mixer .xm-obs-scenes { display:flex; flex-wrap:wrap; gap:8px; }
#view-mixer .xm-obs-scene { padding:6px 12px; border-radius:8px; border:1px solid var(--xm-border); background:var(--xm-surface-2); cursor:pointer; font-size:12px; }
#view-mixer .xm-obs-scene.pgm { border-color:#ef4444; color:#ef4444; font-weight:700; }
#view-mixer .xm-obs-scene.pvw { border-color:#22c55e; color:#22c55e; font-weight:700; }
`;
const plugin = {
  id: "mixer",
  title: "导播与调音台",
  area: "sidebar",
  group: "媒体面",
  order: 15,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="9" height="7" rx="1"/><rect x="13" y="3" width="9" height="7" rx="1"/><line x1="6" y1="14" x2="6" y2="21"/><line x1="12" y1="14" x2="12" y2="21"/><line x1="18" y1="14" x2="18" y2="21"/><circle cx="6" cy="17" r="1.5"/><circle cx="12" cy="19" r="1.5"/><circle cx="18" cy="15.5" r="1.5"/></svg>',
  mount(el, ctx) {
    if (!document.getElementById("xm-mixer-styles")) {
      const style = document.createElement("style");
      style.id = "xm-mixer-styles";
      style.textContent = MIXER_STYLES;
      document.head.appendChild(style);
    }
    el.innerHTML = `
      <div class="xm-mx-wrap">
        <div class="panel xm-mx-head">
          <div>
            <h2 style="margin:0 0 4px">导播与调音台</h2>
            <div class="xm-mx-tally" id="mx-tally-strip"></div>
          </div>
          <div class="xm-mx-btn-row">
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer" title="当存在 <path>_proxy 伴生代理流时，PVW/PGM 预监自动优先拉取低码率代理流（合成推流仍使用原始高清主路）">
              <input type="checkbox" id="mx-proxy-preview" checked /> 代理流预监 (_proxy)
            </label>
            <button type="button" id="mx-replay-btn" class="secondary">⚡ 切入慢动作 (pgm-replay)</button>
            <button type="button" id="mx-refresh-btn" class="secondary">↻ 刷新信号源</button>
          </div>
        </div>

        <div id="mx-feedback" class="xm-mx-feedback" role="status" aria-live="polite"></div>

        <div class="xm-mx-tabs" role="tablist">
          <button type="button" class="xm-mx-tab active" data-tab="vision">🎬 导播切换台</button>
          <button type="button" class="xm-mx-tab" data-tab="audio">🎚 音频调音台 & LUFS</button>
          <button type="button" class="xm-mx-tab" data-tab="obs">🔗 OBS 联动 & 输出</button>
        </div>

        <!-- TAB 1: Vision Mixer -->
        <div class="xm-mx-pane active" id="mx-pane-vision">
          <div class="xm-mx-monitors">
            <div class="xm-mx-mon pvw">
              <div class="xm-mx-mon-bar">
                <span><span class="xm-mx-mon-tag">PVW 预监</span> <strong id="mx-pvw-name">—</strong></span>
                <span id="mx-pvw-meta" style="font-family:var(--xm-mono,monospace);font-size:11px;color:#94a3b8">idle</span>
              </div>
              <div class="xm-mx-stage" id="mx-pvw-stage">
                <div class="xm-mx-empty">点击下方机位卡加载到 PVW</div>
              </div>
            </div>
            <div class="xm-mx-mon pgm">
              <div class="xm-mx-mon-bar">
                <span><span class="xm-mx-mon-tag">PGM 节目输出</span> <strong id="mx-pgm-name">—</strong></span>
                <span id="mx-pgm-meta" style="font-family:var(--xm-mono,monospace);font-size:11px;color:#94a3b8">idle</span>
              </div>
              <div class="xm-mx-stage" id="mx-pgm-stage">
                <div class="xm-mx-empty">暂无 PGM 直播信号</div>
                <div class="xm-mx-pip-ghost" id="mx-pip-ghost">PiP · PVW</div>
              </div>
            </div>
          </div>

          <div class="panel xm-mx-ctrl">
            <div class="xm-mx-btn-row">
              <button type="button" id="mx-cut-btn" class="xm-mx-cut">⚡ CUT 硬切</button>
              <button type="button" id="mx-auto-btn" class="xm-mx-auto">▶ AUTO 转场</button>
              <select id="mx-trans-kind" aria-label="转场效果"></select>
              <input id="mx-trans-ms" type="number" min="100" max="3000" step="50" value="450" style="width:76px" title="转场时长 (ms)" />
              <span style="font-size:11px;color:var(--xm-muted)">ms</span>
            </div>
            <div class="xm-mx-tbar">
              <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--xm-muted)">
                <span>T-Bar 手动推杆</span>
                <span id="mx-tbar-val">0%</span>
              </div>
              <input id="mx-tbar" type="range" min="0" max="100" value="0" />
            </div>
            <div class="xm-mx-layouts" id="mx-layouts"></div>
          </div>

          <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <h3 style="margin:0;font-size:14px">多机位信号矩阵（单击进 PVW · 双击直接切 PGM）</h3>
              <span id="mx-src-count" style="font-size:12px;color:var(--xm-muted)">0 路信号</span>
            </div>
            <div class="xm-mx-grid" id="mx-source-grid"></div>
          </div>

          <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
              <h3 style="margin:0;font-size:14px">FFmpeg 合成推流（输出至 MediaMTX）</h3>
              <div class="xm-mx-btn-row">
                <input id="mx-out-path" value="pgm-live" style="width:130px" placeholder="输出路径" />
                <select id="mx-out-res">
                  <option value="1920x1080">1080p (1920×1080)</option>
                  <option value="1280x720">720p (1280×720)</option>
                </select>
                <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px" title="保留主路音频(AAC)，适用于 RTMP/HLS/录制；WHEP 预览建议关闭">
                  <input type="checkbox" id="mx-pub-audio" /> 保留主路音频
                </label>
                <button type="button" id="mx-pub-start">▶ 启动合成推流</button>
                <button type="button" id="mx-pub-stop" class="secondary">■ 停止合成</button>
              </div>
            </div>
            <div id="mx-filter-preview" class="xm-mx-code"></div>
            <div id="mx-pub-status" style="margin-top:6px;font-size:12px;color:var(--xm-muted)">待机中 — 使用标准 FFmpeg overlay / hstack / xstack 滤镜链输出到 pgm-live</div>
          </div>
        </div>

        <!-- TAB 2: Audio Mixer & LUFS -->
        <div class="xm-mx-pane" id="mx-pane-audio">
          <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
              <div class="xm-mx-btn-row">
                <h3 style="margin:0;font-size:14px">EBU R128 / ITU-R BS.1770 响度表</h3>
                <select id="au-std-select"></select>
                <span id="au-zone-badge" class="xm-mx-pill">静音 / 待机</span>
              </div>
              <div class="xm-mx-btn-row">
                <button type="button" id="au-engine-btn">🎙 启动 Web Audio 监测</button>
                <button type="button" id="au-reset-btn" class="secondary">↺ 重置积分响度</button>
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px">
                  <input type="checkbox" id="au-limiter-chk" checked /> 真峰值限幅 (-1 dBTP)
                </label>
              </div>
            </div>

            <div class="xm-au-top">
              <div class="xm-au-kpi">
                <span class="xm-au-kpi-lbl">瞬时响度 Momentary (400ms)</span>
                <span class="xm-au-kpi-val" id="au-kpi-m">-∞ LUFS</span>
              </div>
              <div class="xm-au-kpi">
                <span class="xm-au-kpi-lbl">短期响度 Short-Term (3s)</span>
                <span class="xm-au-kpi-val" id="au-kpi-s">-∞ LUFS</span>
              </div>
              <div class="xm-au-kpi">
                <span class="xm-au-kpi-lbl">积分响度 Integrated</span>
                <span class="xm-au-kpi-val" id="au-kpi-i">-∞ LUFS</span>
              </div>
              <div class="xm-au-kpi">
                <span class="xm-au-kpi-lbl">真峰值 True Peak</span>
                <span class="xm-au-kpi-val" id="au-kpi-tp">-∞ dBTP</span>
              </div>
            </div>

            <div style="margin-top:10px">
              <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--xm-muted);margin-bottom:4px">
                <span>Master Bus 立体声电平</span>
                <span id="au-master-db">0.0 dB</span>
              </div>
              <div class="xm-au-meter-bar"><div class="xm-au-meter-fill" id="au-master-fill"></div></div>
              <div style="margin-top:8px;display:flex;align-items:center;gap:10px">
                <span style="font-size:12px;color:var(--xm-muted);min-width:74px">总控推子</span>
                <input id="au-master-fader" type="range" min="${FADER_MIN_DB}" max="${FADER_MAX_DB}" step="0.5" value="0" style="flex:1" />
              </div>
            </div>
          </div>

          <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <h3 style="margin:0;font-size:14px">多轨通道推子（支持 Mute / Solo / AFV 声画跟随）</h3>
              <span style="font-size:11px;color:var(--xm-muted)">开启 AFV 后，仅当前 PGM 画面对应音轨发声</span>
            </div>
            <div class="xm-au-console" id="au-console"></div>
          </div>
        </div>

        <!-- TAB 3: OBS WebSocket v5 Sync -->
        <div class="xm-mx-pane" id="mx-pane-obs">
          <div class="panel">
            <h3 style="margin:0 0 8px;font-size:14px">OBS Studio WebSocket v5 双向联动</h3>
            <div class="xm-obs-row">
              <input id="obs-url" value="ws://127.0.0.1:4455" style="min-width:220px" placeholder="ws://127.0.0.1:4455" />
              <input id="obs-pwd" type="password" placeholder="密码（若 OBS 未设密码可留空）" style="min-width:200px" />
              <button type="button" id="obs-conn-btn">连接 OBS</button>
              <button type="button" id="obs-disc-btn" class="secondary">断开</button>
              <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px">
                <input type="checkbox" id="obs-autosync" checked /> 切台自动同步 OBS Studio Mode
              </label>
            </div>
            <div id="obs-status" style="margin-top:8px;font-size:12px;color:var(--xm-muted)">未连接 — 在 OBS「工具 → WebSocket 服务器设置」启用 v5 接口（默认端口 4455）</div>
          </div>
          <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <h3 style="margin:0;font-size:14px">OBS 场景列表（单击设预监 · 双击切输出）</h3>
              <button type="button" id="obs-refresh-scenes" class="secondary">↻ 刷新场景</button>
            </div>
            <div id="obs-scenes" class="xm-obs-scenes">
              <span style="font-size:12px;color:var(--xm-muted)">连接 OBS 后自动加载场景列表</span>
            </div>
          </div>
        </div>
      </div>
    `;
    let state = createInitialMixerState([]);
    let endpoints = { hls: null, webrtc: null, playback: null };
    let readyProxyPaths = /* @__PURE__ */ new Set();
    let preferProxyPreview = true;
    const pvwSlot = new MediaSlot();
    const pgmSlot = new MediaSlot();
    let attachedPvw = "";
    let attachedPgm = "";
    let renderedSourceSig = "";
    let renderedObsScenesSig = "";
    let feedbackTimer = null;
    let autoTransitionTimer = null;
    let standardId = "ebu-r128";
    let strips = createDefaultAudioStrips([]);
    let masterGainDb = 0;
    let audioCtx = null;
    let stripGainNode = null;
    let stripPannerNode = null;
    let masterGainNode = null;
    let limiterNode = null;
    let workletNode = null;
    let fallbackAnalyser = null;
    let mediaElSource = null;
    let connectedVideoEl = null;
    let fallbackRaf = 0;
    let workletBlobUrl = null;
    let lastPeakEmitAt = 0;
    let metrics = {
      momentaryLufs: MIN_DB,
      shortTermLufs: MIN_DB,
      integratedLufs: MIN_DB,
      truePeakDbtp: MIN_DB,
      zone: "quiet"
    };
    const obs = {
      ws: null,
      connected: false,
      statusText: "未连接",
      scenes: [],
      currentPgm: "",
      currentPvw: "",
      autoSync: true
    };
    const q = (sel) => el.querySelector(sel);
    const notifyMixer = (msg, tone = "ok") => {
      const box = q("#mx-feedback");
      box.textContent = msg;
      box.className = `xm-mx-feedback show ${tone}`;
      if (feedbackTimer !== null) clearTimeout(feedbackTimer);
      feedbackTimer = setTimeout(() => {
        box.classList.remove("show");
      }, 3600);
    };
    el.querySelectorAll(".xm-mx-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        el.querySelectorAll(".xm-mx-tab").forEach((b) => b.classList.toggle("active", b === btn));
        el.querySelectorAll(".xm-mx-pane").forEach((p) => {
          p.classList.toggle("active", p.id === `mx-pane-${target}`);
        });
      });
    });
    const transSel = q("#mx-trans-kind");
    transSel.innerHTML = TRANSITION_KINDS.map(
      (t) => `<option value="${t.id}">${escHtml(t.label)}</option>`
    ).join("");
    transSel.value = state.transition;
    const stdSel = q("#au-std-select");
    stdSel.innerHTML = Object.values(LOUDNESS_STANDARDS).map((s) => `<option value="${s.id}">${escHtml(s.label)}</option>`).join("");
    stdSel.value = standardId;
    const updatePipGhost = () => {
      const ghost = q("#mx-pip-ghost");
      const isPip = state.layout.startsWith("pip-");
      ghost.classList.toggle("show", isPip);
      if (!isPip) return;
      ghost.style.top = state.layout.endsWith("tr") || state.layout.endsWith("tl") ? "8%" : "auto";
      ghost.style.bottom = state.layout.endsWith("br") || state.layout.endsWith("bl") ? "8%" : "auto";
      ghost.style.left = state.layout.endsWith("bl") || state.layout.endsWith("tl") ? "6%" : "auto";
      ghost.style.right = state.layout.endsWith("br") || state.layout.endsWith("tr") ? "6%" : "auto";
      ghost.textContent = `PiP · ${state.pvwPath || "PVW"}`;
    };
    const updateFilterPreview = () => {
      const [wStr, hStr] = q("#mx-out-res").value.split("x");
      const w = Number(wStr) || 1920;
      const h = Number(hStr) || 1080;
      const fc = buildVisionFilterComplex(state.layout, w, h, { pipScale: state.pipScale });
      q("#mx-filter-preview").textContent = fc;
    };
    const attachMonitor = (which, path) => {
      const isPvw = which === "pvw";
      const stage = q(isPvw ? "#mx-pvw-stage" : "#mx-pgm-stage");
      const metaEl = q(isPvw ? "#mx-pvw-meta" : "#mx-pgm-meta");
      const nameEl = q(isPvw ? "#mx-pvw-name" : "#mx-pgm-name");
      const slot = isPvw ? pvwSlot : pgmSlot;
      nameEl.textContent = path || "—";
      if (!path || !endpoints.webrtc && !endpoints.hls) {
        slot.teardown();
        if (isPvw) attachedPvw = "";
        else attachedPgm = "";
        metaEl.textContent = "offline";
        return;
      }
      const resolved = preferProxyPreview ? resolveMultiviewPath(path, readyProxyPaths) : { path, isProxy: false };
      const playPath = resolved.path;
      const proxyPrefix = resolved.isProxy ? "PROXY · " : "";
      if (isPvw && attachedPvw === playPath || !isPvw && attachedPgm === playPath) return;
      const empty = stage.querySelector(".xm-mx-empty");
      if (empty) empty.remove();
      const ghost = stage.querySelector(".xm-mx-pip-ghost");
      slot.attachLive(stage, ghost, playPath, endpoints, {
        onTransport: (t) => {
          metaEl.textContent = `${proxyPrefix}${t.toUpperCase()}`;
        },
        onFps: (fps) => {
          metaEl.textContent = `${proxyPrefix}${slot.transport.toUpperCase()} · ${fps} fps`;
        },
        onError: (msg) => {
          metaEl.textContent = msg.slice(0, 28);
        }
      });
      if (slot.video) {
        slot.video.muted = isPvw || !audioCtx;
        if (!isPvw && audioCtx) bindPgmVideoToAudio(slot.video);
      }
      if (isPvw) attachedPvw = playPath;
      else attachedPgm = playPath;
    };
    const renderVision = () => {
      var _a;
      const tally = q("#mx-tally-strip");
      const layoutLabel = ((_a = VISION_LAYOUTS.find((l) => l.id === state.layout)) == null ? void 0 : _a.label) ?? state.layout;
      tally.innerHTML = `
        <span class="xm-mx-pill pvw">PVW: ${escHtml(state.pvwPath || "—")}</span>
        <span class="xm-mx-pill pgm">PGM: ${escHtml(state.pgmPath || "—")}</span>
        <span class="xm-mx-pill">布局: ${escHtml(layoutLabel)}</span>
        ${state.inReplay ? '<span class="xm-mx-pill replay">⚡ 慢动作回放输出中</span>' : ""}
      `;
      const replayBtn = q("#mx-replay-btn");
      replayBtn.textContent = state.inReplay ? `↩ 切回主信号 (${state.prevPgmPath || "cam1"})` : "⚡ 切入慢动作 (pgm-replay)";
      const layoutsEl = q("#mx-layouts");
      layoutsEl.innerHTML = VISION_LAYOUTS.map(
        (l) => `<button type="button" class="xm-mx-layout-btn ${l.id === state.layout ? "active" : ""}" data-layout="${l.id}" title="${escHtml(l.description)}">${escHtml(l.label)}</button>`
      ).join("");
      layoutsEl.querySelectorAll("[data-layout]").forEach((b) => {
        b.addEventListener("click", () => {
          state = { ...state, layout: b.dataset.layout };
          renderVision();
        });
      });
      const grid = q("#mx-source-grid");
      q("#mx-src-count").textContent = `${state.sources.length} 路信号`;
      if (state.sources.length === 0) {
        renderedSourceSig = "";
        grid.innerHTML = '<div style="font-size:12px;color:var(--xm-muted)">暂无活跃 MediaMTX 流路径。可先在「直播与推流台」启动推流，再点击「刷新信号源」。</div>';
      } else {
        const nextSig = state.sources.map((s) => `${s.path}|${s.label}|${s.ready ? 1 : 0}|${s.readers}|${readyProxyPaths.has(`${s.path}${MIXER_PROXY_SUFFIX}`) ? 1 : 0}`).join(";");
        if (nextSig !== renderedSourceSig) {
          renderedSourceSig = nextSig;
          grid.innerHTML = state.sources.map((s) => {
            const hasProxy = readyProxyPaths.has(`${s.path}${MIXER_PROXY_SUFFIX}`);
            return `
                <div class="xm-mx-src" data-path="${escHtml(s.path)}">
                  <div class="xm-mx-src-top">
                    <span>${escHtml(s.label)}${hasProxy ? ' <small style="color:var(--xm-accent);font-weight:600">PROXY</small>' : ""}</span>
                    <span data-role="badge" style="font-size:11px"></span>
                  </div>
                  <div class="xm-mx-src-meta">
                    <span>路径: ${escHtml(s.path)}</span>
                    <span>读者: ${s.readers}</span>
                  </div>
                  <div class="xm-mx-btn-row">
                    <button type="button" class="secondary" data-act="pvw" data-path="${escHtml(s.path)}" style="padding:3px 8px;font-size:11px">设 PVW</button>
                    <button type="button" class="secondary" data-act="pgm" data-path="${escHtml(s.path)}" style="padding:3px 8px;font-size:11px">切 PGM</button>
                  </div>
                </div>
              `;
          }).join("");
        }
        for (const s of state.sources) {
          const card = grid.querySelector(`.xm-mx-src[data-path="${CSS.escape(s.path)}"]`);
          if (!card) continue;
          const isPvw = s.path === state.pvwPath;
          const isPgm = s.path === state.pgmPath;
          card.classList.toggle("is-pgm", isPgm);
          card.classList.toggle("is-pvw", !isPgm && isPvw);
          const badgeEl = card.querySelector('[data-role="badge"]');
          if (badgeEl) {
            badgeEl.textContent = isPgm ? "🔴 PGM" : isPvw ? "🟢 PVW" : s.ready ? "● READY" : "○ IDLE";
          }
        }
      }
      attachMonitor("pvw", state.pvwPath);
      attachMonitor("pgm", state.pgmPath);
      updatePipGhost();
      updateFilterPreview();
      applyAudioFollowVideo();
    };
    const applyProgramSwitch = (next) => {
      state = next;
      renderVision();
      syncObsTransitionIfEnabled(state.pgmPath);
    };
    const updateLoudnessUi = (m) => {
      metrics = m;
      const zone = classifyLoudnessZone(m.shortTermLufs, m.truePeakDbtp, standardId);
      metrics.zone = zone;
      q("#au-kpi-m").textContent = formatLufs(m.momentaryLufs);
      q("#au-kpi-s").textContent = formatLufs(m.shortTermLufs);
      q("#au-kpi-i").textContent = formatLufs(m.integratedLufs);
      q("#au-kpi-tp").textContent = m.truePeakDbtp <= -70 ? "-∞ dBTP" : `${m.truePeakDbtp.toFixed(1)} dBTP`;
      const badge = q("#au-zone-badge");
      const zoneLabels = {
        quiet: "偏低 / 待机",
        ok: "✓ 符合广电规范",
        hot: "⚠ 响度偏高",
        clip: "✕ 峰值超标 (CLIP)"
      };
      badge.textContent = zoneLabels[zone];
      badge.className = `xm-mx-pill xm-au-zone-${zone}`;
      const pct = Math.max(0, Math.min(100, (m.momentaryLufs + 60) / 60 * 100));
      q("#au-master-fill").style.width = `${pct.toFixed(1)}%`;
      const now = Date.now();
      if (m.truePeakDbtp > -70 && now - lastPeakEmitAt >= 250) {
        lastPeakEmitAt = now;
        ctx.emit("xmedia:audio-peak", {
          peakDbfs: m.truePeakDbtp,
          momentaryLufs: m.momentaryLufs,
          source: state.pgmPath || "pgm-live"
        });
      }
    };
    const syncAudioStripNodes = () => {
      if (!audioCtx || !masterGainNode) return;
      masterGainNode.gain.setTargetAtTime(gainDbToLinear(masterGainDb), audioCtx.currentTime, 0.02);
      const activeStrip = strips.find((s) => s.sourcePath === state.pgmPath) ?? strips[0];
      if (stripGainNode) {
        const effGain = activeStrip ? resolveEffectiveChannelGain(activeStrip, strips, state.pgmPath) : 1;
        stripGainNode.gain.setTargetAtTime(effGain, audioCtx.currentTime, 0.02);
      }
      if (stripPannerNode && activeStrip) {
        stripPannerNode.pan.setTargetAtTime(Math.max(-1, Math.min(1, activeStrip.pan)), audioCtx.currentTime, 0.02);
      }
    };
    const updateAudioStripCardsInPlace = () => {
      var _a, _b, _c;
      const container = q("#au-console");
      for (const s of strips) {
        const card = container.querySelector(`.xm-au-strip[data-id="${CSS.escape(s.id)}"]`);
        if (!card) continue;
        const eff = resolveEffectiveChannelGain(s, strips, state.pgmPath);
        const active = eff > 0;
        card.classList.toggle("is-active", active);
        card.classList.toggle("is-muted", s.muted);
        const statusEl = card.querySelector('[data-role="status"]');
        if (statusEl) {
          statusEl.textContent = active ? "ON" : "OFF";
          statusEl.style.color = active ? "#22c55e" : "var(--xm-muted)";
        }
        const bar = card.querySelector(".xm-au-vbar > i");
        if (bar) {
          const barPct = active ? Math.max(6, Math.min(100, (s.gainDb + 60) / 72 * 100)) : 0;
          bar.style.width = `${barPct.toFixed(0)}%`;
        }
        const gainLbl = card.querySelector('[data-role="gain-lbl"]');
        if (gainLbl) gainLbl.textContent = formatDb(s.gainDb);
        const panLbl = card.querySelector('[data-role="pan-lbl"]');
        if (panLbl) {
          panLbl.textContent = s.pan === 0 ? "C" : s.pan < 0 ? `L${Math.round(Math.abs(s.pan) * 100)}` : `R${Math.round(s.pan * 100)}`;
        }
        (_a = card.querySelector('[data-flag="muted"]')) == null ? void 0 : _a.classList.toggle("on-mute", s.muted);
        (_b = card.querySelector('[data-flag="solo"]')) == null ? void 0 : _b.classList.toggle("on-solo", s.solo);
        (_c = card.querySelector('[data-flag="afv"]')) == null ? void 0 : _c.classList.toggle("on-afv", s.afv);
      }
    };
    const applyAudioFollowVideo = () => {
      syncAudioStripNodes();
      if (q("#au-console").children.length === strips.length) {
        updateAudioStripCardsInPlace();
      } else {
        renderAudioConsole();
      }
    };
    const renderAudioConsole = () => {
      const container = q("#au-console");
      container.innerHTML = strips.map((s) => {
        const eff = resolveEffectiveChannelGain(s, strips, state.pgmPath);
        const active = eff > 0;
        const cls = `${active ? "is-active" : ""} ${s.muted ? "is-muted" : ""}`;
        const barPct = active ? Math.max(6, Math.min(100, (s.gainDb + 60) / 72 * 100)) : 0;
        return `
            <div class="xm-au-strip ${cls}" data-id="${escHtml(s.id)}">
              <div class="xm-au-strip-head">
                <span title="${escHtml(s.sourcePath)}">${escHtml(s.label)}</span>
                <span data-role="status" style="font-size:10px;color:${active ? "#22c55e" : "var(--xm-muted)"}">${active ? "ON" : "OFF"}</span>
              </div>
              <div class="xm-au-vbar"><i style="width:${barPct.toFixed(0)}%"></i></div>
              <div style="font-size:11px;display:flex;justify-content:space-between;color:var(--xm-muted)">
                <span>增益</span>
                <span data-role="gain-lbl" style="font-family:var(--xm-mono,monospace)">${formatDb(s.gainDb)}</span>
              </div>
              <input type="range" data-ctl="gain" min="${FADER_MIN_DB}" max="${FADER_MAX_DB}" step="0.5" value="${s.gainDb}" />
              <div style="font-size:11px;display:flex;justify-content:space-between;color:var(--xm-muted)">
                <span>声像 Pan</span>
                <span data-role="pan-lbl">${s.pan === 0 ? "C" : s.pan < 0 ? `L${Math.round(Math.abs(s.pan) * 100)}` : `R${Math.round(s.pan * 100)}`}</span>
              </div>
              <input type="range" data-ctl="pan" min="-1" max="1" step="0.05" value="${s.pan}" />
              <div class="xm-au-flags">
                <button type="button" class="xm-au-flag ${s.muted ? "on-mute" : ""}" data-flag="muted">M</button>
                <button type="button" class="xm-au-flag ${s.solo ? "on-solo" : ""}" data-flag="solo">S</button>
                <button type="button" class="xm-au-flag ${s.afv ? "on-afv" : ""}" data-flag="afv" title="Audio-Follow-Video">AFV</button>
              </div>
            </div>
          `;
      }).join("");
      container.querySelectorAll(".xm-au-strip").forEach((card) => {
        var _a, _b;
        const id = card.dataset.id;
        const findStrip = () => strips.find((x) => x.id === id);
        (_a = card.querySelector('[data-ctl="gain"]')) == null ? void 0 : _a.addEventListener("input", (e) => {
          const s = findStrip();
          if (!s) return;
          s.gainDb = Number(e.target.value);
          syncAudioStripNodes();
          updateAudioStripCardsInPlace();
        });
        (_b = card.querySelector('[data-ctl="pan"]')) == null ? void 0 : _b.addEventListener("input", (e) => {
          const s = findStrip();
          if (!s) return;
          s.pan = Number(e.target.value);
          syncAudioStripNodes();
          updateAudioStripCardsInPlace();
        });
        card.querySelectorAll("[data-flag]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const s = findStrip();
            if (!s) return;
            const flag = btn.dataset.flag;
            s[flag] = !s[flag];
            syncAudioStripNodes();
            updateAudioStripCardsInPlace();
          });
        });
      });
    };
    const bindPgmVideoToAudio = (video) => {
      if (!audioCtx || !stripGainNode || !masterGainNode || connectedVideoEl === video) return;
      try {
        video.crossOrigin = "anonymous";
        video.muted = false;
        mediaElSource = audioCtx.createMediaElementSource(video);
        mediaElSource.connect(stripGainNode);
        connectedVideoEl = video;
        syncAudioStripNodes();
      } catch {
      }
    };
    const startAudioEngine = async () => {
      if (audioCtx) {
        await audioCtx.resume();
        if (pgmSlot.video) bindPgmVideoToAudio(pgmSlot.video);
        return;
      }
      const Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
      stripGainNode = audioCtx.createGain();
      stripPannerNode = typeof audioCtx.createStereoPanner === "function" ? audioCtx.createStereoPanner() : null;
      masterGainNode = audioCtx.createGain();
      masterGainNode.gain.value = gainDbToLinear(masterGainDb);
      limiterNode = audioCtx.createDynamicsCompressor();
      limiterNode.threshold.value = -1;
      limiterNode.knee.value = 0;
      limiterNode.ratio.value = 20;
      limiterNode.attack.value = 1e-3;
      limiterNode.release.value = 0.08;
      if (stripPannerNode) {
        stripGainNode.connect(stripPannerNode);
        stripPannerNode.connect(masterGainNode);
      } else {
        stripGainNode.connect(masterGainNode);
      }
      masterGainNode.connect(limiterNode);
      syncAudioStripNodes();
      const btn = q("#au-engine-btn");
      if (audioCtx.audioWorklet) {
        try {
          const blob = new Blob([LUFS_WORKLET_CODE], { type: "application/javascript" });
          workletBlobUrl = URL.createObjectURL(blob);
          await audioCtx.audioWorklet.addModule(workletBlobUrl);
          workletNode = new AudioWorkletNode(audioCtx, "xmedia-lufs-processor");
          workletNode.port.onmessage = (ev) => {
            const d = ev.data;
            updateLoudnessUi({
              momentaryLufs: d.momentaryLufs ?? MIN_DB,
              shortTermLufs: d.shortTermLufs ?? MIN_DB,
              integratedLufs: d.integratedLufs ?? MIN_DB,
              truePeakDbtp: d.truePeakDbtp ?? MIN_DB,
              zone: "quiet"
            });
          };
          limiterNode.connect(workletNode);
          workletNode.connect(audioCtx.destination);
          btn.textContent = "● AudioWorklet 监测中";
        } catch {
          startFallbackAnalyser();
          btn.textContent = "● Analyser 监测中";
        }
      } else {
        startFallbackAnalyser();
        btn.textContent = "● Analyser 监测中";
      }
      if (pgmSlot.video) bindPgmVideoToAudio(pgmSlot.video);
    };
    const startFallbackAnalyser = () => {
      if (!audioCtx || !limiterNode) return;
      fallbackAnalyser = audioCtx.createAnalyser();
      fallbackAnalyser.fftSize = 2048;
      limiterNode.connect(fallbackAnalyser);
      fallbackAnalyser.connect(audioCtx.destination);
      const buf = new Float32Array(fallbackAnalyser.fftSize);
      const tick = () => {
        if (!fallbackAnalyser) return;
        fallbackAnalyser.getFloatTimeDomainData(buf);
        const mLufs = computeMomentaryLufs(buf);
        const tp = computeTruePeakDbtp(buf);
        const rms = computeRmsDb(buf);
        updateLoudnessUi({
          momentaryLufs: mLufs,
          shortTermLufs: rms,
          integratedLufs: rms,
          truePeakDbtp: tp,
          zone: "quiet"
        });
        fallbackRaf = requestAnimationFrame(tick);
      };
      fallbackRaf = requestAnimationFrame(tick);
    };
    const renderObsScenes = () => {
      q("#obs-status").textContent = obs.statusText;
      const box = q("#obs-scenes");
      if (!obs.connected) {
        renderedObsScenesSig = "";
        box.innerHTML = '<span style="font-size:12px;color:var(--xm-muted)">连接 OBS 后自动加载场景列表</span>';
        return;
      }
      if (obs.scenes.length === 0) {
        renderedObsScenesSig = "";
        box.innerHTML = '<span style="font-size:12px;color:var(--xm-muted)">OBS 中暂无场景</span>';
        return;
      }
      const nextSig = obs.scenes.join("\0");
      if (nextSig !== renderedObsScenesSig) {
        renderedObsScenesSig = nextSig;
        box.innerHTML = obs.scenes.map((name) => `<button type="button" class="xm-obs-scene" data-scene="${escHtml(name)}">${escHtml(name)}</button>`).join("");
      }
      box.querySelectorAll("[data-scene]").forEach((b) => {
        const name = b.dataset.scene ?? "";
        b.classList.toggle("pgm", name === obs.currentPgm);
        b.classList.toggle("pvw", name !== obs.currentPgm && name === obs.currentPvw);
      });
    };
    const sendObs = (payload) => {
      if (obs.ws && obs.ws.readyState === WebSocket.OPEN) {
        obs.ws.send(JSON.stringify(payload));
      }
    };
    const syncObsPreviewIfEnabled = (path) => {
      if (!obs.connected || !obs.autoSync) return;
      if (obs.scenes.includes(path)) {
        sendObs(buildObsRequest("SetCurrentPreviewScene", { sceneName: path }));
      }
    };
    const syncObsTransitionIfEnabled = (path) => {
      if (!obs.connected || !obs.autoSync) return;
      if (obs.scenes.includes(path)) {
        sendObs(buildObsRequest("SetCurrentProgramScene", { sceneName: path }));
      } else {
        sendObs(buildObsRequest("TriggerStudioModeTransition"));
      }
    };
    const connectObs = () => {
      disconnectObs();
      const url = q("#obs-url").value.trim() || "ws://127.0.0.1:4455";
      const pwd = q("#obs-pwd").value;
      obs.statusText = `正在连接 ${url}…`;
      renderObsScenes();
      try {
        const ws = new WebSocket(url);
        obs.ws = ws;
        ws.addEventListener("message", async (ev) => {
          const msg = parseObsMessage(ev.data);
          if (!msg) return;
          if (msg.op === OBS_OP.Hello) {
            const authObj = msg.d["authentication"];
            if ((authObj == null ? void 0 : authObj.challenge) && (authObj == null ? void 0 : authObj.salt)) {
              const token = await computeObsAuthChallenge(pwd, authObj.salt, authObj.challenge);
              sendObs(buildObsIdentify(token));
            } else {
              sendObs(buildObsIdentify());
            }
          } else if (msg.op === OBS_OP.Identified) {
            obs.connected = true;
            obs.statusText = `已连接 OBS WebSocket v5 (${url})`;
            sendObs(buildObsRequest("GetSceneList", void 0, "get-scenes"));
            renderObsScenes();
          } else if (msg.op === OBS_OP.RequestResponse) {
            if (msg.d["requestId"] === "get-scenes") {
              const data = msg.d["responseData"] ?? {};
              obs.scenes = (data.scenes ?? []).map((s) => s.sceneName ?? "").filter(Boolean).reverse();
              obs.currentPgm = data.currentProgramSceneName ?? "";
              obs.currentPvw = data.currentPreviewSceneName ?? "";
              renderObsScenes();
            }
          }
        });
        ws.addEventListener("error", () => {
          obs.connected = false;
          obs.statusText = `连接失败：请确认 OBS 已启动且 WebSocket v5 监听在 ${url}`;
          renderObsScenes();
        });
        ws.addEventListener("close", () => {
          obs.connected = false;
          if (obs.ws === ws) obs.ws = null;
          obs.statusText = "OBS 连接已断开";
          renderObsScenes();
        });
      } catch (e) {
        obs.statusText = `连接异常：${e instanceof Error ? e.message : String(e)}`;
        renderObsScenes();
      }
    };
    const disconnectObs = () => {
      if (obs.ws) {
        try {
          obs.ws.close();
        } catch {
        }
        obs.ws = null;
      }
      obs.connected = false;
      obs.statusText = "未连接";
      renderObsScenes();
    };
    const engineLabel = (eng) => eng === "xmedia-kit" ? " [xmedia-kit C++]" : eng === "ffmpeg-cli" ? " [FFmpeg CLI]" : "";
    const applyMixerStatus = (m) => {
      if (!m) return;
      const statusEl = q("#mx-pub-status");
      const okRunning = m.phase === "running";
      const tag = engineLabel(m.engine);
      if (okRunning) {
        const inputInfo = Array.isArray(m.inputs) && m.inputs.length > 0 ? `${m.inputs.length} 路输入` : "多路输入";
        statusEl.textContent = `● 正在合成推流至 ${m.outputPath ?? "pgm-live"}${tag} (${inputInfo}${m.pid ? ` · PID ${m.pid}` : ""})`;
      } else if (m.phase === "error") {
        statusEl.textContent = `合成推流异常退出${tag}：${m.error || "未知错误"}`;
      } else if (m.phase === "stopped") {
        statusEl.textContent = `合成推流已停止${tag}`;
      }
    };
    const refreshSources = async () => {
      const [epRes, pathRes, mixerRes] = await Promise.all([
        ctx.call("mediamtx.endpoints"),
        ctx.call("mediamtx.paths.list"),
        ctx.call("mediamtx.mixer.status")
      ]);
      if (!epRes.error && epRes.endpoints) endpoints = epRes.endpoints;
      if (!mixerRes.error && mixerRes.mixer) applyMixerStatus(mixerRes.mixer);
      const rawPaths = !pathRes.error && Array.isArray(pathRes.paths) ? pathRes.paths : [];
      readyProxyPaths = collectReadyProxyPaths(rawPaths);
      state = state.sources.length === 0 ? createInitialMixerState(rawPaths, q("#mx-out-path").value.trim() || "pgm-live") : syncMixerSources(state, rawPaths);
      const primaryPaths = rawPaths.filter((p) => !p.name.endsWith(MIXER_PROXY_SUFFIX));
      if (primaryPaths.length > 0 && strips.every((s) => !primaryPaths.some((p) => p.name === s.sourcePath))) {
        strips = createDefaultAudioStrips(primaryPaths.map((p) => p.name));
      }
      renderVision();
    };
    const startCompositePublish = async () => {
      const outPath = q("#mx-out-path").value.trim() || "pgm-live";
      const [wStr, hStr] = q("#mx-out-res").value.split("x");
      const width = Number(wStr) || 1920;
      const height = Number(hStr) || 1080;
      const filterComplex = buildVisionFilterComplex(state.layout, width, height, { pipScale: state.pipScale });
      const inputs = resolveCompositeInputs(state);
      const statusEl = q("#mx-pub-status");
      statusEl.textContent = `正在启动 ${inputs.length} 路合成推流 (${inputs.join(" + ")}) → ${outPath}…`;
      const includeAudio = q("#mx-pub-audio").checked;
      const res = await ctx.call("mediamtx.mixer.start", {
        inputs,
        filterComplex,
        outputPath: outPath,
        fps: 30,
        videoBitrateKbps: width >= 1920 ? 4500 : 2800,
        includeAudio
      });
      ctx.show(res);
      if (res.error) {
        statusEl.textContent = `启动失败：${res.error.message ?? "请确认 MediaMTX 与输入流已就绪"}`;
      } else {
        const m = res.mixer;
        const okRunning = (m == null ? void 0 : m.phase) === "running";
        const tag = engineLabel(m == null ? void 0 : m.engine);
        statusEl.textContent = okRunning ? `● 正在合成推流至 ${(m == null ? void 0 : m.outputPath) ?? outPath}${tag} (${inputs.join(" + ")}${(m == null ? void 0 : m.pid) ? ` · PID ${m.pid}` : ""}${includeAudio ? " · AAC" : ""})` : `合成推流未就绪${tag} (${(m == null ? void 0 : m.phase) ?? "unknown"})${(m == null ? void 0 : m.error) ? `：${m.error}` : ""}`;
      }
    };
    const stopCompositePublish = async () => {
      const statusEl = q("#mx-pub-status");
      const res = await ctx.call("mediamtx.mixer.stop", {});
      ctx.show(res);
      statusEl.textContent = res.error ? `停止失败：${res.error.message ?? ""}` : "合成推流已停止";
    };
    const performTake = (mode) => {
      if (state.sources.length === 0 || !state.pvwPath) {
        notifyMixer("暂无可用信号源，请先在「直播与推流台」启动推流并点击「刷新信号源」", "warn");
        return false;
      }
      if (state.pvwPath === state.pgmPath) {
        const hint = state.sources.length < 2 ? `当前仅有 1 路信号（${state.pgmPath}），需至少 2 路信号才能在 PVW/PGM 间切换` : `PVW 与 PGM 当前为同一路信号（${state.pgmPath}），请先在下方矩阵单击另一路机位进 PVW`;
        notifyMixer(hint, "warn");
        return false;
      }
      const next = takePreviewToProgram(state);
      applyProgramSwitch(next);
      notifyMixer(`${mode} 已切换：PGM → ${next.pgmPath}（PVW → ${next.pvwPath || "—"}）`, "ok");
      return true;
    };
    const sourceGrid = q("#mx-source-grid");
    sourceGrid.addEventListener("click", (ev) => {
      const target = ev.target;
      const actBtn = target == null ? void 0 : target.closest("[data-act]");
      const card = target == null ? void 0 : target.closest(".xm-mx-src");
      const p = (actBtn == null ? void 0 : actBtn.dataset.path) ?? (card == null ? void 0 : card.dataset.path) ?? "";
      if (!p) return;
      if ((actBtn == null ? void 0 : actBtn.dataset.act) === "pgm") {
        if (state.pgmPath === p) {
          notifyMixer(`PGM 当前已是 ${p}`, "warn");
          return;
        }
        applyProgramSwitch(cutDirectlyToProgram(state, p));
        notifyMixer(`已直接切 PGM → ${p}`, "ok");
        return;
      }
      state = selectPreview(state, p);
      renderVision();
      syncObsPreviewIfEnabled(p);
    });
    sourceGrid.addEventListener("dblclick", (ev) => {
      const target = ev.target;
      if (target == null ? void 0 : target.closest("[data-act]")) return;
      const card = target == null ? void 0 : target.closest(".xm-mx-src");
      const p = (card == null ? void 0 : card.dataset.path) ?? "";
      if (!p) return;
      if (state.pgmPath === p) {
        notifyMixer(`PGM 当前已是 ${p}`, "warn");
        return;
      }
      applyProgramSwitch(cutDirectlyToProgram(state, p));
      notifyMixer(`双击已直接切 PGM → ${p}`, "ok");
    });
    const obsScenesBox = q("#obs-scenes");
    obsScenesBox.addEventListener("click", (ev) => {
      var _a;
      const btn = (_a = ev.target) == null ? void 0 : _a.closest("[data-scene]");
      const sceneName = (btn == null ? void 0 : btn.dataset.scene) ?? "";
      if (!sceneName) return;
      sendObs(buildObsRequest("SetCurrentPreviewScene", { sceneName }));
      obs.currentPvw = sceneName;
      renderObsScenes();
    });
    obsScenesBox.addEventListener("dblclick", (ev) => {
      var _a;
      const btn = (_a = ev.target) == null ? void 0 : _a.closest("[data-scene]");
      const sceneName = (btn == null ? void 0 : btn.dataset.scene) ?? "";
      if (!sceneName) return;
      sendObs(buildObsRequest("SetCurrentProgramScene", { sceneName }));
      obs.currentPgm = sceneName;
      renderObsScenes();
      notifyMixer(`OBS 已切主输出 → ${sceneName}`, "ok");
    });
    q("#mx-proxy-preview").addEventListener("change", (e) => {
      preferProxyPreview = e.target.checked;
      renderVision();
    });
    q("#mx-refresh-btn").addEventListener("click", () => {
      void refreshSources();
    });
    q("#mx-replay-btn").addEventListener("click", () => {
      const goingReplay = !state.inReplay;
      const next = goingReplay ? cutToReplay(state, "pgm-replay") : returnFromReplay(state);
      applyProgramSwitch(next);
      notifyMixer(goingReplay ? "已切入慢动作回放输出 (pgm-replay)" : `已切回主信号 (${next.pgmPath || "—"})`, "ok");
    });
    q("#mx-cut-btn").addEventListener("click", () => {
      performTake("CUT");
    });
    q("#mx-auto-btn").addEventListener("click", () => {
      if (state.sources.length === 0 || !state.pvwPath || state.pvwPath === state.pgmPath) {
        performTake("AUTO");
        return;
      }
      if (autoTransitionTimer !== null) {
        clearTimeout(autoTransitionTimer);
        autoTransitionTimer = null;
      }
      const ms = Math.max(100, Math.min(3e3, Number(q("#mx-trans-ms").value) || 450));
      const pgmStage = q("#mx-pgm-stage");
      pgmStage.style.transition = `opacity ${ms}ms ease`;
      pgmStage.style.opacity = "0.25";
      autoTransitionTimer = setTimeout(() => {
        autoTransitionTimer = null;
        performTake("AUTO");
        pgmStage.style.opacity = "1";
      }, Math.round(ms / 2));
    });
    const tbar = q("#mx-tbar");
    const tbarVal = q("#mx-tbar-val");
    tbar.addEventListener("input", () => {
      const v = Number(tbar.value);
      tbarVal.textContent = `${v}%`;
      if (v >= 100) {
        performTake("T-Bar");
        tbar.value = "0";
        tbarVal.textContent = "0%";
      }
    });
    transSel.addEventListener("change", () => {
      state = { ...state, transition: transSel.value };
    });
    q("#mx-out-res").addEventListener("change", updateFilterPreview);
    q("#mx-pub-start").addEventListener("click", () => {
      void startCompositePublish();
    });
    q("#mx-pub-stop").addEventListener("click", () => {
      void stopCompositePublish();
    });
    stdSel.addEventListener("change", () => {
      standardId = stdSel.value;
      updateLoudnessUi(metrics);
    });
    q("#au-engine-btn").addEventListener("click", () => {
      void startAudioEngine();
    });
    q("#au-reset-btn").addEventListener("click", () => {
      workletNode == null ? void 0 : workletNode.port.postMessage({ type: "reset" });
      updateLoudnessUi({ momentaryLufs: MIN_DB, shortTermLufs: MIN_DB, integratedLufs: MIN_DB, truePeakDbtp: MIN_DB, zone: "quiet" });
    });
    q("#au-master-fader").addEventListener("input", (e) => {
      masterGainDb = Number(e.target.value);
      q("#au-master-db").textContent = formatDb(masterGainDb);
      applyAudioFollowVideo();
    });
    q("#au-limiter-chk").addEventListener("change", (e) => {
      if (!limiterNode) return;
      const on = e.target.checked;
      limiterNode.threshold.value = on ? -1 : 0;
      limiterNode.ratio.value = on ? 20 : 1;
    });
    q("#obs-conn-btn").addEventListener("click", connectObs);
    q("#obs-disc-btn").addEventListener("click", disconnectObs);
    q("#obs-refresh-scenes").addEventListener("click", () => {
      if (!obs.connected) {
        notifyMixer("尚未连接 OBS，请先填写地址并点击「连接 OBS」", "warn");
        return;
      }
      sendObs(buildObsRequest("GetSceneList", void 0, "get-scenes"));
    });
    q("#obs-autosync").addEventListener("change", (e) => {
      obs.autoSync = e.target.checked;
    });
    renderVision();
    renderAudioConsole();
    void refreshSources();
    const unsubView = ctx.on("xmedia:view-activated", (p) => {
      if ((p == null ? void 0 : p.id) === "mixer") void refreshSources();
    });
    const unsubMixerStatus = ctx.on("mediamtx.mixer.status", (p) => {
      applyMixerStatus(p == null ? void 0 : p.mixer);
    });
    el.__mxCleanup = () => {
      unsubView();
      unsubMixerStatus();
      pvwSlot.teardown();
      pgmSlot.teardown();
      disconnectObs();
      if (feedbackTimer !== null) clearTimeout(feedbackTimer);
      if (autoTransitionTimer !== null) clearTimeout(autoTransitionTimer);
      if (fallbackRaf) cancelAnimationFrame(fallbackRaf);
      if (workletBlobUrl) URL.revokeObjectURL(workletBlobUrl);
      if (audioCtx) void audioCtx.close();
    };
  },
  unmount(el) {
    var _a;
    (_a = el.__mxCleanup) == null ? void 0 : _a.call(el);
  }
};
export {
  plugin as default
};
