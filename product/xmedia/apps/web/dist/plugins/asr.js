import { e as escHtml } from "../assets/agent-md-C3TdGbiK.js";
import { fmtTimecode } from "./lib/sync-math.js";
import "../assets/_lib-Bu1zt2Zh.js";
const DEFAULT_HIGHLIGHT_RULE = {
  keywords: [
    "进球",
    "三分",
    "绝杀",
    "扣篮",
    "扑救",
    "破门",
    "得分",
    "反超",
    "精彩",
    "goal",
    "score",
    "clutch",
    "highlight"
  ],
  audioPeakDbfsThreshold: -8,
  preRollSec: 6,
  postRollSec: 4,
  cooldownSec: 8,
  replaySpeed: 0.5
};
function splitTimestamp(totalSec) {
  const safe = Math.max(0, Number.isFinite(totalSec) ? totalSec : 0);
  const totalMs = Math.round(safe * 1e3);
  const ms = totalMs % 1e3;
  const totalWholeSec = Math.floor(totalMs / 1e3);
  const ss = totalWholeSec % 60;
  const mm = Math.floor(totalWholeSec / 60) % 60;
  const hh = Math.floor(totalWholeSec / 3600);
  const p2 = (n) => String(n).padStart(2, "0");
  const p3 = (n) => String(n).padStart(3, "0");
  return { hh: p2(hh), mm: p2(mm), ss: p2(ss), ms: p3(ms) };
}
function formatSrtTimestamp(sec) {
  const { hh, mm, ss, ms } = splitTimestamp(sec);
  return `${hh}:${mm}:${ss},${ms}`;
}
function formatVttTimestamp(sec) {
  const { hh, mm, ss, ms } = splitTimestamp(sec);
  return `${hh}:${mm}:${ss}.${ms}`;
}
function exportSubtitlesSrt(cues) {
  const finals = cues.filter((c) => c.text.trim().length > 0);
  return finals.map((c, idx) => {
    const end = Math.max(c.startSec + 0.5, c.endSec);
    const prefix = c.speaker ? `[${c.speaker}] ` : "";
    return `${idx + 1}
${formatSrtTimestamp(c.startSec)} --> ${formatSrtTimestamp(end)}
${prefix}${c.text.trim()}
`;
  }).join("\n");
}
function exportSubtitlesVtt(cues) {
  const finals = cues.filter((c) => c.text.trim().length > 0);
  const body = finals.map((c) => {
    const end = Math.max(c.startSec + 0.5, c.endSec);
    const prefix = c.speaker ? `<v ${c.speaker}>` : "";
    return `${formatVttTimestamp(c.startSec)} --> ${formatVttTimestamp(end)}
${prefix}${c.text.trim()}
`;
  }).join("\n");
  return body ? `WEBVTT

${body}` : "WEBVTT\n";
}
function buildFunAsrStartMessage(cfg = {}) {
  const msg = {
    mode: cfg.mode ?? "2pass",
    chunk_size: cfg.chunkSize ?? [5, 10, 5],
    wav_name: cfg.wavName ?? "xmedia-live",
    is_speaking: true,
    wav_format: "pcm",
    itn: true
  };
  if (cfg.hotwords && Object.keys(cfg.hotwords).length > 0) {
    msg["hotwords"] = JSON.stringify(cfg.hotwords);
  }
  return msg;
}
function parseFunAsrMessage(raw, offsetSec = 0) {
  try {
    const obj = JSON.parse(raw);
    const text = (obj.text ?? "").trim();
    if (!text) return null;
    let startSec = offsetSec;
    let endSec = offsetSec + 2.5;
    if (Array.isArray(obj.stamp_sents) && obj.stamp_sents.length > 0) {
      const first = obj.stamp_sents[0];
      const last = obj.stamp_sents[obj.stamp_sents.length - 1];
      if (typeof (first == null ? void 0 : first.start) === "number") startSec = offsetSec + first.start / 1e3;
      if (typeof (last == null ? void 0 : last.end) === "number") endSec = offsetSec + last.end / 1e3;
    }
    return {
      id: `funasr-${Date.now()}-${Math.round(startSec * 10)}`,
      startSec: Number(startSec.toFixed(2)),
      endSec: Number(Math.max(startSec + 0.5, endSec).toFixed(2)),
      text,
      provider: "funasr-ws",
      isFinal: Boolean(obj.is_final || obj.mode === "2pass-offline")
    };
  } catch {
    return null;
  }
}
function parseWhisperCppResponse(payload, offsetSec = 0) {
  if (!payload || typeof payload !== "object") return [];
  const rec = payload;
  if (Array.isArray(rec.segments) && rec.segments.length > 0) {
    return rec.segments.map((seg, i) => {
      const text2 = (seg.text ?? "").trim();
      if (!text2) return null;
      const startSec = offsetSec + (Number(seg.start) || 0);
      const endSec = offsetSec + (Number(seg.end) || startSec + 2);
      return {
        id: `whisper-${Date.now()}-${i}`,
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(Math.max(startSec + 0.5, endSec).toFixed(2)),
        text: text2,
        provider: "whisper-http",
        isFinal: true
      };
    }).filter((x) => x !== null);
  }
  const text = (rec.text ?? "").trim();
  if (!text) return [];
  return [
    {
      id: `whisper-${Date.now()}`,
      startSec: Number(offsetSec.toFixed(2)),
      endSec: Number((offsetSec + 3).toFixed(2)),
      text,
      provider: "whisper-http",
      isFinal: true
    }
  ];
}
function isInCooldown(eventSec, existing, cooldownSec) {
  return existing.some((h) => Math.abs(eventSec - h.eventSec) < cooldownSec);
}
function matchHighlightKeyword(text, keywords) {
  const lower = text.toLowerCase();
  for (const raw of keywords) {
    const kw = raw.trim();
    if (!kw) continue;
    if (lower.includes(kw.toLowerCase())) return kw;
  }
  return null;
}
function detectHighlightFromCue(cue, rule, existing, audioPeakDbfs) {
  const kw = matchHighlightKeyword(cue.text, rule.keywords);
  if (!kw) return null;
  const eventSec = cue.startSec;
  if (isInCooldown(eventSec, existing, rule.cooldownSec)) return null;
  const peakHit = typeof audioPeakDbfs === "number" && Number.isFinite(audioPeakDbfs) && audioPeakDbfs >= rule.audioPeakDbfsThreshold;
  const startSec = Number(Math.max(0, eventSec - rule.preRollSec).toFixed(2));
  const endSec = Number((eventSec + rule.postRollSec).toFixed(2));
  return {
    id: `hl-${Date.now()}-${Math.round(eventSec * 10)}`,
    trigger: peakHit ? "combined" : "keyword",
    matchedKeyword: kw,
    ...typeof audioPeakDbfs === "number" ? { peakDbfs: Number(audioPeakDbfs.toFixed(1)) } : {},
    eventSec,
    startSec,
    endSec,
    label: peakHit ? `🔥 高能命中「${kw}」` : `🎯 关键词「${kw}」`,
    transcriptSnippet: cue.text.slice(0, 80),
    pushedToReplay: false
  };
}
function detectHighlightFromAudioPeak(peakDbfs, nowSec, rule, existing) {
  if (!Number.isFinite(peakDbfs) || peakDbfs < rule.audioPeakDbfsThreshold) return null;
  if (isInCooldown(nowSec, existing, rule.cooldownSec)) return null;
  const startSec = Number(Math.max(0, nowSec - rule.preRollSec).toFixed(2));
  const endSec = Number((nowSec + rule.postRollSec).toFixed(2));
  return {
    id: `hl-peak-${Date.now()}-${Math.round(nowSec * 10)}`,
    trigger: "audio-peak",
    peakDbfs: Number(peakDbfs.toFixed(1)),
    eventSec: Number(nowSec.toFixed(2)),
    startSec,
    endSec,
    label: `🔊 音频能量峰值 (${peakDbfs.toFixed(1)} dBFS)`,
    transcriptSnippet: "现场欢呼 / 解说音量激增",
    pushedToReplay: false
  };
}
function buildReplayPlaylistPayload(candidate, sourcePath, replaySpeed = 0.5) {
  const startMs = Math.max(0, Math.round(candidate.startSec * 1e3));
  const durationSec = Math.max(1, Number((candidate.endSec - candidate.startSec).toFixed(2)));
  return {
    title: candidate.label,
    path: sourcePath,
    startMs,
    durationSec,
    speed: replaySpeed,
    tag: candidate.matchedKeyword ? `AI:${candidate.matchedKeyword}` : "AI高光",
    addedBy: "AI-ASR"
  };
}
const ASR_STYLES = `
#view-asr .xm-asr-wrap { display:flex; flex-direction:column; gap:12px; }
#view-asr .xm-asr-head { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; }
#view-asr .xm-asr-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
#view-asr .xm-asr-grid { display:grid; grid-template-columns:1.2fr 1fr; gap:12px; align-items:start; }
@media (max-width: 980px) { #view-asr .xm-asr-grid { grid-template-columns:1fr; } }
#view-asr .xm-asr-feed { max-height:340px; overflow-y:auto; display:flex; flex-direction:column; gap:6px; }
#view-asr .xm-asr-cue { padding:8px 10px; border-radius:8px; border:1px solid var(--xm-border); background:var(--xm-surface-2); font-size:12px; display:flex; gap:10px; align-items:baseline; }
#view-asr .xm-asr-ts { font-family:var(--xm-mono, monospace); font-size:11px; color:var(--xm-accent); flex-shrink:0; }
#view-asr .xm-hl-list { max-height:300px; overflow-y:auto; display:flex; flex-direction:column; gap:8px; }
#view-asr .xm-hl-card { padding:10px 12px; border-radius:9px; border:1px solid var(--xm-border); background:var(--xm-surface-2); display:flex; flex-direction:column; gap:6px; }
#view-asr .xm-hl-card.pushed { border-color:rgba(34,197,94,.5); }
#view-asr .xm-asr-meter { height:10px; border-radius:5px; background:var(--xm-surface-2); border:1px solid var(--xm-border); overflow:hidden; margin-top:6px; }
#view-asr .xm-asr-meter > i { display:block; height:100%; width:0%; background:linear-gradient(90deg, #22c55e 0%, #f59e0b 75%, #ef4444 95%); transition:width 80ms linear; }
`;
const plugin = {
  id: "asr",
  title: "实时字幕与高光",
  area: "sidebar",
  group: "回放",
  order: 25,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
  mount(el, ctx) {
    if (!document.getElementById("xm-asr-styles")) {
      const style = document.createElement("style");
      style.id = "xm-asr-styles";
      style.textContent = ASR_STYLES;
      document.head.appendChild(style);
    }
    let provider = "funasr-ws";
    let sessionStartMs = Date.now();
    let cues = [];
    let highlights = [];
    const rule = {
      ...DEFAULT_HIGHLIGHT_RULE,
      keywords: [...DEFAULT_HIGHLIGHT_RULE.keywords]
    };
    let autoPushReplay = true;
    let latestPeakDbfs = -96;
    let active = false;
    let funAsrWs = null;
    let hostFunAsrActive = false;
    el.innerHTML = `
      <div class="xm-asr-wrap">
        <div class="panel xm-asr-head">
          <div>
            <h2 style="margin:0 0 4px">实时语音转写字幕 & AI 精彩瞬间自动打点</h2>
            <div style="font-size:12px;color:var(--xm-muted)">直连开源 FunASR WebSocket / 本地 Host whisper.cpp CLI · 导出 SRT/WebVTT · 关键词与声浪峰值自动推入慢动作播单</div>
          </div>
          <div class="xm-asr-row">
            <button type="button" id="asr-export-srt" class="secondary">⬇ 导出 SRT</button>
            <button type="button" id="asr-export-vtt" class="secondary">⬇ 导出 WebVTT</button>
            <button type="button" id="asr-clear" class="secondary">清空记录</button>
          </div>
        </div>

        <div class="panel">
          <div class="xm-asr-row">
            <select id="asr-provider">
              <option value="funasr-ws">FunASR 2pass WebSocket 实时流</option>
              <option value="whisper-http">whisper.cpp 本地离线转写 (Host CLI)</option>
            </select>
            <input id="asr-source-path" value="cam1" style="width:110px" title="打点绑定的机位流路径" />
            <input id="asr-ws-url" value="ws://127.0.0.1:10095" style="flex:1;min-width:190px" placeholder="FunASR WebSocket 地址 (ws://127.0.0.1:10095)" />
            <button type="button" id="asr-start-btn">▶ 启动字幕监测</button>
            <button type="button" id="asr-stop-btn" class="secondary">■ 停止</button>
          </div>
          <div id="asr-whisper-row" class="xm-asr-row" style="margin-top:8px;display:none">
            <input id="asr-file-input" style="flex:1;min-width:180px" placeholder="待转写本地音视频文件路径（点击右侧选择）" />
            <button type="button" id="asr-pick-file" class="secondary">📂 选文件</button>
            <input id="asr-model-path" style="flex:1;min-width:180px" placeholder="whisper.cpp ggml 模型路径（如 /opt/models/ggml-base.bin）" />
            <button type="button" id="asr-run-whisper">🎙 执行离线转写</button>
          </div>
          <div id="asr-status" style="margin-top:8px;font-size:12px;color:var(--xm-muted)">正在探测本地 ASR 引擎环境…</div>
          <div class="xm-asr-meter"><i id="asr-meter-fill"></i></div>
        </div>

        <div class="xm-asr-grid">
          <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <h3 style="margin:0;font-size:14px">实时转写字幕流</h3>
              <span id="asr-cue-count" style="font-size:12px;color:var(--xm-muted)">0 条字幕</span>
            </div>
            <div class="xm-asr-row" style="margin-bottom:8px">
              <input id="asr-sim-input" style="flex:1" placeholder="输入解说词或 FunASR/whisper JSON 联调测试…" />
              <button type="button" id="asr-sim-btn" class="secondary">注入字幕</button>
              <button type="button" id="asr-peak-sim" class="secondary">模拟声浪峰值</button>
            </div>
            <div id="asr-feed" class="xm-asr-feed">
              <div style="font-size:12px;color:var(--xm-muted)">启动 FunASR 监测、执行 whisper.cpp 离线转写或注入解说词后，此处实时显示带时间戳的字幕。</div>
            </div>
          </div>

          <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <h3 style="margin:0;font-size:14px">AI 精彩瞬间自动打点</h3>
              <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px">
                <input type="checkbox" id="asr-autopush" checked /> 自动推入慢动作播单
              </label>
            </div>
            <div class="xm-asr-row" style="margin-bottom:8px">
              <input id="asr-keywords" style="flex:1" value="${escHtml(rule.keywords.join(", "))}" placeholder="关键词（逗号分隔）" />
            </div>
            <div class="xm-asr-row" style="margin-bottom:10px;font-size:12px">
              <span>音频峰值阈值</span>
              <input id="asr-peak-th" type="range" min="-24" max="-1" step="1" value="${rule.audioPeakDbfsThreshold}" style="width:100px" />
              <span id="asr-peak-val" style="font-family:var(--xm-mono,monospace)">${rule.audioPeakDbfsThreshold} dBFS</span>
              <span>前置(s)</span>
              <input id="asr-preroll" type="number" min="1" max="30" value="${rule.preRollSec}" style="width:54px" />
              <span>后置(s)</span>
              <input id="asr-postroll" type="number" min="1" max="30" value="${rule.postRollSec}" style="width:54px" />
            </div>
            <div id="asr-hl-list" class="xm-hl-list">
              <div style="font-size:12px;color:var(--xm-muted)">当解说词命中关键词或导播台调音台声浪峰值超阈值时，自动生成高光打点并推入慢动作播单。</div>
            </div>
          </div>
        </div>
      </div>
    `;
    const q = (sel) => el.querySelector(sel);
    const elapsedSec = () => Number(((Date.now() - sessionStartMs) / 1e3).toFixed(2));
    const saveTextFile = (filename, content) => {
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1e3);
    };
    const pushHighlightToReplay = async (hl) => {
      const sourcePath = q("#asr-source-path").value.trim() || "cam1";
      const payload = buildReplayPlaylistPayload(hl, sourcePath, rule.replaySpeed);
      const res = await ctx.call("mediamtx.replay.playlist.add", payload);
      ctx.show(res);
      if (!res.error) {
        hl.pushedToReplay = true;
        renderHighlights();
      }
    };
    const ingestCue = (cue) => {
      cues = [...cues, cue];
      renderCues();
      const hl = detectHighlightFromCue(
        cue,
        rule,
        highlights,
        latestPeakDbfs > -60 ? latestPeakDbfs : void 0
      );
      if (hl) {
        highlights = [hl, ...highlights];
        renderHighlights();
        if (autoPushReplay) void pushHighlightToReplay(hl);
      }
    };
    const renderCues = () => {
      q("#asr-cue-count").textContent = `${cues.length} 条字幕`;
      const feed = q("#asr-feed");
      if (cues.length === 0) {
        feed.innerHTML = '<div style="font-size:12px;color:var(--xm-muted)">暂无字幕记录</div>';
        return;
      }
      feed.innerHTML = cues.slice(-80).reverse().map(
        (c) => `
          <div class="xm-asr-cue">
            <span class="xm-asr-ts">${fmtTimecode(c.startSec)}</span>
            <span style="flex:1">${escHtml(c.text)}</span>
            <span style="font-size:10px;color:var(--xm-muted)">${escHtml(c.provider)}</span>
          </div>
        `
      ).join("");
    };
    const renderHighlights = () => {
      const box = q("#asr-hl-list");
      if (highlights.length === 0) {
        box.innerHTML = '<div style="font-size:12px;color:var(--xm-muted)">尚未触发自动打点</div>';
        return;
      }
      box.innerHTML = highlights.map(
        (h) => `
          <div class="xm-hl-card ${h.pushedToReplay ? "pushed" : ""}" data-id="${escHtml(h.id)}">
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:700">
              <span>${escHtml(h.label)}</span>
              <span style="font-family:var(--xm-mono,monospace);font-size:11px;color:var(--xm-muted)">${fmtTimecode(h.startSec)} → ${fmtTimecode(h.endSec)}</span>
            </div>
            <div style="font-size:11px;color:var(--xm-muted)">${escHtml(h.transcriptSnippet)}</div>
            <div class="xm-asr-row">
              <button type="button" class="secondary" data-push="${escHtml(h.id)}" style="padding:3px 9px;font-size:11px">${h.pushedToReplay ? "✓ 已推入慢动作播单" : "⚡ 推入慢动作播单"}</button>
            </div>
          </div>
        `
      ).join("");
      box.querySelectorAll("[data-push]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const hl = highlights.find((x) => x.id === btn.dataset.push);
          if (hl) void pushHighlightToReplay(hl);
        });
      });
    };
    const closeFunAsrWs = () => {
      if (funAsrWs) {
        try {
          funAsrWs.close();
        } catch {
        }
        funAsrWs = null;
      }
    };
    const stopHostFunAsr = async () => {
      if (!hostFunAsrActive) return;
      hostFunAsrActive = false;
      await ctx.call("mediamtx.asr.stream.stop").catch(() => void 0);
    };
    const connectFunAsr = async () => {
      var _a, _b;
      closeFunAsrWs();
      await stopHostFunAsr();
      const sourcePath = q("#asr-source-path").value.trim() || "cam1";
      const wsUrl = q("#asr-ws-url").value.trim() || "ws://127.0.0.1:10095";
      const statusEl = q("#asr-status");
      statusEl.textContent = `正在启动 Host 实时音轨→FunASR 字幕流 (${sourcePath} → ${wsUrl})…`;
      const hostRes = await ctx.call("mediamtx.asr.stream.start", { sourcePath, wsUrl });
      if (!active) return;
      if (!hostRes.error && ((_a = hostRes.asr) == null ? void 0 : _a.running)) {
        hostFunAsrActive = true;
        const pidInfo = hostRes.asr.pid ? `, PID ${hostRes.asr.pid}` : "";
        const engBadge = hostRes.asr.engine === "xmedia-kit" ? " [xmedia-kit C++]" : hostRes.asr.engine === "ffmpeg-cli" ? " [FFmpeg CLI]" : "";
        statusEl.textContent = `● Host 实时音轨已接入 FunASR 2pass${engBadge} (${sourcePath} → ${hostRes.asr.wsUrl ?? wsUrl}${pidInfo})`;
        return;
      }
      const hostHint = ((_b = hostRes.error) == null ? void 0 : _b.message) ? `（Host 桥未就绪：${hostRes.error.message}）` : "";
      statusEl.textContent = `正在浏览器直连 FunASR WebSocket (${wsUrl})…${hostHint}`;
      try {
        const ws = new WebSocket(wsUrl);
        funAsrWs = ws;
        ws.addEventListener("open", () => {
          const handshake = buildFunAsrStartMessage({ wavName: sourcePath });
          ws.send(JSON.stringify(handshake));
          statusEl.textContent = `● 已连接 FunASR 2pass (${wsUrl}) — 等待实时语音帧`;
        });
        ws.addEventListener("message", (ev) => {
          if (!active) return;
          const cue = parseFunAsrMessage(String(ev.data), elapsedSec());
          if (cue) ingestCue(cue);
        });
        ws.addEventListener("error", () => {
          statusEl.textContent = `FunASR 连接失败：请确认本地 FunASR 服务已监听 ${wsUrl}`;
        });
        ws.addEventListener("close", () => {
          if (funAsrWs === ws) funAsrWs = null;
          if (active && provider === "funasr-ws") {
            statusEl.textContent = "FunASR WebSocket 连接已关闭";
          }
        });
      } catch (e) {
        statusEl.textContent = `FunASR 连接异常：${e instanceof Error ? e.message : String(e)}`;
      }
    };
    const runWhisperOffline = async () => {
      const input = q("#asr-file-input").value.trim();
      const modelPath = q("#asr-model-path").value.trim();
      const statusEl = q("#asr-status");
      if (!input || !modelPath) {
        statusEl.textContent = "请先填写待转写音视频文件路径与 whisper.cpp ggml 模型路径";
        return;
      }
      statusEl.textContent = "正在调用 Host 原生抽音 + whisper-cli 离线转写…";
      const res = await ctx.call("mediamtx.asr.transcribe", { input, modelPath, language: "zh" });
      ctx.show(res);
      if (res.error) {
        statusEl.textContent = `离线转写失败：${res.error.message ?? "请检查 whisper-cli 与模型路径"}`;
        return;
      }
      const returned = res.cues ?? [];
      for (const item of returned) {
        ingestCue({
          id: `whisper-${Date.now()}-${Math.round(item.startSec * 10)}`,
          startSec: item.startSec,
          endSec: item.endSec,
          text: item.text,
          provider: "whisper-http",
          isFinal: true
        });
      }
      const engBadge = res.engine === "xmedia-kit" ? " [xmedia-kit C++]" : res.engine === "ffmpeg-cli" ? " [FFmpeg CLI]" : "";
      statusEl.textContent = `✓ whisper.cpp 转写完成${engBadge}：共 ${returned.length} 条字幕（耗时 ${res.elapsedMs ?? 0} ms）`;
    };
    const probeHostAsr = async () => {
      var _a;
      const [res, streamRes] = await Promise.all([
        ctx.call("mediamtx.asr.status"),
        ctx.call("mediamtx.asr.stream.status")
      ]);
      if (res.error) {
        q("#asr-status").textContent = "待机中 — Host ASR 探测暂不可用";
        return;
      }
      if (res.defaultFunAsrWsUrl) {
        q("#asr-ws-url").value = res.defaultFunAsrWsUrl;
      }
      if (!streamRes.error && ((_a = streamRes.asr) == null ? void 0 : _a.running)) {
        active = true;
        hostFunAsrActive = true;
        if (streamRes.asr.sourcePath) q("#asr-source-path").value = streamRes.asr.sourcePath;
        if (streamRes.asr.wsUrl) q("#asr-ws-url").value = streamRes.asr.wsUrl;
        const pidInfo = streamRes.asr.pid ? `, PID ${streamRes.asr.pid}` : "";
        const engBadge = streamRes.asr.engine === "xmedia-kit" ? " [xmedia-kit C++]" : streamRes.asr.engine === "ffmpeg-cli" ? " [FFmpeg CLI]" : "";
        q("#asr-status").textContent = `● 已恢复 Host 实时字幕流${engBadge} (${streamRes.asr.sourcePath || "cam1"} → ${streamRes.asr.wsUrl || ""}${pidInfo})`;
        return;
      }
      const ff = res.ffmpegBinary ? "ffmpeg ✓" : "ffmpeg 未检测到";
      const wh = res.whisperBinary ? "whisper-cli ✓" : "whisper-cli 未检测到";
      q("#asr-status").textContent = `待机中 — 本地环境：${ff} · ${wh} · FunASR 默认 ${res.defaultFunAsrWsUrl ?? "ws://127.0.0.1:10095"}`;
    };
    const unsubAsr = ctx.on("xmedia:asr-result", (payload) => {
      if (!active) return;
      if (typeof payload === "string") {
        const cue = parseFunAsrMessage(payload, elapsedSec());
        if (cue) ingestCue(cue);
        return;
      }
      for (const c of parseWhisperCppResponse(payload, elapsedSec())) ingestCue(c);
    });
    const unsubHostAsr = ctx.on("mediamtx.asr.result", (payload) => {
      if (!active || !payload || typeof payload.raw !== "string") return;
      const cue = parseFunAsrMessage(payload.raw, elapsedSec());
      if (cue) ingestCue(cue);
    });
    const unsubPeak = ctx.on("xmedia:audio-peak", (payload) => {
      if (typeof (payload == null ? void 0 : payload.peakDbfs) !== "number" || !Number.isFinite(payload.peakDbfs)) return;
      latestPeakDbfs = payload.peakDbfs;
      const pct = Math.max(0, Math.min(100, (latestPeakDbfs + 60) / 60 * 100));
      q("#asr-meter-fill").style.width = `${pct.toFixed(1)}%`;
      if (!active) return;
      const hl = detectHighlightFromAudioPeak(latestPeakDbfs, elapsedSec(), rule, highlights);
      if (hl) {
        highlights = [hl, ...highlights];
        renderHighlights();
        if (autoPushReplay) void pushHighlightToReplay(hl);
      }
    });
    const syncProviderUi = () => {
      const isWhisper = provider === "whisper-http";
      q("#asr-whisper-row").style.display = isWhisper ? "flex" : "none";
      q("#asr-ws-url").style.display = isWhisper ? "none" : "";
    };
    q("#asr-provider").addEventListener("change", (e) => {
      provider = e.target.value;
      syncProviderUi();
    });
    q("#asr-pick-file").addEventListener("click", async () => {
      const res = await ctx.call("xmedia.files.pick");
      if (!res.error && res.path) {
        q("#asr-file-input").value = res.path;
      }
    });
    q("#asr-run-whisper").addEventListener("click", () => {
      active = true;
      void runWhisperOffline();
    });
    q("#asr-start-btn").addEventListener("click", () => {
      active = true;
      sessionStartMs = Date.now();
      if (provider === "funasr-ws") {
        void connectFunAsr();
      } else {
        void runWhisperOffline();
      }
    });
    q("#asr-stop-btn").addEventListener("click", () => {
      active = false;
      closeFunAsrWs();
      void stopHostFunAsr();
      q("#asr-status").textContent = "字幕监测已停止";
      q("#asr-meter-fill").style.width = "0%";
    });
    q("#asr-clear").addEventListener("click", () => {
      cues = [];
      highlights = [];
      renderCues();
      renderHighlights();
    });
    q("#asr-export-srt").addEventListener("click", () => {
      saveTextFile(`xmedia-subtitles-${Date.now()}.srt`, exportSubtitlesSrt(cues));
    });
    q("#asr-export-vtt").addEventListener("click", () => {
      saveTextFile(`xmedia-subtitles-${Date.now()}.vtt`, exportSubtitlesVtt(cues));
    });
    q("#asr-sim-btn").addEventListener("click", () => {
      const inp = q("#asr-sim-input");
      const raw = inp.value.trim() || "漂亮！压哨绝杀三分命中！";
      const now = elapsedSec();
      if (raw.startsWith("{")) {
        const parsedFun = parseFunAsrMessage(raw, now);
        if (parsedFun) {
          ingestCue(parsedFun);
          inp.value = "";
          return;
        }
      }
      ingestCue({
        id: `sim-${Date.now()}`,
        startSec: now,
        endSec: now + 3,
        text: raw,
        provider,
        isFinal: true
      });
      inp.value = "";
    });
    q("#asr-peak-sim").addEventListener("click", () => {
      const db = Math.max(rule.audioPeakDbfsThreshold + 2.5, -3.5);
      latestPeakDbfs = db;
      q("#asr-meter-fill").style.width = "92%";
      const hl = detectHighlightFromAudioPeak(db, elapsedSec(), rule, highlights);
      if (hl) {
        highlights = [hl, ...highlights];
        renderHighlights();
        if (autoPushReplay) void pushHighlightToReplay(hl);
      }
    });
    q("#asr-autopush").addEventListener("change", (e) => {
      autoPushReplay = e.target.checked;
    });
    q("#asr-keywords").addEventListener("change", (e) => {
      rule.keywords = e.target.value.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
    });
    q("#asr-peak-th").addEventListener("input", (e) => {
      rule.audioPeakDbfsThreshold = Number(e.target.value);
      q("#asr-peak-val").textContent = `${rule.audioPeakDbfsThreshold} dBFS`;
    });
    q("#asr-preroll").addEventListener("change", (e) => {
      rule.preRollSec = Math.max(1, Number(e.target.value) || 6);
    });
    q("#asr-postroll").addEventListener("change", (e) => {
      rule.postRollSec = Math.max(1, Number(e.target.value) || 4);
    });
    syncProviderUi();
    void probeHostAsr();
    el.__asrCleanup = () => {
      active = false;
      closeFunAsrWs();
      void stopHostFunAsr();
      unsubAsr();
      unsubHostAsr();
      unsubPeak();
    };
  },
  unmount(el) {
    var _a;
    (_a = el.__asrCleanup) == null ? void 0 : _a.call(el);
  }
};
export {
  plugin as default
};
