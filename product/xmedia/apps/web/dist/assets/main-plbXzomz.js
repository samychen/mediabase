const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./index-w1zvJ4z-.js","./mp4box-B8Dr3sm0.js","./index-DnW_KC_I.js","./jsx-runtime-Dy4kPnC5.js","./index-DDyq1DHh.js","./index-C1LC0lVS.js","./client-CCMDGSiV.js"])))=>i.map(i=>d[i]);
var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j;
import { e as escHtml, r as renderMarkdown } from "./agent-md-C3TdGbiK.js";
import { s as sanitizeStepResultForDisplay, e as extractStepImages, C as CUA_QUICK_SCENARIOS } from "./step-media-ZY4gfqia.js";
import { _ as __vitePreload } from "./preload-helper-BbOs9S9B.js";
import { m as mountThemePicker } from "./themes-BQ907Vrm.js";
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
const SLASH_COMMANDS = [
  { cmd: "/status", label: "诊断流服务与推流", desc: "检查 MediaMTX、在线路径与推流任务池" },
  { cmd: "/recordings", label: "汇总录制录像", desc: "列出所有路径的录制录像并支持一键回放" },
  { cmd: "/sessions", label: "查看活跃会话", desc: "查看所有推流与观看连接（RTMP / WebRTC / HLS）" },
  { cmd: "/memory", label: "查看或写入记忆", desc: "查看长期记忆，或 /memory <内容> 立即记住" },
  { cmd: "/cua", label: "桌面控制 (Cua Driver)", desc: "查看本机 cua-driver 连接状态、一键连接与桌面快捷场景" },
  { cmd: "/tools", label: "查看 AI 工具目录", desc: "列出宿主注册的全部 xmedia / MediaMTX 工具" },
  { cmd: "/mcp", label: "查看 MCP 接入", desc: "获取外部开源 Agent 客户端的 MCP 端点信息" },
  { cmd: "/clear", label: "清空当前对话", desc: "清除本会话的消息记录" }
];
const VIEW_TITLES = {
  live: "实时转码推流",
  monitor: "转码监控",
  stream: "流服务控制台",
  player: "录像回放",
  sync: "同步回放",
  bake: "HTML 烘焙",
  config: "流服务配置",
  studio: "Xmedia Studio",
  engine: "引擎与指标"
};
const MEMORY_CATEGORIES = {
  preference: "偏好",
  environment: "环境",
  note: "经验"
};
const WORKBUDDY_DEFAULT_MODELS = [
  { id: "auto", name: "Auto", provider: "workbuddy", vendor: "auto", source: "workbuddy-builtin" },
  { id: "hy4", name: "Hy4", provider: "workbuddy", vendor: "hunyuan", badge: "上新", rate: "0.29x", source: "workbuddy-builtin" },
  { id: "hy4-flash", name: "Hy4 flash", provider: "workbuddy", vendor: "hunyuan", badge: "限免", rate: "0.00x", free: true, source: "workbuddy-builtin" },
  { id: "step-5", name: "Step-5", provider: "workbuddy", vendor: "stepfun", rate: "0.33x", source: "workbuddy-builtin" },
  { id: "space-bunny", name: "Space-Bunny", provider: "workbuddy", vendor: "space-bunny", rate: "0.08x", source: "workbuddy-builtin" },
  { id: "minimax-m4", name: "MiniMax-M4", provider: "workbuddy", vendor: "minimax", rate: "0.35x", source: "workbuddy-builtin" },
  { id: "deepseek-v4.1-flash", name: "Deepseek-V4.1-Flash", provider: "workbuddy", vendor: "deepseek", rate: "0.11x", source: "workbuddy-builtin" },
  { id: "deepseek-v4-pro", name: "Deepseek-V4-Pro", provider: "workbuddy", vendor: "deepseek", badge: "错峰优惠", rate: "0.51x", source: "workbuddy-builtin" },
  { id: "glm-5.4", name: "GLM-5.4", provider: "workbuddy", vendor: "zhipu", badge: "订阅优先", rate: "0.69x", source: "workbuddy-builtin" }
];
const OPENCODE_DEFAULT_MODELS = [
  { id: "hy4-flash-free", name: "Hy4 flash", provider: "opencode", vendor: "hunyuan", baseUrl: "https://opencode.ai/inference/v1", free: true, badge: "限免", rate: "0.00x", source: "opencode-builtin" },
  { id: "big-pickle", name: "Big Pickle", provider: "opencode", vendor: "opencode", baseUrl: "https://opencode.ai/inference/v1", free: true, badge: "免费", rate: "0.00x", source: "opencode-builtin" },
  { id: "deepseek-v4.1-flash-free", name: "DeepSeek-V4.1-Flash", provider: "opencode", vendor: "opencode", baseUrl: "https://opencode.ai/inference/v1", free: true, badge: "免费", rate: "0.00x", source: "opencode-builtin" },
  { id: "minimax-m2.5-free", name: "MiniMax-M2.5", provider: "opencode", vendor: "opencode", baseUrl: "https://opencode.ai/inference/v1", free: true, badge: "免费", rate: "0.00x", source: "opencode-builtin" },
  { id: "mimo-v2.6-flash-free", name: "MiMo-V2.6-Flash", provider: "opencode", vendor: "opencode", baseUrl: "https://opencode.ai/inference/v1", free: true, badge: "免费", rate: "0.00x", source: "opencode-builtin" },
  { id: "nemotron-3-super-free", name: "Nemotron-3-Super", provider: "opencode", vendor: "opencode", baseUrl: "https://opencode.ai/inference/v1", free: true, badge: "免费", rate: "0.00x", source: "opencode-builtin" },
  { id: "gpt-5-nano", name: "GPT-5-Nano", provider: "opencode", vendor: "opencode", baseUrl: "https://opencode.ai/inference/v1", free: true, badge: "免费", rate: "0.00x", source: "opencode-builtin" }
];
function vendorIconHtml(vendor, id, small = false) {
  const key = `${vendor ?? ""} ${id}`.toLowerCase();
  const cls = small ? "cp-mp-ico sm" : "cp-mp-ico";
  if (key.includes("auto")) {
    return `<span class="${cls}" style="background:#232732;color:#e5e7eb"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/><path d="M9 15l3-7 3 7"/><path d="M10 13h4"/></svg></span>`;
  }
  if (key.includes("hunyuan") || key.includes("hy4")) {
    return `<span class="${cls}" style="background:#1f2430;color:#e5e7eb"><svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 3.2a6.8 6.8 0 0 1 6.2 4c-1.8-.8-4-.5-5.7 1.1-1.6 1.5-2 3.8-1.1 5.6A6.8 6.8 0 0 1 12 5.2z"/></svg></span>`;
  }
  if (key.includes("step")) {
    return `<span class="${cls}" style="background:#ffffff;color:#111827"><svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5" opacity="0.35"/><rect x="4" y="13" width="7" height="7" rx="1.5" opacity="0.35"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg></span>`;
  }
  if (key.includes("bunny")) {
    return `<span class="${cls}" style="background:linear-gradient(135deg,#7c3aed,#6366f1);color:#fff">🐰</span>`;
  }
  if (key.includes("minimax")) {
    return `<span class="${cls}" style="background:#232732;color:#e5e7eb"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 14v-4M8 17V7M12 19V5M16 16V8M20 14v-4"/></svg></span>`;
  }
  if (key.includes("deepseek")) {
    return `<span class="${cls}" style="background:#1e293b;color:#93c5fd"><svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M20.5 11.5c-.9-2.7-3.8-4.5-7.4-4.5-4.3 0-7.6 2.7-7.6 6.2 0 1.9 1 3.6 2.7 4.7-.2.9-.7 1.7-1.4 2.1 1.4 0 2.8-.4 3.8-1.1.8.2 1.6.3 2.5.3 4.3 0 7.7-2.6 7.7-6.1 0-.6-.1-1.1-.3-1.6z"/></svg></span>`;
  }
  if (key.includes("zhipu") || key.includes("glm")) {
    return `<span class="${cls}" style="background:#232732;color:#f3f4f6;font-family:Georgia,serif;font-size:12px">Z</span>`;
  }
  if (key.includes("opencode")) {
    return `<span class="${cls}" style="background:#064e3b;color:#34d399;font-size:9.5px">OC</span>`;
  }
  return `<span class="${cls}" style="background:#2a303c;color:#cbd5e1">AI</span>`;
}
const PROVIDER_PRESETS = [
  {
    id: "workbuddy",
    label: "WorkBuddy / CodeBuddy（自动扫描 · 免填密钥）",
    keyRequired: false,
    baseHint: "已自动扫描本机 WorkBuddy 模型，切换模型自动带入接口地址",
    hint: "自动扫描本机 ~/.workbuddy-ai / ~/.workbuddy / ~/.codebuddy 全部模型，无需填写密钥，直接切换即用",
    models: [
      { id: "hunyuan-lite", label: "hunyuan-lite（免费 · 推荐）" },
      { id: "hunyuan-turbos-latest", label: "hunyuan-turbos-latest（高速均衡）" },
      { id: "hunyuan-t1-latest", label: "hunyuan-t1-latest（深度推理）" }
    ]
  },
  {
    id: "opencode",
    label: "OpenCode（免费模型 · 自动扫描）",
    keyRequired: false,
    baseHint: "选择 OpenCode 免费模型后自动带入公开推理地址（免密钥或填个人 Key）",
    hint: "自动扫描本机 opencode CLI 或 OpenCode 官方免费模型目录，选择即可直接接入",
    models: []
  },
  {
    id: "deepseek",
    label: "DeepSeek（官方默认）",
    keyRequired: true,
    baseHint: "留空自动使用宿主默认 DeepSeek 接口",
    hint: "DeepSeek 工具调用稳定；地址留空即走宿主默认官方接口，只需填写 API Key",
    models: [
      { id: "deepseek-chat", label: "deepseek-chat（通用 · 推荐）" },
      { id: "deepseek-reasoner", label: "deepseek-reasoner（深度推理）" },
      { id: "deepseek-v4-flash", label: "deepseek-v4-flash（快速经济）" },
      { id: "deepseek-v4-pro", label: "deepseek-v4-pro（旗舰推理）" }
    ]
  },
  {
    id: "zhipu",
    label: "智谱 BigModel（免费 GLM-4-Flash）",
    keyRequired: true,
    baseHint: "填写智谱开放平台 OpenAI 兼容 /v4 地址",
    hint: "glm-4-flash 与 glm-4.5-flash 支持免费调用，工具调用兼容性好",
    models: [
      { id: "glm-4-flash", label: "glm-4-flash（免费 · 推荐）" },
      { id: "glm-4.5-flash", label: "glm-4.5-flash（免费 · 新版）" },
      { id: "glm-4-air", label: "glm-4-air（高性价比）" }
    ]
  },
  {
    id: "siliconflow",
    label: "硅基流动 SiliconFlow（免费开源模型）",
    keyRequired: true,
    baseHint: "填写硅基流动 OpenAI 兼容 /v1 地址",
    hint: "多款主流 7B/9B 开源模型提供免费额度，国内直连稳定",
    models: [
      { id: "Qwen/Qwen2.5-7B-Instruct", label: "Qwen2.5-7B-Instruct（免费）" },
      { id: "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B", label: "DeepSeek-R1-Distill-Qwen-7B（免费）" },
      { id: "THUDM/glm-4-9b-chat", label: "GLM-4-9B-Chat（免费）" },
      { id: "deepseek-ai/DeepSeek-V3", label: "DeepSeek-V3" }
    ]
  },
  {
    id: "openrouter",
    label: "OpenRouter（免费 :free 模型）",
    keyRequired: true,
    baseHint: "填写 OpenRouter /api/v1 接口地址",
    hint: "带 :free 后缀的模型可免费调用，支持多家开源旗舰模型",
    models: [
      { id: "deepseek/deepseek-chat-v3-0324:free", label: "DeepSeek V3（免费）" },
      { id: "qwen/qwen3-32b:free", label: "Qwen3 32B（免费）" },
      { id: "meta-llama/llama-3.3-70b-instruct:free", label: "Llama 3.3 70B（免费）" }
    ]
  },
  {
    id: "ollama",
    label: "本地 Ollama（完全免费 · 免密钥）",
    keyRequired: false,
    baseHint: "填写本机 Ollama OpenAI 兼容服务地址（默认端口 11434，后缀 /v1）",
    hint: "本机离线免费运行开源模型，无需填写访问密钥",
    models: [
      { id: "qwen2.5:14b", label: "qwen2.5:14b（本地免费 · 工具调用强）" },
      { id: "qwen2.5:7b", label: "qwen2.5:7b（本地免费 · 轻量）" },
      { id: "deepseek-r1:8b", label: "deepseek-r1:8b（本地免费 · 推理）" },
      { id: "llama3.1:8b", label: "llama3.1:8b（本地免费）" }
    ]
  },
  {
    id: "lmstudio",
    label: "本地 LM Studio（完全免费 · 免密钥）",
    keyRequired: false,
    baseHint: "填写本机 LM Studio Local Server 地址（默认端口 1234，后缀 /v1）",
    hint: "本机 LM Studio 桌面端免费运行，无需填写访问密钥",
    models: [
      { id: "local-model", label: "local-model（当前加载模型）" }
    ]
  },
  {
    id: "custom",
    label: "自定义 OpenAI 兼容接口",
    keyRequired: true,
    baseHint: "填写任意 OpenAI 兼容 Base URL 或完整 /chat/completions 地址",
    hint: "兼容所有 OpenAI Chat Completions 接口（支持带或不带 /chat/completions 后缀）",
    models: []
  }
];
const STORAGE_THREADS = "xmedia:copilot:threads:v1";
const STORAGE_ACTIVE = "xmedia:copilot:active:v1";
const STORAGE_OPEN = "xmedia:copilot:open:v1";
const STORAGE_WIDTH = "xmedia:copilot:width:v1";
const STORAGE_STEPS = "xmedia:copilot:maxSteps:v1";
const STORAGE_APPROVE = "xmedia:copilot:approve:v1";
function isLocalUrl(url) {
  if (/^cli:\/\//i.test(url.trim())) return true;
  try {
    const { hostname, pathname } = new URL(url);
    if (hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]") return true;
    if (hostname === "opencode.ai" && (/^\/inference\b/i.test(pathname) || /^\/zen\b/i.test(pathname))) return true;
    return false;
  } catch {
    return false;
  }
}
function genId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
function formatRelTime(ts) {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 6e4) return "刚刚";
  if (diff < 36e5) return `${Math.floor(diff / 6e4)}分钟前`;
  if (diff < 864e5) return `${Math.floor(diff / 36e5)}小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}
function loadLocalThreads() {
  try {
    const raw = localStorage.getItem(STORAGE_THREADS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
  }
  return [{ id: genId("th"), title: "新对话", updatedAt: Date.now(), messages: [] }];
}
function saveLocalThreads(threads, activeId2) {
  try {
    const compact = threads.slice(0, 30).map((th) => ({
      ...th,
      messages: th.messages.map((m) => m.steps && m.steps.length > 0 ? { ...m, steps: m.steps.map((s) => s.result !== void 0 ? { ...s, result: sanitizeStepResultForDisplay(s.result) } : s) } : m)
    }));
    localStorage.setItem(STORAGE_THREADS, JSON.stringify(compact));
    localStorage.setItem(STORAGE_ACTIVE, activeId2);
  } catch {
  }
}
function readPageContext(ctx) {
  var _a2, _b2, _c2, _d2, _e2, _f2;
  const viewId = ((_a2 = ctx.activeView) == null ? void 0 : _a2.call(ctx)) ?? "live";
  const viewTitle = VIEW_TITLES[viewId] ?? viewId;
  const pathInput = document.querySelector("#view-live #path");
  const fileInput = document.querySelector("#view-live #input");
  const loopInput = document.querySelector("#view-live #loop");
  const recSelect = document.querySelector("#view-stream #rec-path");
  const liveErr = document.querySelector("#view-live #player-state");
  const playerFail = document.querySelector("#view-player .badge.fail");
  const consoleChipEl = document.querySelector("#console-chip");
  const path = viewId === "stream" && (recSelect == null ? void 0 : recSelect.value) ? recSelect.value : ((_b2 = pathInput == null ? void 0 : pathInput.value) == null ? void 0 : _b2.trim()) || void 0;
  const inputFile = ((_c2 = fileInput == null ? void 0 : fileInput.value) == null ? void 0 : _c2.trim()) || void 0;
  const loop = loopInput ? loopInput.checked : void 0;
  const errText = viewId === "live" && liveErr && liveErr.style.color ? (_d2 = liveErr.textContent) == null ? void 0 : _d2.trim() : viewId === "player" && ((_e2 = playerFail == null ? void 0 : playerFail.textContent) == null ? void 0 : _e2.trim()) ? playerFail.textContent.trim() : void 0;
  const chip = (_f2 = consoleChipEl == null ? void 0 : consoleChipEl.textContent) == null ? void 0 : _f2.trim();
  const consoleChip = chip && chip !== "—" ? chip.slice(0, 120) : void 0;
  return {
    viewId,
    viewTitle,
    ...path ? { path } : {},
    ...inputFile ? { inputFile } : {},
    ...loop !== void 0 ? { loop } : {},
    ...errText ? { error: errText } : {},
    ...consoleChip ? { consoleChip } : {}
  };
}
function mountCopilot(ctx) {
  const { call: call2, show: show2 } = ctx;
  let threads = loadLocalThreads();
  let activeThreadId = localStorage.getItem(STORAGE_ACTIVE) || threads[0].id;
  if (!threads.some((t) => t.id === activeThreadId)) activeThreadId = threads[0].id;
  let hostSynced = false;
  let historyQuery = "";
  let memories = [];
  let memoryFilePath = "";
  let isOpen = localStorage.getItem(STORAGE_OPEN) === "1";
  let drawerWidth = Math.max(340, Math.min(680, Number(localStorage.getItem(STORAGE_WIDTH) || "420") || 420));
  let maxSteps = Math.max(1, Math.min(12, Number(localStorage.getItem(STORAGE_STEPS) || "8") || 8));
  let attachContext = true;
  let requireApproval = localStorage.getItem(STORAGE_APPROVE) !== "0";
  let running = false;
  let streamingMsgId = null;
  let runStartAt = 0;
  let timerHandle = null;
  let liveSteps = [];
  let pendingApproval = null;
  let tools = [];
  let llmSettings = { base: "", model: "", key: "", vision: "auto" };
  let scannedCatalog = { workbuddy: [...WORKBUDDY_DEFAULT_MODELS], opencode: [...OPENCODE_DEFAULT_MODELS], endpoint: [], sources: [], scannedAt: 0 };
  let scanningModels = false;
  let modelPickerOpen = false;
  let modelPickerQuery = "";
  let composing = false;
  let compositionEndedAt = 0;
  let slashIndex = 0;
  let historyOpen = false;
  const currentThread = () => {
    let t = threads.find((x) => x.id === activeThreadId);
    if (!t) {
      t = { id: genId("th"), title: "新对话", updatedAt: Date.now(), messages: [] };
      threads.unshift(t);
      activeThreadId = t.id;
    }
    return t;
  };
  const persistThread = (th) => {
    saveLocalThreads(threads, activeThreadId);
    if (th.messages.length === 0) return;
    void call2("agent.threads.save", {
      thread: {
        id: th.id,
        title: th.title,
        updatedAt: th.updatedAt,
        messages: th.messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          ...m.mode ? { mode: m.mode } : {},
          ...m.steps && m.steps.length > 0 ? { steps: m.steps } : {},
          ...m.elapsedMs !== void 0 ? { elapsedMs: m.elapsedMs } : {},
          ...m.error ? { error: m.error } : {},
          ts: m.ts
        }))
      }
    }).then((res) => {
      if (res && !res.error) hostSynced = true;
    }).catch(() => {
    });
  };
  const syncThreadsFromHost = async () => {
    try {
      const res = await call2("agent.threads.list", {});
      if (!res || res.error || !Array.isArray(res.threads)) return;
      hostSynced = true;
      if (res.threads.length === 0) {
        for (const th of threads) {
          if (th.messages.length > 0) persistThread(th);
        }
        return;
      }
      const byId = /* @__PURE__ */ new Map();
      for (const t of res.threads) byId.set(t.id, t);
      for (const local of threads) {
        const existing = byId.get(local.id);
        if (!existing || local.updatedAt > existing.updatedAt && local.messages.length >= existing.messages.length) {
          byId.set(local.id, local);
        }
      }
      threads = [...byId.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, 50);
      if (!threads.some((t) => t.id === activeThreadId)) activeThreadId = threads[0].id;
      saveLocalThreads(threads, activeThreadId);
      renderMessages();
      if (historyOpen) renderHistoryPop();
    } catch {
    }
  };
  const loadMemories = async () => {
    try {
      const res = await call2("agent.memory.list", {});
      if (res && !res.error && Array.isArray(res.items)) {
        memories = res.items;
        memoryFilePath = typeof res.file === "string" ? res.file : "";
      }
    } catch {
    }
    renderMemoryTab();
  };
  const host = document.createElement("div");
  host.id = "xm-copilot-root";
  host.innerHTML = `
    <button id="cp-fab" class="cp-fab" title="打开 AI Copilot (⌘K)">
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z"/><path d="M5 17l.9 2.1L8 20l-2.1.9L5 23l-.9-2.1L2 20l2.1-.9L5 17z"/></svg>
      <span>AI Copilot</span>
      <kbd>⌘K</kbd>
    </button>

    <aside id="cp-drawer" class="cp-drawer" aria-label="xmedia AI Copilot">
      <div id="cp-resize" class="cp-resize" title="拖拽调整宽度"></div>
      <div class="cp-head">
        <div class="cp-head-left">
          <span class="cp-spark">✨</span>
          <button id="cp-thread-btn" class="cp-thread-btn" title="切换或搜索历史会话">
            <span id="cp-thread-title">新对话</span>
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>
          </button>
          <span id="cp-mode-pill" class="cp-pill">内置引擎</span>
        </div>
        <div class="cp-head-actions">
          <button id="cp-mem-btn" class="cp-icon-btn" title="长期记忆管理">🧠</button>
          <button id="cp-new-btn" class="cp-icon-btn" title="新建对话">+</button>
          <button id="cp-cfg-btn" class="cp-icon-btn" title="模型、记忆与工具设置">⚙</button>
          <button id="cp-close-btn" class="cp-icon-btn" title="收起 (Esc)">✕</button>
        </div>
      </div>

      <div id="cp-history-pop" class="cp-history-pop" style="display:none"></div>
      <div id="cp-messages" class="cp-messages"></div>

      <div class="cp-composer-wrap">
        <div id="cp-model-pop" class="cp-model-pop" style="display:none"></div>
        <div id="cp-slash-pop" class="cp-slash-pop" style="display:none"></div>
        <div class="cp-ctx-bar">
          <div class="cp-ctx-left">
            <label class="cp-ctx-chip" title="发送时自动附带当前面板、流路径、报错与实时任务快照">
              <input id="cp-ctx-toggle" type="checkbox" checked>
              <span id="cp-ctx-label">📍 读取上下文…</span>
            </label>
            <label class="cp-ctx-chip" title="AI 调用写操作工具（如启动/停止流、删除录像、改配置）前弹出确认卡">
              <input id="cp-approve-toggle" type="checkbox" ${requireApproval ? "checked" : ""}>
              <span>🛡 写操作审批</span>
            </label>
          </div>
          <span id="cp-elapsed" class="cp-elapsed"></span>
        </div>
        <div class="cp-input-box">
          <textarea id="cp-input" rows="2" placeholder="输入指令，或输入 / 查看快捷命令… (Enter 发送)"></textarea>
          <div class="cp-input-foot">
            <button id="cp-model-pick-btn" type="button" class="cp-model-btn" title="点击快速切换 WorkBuddy / OpenCode 模型">
              <span id="cp-model-pick-ico"></span>
              <span id="cp-model-pick-name" class="cp-model-btn-name">选择模型</span>
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <div class="row" style="gap:6px">
              <span id="cp-slot-input-right" class="row" style="gap:4px"></span>
              <button id="cp-stop" class="btn cp-stop-btn" style="display:none">■ 停止</button>
              <button id="cp-send" class="btn primary cp-send-btn">发送</button>
            </div>
          </div>
        </div>
      </div>
    </aside>

    <div id="cp-modal" class="cp-modal" style="display:none">
      <div class="cp-modal-card">
        <div class="cp-modal-head">
          <strong>AI Copilot 设置与长期记忆</strong>
          <button id="cp-modal-close" class="cp-icon-btn">✕</button>
        </div>
        <div class="cp-modal-tabs">
          <button class="cp-tab active" data-tab="model">模型接入</button>
          <button class="cp-tab" data-tab="memory">长期记忆 (<span id="cp-mem-count">0</span>)</button>
          <button class="cp-tab" data-tab="tools">已注册工具 (<span id="cp-tools-count">0</span>)</button>
          <button class="cp-tab" data-tab="mcp">MCP 端点</button>
        </div>
        <div id="cp-tab-model" class="cp-tab-body">
          <p class="hint" style="margin:0 0 10px">支持自动扫描本机 WorkBuddy 全部模型与 OpenCode 免费模型，下拉选择即填；未配置时自动使用内置规则引擎。</p>
          <div class="cp-field">
            <label>模型服务商 / 预设</label>
            <select id="cp-provider">${PROVIDER_PRESETS.map((p) => `<option value="${p.id}">${escHtml(p.label)}</option>`).join("")}</select>
            <div id="cp-provider-hint" class="cp-provider-hint"></div>
          </div>
          <div class="cp-field">
            <div class="row" style="justify-content:space-between;align-items:center">
              <label style="margin:0">选择模型（已扫描 + 预设）</label>
              <button id="cp-scan-btn" type="button" class="btn" style="padding:2px 9px;font-size:11.5px">🔄 扫描模型</button>
            </div>
            <select id="cp-model-sel"></select>
            <div id="cp-scan-status" class="cp-provider-hint"></div>
            <input id="cp-model" style="margin-top:6px" placeholder="输入自定义模型 ID，如 deepseek-chat / hunyuan-lite / big-pickle">
          </div>
          <div class="cp-field">
            <label>API Base URL（自动带入，一般无需修改）</label>
            <input id="cp-base" placeholder="选择扫描模型后自动带入对应接口地址">
          </div>
          <div id="cp-key-field" class="cp-field">
            <label>访问密钥（留空保持原密钥不变）</label>
            <input id="cp-key" type="password" placeholder="请填写该服务商的 API Key">
          </div>
          <div class="cp-field">
            <label>多模态看图（Cua 截图喂给视觉模型）</label>
            <select id="cp-vision">
              <option value="auto">自动识别（推荐：视觉模型传 image_url，纯文本模型自动省略）</option>
              <option value="on">强制开启（总是传 image_url，不支持时自动降级）</option>
              <option value="off">关闭（仅前端内联预览，省 Token）</option>
            </select>
          </div>
          <div class="cp-field">
            <label>单轮最大工具调用步数 (1-12)</label>
            <input id="cp-steps" type="number" min="1" max="12" value="${maxSteps}">
          </div>
          <div id="cp-cfg-msg" class="label" style="display:block;white-space:normal;word-break:break-word;margin-top:10px;min-height:18px"></div>
          <div class="row" style="margin-top:8px;justify-content:flex-end;gap:6px">
            <button id="cp-cfg-test" class="btn">测试连接</button>
            <button id="cp-cfg-clear" class="btn">恢复默认</button>
            <button id="cp-cfg-save" class="btn primary">保存（热生效）</button>
          </div>
        </div>
        <div id="cp-tab-memory" class="cp-tab-body" style="display:none">
          <p class="hint" style="margin:0 0 8px">长期记忆保存在本机宿主磁盘（<code id="cp-mem-file">~/.xmedia/agent-memory.json</code>），跨会话自动注入给 AI，LLM 也可自主读写。</p>
          <div class="row" style="margin-bottom:10px;gap:6px">
            <select id="cp-mem-cat" style="padding:7px 8px;border:1px solid var(--xm-border);border-radius:8px;font-size:12px;background:var(--xm-panel);color:var(--xm-text)">
              <option value="preference">偏好</option>
              <option value="environment">环境</option>
              <option value="note">经验</option>
            </select>
            <input id="cp-mem-input" class="grow" style="flex:1 1 200px" placeholder="例如：默认使用 libx264 推流到 test2，测试在 macOS Safari">
            <button id="cp-mem-add" class="btn primary" style="padding:6px 12px;font-size:12px">记住</button>
          </div>
          <div id="cp-mem-list" style="max-height:240px;overflow:auto;border:1px solid var(--xm-border);border-radius:8px;padding:6px 8px"></div>
        </div>
        <div id="cp-tab-tools" class="cp-tab-body" style="display:none">
          <div class="row" style="justify-content:space-between;margin-bottom:8px">
            <span class="label">宿主实时注册的全部工具（<code>tools.list</code>）</span>
            <button id="cp-tools-refresh" class="btn" style="padding:3px 10px;font-size:11.5px">刷新</button>
          </div>
          <div id="cp-tools-list" style="max-height:280px;overflow:auto;border:1px solid var(--xm-border);border-radius:8px;padding:6px 8px"></div>
        </div>
        <div id="cp-tab-mcp" class="cp-tab-body" style="display:none">
          <p class="hint" style="margin:0 0 8px">xmedia 宿主已内置标准 Streamable HTTP MCP 端点，支持外部开源 Agent 客户端直接调用全部音视频工具：</p>
          <pre id="cp-mcp-box" style="padding:10px;background:var(--xm-panel-soft);border:1px solid var(--xm-border);border-radius:8px"></pre>
          <div class="row" style="margin-top:10px">
            <button id="cp-mcp-copy" class="btn primary">复制 MCP 端点地址</button>
          </div>
        </div>
      </div>
    </div>

    <div id="cp-img-modal" class="cp-modal" style="display:none">
      <div class="cp-modal-card" style="max-width:92vw;max-height:92vh;width:auto;display:flex;flex-direction:column">
        <div class="cp-modal-head">
          <strong id="cp-img-title">桌面截图预览</strong>
          <button id="cp-img-close" class="cp-icon-btn">✕</button>
        </div>
        <div style="padding:12px;overflow:auto;text-align:center;background:#0f172a">
          <img id="cp-img-full" alt="screenshot preview" style="max-width:86vw;max-height:78vh;border-radius:8px;display:block;margin:0 auto">
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(host);
  const $2 = (id) => host.querySelector("#" + id);
  const applyDrawerLayout = () => {
    document.documentElement.style.setProperty("--xm-copilot-w", `${drawerWidth}px`);
    document.body.classList.toggle("copilot-open", isOpen);
    $2("cp-drawer").classList.toggle("open", isOpen);
    $2("cp-fab").style.display = isOpen ? "none" : "";
    localStorage.setItem(STORAGE_OPEN, isOpen ? "1" : "0");
    localStorage.setItem(STORAGE_WIDTH, String(drawerWidth));
  };
  const refreshContext = () => {
    const c = readPageContext(ctx);
    const parts = [c.viewTitle];
    if (c.path) parts.push(c.path);
    if (c.error) parts.push("有报错");
    if (memories.length > 0) parts.push(`${memories.length}条记忆`);
    $2("cp-ctx-label").textContent = `📍 ${parts.join(" · ")}`;
  };
  const isLlmConfigured = () => llmSettings.model !== "" || llmSettings.key !== "" || llmSettings.base !== "";
  const findScannedModel = (id) => [...scannedCatalog.workbuddy, ...scannedCatalog.opencode, ...scannedCatalog.endpoint].find((m) => m.id === id);
  const updateModePill = () => {
    const pill = $2("cp-mode-pill");
    const matched = llmSettings.model ? findScannedModel(llmSettings.model) : void 0;
    const displayName = (matched == null ? void 0 : matched.name) || llmSettings.model;
    if (isLlmConfigured()) {
      const local = isLocalUrl(llmSettings.base);
      pill.textContent = displayName || (local ? "本地开源模型" : "LLM Agent");
      pill.className = "cp-pill llm";
    } else {
      pill.textContent = displayName || "内置规则引擎";
      pill.className = displayName ? "cp-pill llm" : "cp-pill";
    }
    $2("cp-model-pick-ico").innerHTML = vendorIconHtml(matched == null ? void 0 : matched.vendor, llmSettings.model || "auto", true);
    $2("cp-model-pick-name").textContent = displayName || "内置引擎 · 选模型";
  };
  const renderModelPicker = () => {
    var _a2, _b2;
    const pop = $2("cp-model-pop");
    if (!modelPickerOpen) {
      pop.style.display = "none";
      return;
    }
    pop.style.display = "flex";
    const curId = llmSettings.model || "hy4-flash";
    const wbList = scannedCatalog.workbuddy.length > 0 ? scannedCatalog.workbuddy : WORKBUDDY_DEFAULT_MODELS;
    const q = modelPickerQuery.trim().toLowerCase();
    const filterItems = (items) => q ? items.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q) || (m.vendor ?? "").toLowerCase().includes(q)) : items;
    const badgeIcon = (badge) => {
      if (badge === "上新") return "💡";
      if (badge === "限免" || badge === "免费") return "🎁";
      if (badge === "错峰优惠") return "🌙";
      if (badge === "订阅优先") return "👤";
      return "";
    };
    const renderSection = (title, items) => {
      const list = filterItems(items);
      if (list.length === 0) return "";
      return `<div class="cp-mp-group">${escHtml(title)} (${list.length})</div>${list.map((m) => {
        const active = m.id === curId;
        const bCls = m.badge === "订阅优先" ? "cp-mp-badge sub" : "cp-mp-badge";
        const bHtml = m.badge ? `<span class="${bCls}">${badgeIcon(m.badge)} ${escHtml(m.badge)}</span>` : "";
        const rHtml = m.rate ? `<span class="cp-mp-rate">${escHtml(m.rate)}</span>` : "";
        return `<button type="button" class="cp-mp-row${active ? " active" : ""}" data-mp-id="${escHtml(m.id)}" data-mp-url="${escHtml(m.baseUrl ?? "")}">
          ${vendorIconHtml(m.vendor, m.id)}
          <span class="cp-mp-name">${escHtml(m.name)}</span>
          ${bHtml}
          <span class="cp-mp-right">${rHtml}<span class="cp-mp-chk">${active ? "✓" : ""}</span></span>
        </button>`;
      }).join("")}`;
    };
    const sectionsHtml = renderSection("OpenCode 免费模型（免密钥直连）", scannedCatalog.opencode) + renderSection("内置模型 / WorkBuddy", wbList) + renderSection("当前接口实时模型", scannedCatalog.endpoint);
    pop.innerHTML = `
      <div class="cp-mp-search-wrap">
        <input id="cp-mp-search" class="cp-mp-search" placeholder="搜索模型，如 dsh / hy4 / free…" value="${escHtml(modelPickerQuery)}">
      </div>
      <div class="cp-mp-scroll">
        ${sectionsHtml || '<div style="padding:16px;text-align:center;font-size:12px;color:#8c93a3">无匹配模型</div>'}
      </div>
      <div class="cp-mp-foot">
        <button type="button" id="cp-mp-scan" class="cp-mp-scan" ${scanningModels ? "disabled" : ""}>${scanningModels ? "扫描中…" : "🔄 扫描 WorkBuddy / OpenCode"}</button>
        <button type="button" id="cp-mp-cfg" class="cp-mp-cfg" title="打开模型详细配置">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/></svg>
        </button>
      </div>
    `;
    const searchInp = pop.querySelector("#cp-mp-search");
    searchInp == null ? void 0 : searchInp.addEventListener("input", () => {
      modelPickerQuery = searchInp.value;
      renderModelPicker();
      const nextInp = pop.querySelector("#cp-mp-search");
      if (nextInp) {
        nextInp.focus();
        nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
      }
    });
    pop.querySelectorAll("[data-mp-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.mpId ?? "";
        const url = btn.dataset.mpUrl ?? "";
        if (!id) return;
        modelPickerOpen = false;
        modelPickerQuery = "";
        renderModelPicker();
        llmSettings = { ...llmSettings, model: id, base: url };
        updateModePill();
        try {
          await call2("settings.set", { key: "llm.model", value: id });
          await call2("settings.set", { key: "llm.base", value: url });
        } catch {
        }
      });
    });
    (_a2 = pop.querySelector("#cp-mp-scan")) == null ? void 0 : _a2.addEventListener("click", (e) => {
      e.stopPropagation();
      void scanModels(true);
    });
    (_b2 = pop.querySelector("#cp-mp-cfg")) == null ? void 0 : _b2.addEventListener("click", () => {
      modelPickerOpen = false;
      renderModelPicker();
      openSettingsModal("model");
    });
  };
  const renderHistoryPop = () => {
    const pop = $2("cp-history-pop");
    if (!historyOpen) {
      pop.style.display = "none";
      return;
    }
    pop.style.display = "";
    const q = historyQuery.trim().toLowerCase();
    const filtered = q ? threads.filter(
      (t) => t.title.toLowerCase().includes(q) || t.messages.some((m) => m.content.toLowerCase().includes(q))
    ) : threads;
    pop.innerHTML = `
      <div class="cp-hist-head">
        <input id="cp-hist-search" class="cp-hist-search" placeholder="搜索历史会话或消息…" value="${escHtml(historyQuery)}">
        <span class="cp-hist-sync" title="会话记录已持久化到本机宿主磁盘">${hostSynced ? "● 本机同步" : "○ 本地缓存"}</span>
      </div>
      <div class="cp-hist-list">
        ${filtered.length === 0 ? '<div class="hint" style="padding:10px;text-align:center">无匹配会话</div>' : filtered.map((t) => {
      const active = t.id === activeThreadId;
      return `<div class="cp-hist-item${active ? " active" : ""}" data-tid="${t.id}">
              <div class="cp-hist-title">${escHtml(t.title)}</div>
              <div class="cp-hist-meta">${t.messages.length}条 · ${formatRelTime(t.updatedAt)}</div>
              ${threads.length > 1 ? `<button class="cp-hist-del" data-del-tid="${t.id}" title="删除会话">✕</button>` : ""}
            </div>`;
    }).join("")}
      </div>
    `;
    const searchInput = pop.querySelector("#cp-hist-search");
    searchInput == null ? void 0 : searchInput.addEventListener("input", () => {
      historyQuery = searchInput.value;
      renderHistoryPop();
      const nextInp = pop.querySelector("#cp-hist-search");
      if (nextInp) {
        nextInp.focus();
        nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
      }
    });
    pop.querySelectorAll(".cp-hist-item").forEach((item) => {
      item.addEventListener("click", (e) => {
        if (e.target.closest(".cp-hist-del")) return;
        if (running) return;
        activeThreadId = item.dataset.tid ?? activeThreadId;
        historyOpen = false;
        saveLocalThreads(threads, activeThreadId);
        renderHistoryPop();
        renderMessages();
      });
    });
    pop.querySelectorAll(".cp-hist-del").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (running) return;
        const tid = btn.dataset.delTid;
        if (!tid) return;
        threads = threads.filter((x) => x.id !== tid);
        if (threads.length === 0) threads = [{ id: genId("th"), title: "新对话", updatedAt: Date.now(), messages: [] }];
        if (activeThreadId === tid) activeThreadId = threads[0].id;
        saveLocalThreads(threads, activeThreadId);
        void call2("agent.threads.delete", { id: tid }).catch(() => {
        });
        renderHistoryPop();
        renderMessages();
      });
    });
  };
  const renderMemoryTab = () => {
    $2("cp-mem-count").textContent = String(memories.length);
    if (memoryFilePath) $2("cp-mem-file").textContent = memoryFilePath;
    const listEl = $2("cp-mem-list");
    if (memories.length === 0) {
      listEl.innerHTML = '<div class="hint" style="padding:8px 4px">暂无长期记忆。你可以在上方手动添加，或在聊天中输入 <code>/memory 你的偏好</code>，LLM 对话中也会自动记住重要偏好。</div>';
      return;
    }
    listEl.innerHTML = memories.map((m) => `
      <div class="cp-mem-row">
        <div class="cp-mem-body">
          ${m.category ? `<span class="cp-mem-cat">${escHtml(MEMORY_CATEGORIES[m.category] ?? m.category)}</span>` : ""}
          <span>${escHtml(m.content)}</span>
        </div>
        <button class="cp-hist-del" data-del-mem="${m.id}" title="删除这条记忆">✕</button>
      </div>
    `).join("");
    listEl.querySelectorAll("[data-del-mem]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.delMem;
        if (!id) return;
        await call2("agent.memory.delete", { id }).catch(() => null);
        await loadMemories();
        refreshContext();
      });
    });
  };
  const renderStepTrace = (steps) => {
    if (!steps || steps.length === 0) return "";
    const thumbs = [];
    const cardsHtml = steps.map((s) => {
      const ok = s.error === void 0;
      const argsStr = s.args && Object.keys(s.args).length > 0 ? JSON.stringify(s.args) : "{}";
      const imgs = ok ? extractStepImages(s.result) : [];
      for (const img of imgs) {
        thumbs.push({ src: img.src, caption: img.label ? `${s.name} · ${img.label}` : s.name });
      }
      const displayVal = ok ? sanitizeStepResultForDisplay(s.result ?? {}) : String(s.error);
      const resStr = ok ? JSON.stringify(displayVal, null, 2) : String(s.error);
      return `<details class="cp-step-card">
        <summary>
          <span class="cp-dot ${ok ? "ok" : "err"}"></span>
          <span class="cp-step-name">${escHtml(s.name)}</span>
          <span class="cp-step-args">${escHtml(argsStr)}</span>
          ${imgs.length > 0 ? `<span class="badge done" style="font-size:10px;padding:0 5px;margin-left:auto">🖼 ${imgs.length}</span>` : ""}
        </summary>
        <pre>${escHtml(resStr.slice(0, 3500))}</pre>
      </details>`;
    }).join("");
    const galleryHtml = thumbs.length > 0 ? `<div class="cp-img-strip" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-top:6px">${thumbs.map((t) => `<button type="button" class="cp-img-thumb" data-cp-zoom-src="${escHtml(t.src)}" data-cp-zoom-title="${escHtml(t.caption)}" style="padding:4px;border:1px solid var(--xm-border);border-radius:8px;background:var(--xm-panel-soft);cursor:zoom-in;text-align:left"><img src="${escHtml(t.src)}" alt="${escHtml(t.caption)}" style="width:100%;max-height:180px;object-fit:contain;border-radius:5px;background:#0f172a;display:block"><div style="font-size:10.5px;color:var(--xm-muted);margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">🔍 ${escHtml(t.caption)}（点击放大）</div></button>`).join("")}</div>` : "";
    return `<div class="cp-steps">${cardsHtml}${galleryHtml}</div>`;
  };
  const renderLiveTimeline = () => {
    const items = liveSteps.length > 0 ? liveSteps : [{ name: "读取实时上下文并规划步骤", status: "running" }];
    return `<div class="cp-live-steps">${items.map((s) => {
      const cls = s.status === "running" ? "run" : s.status === "wait" ? "wait" : s.status === "done" ? "ok" : "err";
      const suffix = s.status === "wait" ? "（等待确认）" : "";
      return `<div class="cp-live-row"><span class="cp-dot ${cls}"></span><span>${escHtml(s.name + suffix)}</span></div>`;
    }).join("")}</div>`;
  };
  const renderApprovalCard = () => {
    if (!pendingApproval) return "";
    const argsJson = pendingApproval.args && Object.keys(pendingApproval.args).length > 0 ? JSON.stringify(pendingApproval.args, null, 2) : "{}";
    const disabled = pendingApproval.busy ? " disabled" : "";
    return `<div class="cp-approval-card">
      <div class="cp-approval-head"><span>🛡 需要确认写操作</span><code>${escHtml(pendingApproval.name)}</code></div>
      ${pendingApproval.description ? `<div class="cp-approval-desc">${escHtml(pendingApproval.description)}</div>` : ""}
      <pre class="cp-approval-args">${escHtml(argsJson.slice(0, 1200))}</pre>
      <div class="cp-approval-actions">
        <button type="button" class="btn primary" data-approve-act="allow"${disabled}>✓ 允许执行</button>
        <button type="button" class="btn" data-approve-act="deny"${disabled}>✕ 拒绝</button>
      </div>
    </div>`;
  };
  const renderActionButtons = (actions, msgId) => {
    if (!actions || actions.length === 0) return "";
    return `<div class="cp-actions">${actions.map(
      (a, idx) => `<button class="btn${a.primary ? " primary" : ""} cp-act-btn" data-act-msg="${msgId}" data-act-idx="${idx}">${escHtml(a.label)}</button>`
    ).join("")}</div>`;
  };
  const renderSuggestions = (suggestions) => {
    if (!suggestions || suggestions.length === 0) return "";
    return `<div class="cp-sugs">${suggestions.map(
      (s) => `<button class="cp-sug-btn" data-sug="${escHtml(s)}">${escHtml(s)}</button>`
    ).join("")}</div>`;
  };
  const renderMessages = () => {
    const th = currentThread();
    $2("cp-thread-title").textContent = th.title;
    const box = $2("cp-messages");
    if (th.messages.length === 0) {
      box.innerHTML = `
        <div class="cp-empty">
          <div class="cp-empty-icon">✨</div>
          <div class="cp-empty-title">xmedia AI Copilot</div>
          <div class="cp-empty-sub">随时按 <code>⌘K</code> 呼出，自动感知当前页面、报错与实时推流状态；支持本机跨会话长期记忆与历史搜索。</div>
          <div class="cp-starter-grid">
            <button class="cp-starter" data-starter="/status"><strong>📊 一键状态诊断</strong><span>检查流服务、推流任务与在线路径</span></button>
            <button class="cp-starter" data-starter="/recordings"><strong>🎬 录制录像汇总</strong><span>检索全部录像并一键跳转回放</span></button>
            <button class="cp-starter" data-starter="/memory"><strong>🧠 查看长期记忆</strong><span>管理跨会话生效的偏好与排障经验</span></button>
            <button class="cp-starter" data-starter="/tools"><strong>🧰 能力与 MCP 目录</strong><span>查看所有可用工具与开放协议端点</span></button>
          </div>
        </div>
      `;
      box.querySelectorAll("[data-starter]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const text = btn.dataset.starter ?? "";
          if (text) void handleSend(text);
        });
      });
      return;
    }
    box.innerHTML = th.messages.map((m, idx) => {
      if (m.role === "user") {
        return `<div class="cp-msg user"><div class="cp-bubble user">${escHtml(m.content)}</div></div>`;
      }
      const isStreaming = running && m.id === streamingMsgId;
      const meta = !isStreaming ? `<div class="cp-msg-foot">
            <span class="cp-meta">${m.mode === "llm" ? "LLM Agent" : "内置引擎"}${m.elapsedMs ? ` · ${(m.elapsedMs / 1e3).toFixed(1)}s` : ""}</span>
            <div class="cp-msg-tools">
              <button class="cp-mini-btn" data-copy-msg="${m.id}" title="复制回答">复制</button>
              ${idx === th.messages.length - 1 ? `<button class="cp-mini-btn" data-retry-msg="${m.id}" title="重新生成">↻ 重试</button>` : ""}
            </div>
          </div>` : "";
      const inner = `
        ${isStreaming ? renderLiveTimeline() : renderStepTrace(m.steps ?? [])}
        ${isStreaming ? renderApprovalCard() : ""}
        ${m.content ? `<div class="cp-md">${renderMarkdown(m.content)}</div>` : isStreaming ? pendingApproval ? "" : '<div class="cp-thinking">正在处理…</div>' : ""}
        ${!isStreaming ? renderActionButtons(m.actions, m.id) : ""}
        ${!isStreaming ? renderSuggestions(m.suggestions) : ""}
        ${meta}
      `;
      return `<div class="cp-msg assistant"><div class="cp-bubble assistant${m.error ? " err" : ""}">${inner}</div></div>`;
    }).join("");
    box.querySelectorAll("[data-approve-act]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!pendingApproval || pendingApproval.busy) return;
        const approved = btn.dataset.approveAct === "allow";
        const approvalId = pendingApproval.approvalId;
        pendingApproval.busy = true;
        renderMessages();
        try {
          await call2("agent.approve", { approvalId, approved });
        } finally {
          if ((pendingApproval == null ? void 0 : pendingApproval.approvalId) === approvalId) pendingApproval = null;
          renderMessages();
        }
      });
    });
    box.querySelectorAll("[data-cp-zoom-src]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const src = btn.dataset.cpZoomSrc ?? "";
        const title = btn.dataset.cpZoomTitle ?? "桌面截图预览";
        if (!src) return;
        $2("cp-img-title").textContent = title;
        $2("cp-img-full").src = src;
        $2("cp-img-modal").style.display = "flex";
      });
    });
    box.querySelectorAll("[data-act-msg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        var _a2;
        const msg = currentThread().messages.find((x) => x.id === btn.dataset.actMsg);
        const act = (_a2 = msg == null ? void 0 : msg.actions) == null ? void 0 : _a2[Number(btn.dataset.actIdx)];
        if (!act) return;
        void runActionChip(act);
      });
    });
    box.querySelectorAll("[data-sug]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const text = btn.dataset.sug ?? "";
        if (text && !running) void handleSend(text);
      });
    });
    box.querySelectorAll("[data-copy-msg]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const msg = currentThread().messages.find((x) => x.id === btn.dataset.copyMsg);
        if (!msg) return;
        try {
          await navigator.clipboard.writeText(msg.content);
          btn.textContent = "✓ 已复制";
          setTimeout(() => {
            btn.textContent = "复制";
          }, 1200);
        } catch {
        }
      });
    });
    box.querySelectorAll("[data-retry-msg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        var _a2, _b2;
        if (running) return;
        const thCur = currentThread();
        const lastUser = [...thCur.messages].reverse().find((x) => x.role === "user");
        if (!lastUser) return;
        if (((_a2 = thCur.messages[thCur.messages.length - 1]) == null ? void 0 : _a2.role) === "assistant") thCur.messages.pop();
        if (((_b2 = thCur.messages[thCur.messages.length - 1]) == null ? void 0 : _b2.id) === lastUser.id) thCur.messages.pop();
        void handleSend(lastUser.content);
      });
    });
    box.scrollTop = box.scrollHeight;
  };
  const runActionChip = async (act) => {
    if (act.kind === "view") {
      ctx.activate(act.value);
      refreshContext();
    } else if (act.kind === "watch") {
      ctx.activate("live");
      ctx.emit("xmedia:watch", { path: act.value });
      refreshContext();
    } else if (act.kind === "start-mtx") {
      const res = await call2("mediamtx.start");
      show2(res);
      void handleSend("/status");
    } else if (act.kind === "cua-connect") {
      const res = await call2("cua.connect");
      show2(res);
      void loadTools();
      void handleSend("/cua");
    } else if (act.kind === "open-cfg") {
      openSettingsModal("model");
    } else if (act.kind === "open-mem") {
      openSettingsModal("memory");
    } else if (act.kind === "prompt") {
      void handleSend(act.value);
    }
  };
  const collectRuntimeSnapshot = async () => {
    const page = readPageContext(ctx);
    const [mtxRes, pathsRes, jobsRes] = await Promise.all([
      call2("mediamtx.status").catch(() => null),
      call2("mediamtx.paths.list").catch(() => null),
      call2("xmedia.publish.jobs").catch(() => null)
    ]);
    const mtx = mtxRes == null ? void 0 : mtxRes.status;
    const readyPaths = (Array.isArray(pathsRes == null ? void 0 : pathsRes.paths) ? pathsRes.paths : []).filter((p) => p.ready);
    const runningJobs = (Array.isArray(jobsRes) ? jobsRes : []).filter((j) => j.running);
    const lines = [
      `面板: ${page.viewTitle} (${page.viewId})`,
      ...page.path ? [`当前流路径: ${page.path}`] : [],
      ...page.inputFile ? [`输入源: ${page.inputFile}${page.loop ? " (循环)" : ""}`] : [],
      ...page.error ? [`界面报错: ${page.error}`] : [],
      ...page.consoleChip ? [`最近调用: ${page.consoleChip}`] : [],
      `MediaMTX: ${(mtx == null ? void 0 : mtx.online) ? `在线(PID ${mtx.pid ?? "—"})` : "未运行"}`,
      `就绪路径(${readyPaths.length}): ${readyPaths.length ? readyPaths.map((p) => `${p.name}(${p.readers ?? 0}看)`).join(", ") : "无"}`,
      `运行中推流任务: ${runningJobs.length} 个`
    ];
    return `[实时运行上下文]
${lines.join("\n")}`;
  };
  const tryRuleEngine = async (raw) => {
    var _a2, _b2;
    const q = raw.trim();
    const low = q.toLowerCase();
    if (low === "/clear") {
      const th = currentThread();
      th.messages = [];
      th.title = "新对话";
      th.updatedAt = Date.now();
      saveLocalThreads(threads, activeThreadId);
      void call2("agent.threads.delete", { id: th.id }).catch(() => {
      });
      renderMessages();
      return { content: "已清空当前会话。", mode: "rule" };
    }
    const memAddMatch = /^(?:\/memory\s+|\/remember\s+|记住[:：\s]+)(.+)$/i.exec(q);
    if (memAddMatch) {
      const text = memAddMatch[1].trim();
      if (text) {
        const t0 = Date.now();
        const res = await call2("agent.memory.add", { content: text, category: "preference" });
        await loadMemories();
        refreshContext();
        return {
          content: `已存入长期记忆（跨会话自动生效）：
- **${text}**`,
          mode: "rule",
          elapsedMs: Date.now() - t0,
          steps: [{ name: "agent.memory.add", args: { content: text }, result: res ?? {} }],
          actions: [{ label: "🧠 管理全部记忆", kind: "open-mem", value: "" }],
          suggestions: ["/memory", "/status"]
        };
      }
    }
    if (low === "/memory" || /^查看记忆|长期记忆|有哪些记忆$/.test(q)) {
      const t0 = Date.now();
      await loadMemories();
      refreshContext();
      const lines = memories.length === 0 ? ["当前还没有长期记忆。你可以输入 `/memory 默认用 libx264 推流到 test2` 来记住你的常用配置。"] : [
        `### 长期记忆（共 ${memories.length} 条，持久化于本机）`,
        ...memories.slice(0, 15).map((m) => `- ${m.category ? `**[${MEMORY_CATEGORIES[m.category] ?? m.category}]** ` : ""}${m.content}`)
      ];
      return {
        content: lines.join("\n"),
        mode: "rule",
        elapsedMs: Date.now() - t0,
        steps: [{ name: "agent.memory.list", result: { count: memories.length } }],
        actions: [{ label: "🧠 打开记忆管理", kind: "open-mem", value: "", primary: true }],
        suggestions: ["/status", "/recordings"]
      };
    }
    if (low === "/status" || !/cua|桌面|mcp|工具|插件|浏览器|obs/i.test(q) && /流服务状态|推流状态|一键诊断|检查.*(?:流|推流|服务|系统|mediamtx).*状态|状态汇总/.test(q)) {
      const t0 = Date.now();
      const [mtxRes, pathsRes, jobsRes] = await Promise.all([
        call2("mediamtx.status").catch(() => null),
        call2("mediamtx.paths.list").catch(() => null),
        call2("xmedia.publish.jobs").catch(() => null)
      ]);
      const mtx = mtxRes == null ? void 0 : mtxRes.status;
      const paths = Array.isArray(pathsRes == null ? void 0 : pathsRes.paths) ? pathsRes.paths : [];
      const jobs = Array.isArray(jobsRes) ? jobsRes : [];
      const runningJobs = jobs.filter((j) => j.running);
      const readyPaths = paths.filter((p) => p.ready);
      const lines = [
        `### 系统实时诊断`,
        `- **MediaMTX 流服务**：${(mtx == null ? void 0 : mtx.online) ? `在线（PID ${mtx.pid ?? "—"} · ${mtx.api ?? ""}）` : "未运行"}`,
        `- **在线就绪路径**：${readyPaths.length} 条${readyPaths.length ? `（${readyPaths.map((p) => `\`${p.name}\` · ${p.readers ?? 0} 观看`).join("、")}）` : ""}`,
        `- **活跃推流任务**：${runningJobs.length} 个 / 任务池共 ${jobs.length} 个`
      ];
      const actions = [];
      if (!(mtx == null ? void 0 : mtx.online)) actions.push({ label: "⚡ 启动流服务", kind: "start-mtx", value: "", primary: true });
      for (const p of readyPaths.slice(0, 3)) {
        actions.push({ label: `▶ 观看 ${p.name}`, kind: "watch", value: p.name, primary: actions.length === 0 });
      }
      actions.push({ label: "📊 流服务控制台", kind: "view", value: "stream" });
      return {
        content: lines.join("\n"),
        mode: "rule",
        elapsedMs: Date.now() - t0,
        steps: [
          { name: "mediamtx.status", result: mtx ?? {} },
          { name: "mediamtx.paths.list", result: { count: paths.length } },
          { name: "xmedia.publish.jobs", result: { total: jobs.length, running: runningJobs.length } }
        ],
        actions,
        suggestions: ["/sessions", "/recordings", "/memory"]
      };
    }
    if (low === "/recordings" || /录像|回放列表|录制汇总/.test(q)) {
      const t0 = Date.now();
      const res = await call2("mediamtx.recordings.list");
      const recs = Array.isArray(res == null ? void 0 : res.recordings) ? res.recordings : [];
      const lines = recs.length === 0 ? ["当前没有已录制的录像路径。开播时勾选「启用录制」即可自动生成 fMP4 回放窗口。"] : [
        `### 录制录像汇总（共 ${recs.length} 条路径）`,
        ...recs.map((r) => `- \`${r.name}\`${Array.isArray(r.segments) ? ` · ${r.segments.length} 个录制段` : ""}`)
      ];
      return {
        content: lines.join("\n"),
        mode: "rule",
        elapsedMs: Date.now() - t0,
        steps: [{ name: "mediamtx.recordings.list", result: { count: recs.length } }],
        actions: [
          { label: "🎬 打开录像回放", kind: "view", value: "player", primary: true },
          { label: "⊞ 打开同步回放", kind: "view", value: "sync" },
          { label: "📊 去控制台选录像", kind: "view", value: "stream" }
        ],
        suggestions: ["/status", "/sessions"]
      };
    }
    if (low === "/sessions" || /活跃会话|观看者|连接排查/.test(q)) {
      const t0 = Date.now();
      const res = await call2("mediamtx.sessions.list");
      const list = Array.isArray(res == null ? void 0 : res.sessions) ? res.sessions : [];
      const lines = list.length === 0 ? ["当前没有活跃的推流或观看会话。"] : [
        `### 活跃会话（共 ${list.length} 个）`,
        ...list.slice(0, 12).map((s) => `- **${s.kind ?? "?"}** · \`${s.path ?? "—"}\` · ${s.remoteAddr ?? "—"}（${s.detail ?? "会话"}）`)
      ];
      return {
        content: lines.join("\n"),
        mode: "rule",
        elapsedMs: Date.now() - t0,
        steps: [{ name: "mediamtx.sessions.list", result: { count: list.length } }],
        actions: [{ label: "📊 打开流服务控制台管理会话", kind: "view", value: "stream", primary: true }],
        suggestions: ["/status", "/recordings"]
      };
    }
    if (low === "/tools" || /可用工具|工具清单|工具目录/.test(q)) {
      const t0 = Date.now();
      await loadTools();
      const lines = [
        `### 宿主已注册工具（共 ${tools.length} 个）`,
        ...tools.slice(0, 18).map((t) => `- \`${t.name}\`：${t.description || "—"}`),
        ...tools.length > 18 ? [`- …以及其余 ${tools.length - 18} 个工具（可在右上角 ⚙ 设置中查看完整列表）`] : []
      ];
      return {
        content: lines.join("\n"),
        mode: "rule",
        elapsedMs: Date.now() - t0,
        steps: [{ name: "tools.list", result: { count: tools.length } }],
        actions: [{ label: "⚙ 打开模型与工具设置", kind: "open-cfg", value: "" }],
        suggestions: ["/status", "/mcp"]
      };
    }
    if (low === "/cua" || /^桌面控制|cua\s*状态$/i.test(q)) {
      const t0 = Date.now();
      const st = await call2("cua.status").catch(() => null);
      const connected = Boolean(st == null ? void 0 : st.connected);
      const installed = Boolean(st == null ? void 0 : st.installed);
      const toolList = Array.isArray(st == null ? void 0 : st.tools) ? st.tools : [];
      const lines = [
        "### Cua Driver 桌面控制状态",
        `- **连接状态**：${connected ? `已连接（PID ${(st == null ? void 0 : st.pid) ?? "—"} · 桥接 ${toolList.length} 个工具）` : (st == null ? void 0 : st.reconnecting) ? "断线自动重连中…" : installed ? "已检测到本机程序（未连接）" : "本机未安装 cua-driver"}`,
        ...(st == null ? void 0 : st.binary) ? [`- **程序路径**：\`${st.binary}\``] : [],
        `- **策略**：启动自动连接 ${((_a2 = st == null ? void 0 : st.config) == null ? void 0 : _a2.autoConnect) ? "开" : "关"} · 断线自动重连 ${((_b2 = st == null ? void 0 : st.config) == null ? void 0 : _b2.autoReconnect) !== false ? "开" : "关"}`,
        ...(st == null ? void 0 : st.lastError) ? [`- **上次错误**：${st.lastError}`] : []
      ];
      const actions = connected ? [
        ...CUA_QUICK_SCENARIOS.slice(0, 3).map((sc, idx) => ({
          label: sc.label,
          kind: "prompt",
          value: sc.prompt,
          primary: idx === 0
        })),
        { label: "🧩 打开插件市场管理", kind: "view", value: "market" }
      ] : [
        ...installed ? [{ label: "⚡ 一键连接 Cua Driver", kind: "cua-connect", value: "", primary: true }] : [],
        { label: "🧩 前往插件市场配置", kind: "view", value: "market", primary: !installed }
      ];
      return {
        content: lines.join("\n"),
        mode: "rule",
        elapsedMs: Date.now() - t0,
        steps: [{ name: "cua.status", result: st ?? {} }],
        actions,
        suggestions: ["/tools", "/status"]
      };
    }
    if (low === "/mcp") {
      const url = `${location.origin}/mcp`;
      return {
        content: `### 开放 MCP 服务端点
- 端点地址：\`${url}\`
- 协议：Streamable HTTP（JSON-RPC 2.0 / MCP）
- 外部开源客户端（Cursor / Cline / Cherry Studio）可直接接入调用全部 ${tools.length || "已注册"} 个 xmedia 工具。`,
        mode: "rule",
        actions: [{ label: "⚙ 在设置中复制端点", kind: "open-cfg", value: "" }],
        suggestions: ["/tools", "/status"]
      };
    }
    const navMatch = /(?:打开|切到|跳转到)(实时转码推流|实时预览|转码监控|流服务控制台|录像回放|同步回放|HTML\s*烘焙|流服务配置|HF\s*Studio|引擎与指标)/.exec(q);
    if (navMatch) {
      const map = {
        实时转码推流: "live",
        实时预览: "live",
        转码监控: "monitor",
        流服务控制台: "stream",
        录像回放: "player",
        同步回放: "sync",
        "HTML 烘焙": "bake",
        HTML烘焙: "bake",
        流服务配置: "config",
        "Xmedia Studio": "studio",
        XmediaStudio: "studio",
        Studio: "studio",
        引擎与指标: "engine"
      };
      const target = map[navMatch[1]] ?? "live";
      ctx.activate(target);
      refreshContext();
      return {
        content: `已为你切换到 **${VIEW_TITLES[target] ?? target}**。`,
        mode: "rule",
        suggestions: ["/status", "/recordings"]
      };
    }
    return null;
  };
  const setRunningUi = (on) => {
    running = on;
    $2("cp-send").style.display = on ? "none" : "";
    $2("cp-stop").style.display = on ? "" : "none";
    if (on) {
      runStartAt = Date.now();
      $2("cp-elapsed").textContent = "0.0s";
      if (timerHandle !== null) clearInterval(timerHandle);
      timerHandle = setInterval(() => {
        $2("cp-elapsed").textContent = `${((Date.now() - runStartAt) / 1e3).toFixed(1)}s`;
      }, 150);
    } else {
      if (timerHandle !== null) {
        clearInterval(timerHandle);
        timerHandle = null;
      }
      $2("cp-elapsed").textContent = "";
    }
  };
  const handleSend = async (overrideText) => {
    var _a2;
    const input = $2("cp-input");
    const raw = (overrideText ?? input.value).trim();
    if (!raw || running) return;
    if (overrideText === void 0) input.value = "";
    hideSlashPop();
    const th = currentThread();
    if (th.messages.length === 0) {
      th.title = raw.replace(/^\/\w+\s*/, "").slice(0, 18) || raw.slice(0, 18);
    }
    th.updatedAt = Date.now();
    if (raw.toLowerCase() === "/clear") {
      await tryRuleEngine(raw);
      return;
    }
    const userMsg = { id: genId("u"), role: "user", content: raw, ts: Date.now() };
    const assistantMsg = { id: genId("a"), role: "assistant", content: "", steps: [], ts: Date.now() };
    th.messages.push(userMsg, assistantMsg);
    streamingMsgId = assistantMsg.id;
    liveSteps = [];
    pendingApproval = null;
    setRunningUi(true);
    renderMessages();
    try {
      const ruleHit = await tryRuleEngine(raw);
      if (ruleHit !== null) {
        Object.assign(assistantMsg, ruleHit);
        return;
      }
      if (!isLlmConfigured()) {
        assistantMsg.mode = "rule";
        const picked = llmSettings.model ? ((_a2 = findScannedModel(llmSettings.model)) == null ? void 0 : _a2.name) || llmSettings.model : "";
        assistantMsg.content = picked ? [
          `已选择模型 **${picked}**，但尚未配置对应的接口地址（Base URL）或访问密钥（API Key）。`,
          "- 点击下方「⚙ 配置模型」补全该模型的接口地址与密钥后即可直接对话",
          "- 或点输入框左下角模型按钮切换 **OpenCode 免费模型（免密钥）** / 本地 Ollama"
        ].join("\n") : [
          "当前尚未配置大模型，复杂自然语言任务需要接入 LLM。你可以：",
          "- 点输入框左下角模型按钮选择 **OpenCode 免费模型（免密钥）**，或点击「⚙ 配置模型」接入 WorkBuddy / DeepSeek / Ollama",
          "- 或直接使用内置快捷指令：`/status`、`/recordings`、`/sessions`、`/memory`、`/tools`、`/mcp`"
        ].join("\n");
        assistantMsg.actions = [
          { label: "⚙ 配置模型", kind: "open-cfg", value: "", primary: true },
          { label: "📊 运行内置状态诊断", kind: "prompt", value: "/status" }
        ];
        return;
      }
      const history2 = th.messages.slice(0, -2).filter((m) => !m.error && m.content.trim() !== "").slice(-16).map((m) => ({ role: m.role, content: m.content }));
      const runtimeCtx = attachContext ? await collectRuntimeSnapshot() : "";
      const promptWithCtx = runtimeCtx ? `${runtimeCtx}

${raw}` : raw;
      const t0 = Date.now();
      const res = await call2("agent.run", {
        prompt: promptWithCtx,
        maxSteps,
        history: history2,
        approveMutations: requireApproval
      });
      show2(res);
      assistantMsg.mode = "llm";
      assistantMsg.elapsedMs = Date.now() - t0;
      if (res == null ? void 0 : res.error) {
        assistantMsg.error = true;
        assistantMsg.content = res.error.message ?? JSON.stringify(res.error);
        if (/未配置 LLM key|noKey/i.test(assistantMsg.content)) {
          assistantMsg.actions = [{ label: "⚙ 打开模型配置", kind: "open-cfg", value: "", primary: true }];
        }
      } else {
        assistantMsg.content = (res == null ? void 0 : res.answer) ?? assistantMsg.content ?? "(模型未返回文本)";
        assistantMsg.steps = Array.isArray(res == null ? void 0 : res.steps) ? res.steps : [];
        assistantMsg.suggestions = ["/status", "/memory"];
        if (assistantMsg.steps.some((s) => s.name.includes("memory"))) {
          void loadMemories().then(refreshContext);
        }
      }
    } catch (e) {
      assistantMsg.error = true;
      assistantMsg.content = e instanceof Error ? e.message : String(e);
    } finally {
      setRunningUi(false);
      streamingMsgId = null;
      liveSteps = [];
      pendingApproval = null;
      th.updatedAt = Date.now();
      persistThread(th);
      renderMessages();
    }
  };
  const hideSlashPop = () => {
    $2("cp-slash-pop").style.display = "none";
  };
  const updateSlashPop = () => {
    const val = $2("cp-input").value;
    const pop = $2("cp-slash-pop");
    if (!val.startsWith("/") || val.includes(" ")) {
      hideSlashPop();
      return;
    }
    const q = val.toLowerCase();
    const matched = SLASH_COMMANDS.filter((c) => c.cmd.startsWith(q));
    if (matched.length === 0) {
      hideSlashPop();
      return;
    }
    slashIndex = Math.min(slashIndex, matched.length - 1);
    pop.style.display = "";
    pop.innerHTML = matched.map((c, i) => `
      <div class="cp-slash-item${i === slashIndex ? " active" : ""}" data-cmd="${c.cmd}">
        <code>${c.cmd}</code>
        <strong>${c.label}</strong>
        <span>${c.desc}</span>
      </div>
    `).join("");
    pop.querySelectorAll(".cp-slash-item").forEach((item) => {
      item.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const cmd = item.dataset.cmd ?? "";
        $2("cp-input").value = "";
        hideSlashPop();
        if (cmd) void handleSend(cmd);
      });
    });
  };
  const openSettingsModal = (tab = "model") => {
    $2("cp-modal").style.display = "flex";
    switchModalTab(tab);
    void loadSettings().then(() => {
      if (tab === "model" && scannedCatalog.scannedAt === 0) void scanModels(false);
    });
    void loadMemories();
    void loadTools();
    $2("cp-mcp-box").textContent = `Endpoint: ${location.origin}/mcp
Method:   POST (JSON-RPC 2.0 / MCP)`;
  };
  const switchModalTab = (tab) => {
    host.querySelectorAll(".cp-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tab);
    });
    for (const k of ["model", "memory", "tools", "mcp"]) {
      $2("cp-tab-" + k).style.display = k === tab ? "" : "none";
    }
  };
  const detectProviderFor = (base, model) => {
    if (model) {
      if (scannedCatalog.workbuddy.some((m) => m.id === model)) return "workbuddy";
      if (scannedCatalog.opencode.some((m) => m.id === model)) return "opencode";
      const byModel = PROVIDER_PRESETS.find((p) => p.models.some((m) => m.id === model));
      if (byModel) return byModel.id;
    }
    const b = base.toLowerCase();
    if (b.startsWith("cli://opencode")) return "opencode";
    if (b.startsWith("cli://")) return "workbuddy";
    if (b.includes("opencode.ai")) return "opencode";
    if (b.includes("11434")) return "ollama";
    if (b.includes("1234")) return "lmstudio";
    if (b.includes("hunyuan") || b.includes("workbuddy") || b.includes("codebuddy")) return "workbuddy";
    if (b.includes("bigmodel")) return "zhipu";
    if (b.includes("siliconflow")) return "siliconflow";
    if (b.includes("openrouter")) return "openrouter";
    if (b === "" || b.includes("deepseek")) return "deepseek";
    return "custom";
  };
  const hasCodeBuddyCli = () => (scannedCatalog.clis ?? []).some((c) => c.id === "codebuddy");
  const getCliOnlyIds = () => new Set(
    hasCodeBuddyCli() ? [] : scannedCatalog.workbuddy.filter((m) => !m.baseUrl).map((m) => m.id.toLowerCase())
  );
  const cliOnlyTag = (id) => getCliOnlyIds().has(id.toLowerCase()) ? " · 需 CodeBuddy CLI" : "";
  const renderScannedOption = (m) => {
    const tag = m.vendor && !m.name.toLowerCase().includes(m.vendor.toLowerCase()) ? ` · ${m.vendor}` : "";
    const cliTag = m.provider === "workbuddy" && !m.baseUrl ? cliOnlyTag(m.id) : "";
    const urlAttr = m.baseUrl ? ` data-base-url="${escHtml(m.baseUrl)}"` : "";
    return `<option value="${escHtml(m.id)}" data-provider="${m.provider}"${urlAttr}>${escHtml(m.name + tag + cliTag)}</option>`;
  };
  const renderModelSelect = (providerId, selectedModel) => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === providerId) ?? PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1];
    const sel = $2("cp-model-sel");
    const customInp = $2("cp-model");
    $2("cp-provider-hint").textContent = preset.hint;
    $2("cp-base").placeholder = preset.baseHint;
    $2("cp-key-field").style.display = preset.keyRequired ? "" : "none";
    const seen = /* @__PURE__ */ new Set();
    const groups = [];
    const addScannedGroup = (label, items) => {
      const uniq = items.filter((m) => {
        if (seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
      });
      if (uniq.length === 0) return;
      groups.push(`<optgroup label="${escHtml(label)} (${uniq.length})">${uniq.map(renderScannedOption).join("")}</optgroup>`);
    };
    const addPresetGroup = (label, items) => {
      const uniq = items.filter((m) => {
        if (seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
      });
      if (uniq.length === 0) return;
      groups.push(`<optgroup label="${escHtml(label)}">${uniq.map((m) => `<option value="${escHtml(m.id)}">${escHtml(m.label + cliOnlyTag(m.id))}</option>`).join("")}</optgroup>`);
    };
    if (providerId === "workbuddy") {
      addScannedGroup("WorkBuddy 本机已扫描模型", scannedCatalog.workbuddy);
      addPresetGroup("WorkBuddy / 腾讯混元预设", preset.models);
      addScannedGroup("当前接口实时模型", scannedCatalog.endpoint);
      addScannedGroup("OpenCode 免费模型", scannedCatalog.opencode);
    } else if (providerId === "opencode") {
      addScannedGroup("OpenCode 免费模型", scannedCatalog.opencode);
      addScannedGroup("当前接口实时模型", scannedCatalog.endpoint);
      addScannedGroup("WorkBuddy 本机已扫描模型", scannedCatalog.workbuddy);
    } else {
      addPresetGroup("推荐预设模型", preset.models);
      addScannedGroup("当前接口实时模型", scannedCatalog.endpoint);
      addScannedGroup("WorkBuddy 本机已扫描模型", scannedCatalog.workbuddy);
      addScannedGroup("OpenCode 免费模型", scannedCatalog.opencode);
    }
    groups.push('<option value="__custom__">自定义模型名…</option>');
    sel.innerHTML = groups.join("");
    const cliOnly = getCliOnlyIds();
    const allOptions = [...sel.options].filter((o) => o.value !== "__custom__");
    const hit = allOptions.find((o) => o.value === selectedModel);
    if (hit) {
      sel.value = selectedModel;
      customInp.value = selectedModel;
      customInp.style.display = "none";
    } else if (!selectedModel && allOptions.length > 0) {
      const usable = allOptions.find((o) => !cliOnly.has(o.value.toLowerCase())) ?? allOptions[0];
      sel.value = usable.value;
      customInp.value = usable.value;
      customInp.style.display = "none";
    } else {
      sel.value = "__custom__";
      customInp.value = selectedModel;
      customInp.style.display = "";
    }
  };
  const scanModels = async (_manual = true) => {
    var _a2;
    if (scanningModels) return;
    scanningModels = true;
    const btn = $2("cp-scan-btn");
    const statusEl = $2("cp-scan-status");
    btn.disabled = true;
    btn.textContent = "扫描中…";
    statusEl.textContent = "正在扫描本机 WorkBuddy 模型与 OpenCode 免费模型…";
    try {
      const endpoint = $2("cp-base").value.trim();
      const apiKey = $2("cp-key").value.trim();
      const res = await call2("agent.models.scan", {
        ...endpoint ? { endpoint } : {},
        ...apiKey ? { apiKey } : {}
      });
      if (res && !res.error) {
        scannedCatalog = {
          workbuddy: Array.isArray(res.workbuddy) ? res.workbuddy : [],
          opencode: Array.isArray(res.opencode) ? res.opencode : [],
          endpoint: Array.isArray(res.endpoint) ? res.endpoint : [],
          ...Array.isArray(res.clis) ? { clis: res.clis } : {},
          sources: Array.isArray(res.sources) ? res.sources : [],
          scannedAt: typeof res.scannedAt === "number" ? res.scannedAt : Date.now()
        };
        let curPid = $2("cp-provider").value;
        let curModel = $2("cp-model").value.trim();
        const baseInp = $2("cp-base");
        if (!baseInp.value.trim()) {
          const curHit = findScannedModel(curModel);
          if (curHit == null ? void 0 : curHit.baseUrl) {
            baseInp.value = curHit.baseUrl;
          } else {
            const readyWb = scannedCatalog.workbuddy.find((m) => Boolean(m.baseUrl));
            const readyOc = scannedCatalog.opencode.find((m) => Boolean(m.baseUrl));
            const best = (curPid === "workbuddy" ? readyWb : void 0) ?? readyOc ?? readyWb;
            if (best == null ? void 0 : best.baseUrl) {
              curPid = best.provider === "opencode" ? "opencode" : "workbuddy";
              curModel = best.id;
              $2("cp-provider").value = curPid;
              baseInp.value = best.baseUrl;
            }
          }
        }
        renderModelSelect(curPid, curModel);
        updateModePill();
        const cliList = scannedCatalog.clis ?? [];
        const wbDirect = scannedCatalog.workbuddy.filter((m) => Boolean(m.baseUrl)).length;
        const wbCliOnly = scannedCatalog.workbuddy.length - wbDirect;
        const wbCount = !hasCodeBuddyCli() && wbCliOnly > 0 ? `WorkBuddy 可直连 ${wbDirect} · 需 CodeBuddy CLI ${wbCliOnly}` : `WorkBuddy ${scannedCatalog.workbuddy.length} 个`;
        const parts = [
          ...cliList.length > 0 ? [`已登录 CLI(${cliList.map((c) => c.id).join("/")})`] : [],
          wbCount,
          `OpenCode 免费 ${scannedCatalog.opencode.length} 个`,
          ...scannedCatalog.endpoint.length > 0 ? [`当前接口 ${scannedCatalog.endpoint.length} 个`] : []
        ];
        const srcHint = scannedCatalog.sources.length > 0 ? `（来源：${scannedCatalog.sources.join(" · ")}）` : "";
        statusEl.textContent = `✓ 已扫描：${parts.join(" · ")}${srcHint}`;
      } else {
        const errMsg = ((_a2 = res == null ? void 0 : res.error) == null ? void 0 : _a2.message) ?? "请重启 xmedia 服务以加载最新扫描接口";
        statusEl.textContent = /method not found/i.test(errMsg) ? "⚠ 宿主尚未重启（缺少 agent.models.scan），当前已展示内置 WorkBuddy + OpenCode 免费列表" : `⚠ 扫描失败：${errMsg}`;
      }
    } catch (e) {
      statusEl.textContent = `⚠ 扫描异常：${e instanceof Error ? e.message : String(e)}`;
    } finally {
      scanningModels = false;
      btn.disabled = false;
      btn.textContent = "🔄 扫描模型";
      if (modelPickerOpen) renderModelPicker();
    }
  };
  const loadSettings = async () => {
    try {
      const res = await call2("settings.list");
      if (res && !res.error) {
        llmSettings = {
          base: typeof res["llm.base"] === "string" ? res["llm.base"] : "",
          model: typeof res["llm.model"] === "string" ? res["llm.model"] : "",
          key: typeof res["llm.key"] === "string" ? res["llm.key"] : "",
          vision: typeof res["llm.vision"] === "string" && res["llm.vision"] ? res["llm.vision"] : "auto"
        };
      }
    } catch {
    }
    const pid = detectProviderFor(llmSettings.base, llmSettings.model);
    $2("cp-provider").value = pid;
    $2("cp-base").value = llmSettings.base;
    $2("cp-vision").value = llmSettings.vision || "auto";
    renderModelSelect(pid, llmSettings.model);
    $2("cp-key").value = "";
    $2("cp-key").placeholder = llmSettings.key ? "已配置密钥（留空保持不变）" : "本地回环免密钥；云端请填写密钥";
    updateModePill();
  };
  const testConnection = async () => {
    const baseUrl = $2("cp-base").value.trim();
    const model = $2("cp-model").value.trim();
    const apiKey = $2("cp-key").value.trim();
    const msgEl = $2("cp-cfg-msg");
    msgEl.textContent = "正在测试连通性…";
    msgEl.style.color = "";
    try {
      const res = await call2("agent.test", {
        ...baseUrl ? { baseUrl } : {},
        ...model ? { model } : {},
        ...apiKey ? { apiKey } : {}
      });
      if (res == null ? void 0 : res.error) {
        msgEl.textContent = `✗ 连接失败：${res.error.message ?? JSON.stringify(res.error)}`;
        msgEl.style.color = "var(--xm-danger)";
      } else {
        msgEl.textContent = `✓ 连接成功（${(res == null ? void 0 : res.model) ?? model} · ${(res == null ? void 0 : res.latencyMs) ?? 0}ms）`;
        msgEl.style.color = "var(--xm-ok)";
      }
    } catch (e) {
      msgEl.textContent = `✗ 测试异常：${e instanceof Error ? e.message : String(e)}`;
      msgEl.style.color = "var(--xm-danger)";
    }
  };
  const saveSettings = async (clearAll = false) => {
    const base = clearAll ? "" : $2("cp-base").value.trim();
    const model = clearAll ? "" : $2("cp-model").value.trim();
    const rawKey = clearAll ? "" : $2("cp-key").value.trim();
    const nextKey = clearAll ? "" : rawKey || (isLocalUrl(base) ? "" : llmSettings.key);
    const vision = clearAll ? "auto" : $2("cp-vision").value || "auto";
    maxSteps = Math.max(1, Math.min(12, parseInt($2("cp-steps").value, 10) || 8));
    localStorage.setItem(STORAGE_STEPS, String(maxSteps));
    const msgEl = $2("cp-cfg-msg");
    msgEl.textContent = "保存中…";
    msgEl.style.color = "";
    try {
      const r1 = await call2("settings.set", { key: "llm.base", value: base });
      const r2 = await call2("settings.set", { key: "llm.model", value: model });
      const r3 = await call2("settings.set", { key: "llm.key", value: nextKey });
      const r4 = await call2("settings.set", { key: "llm.vision", value: vision });
      const err = (r1 == null ? void 0 : r1.error) ?? (r2 == null ? void 0 : r2.error) ?? (r3 == null ? void 0 : r3.error) ?? (r4 == null ? void 0 : r4.error);
      if (err) {
        msgEl.textContent = `保存失败：${err.message ?? JSON.stringify(err)}`;
        msgEl.style.color = "var(--xm-danger)";
        return;
      }
      llmSettings = { base, model, key: nextKey, vision };
      if (clearAll) {
        $2("cp-base").value = "";
        $2("cp-model").value = "";
        $2("cp-vision").value = "auto";
      }
      $2("cp-key").value = "";
      updateModePill();
      msgEl.textContent = clearAll ? "✓ 已恢复默认配置" : "✓ 已保存并即时生效";
      msgEl.style.color = "var(--xm-ok)";
    } catch (e) {
      msgEl.textContent = `保存异常：${e instanceof Error ? e.message : String(e)}`;
      msgEl.style.color = "var(--xm-danger)";
    }
  };
  const loadTools = async () => {
    const listEl = $2("cp-tools-list");
    try {
      const res = await call2("tools.list");
      tools = Array.isArray(res) ? res : Array.isArray(res == null ? void 0 : res.tools) ? res.tools : [];
      $2("cp-tools-count").textContent = String(tools.length);
      listEl.innerHTML = tools.length === 0 ? '<div class="hint">暂无已注册工具</div>' : tools.map((t) => `
          <div style="padding:6px 4px;border-bottom:1px solid #eef1f5;font-size:12px">
            <div class="row" style="gap:6px">
              <code style="font-weight:600">${escHtml(t.name)}</code>
              ${t.mutates === true ? '<span class="badge pause" style="font-size:10px;padding:0 6px">写</span>' : t.mutates === false ? '<span class="badge done" style="font-size:10px;padding:0 6px">读</span>' : ""}
            </div>
            <div style="color:var(--xm-muted);font-size:11.5px;margin-top:2px">${escHtml(t.description || "")}</div>
          </div>
        `).join("");
    } catch (e) {
      listEl.textContent = `读取失败：${String(e)}`;
    }
  };
  ctx.on("agent.delta", (p) => {
    if (!running || !streamingMsgId || typeof (p == null ? void 0 : p.text) !== "string") return;
    const cur = currentThread().messages.find((m) => m.id === streamingMsgId);
    if (!cur) return;
    cur.content += p.text;
    renderMessages();
  });
  ctx.on("agent.progress", (p) => {
    var _a2, _b2;
    if (!running || !streamingMsgId) return;
    if ((p == null ? void 0 : p.phase) === "approval-required" && p.approvalId && p.name) {
      pendingApproval = {
        approvalId: p.approvalId,
        name: p.name,
        ...p.description ? { description: p.description } : {},
        ...p.args ? { args: p.args } : {}
      };
      liveSteps.push({ name: p.name, status: "wait" });
      renderMessages();
    } else if ((p == null ? void 0 : p.phase) === "tool-start" && p.name) {
      if ((pendingApproval == null ? void 0 : pendingApproval.name) === p.name) pendingApproval = null;
      let upgraded = false;
      for (let i = liveSteps.length - 1; i >= 0; i--) {
        if (((_a2 = liveSteps[i]) == null ? void 0 : _a2.name) === p.name && ((_b2 = liveSteps[i]) == null ? void 0 : _b2.status) === "wait") {
          liveSteps[i] = { name: p.name, status: "running" };
          upgraded = true;
          break;
        }
      }
      if (!upgraded) liveSteps.push({ name: p.name, status: "running" });
      renderMessages();
    } else if ((p == null ? void 0 : p.phase) === "vision-attached") {
      const cnt = typeof p.count === "number" ? p.count : 1;
      liveSteps.push({ name: `🖼 已向多模态模型传入 ${cnt} 张截图`, status: "done" });
      renderMessages();
    } else if ((p == null ? void 0 : p.phase) === "tool-done" && p.name) {
      if ((pendingApproval == null ? void 0 : pendingApproval.name) === p.name) pendingApproval = null;
      for (let i = liveSteps.length - 1; i >= 0; i--) {
        const st = liveSteps[i];
        if ((st == null ? void 0 : st.name) === p.name && (st.status === "running" || st.status === "wait")) {
          liveSteps[i] = { name: p.name, status: p.error ? "error" : "done", ...p.error ? { error: p.error } : {} };
          break;
        }
      }
      renderMessages();
    }
  });
  const resizeHandle = $2("cp-resize");
  let resizing = false;
  resizeHandle.addEventListener("pointerdown", (e) => {
    resizing = true;
    resizeHandle.setPointerCapture(e.pointerId);
    document.body.style.userSelect = "none";
  });
  resizeHandle.addEventListener("pointermove", (e) => {
    if (!resizing) return;
    drawerWidth = Math.max(340, Math.min(680, window.innerWidth - e.clientX));
    document.documentElement.style.setProperty("--xm-copilot-w", `${drawerWidth}px`);
  });
  const stopResize = () => {
    if (!resizing) return;
    resizing = false;
    document.body.style.userSelect = "";
    localStorage.setItem(STORAGE_WIDTH, String(drawerWidth));
  };
  resizeHandle.addEventListener("pointerup", stopResize);
  resizeHandle.addEventListener("pointercancel", stopResize);
  const open = () => {
    isOpen = true;
    applyDrawerLayout();
    refreshContext();
    setTimeout(() => $2("cp-input").focus(), 60);
  };
  const close = () => {
    isOpen = false;
    historyOpen = false;
    renderHistoryPop();
    applyDrawerLayout();
  };
  const toggle = () => {
    if (isOpen) close();
    else open();
  };
  const ask = (prompt, autoSend = true) => {
    open();
    if (autoSend) void handleSend(prompt);
    else {
      const inp = $2("cp-input");
      inp.value = prompt;
      inp.focus();
    }
  };
  const toggleModelPicker = () => {
    modelPickerOpen = !modelPickerOpen;
    if (modelPickerOpen) {
      historyOpen = false;
      renderHistoryPop();
      renderModelPicker();
      if (scannedCatalog.scannedAt === 0) void scanModels(false);
    } else {
      renderModelPicker();
    }
  };
  $2("cp-fab").addEventListener("click", open);
  $2("cp-close-btn").addEventListener("click", close);
  $2("cp-mode-pill").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleModelPicker();
  });
  $2("cp-model-pick-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleModelPicker();
  });
  document.addEventListener("click", (e) => {
    if (!modelPickerOpen) return;
    const target = e.target;
    if (target.closest("#cp-model-pop") || target.closest("#cp-model-pick-btn") || target.closest("#cp-mode-pill")) return;
    modelPickerOpen = false;
    renderModelPicker();
  });
  $2("cp-mem-btn").addEventListener("click", () => openSettingsModal("memory"));
  $2("cp-cfg-btn").addEventListener("click", () => openSettingsModal("model"));
  $2("cp-modal-close").addEventListener("click", () => {
    $2("cp-modal").style.display = "none";
  });
  $2("cp-modal").addEventListener("click", (e) => {
    if (e.target === $2("cp-modal")) $2("cp-modal").style.display = "none";
  });
  $2("cp-img-close").addEventListener("click", () => {
    $2("cp-img-modal").style.display = "none";
  });
  $2("cp-img-modal").addEventListener("click", (e) => {
    if (e.target === $2("cp-img-modal")) $2("cp-img-modal").style.display = "none";
  });
  host.querySelectorAll(".cp-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchModalTab(btn.dataset.tab ?? "model"));
  });
  $2("cp-scan-btn").addEventListener("click", () => {
    void scanModels(true);
  });
  $2("cp-provider").addEventListener("change", (e) => {
    var _a2, _b2, _c2, _d2, _e2, _f2;
    const pid = e.target.value;
    const preset = PROVIDER_PRESETS.find((p) => p.id === pid);
    const defaultModel = pid === "workbuddy" ? ((_a2 = scannedCatalog.workbuddy.find((m) => Boolean(m.baseUrl))) == null ? void 0 : _a2.id) ?? ((_b2 = scannedCatalog.workbuddy[0]) == null ? void 0 : _b2.id) ?? ((_c2 = preset == null ? void 0 : preset.models[0]) == null ? void 0 : _c2.id) ?? "" : pid === "opencode" ? ((_d2 = scannedCatalog.opencode[0]) == null ? void 0 : _d2.id) ?? "" : ((_e2 = preset == null ? void 0 : preset.models[0]) == null ? void 0 : _e2.id) ?? "";
    renderModelSelect(pid, defaultModel);
    const sel = $2("cp-model-sel");
    const optUrl = ((_f2 = sel.selectedOptions[0]) == null ? void 0 : _f2.dataset.baseUrl) ?? "";
    $2("cp-base").value = optUrl;
    $2("cp-key").placeholder = (preset == null ? void 0 : preset.keyRequired) === false ? "免密钥（可留空或按需填写个人 Key）" : llmSettings.key ? "已配置密钥（留空保持不变）" : "请填写该服务商的 API Key";
  });
  $2("cp-model-sel").addEventListener("change", (e) => {
    const sel = e.target;
    const val = sel.value;
    const customInp = $2("cp-model");
    if (val === "__custom__") {
      customInp.style.display = "";
      customInp.focus();
    } else {
      customInp.value = val;
      customInp.style.display = "none";
      const opt = sel.selectedOptions[0];
      const optUrl = (opt == null ? void 0 : opt.dataset.baseUrl) ?? "";
      const optProv = opt == null ? void 0 : opt.dataset.provider;
      if (optProv === "opencode" || optProv === "workbuddy") {
        $2("cp-provider").value = optProv;
        $2("cp-key-field").style.display = "none";
      }
      $2("cp-base").value = optUrl;
    }
  });
  $2("cp-cfg-test").addEventListener("click", () => {
    void testConnection();
  });
  $2("cp-cfg-save").addEventListener("click", () => {
    void saveSettings(false);
  });
  $2("cp-cfg-clear").addEventListener("click", () => {
    void saveSettings(true);
  });
  $2("cp-tools-refresh").addEventListener("click", () => {
    void loadTools();
  });
  $2("cp-mem-add").addEventListener("click", async () => {
    const inp = $2("cp-mem-input");
    const cat = $2("cp-mem-cat").value;
    const content = inp.value.trim();
    if (!content) return;
    inp.value = "";
    await call2("agent.memory.add", { content, category: cat }).catch(() => null);
    await loadMemories();
    refreshContext();
  });
  $2("cp-mem-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $2("cp-mem-add").click();
    }
  });
  $2("cp-mcp-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(`${location.origin}/mcp`);
      const btn = $2("cp-mcp-copy");
      btn.textContent = "✓ 已复制";
      setTimeout(() => {
        btn.textContent = "复制 MCP 端点地址";
      }, 1400);
    } catch {
    }
  });
  $2("cp-thread-btn").addEventListener("click", () => {
    historyOpen = !historyOpen;
    renderHistoryPop();
  });
  $2("cp-new-btn").addEventListener("click", () => {
    if (running) return;
    const next = { id: genId("th"), title: "新对话", updatedAt: Date.now(), messages: [] };
    threads.unshift(next);
    activeThreadId = next.id;
    historyOpen = false;
    saveLocalThreads(threads, activeThreadId);
    renderHistoryPop();
    renderMessages();
    $2("cp-input").focus();
  });
  $2("cp-ctx-toggle").addEventListener("change", (e) => {
    attachContext = e.target.checked;
  });
  $2("cp-approve-toggle").addEventListener("change", (e) => {
    requireApproval = e.target.checked;
    localStorage.setItem(STORAGE_APPROVE, requireApproval ? "1" : "0");
  });
  $2("cp-send").addEventListener("click", () => {
    void handleSend();
  });
  $2("cp-stop").addEventListener("click", () => {
    pendingApproval = null;
    void call2("agent.cancel", {});
  });
  const textarea = $2("cp-input");
  textarea.addEventListener("input", updateSlashPop);
  textarea.addEventListener("compositionstart", () => {
    composing = true;
  });
  textarea.addEventListener("compositionend", () => {
    composing = false;
    compositionEndedAt = Date.now();
  });
  textarea.addEventListener("keydown", (e) => {
    const slashPop = $2("cp-slash-pop");
    const slashVisible = slashPop.style.display !== "none";
    if (slashVisible && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const items = slashPop.querySelectorAll(".cp-slash-item");
      if (items.length > 0) {
        slashIndex = (slashIndex + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        updateSlashPop();
      }
      return;
    }
    if (e.key !== "Enter" || e.shiftKey) return;
    if (composing || e.isComposing || e.keyCode === 229 || Date.now() - compositionEndedAt < 80) return;
    e.preventDefault();
    if (slashVisible) {
      const active = slashPop.querySelector(".cp-slash-item.active");
      if (active == null ? void 0 : active.dataset.cmd) {
        textarea.value = "";
        hideSlashPop();
        void handleSend(active.dataset.cmd);
        return;
      }
    }
    void handleSend();
  });
  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === "k" || e.key.toLowerCase() === "l")) {
      e.preventDefault();
      toggle();
    } else if (e.key === "Escape") {
      if ($2("cp-img-modal").style.display !== "none") $2("cp-img-modal").style.display = "none";
      else if ($2("cp-modal").style.display !== "none") $2("cp-modal").style.display = "none";
      else if (modelPickerOpen) {
        modelPickerOpen = false;
        renderModelPicker();
      } else if (historyOpen) {
        historyOpen = false;
        renderHistoryPop();
      }
    }
  });
  applyDrawerLayout();
  refreshContext();
  renderMessages();
  void loadSettings();
  void loadTools();
  void loadMemories().then(refreshContext);
  void syncThreadsFromHost();
  setInterval(refreshContext, 3e3);
  return { open, close, toggle, ask, refreshContext };
}
let reactRuntimePromise = null;
function loadReactRuntime() {
  if (reactRuntimePromise) return reactRuntimePromise;
  reactRuntimePromise = Promise.all([
    __vitePreload(() => import("./index-w1zvJ4z-.js").then((n) => n.i), true ? __vite__mapDeps([0,1,2]) : void 0, import.meta.url),
    __vitePreload(() => import("./jsx-runtime-Dy4kPnC5.js").then((n) => n.j), true ? __vite__mapDeps([3,1,2]) : void 0, import.meta.url),
    __vitePreload(() => import("./index-DDyq1DHh.js").then((n) => n.i), true ? __vite__mapDeps([4,1,5,2]) : void 0, import.meta.url),
    __vitePreload(() => import("./client-CCMDGSiV.js").then((n) => n.c), true ? __vite__mapDeps([6,1,5,2]) : void 0, import.meta.url)
  ]).then(([reactMod, jsxMod, reactDomMod, reactDomClientMod]) => {
    const React = reactMod.default ?? reactMod;
    const ReactDOM = reactDomMod.default ?? reactDomMod;
    const ReactDOMClient = reactDomClientMod.default ?? reactDomClientMod;
    const jsxRuntime = jsxMod;
    class SlotErrorBoundary extends React.Component {
      constructor() {
        super(...arguments);
        __publicField(this, "state", { hasError: false });
      }
      static getDerivedStateFromError() {
        return { hasError: true };
      }
      componentDidCatch(err) {
        console.warn(`[xmedia dsh-client] 插槽 ${this.props.slotName} (${this.props.pluginId}) 渲染异常:`, err);
      }
      render() {
        return this.state.hasError ? null : this.props.children ?? null;
      }
    }
    return { React, jsxRuntime, ReactDOM, ReactDOMClient, ErrorBoundary: SlotErrorBoundary };
  });
  return reactRuntimePromise;
}
const activePluginCleanups = [];
const mountedSlots = [];
const registeredSettingsSections = [];
function notifySettingsSectionsChanged() {
  window.dispatchEvent(new CustomEvent("xmedia:dsh-settings-changed"));
}
function renderDefIntoContainer(rt, pluginId, slotName, def, container) {
  const { React, ReactDOMClient, ErrorBoundary } = rt;
  let reactRoot = null;
  const spec = def && typeof def === "object" && !React.isValidElement(def) && !(def instanceof Node) ? def : null;
  const candidate = spec ? spec.component ?? spec.render ?? spec.element ?? def : def;
  try {
    if (React.isValidElement(candidate)) {
      reactRoot = ReactDOMClient.createRoot(container);
      reactRoot.render(React.createElement(ErrorBoundary, { pluginId, slotName }, candidate));
    } else if (typeof candidate === "function") {
      reactRoot = ReactDOMClient.createRoot(container);
      reactRoot.render(
        React.createElement(
          ErrorBoundary,
          { pluginId, slotName },
          React.createElement(candidate, {})
        )
      );
    } else if (candidate instanceof Node) {
      container.appendChild(candidate);
    } else if (typeof candidate === "string") {
      container.innerHTML = candidate;
    }
  } catch (err) {
    console.warn(`[xmedia dsh-client] 挂载插槽 ${slotName} (${pluginId}) 失败:`, err);
  }
  return () => {
    try {
      reactRoot == null ? void 0 : reactRoot.unmount();
    } catch {
    }
    reactRoot = null;
    container.remove();
  };
}
function registerSettingsSection(rt, pluginId, def, rawSpec) {
  const spec = rawSpec ?? (def && typeof def === "object" ? def : void 0);
  const id = typeof (spec == null ? void 0 : spec.id) === "string" && spec.id.trim() ? spec.id.trim() : `section-${registeredSettingsSections.length + 1}`;
  const title = typeof (spec == null ? void 0 : spec.title) === "string" && spec.title.trim() ? spec.title.trim() : typeof (spec == null ? void 0 : spec.label) === "string" && spec.label.trim() ? spec.label.trim() : `${pluginId} 配置`;
  const entry = { pluginId, id, title, rt, def };
  registeredSettingsSections.push(entry);
  notifySettingsSectionsChanged();
  return () => {
    const idx = registeredSettingsSections.indexOf(entry);
    if (idx >= 0) registeredSettingsSections.splice(idx, 1);
    notifySettingsSectionsChanged();
  };
}
function installDshSettingsGlobal() {
  const api = {
    list(pluginId) {
      return registeredSettingsSections.filter((s) => !pluginId || s.pluginId === pluginId).map(({ pluginId: pid, id, title }) => ({ pluginId: pid, id, title }));
    },
    mount(pluginId, container) {
      container.innerHTML = "";
      const sections = registeredSettingsSections.filter((s) => s.pluginId === pluginId);
      if (sections.length === 0) {
        container.innerHTML = '<div class="hint" style="margin:0">该插件未注册可展示的 settings.section 配置项。</div>';
        return () => {
        };
      }
      const cleanups = [];
      for (const sec of sections) {
        const wrap = document.createElement("div");
        wrap.className = "xm-dsh-settings-section";
        wrap.style.marginBottom = "14px";
        const host = document.createElement("div");
        wrap.appendChild(host);
        container.appendChild(wrap);
        cleanups.push(renderDefIntoContainer(sec.rt, sec.pluginId, "settings.section", sec.def, host));
      }
      return () => {
        while (cleanups.length > 0) {
          const d = cleanups.pop();
          try {
            d == null ? void 0 : d();
          } catch {
          }
        }
        container.innerHTML = "";
      };
    }
  };
  window.xmediaDshSettings = api;
}
function getOverlayRoot() {
  let root = document.getElementById("xm-shell-overlay");
  if (!root) {
    root = document.createElement("div");
    root.id = "xm-shell-overlay";
    document.body.appendChild(root);
  }
  return root;
}
function getSlotTarget(slotName) {
  if (slotName === "shell.overlay") return getOverlayRoot();
  if (slotName === "conversation.input.right") return document.getElementById("cp-slot-input-right");
  return null;
}
function mountSlotContent(rt, pluginId, slotName, def) {
  const target = getSlotTarget(slotName);
  if (!target) return () => {
  };
  const container = document.createElement("div");
  container.className = "xm-dsh-slot";
  container.dataset.plugin = pluginId;
  container.dataset.slot = slotName;
  if (slotName === "shell.overlay") {
    container.style.pointerEvents = "none";
  }
  target.appendChild(container);
  const { React, ReactDOMClient, ErrorBoundary } = rt;
  let reactRoot = null;
  const spec = def && typeof def === "object" && !React.isValidElement(def) && !(def instanceof Node) ? def : null;
  const candidate = spec ? spec.component ?? spec.render ?? spec.element ?? def : def;
  try {
    if (React.isValidElement(candidate)) {
      reactRoot = ReactDOMClient.createRoot(container);
      reactRoot.render(React.createElement(ErrorBoundary, { pluginId, slotName }, candidate));
    } else if (typeof candidate === "function") {
      reactRoot = ReactDOMClient.createRoot(container);
      reactRoot.render(
        React.createElement(
          ErrorBoundary,
          { pluginId, slotName },
          React.createElement(candidate, {})
        )
      );
    } else if (candidate instanceof Node) {
      container.appendChild(candidate);
    } else if (typeof candidate === "string") {
      container.innerHTML = candidate;
    }
  } catch (err) {
    console.warn(`[xmedia dsh-client] 挂载插槽 ${slotName} (${pluginId}) 失败:`, err);
  }
  const dispose = () => {
    try {
      reactRoot == null ? void 0 : reactRoot.unmount();
    } catch {
    }
    reactRoot = null;
    container.remove();
  };
  mountedSlots.push({ pluginId, slotName, container, dispose });
  return dispose;
}
const registeredFactories = /* @__PURE__ */ new Map();
const materializedModules = /* @__PURE__ */ new Map();
let activeCaptureList = null;
function ensureModuleLoaderGlobal() {
  const w = window;
  if (w.__ModuleLoader__) return;
  w.__ModuleLoader__ = {
    load(entry, maybeFactory) {
      const id = typeof entry === "string" ? entry : String((entry == null ? void 0 : entry.id) ?? (entry == null ? void 0 : entry.filename) ?? "");
      const factory = typeof entry === "string" ? maybeFactory : entry == null ? void 0 : entry.factory;
      if (typeof factory !== "function") return;
      if (id) registeredFactories.set(id, factory);
      if (activeCaptureList) activeCaptureList.push({ id, factory });
    },
    get(id) {
      return registeredFactories.get(id);
    }
  };
}
function createRequireShim(rt, pkgName) {
  const reqFn = (specifier) => {
    if (specifier === "react") return rt.React;
    if (specifier === "react/jsx-runtime" || specifier === "react/jsx-dev-runtime") return rt.jsxRuntime;
    if (specifier === "react-dom") return rt.ReactDOM;
    if (specifier === "react-dom/client") return rt.ReactDOMClient;
    if (materializedModules.has(specifier)) return materializedModules.get(specifier);
    const factory = registeredFactories.get(specifier);
    if (factory) {
      const mod = { exports: {} };
      const ret = factory(reqFn, mod.exports, mod);
      const resolved = ret && typeof ret === "object" ? ret : mod.exports;
      materializedModules.set(specifier, resolved);
      return resolved;
    }
    return {};
  };
  reqFn.asset = (relPath) => `/api/plugins.assets/${encodeURIComponent(pkgName)}/${relPath.replace(/^\/+/, "")}`;
  return reqFn;
}
async function loadAndExecuteClientBundle(rt, info, shellCtx2, query2) {
  const url = `${info.url}${query2}${query2 ? "&" : "?"}t=${Date.now()}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const code = await res.text();
  const disposers = [];
  const slotsApi = {
    register(slotNameOrSpec, maybeComponent) {
      const rawSpec = typeof slotNameOrSpec === "object" && slotNameOrSpec !== null ? slotNameOrSpec : void 0;
      const slotName = typeof slotNameOrSpec === "string" ? slotNameOrSpec : String((rawSpec == null ? void 0 : rawSpec.name) ?? (rawSpec == null ? void 0 : rawSpec.slot) ?? (rawSpec == null ? void 0 : rawSpec.target) ?? "shell.overlay");
      const def2 = maybeComponent !== void 0 ? maybeComponent : slotNameOrSpec;
      const d = slotName === "settings.section" || slotName.startsWith("settings.") ? registerSettingsSection(rt, info.id, def2, rawSpec) : mountSlotContent(rt, info.id, slotName, def2);
      disposers.push(d);
      console.info(`[xmedia dsh-client] 已挂载插槽 ${slotName} (${info.packageName})`);
      return d;
    },
    inject(slotNameOrSpec, maybeComponent) {
      return slotsApi.register(slotNameOrSpec, maybeComponent);
    },
    has(slotName) {
      return slotName === "shell.overlay" || slotName === "conversation.input.right" || slotName === "settings.section";
    }
  };
  const langTag = navigator.language || "zh-CN";
  const dictMap = /* @__PURE__ */ new Map();
  const flattenDict = (obj, prefix = "") => {
    if (!obj || typeof obj !== "object") return;
    for (const [k, v] of Object.entries(obj)) {
      const full = prefix ? `${prefix}.${k}` : k;
      if (typeof v === "string") dictMap.set(full, v);
      else if (v && typeof v === "object") flattenDict(v, full);
    }
  };
  const translate = (key, paramsOrFallback) => {
    const raw = dictMap.get(key);
    if (raw !== void 0) {
      if (paramsOrFallback && typeof paramsOrFallback === "object") {
        return raw.replace(/\{(\w+)\}/g, (_, k) => String(paramsOrFallback[k] ?? `{${k}}`));
      }
      return raw;
    }
    return typeof paramsOrFallback === "string" ? paramsOrFallback : key;
  };
  const localeFn = Object.assign(
    (key, paramsOrFallback) => translate(key, paramsOrFallback),
    {
      current: langTag,
      locale: langTag,
      language: langTag,
      t: translate,
      define: (_lang, messages) => {
        flattenDict(messages);
        return () => {
        };
      },
      bind: (thisArgOrLang, messages) => {
        if (typeof thisArgOrLang === "string" && messages && typeof messages === "object") {
          flattenDict(messages);
          return () => {
          };
        }
        return (key, paramsOrFallback) => translate(key, paramsOrFallback);
      },
      toString: () => langTag
    }
  );
  const providedServices = /* @__PURE__ */ new Map();
  const provideService = (svcName, value) => {
    if (!svcName) return;
    providedServices.set(svcName, value);
    if (value !== void 0) clientCtx[svcName] = value;
  };
  const getService = (svcName) => {
    if (providedServices.has(svcName)) return providedServices.get(svcName);
    if (svcName === "slots") return slotsApi;
    if (svcName === "locale" || svcName === "i18n") return localeFn;
    if (svcName === "connection") return { call: shellCtx2.call, on: shellCtx2.on };
    if (svcName === "layout" || svcName === "@deepseek-ai/dsh-client-ui-layout") {
      return { slots: slotsApi, registerSlot: slotsApi.register, register: slotsApi.register, overlay: getOverlayRoot() };
    }
    if (svcName === "conversation" || svcName === "@deepseek-ai/dsh-client-ui-conversation") {
      return { slots: slotsApi, registerSlot: slotsApi.register, register: slotsApi.register };
    }
    return clientCtx[svcName];
  };
  const clientCtx = {
    slots: slotsApi,
    locale: localeFn,
    i18n: localeFn,
    events: {
      on: shellCtx2.on,
      once: (ev, fn) => {
        const off = shellCtx2.on(ev, (p) => {
          off();
          fn(p);
        });
        return off;
      },
      off: () => {
      },
      emit: shellCtx2.emit
    },
    on: shellCtx2.on,
    once: (ev, fn) => {
      const off = shellCtx2.on(ev, (p) => {
        off();
        fn(p);
      });
      return off;
    },
    off: () => {
    },
    emit: shellCtx2.emit,
    parallel: async (ev, ...args) => {
      shellCtx2.emit(ev, args[0]);
    },
    bail: (ev, ...args) => {
      shellCtx2.emit(ev, args[0]);
      return void 0;
    },
    provide: provideService,
    set: provideService,
    get: getService,
    reflect: {
      get: getService,
      set: provideService,
      provide: provideService
    },
    plugin(sub, cfg) {
      try {
        if (typeof sub === "function") {
          const ret = sub(clientCtx, cfg ?? {});
          if (typeof ret === "function") disposers.push(ret);
        } else if (sub && typeof sub === "object" && typeof sub.apply === "function") {
          const ret = sub.apply(clientCtx, cfg ?? {});
          if (typeof ret === "function") disposers.push(ret);
        }
      } catch (e) {
        console.warn(`[xmedia dsh-client] 子插件挂载异常 (${info.packageName}):`, e);
      }
      return { dispose: () => {
      } };
    },
    isolate: () => clientCtx,
    extend: () => clientCtx,
    effect(cb) {
      try {
        const cleanup = cb();
        if (typeof cleanup === "function") disposers.push(cleanup);
      } catch {
      }
      return () => {
      };
    },
    inject(_deps, cb) {
      if (typeof cb === "function") {
        try {
          cb(clientCtx);
        } catch {
        }
      }
      return () => {
      };
    },
    dispose: () => {
    },
    log: (() => {
      const l = {
        info: (...a) => console.info(`[dsh:${info.packageName}]`, ...a),
        warn: (...a) => console.warn(`[dsh:${info.packageName}]`, ...a),
        error: (...a) => console.error(`[dsh:${info.packageName}]`, ...a),
        debug: (...a) => console.debug(`[dsh:${info.packageName}]`, ...a)
      };
      l.child = () => l;
      return Object.assign((_scope) => l, l);
    })(),
    config: {}
  };
  clientCtx.root = clientCtx;
  clientCtx.scope = { dispose: () => {
  } };
  clientCtx.fiber = { dispose: () => {
  } };
  clientCtx.logger = clientCtx.log;
  ensureModuleLoaderGlobal();
  const requireFn = createRequireShim(rt, info.packageName);
  const captured = [];
  let modObj = null;
  const isPureEsm = /^\s*(?:import|export)\s/m.test(code) && !/\bmodule\.exports\b|\bexports\.|__ModuleLoader__/.test(code);
  if (!isPureEsm) {
    activeCaptureList = captured;
    try {
      const module = { exports: {} };
      const fn = new Function("require", "module", "exports", "React", code);
      const ret = fn(requireFn, module, module.exports, rt.React);
      if (captured.length > 0) {
        const mainEntry = captured.find((c) => c.id === info.packageName) ?? captured[captured.length - 1];
        const fMod = { exports: {} };
        const fRet = mainEntry.factory(requireFn, fMod.exports, fMod);
        if (typeof fRet === "function") modObj = { apply: fRet };
        else if (fRet && typeof fRet === "object") modObj = fRet;
        else if (typeof fMod.exports === "function") modObj = { apply: fMod.exports };
        else if (fMod.exports && typeof fMod.exports === "object") modObj = fMod.exports;
      } else if (typeof module.exports === "function") {
        modObj = { apply: module.exports };
      } else if (module.exports && typeof module.exports === "object" && Object.keys(module.exports).length > 0) {
        modObj = module.exports;
      } else if (typeof ret === "function") {
        modObj = { apply: ret };
      } else if (ret && typeof ret === "object") {
        modObj = ret;
      }
    } catch (cjsErr) {
      console.warn(`[xmedia dsh-client] 脚本执行 ${info.packageName} 失败，尝试 ESM:`, cjsErr);
    } finally {
      activeCaptureList = null;
    }
  }
  if (!modObj) {
    const blobUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    try {
      modObj = await import(
        /* @vite-ignore */
        blobUrl
      );
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }
  const def = (modObj == null ? void 0 : modObj.default) && typeof modObj.default === "object" ? modObj.default : null;
  const applyFn = typeof (modObj == null ? void 0 : modObj.apply) === "function" ? modObj.apply : typeof (modObj == null ? void 0 : modObj.default) === "function" ? modObj.default : typeof (def == null ? void 0 : def.apply) === "function" ? def.apply : null;
  if (applyFn) {
    const ret = await applyFn(clientCtx, {});
    if (typeof ret === "function") disposers.push(ret);
  }
  return () => {
    while (disposers.length > 0) {
      const d = disposers.pop();
      try {
        d == null ? void 0 : d();
      } catch {
      }
    }
  };
}
let reloadSeq = 0;
async function reloadDshClients(shellCtx2) {
  const mySeq = ++reloadSeq;
  while (activePluginCleanups.length > 0) {
    const d = activePluginCleanups.pop();
    try {
      d == null ? void 0 : d();
    } catch {
    }
  }
  while (mountedSlots.length > 0) {
    const s = mountedSlots.pop();
    try {
      s == null ? void 0 : s.dispose();
    } catch {
    }
  }
  registeredSettingsSections.length = 0;
  notifySettingsSectionsChanged();
  const token2 = new URLSearchParams(location.search).get("token");
  const query2 = token2 ? `?token=${encodeURIComponent(token2)}` : "";
  const res = await shellCtx2.call("plugins.market.clients").catch(() => null);
  if (mySeq !== reloadSeq) return;
  const clients = Array.isArray(res == null ? void 0 : res.clients) ? res.clients : [];
  if (clients.length === 0) return;
  const rt = await loadReactRuntime();
  if (mySeq !== reloadSeq) return;
  getOverlayRoot();
  await Promise.allSettled(clients.map(async (info) => {
    try {
      const cleanup = await loadAndExecuteClientBundle(rt, info, shellCtx2, query2);
      if (mySeq !== reloadSeq) {
        try {
          cleanup();
        } catch {
        }
        return;
      }
      activePluginCleanups.push(cleanup);
    } catch (e) {
      console.warn(`[xmedia dsh-client] 加载 ${info.packageName} 前端失败:`, e);
    }
  }));
}
function mountDshClients(shellCtx2) {
  installDshSettingsGlobal();
  const reload = () => reloadDshClients(shellCtx2);
  window.xmediaReloadDshClients = reload;
  void reload();
  return reload;
}
const $ = (id) => document.getElementById(id);
const STORAGE_DEV_MODE = "xmedia:shell:devMode:v1";
const STORAGE_SIDEBAR_COLLAPSED = "xmedia:shell:sidebarCollapsed:v1";
const NARROW_VIEWPORT_MQ = "(max-width: 960px)";
const WORKBENCHES = [
  {
    id: "wb-live",
    title: "直播与推流台",
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
    panelIds: ["live", "mixer", "monitor", "stream"]
  },
  {
    id: "wb-replay",
    title: "慢动作回放台",
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="10 8 16 12 10 16 10 8"/><path d="M5 3L2 6M19 3l3 3"/></svg>',
    panelIds: ["replay", "asr"]
  },
  {
    id: "wb-playback",
    title: "录像检索与剪辑",
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
    panelIds: ["player", "mam"]
  },
  {
    id: "wb-create",
    title: "创作工坊",
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/></svg>',
    panelIds: ["studio", "livecg"]
  },
  {
    id: "wb-system",
    title: "系统与扩展",
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    panelIds: ["ops", "market", "mtxconfig"]
  }
];
const wsProtocol = location.protocol === "https:" ? "wss" : "ws";
const token = new URLSearchParams(location.search).get("token");
const query = token ? `?token=${encodeURIComponent(token)}` : "";
let ws;
let wsReconnectDelay = 1e3;
let nextId = 1;
const pending = /* @__PURE__ */ new Map();
const queued = [];
const onWsMessage = (event) => {
  const res = JSON.parse(event.data);
  if (typeof res.method === "string" && res.id === void 0) {
    shellCtx.emit(res.method, res.params);
    return;
  }
  if (res.id === void 0) return;
  const slot = pending.get(res.id);
  if (!slot) return;
  pending.delete(res.id);
  slot(res.error ? { error: res.error } : res.result ?? {});
};
const connectWs = () => {
  ws = new WebSocket(`${wsProtocol}://${location.host}/rpc${query}`);
  ws.addEventListener("message", onWsMessage);
  ws.addEventListener("open", () => {
    wsReconnectDelay = 1e3;
    while (queued.length > 0) {
      const item = queued.shift();
      if (!item) continue;
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: item.id, method: item.method, params: item.params }));
    }
  });
  ws.addEventListener("close", () => {
    setTimeout(connectWs, wsReconnectDelay);
    wsReconnectDelay = Math.min(wsReconnectDelay * 2, 1e4);
  });
};
connectWs();
const call = (method, params = {}) => new Promise((resolve) => {
  const id = nextId++;
  const send = () => ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  pending.set(id, resolve);
  if (ws.readyState === WebSocket.OPEN) send();
  else queued.push({ id, method, params });
});
let lastConsoleError = "";
let devMode = localStorage.getItem(STORAGE_DEV_MODE) === "1";
let errToastTimer = null;
const isNarrowViewport = () => typeof window.matchMedia === "function" && window.matchMedia(NARROW_VIEWPORT_MQ).matches;
const loadSidebarCollapsed = () => {
  const saved = localStorage.getItem(STORAGE_SIDEBAR_COLLAPSED);
  if (saved === "1") return true;
  if (saved === "0") return false;
  return isNarrowViewport();
};
let sidebarCollapsed = loadSidebarCollapsed();
const applySidebarState = (persist = true) => {
  document.body.classList.toggle("sidebar-collapsed", sidebarCollapsed);
  const expanded = !sidebarCollapsed;
  const label = expanded ? "收起左侧栏" : "展开左侧栏";
  const tip = `${label} (⌘B)`;
  for (const id of ["sidebar-toggle", "side-edge-toggle"]) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    btn.setAttribute("aria-expanded", String(expanded));
    btn.setAttribute("aria-label", label);
    btn.title = tip;
  }
  if (persist) {
    try {
      localStorage.setItem(STORAGE_SIDEBAR_COLLAPSED, sidebarCollapsed ? "1" : "0");
    } catch {
    }
  }
};
const toggleSidebar = () => {
  sidebarCollapsed = !sidebarCollapsed;
  applySidebarState(true);
};
(_a = document.getElementById("sidebar-toggle")) == null ? void 0 : _a.addEventListener("click", toggleSidebar);
(_b = document.getElementById("side-edge-toggle")) == null ? void 0 : _b.addEventListener("click", toggleSidebar);
(_c = document.getElementById("side-backdrop")) == null ? void 0 : _c.addEventListener("click", () => {
  if (!sidebarCollapsed) {
    sidebarCollapsed = true;
    applySidebarState(false);
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && isNarrowViewport() && !sidebarCollapsed) {
    sidebarCollapsed = true;
    applySidebarState(false);
    return;
  }
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b") {
    const target = e.target;
    const tag = target == null ? void 0 : target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (target == null ? void 0 : target.isContentEditable)) return;
    e.preventDefault();
    toggleSidebar();
  }
});
applySidebarState(false);
const applyDevMode = () => {
  document.body.classList.toggle("dev-mode", devMode);
  const toggle = document.getElementById("dev-mode-toggle");
  if (toggle) toggle.checked = devMode;
  localStorage.setItem(STORAGE_DEV_MODE, devMode ? "1" : "0");
};
(_d = document.getElementById("dev-mode-toggle")) == null ? void 0 : _d.addEventListener("change", (e) => {
  devMode = e.target.checked;
  applyDevMode();
});
applyDevMode();
mountThemePicker(document.getElementById("theme-toggle"));
const hideErrToast = () => {
  var _a2;
  (_a2 = document.getElementById("xm-err-toast")) == null ? void 0 : _a2.classList.remove("show");
  if (errToastTimer !== null) {
    clearTimeout(errToastTimer);
    errToastTimer = null;
  }
};
const showErrToast = (msg) => {
  if (devMode) return;
  const toast = document.getElementById("xm-err-toast");
  const textEl = document.getElementById("xm-err-toast-text");
  if (!toast || !textEl) return;
  textEl.textContent = `调用异常：${msg.slice(0, 96)}`;
  toast.classList.add("show");
  if (errToastTimer !== null) clearTimeout(errToastTimer);
  errToastTimer = setTimeout(hideErrToast, 8e3);
};
const show = (value) => {
  $("out").textContent = JSON.stringify(value, null, 2);
  const detail = document.getElementById("out-detail");
  if (detail) detail.textContent = JSON.stringify(value, null, 2);
  const chip = $("console-chip");
  const diagBtn = document.getElementById("console-ai-btn");
  if (value !== null && typeof value === "object" && "error" in value && value.error) {
    const errObj = value.error;
    const msg = errObj.message ?? JSON.stringify(errObj);
    lastConsoleError = msg.slice(0, 400);
    chip.textContent = "✗ " + msg.slice(0, 80);
    chip.style.color = "var(--xm-danger)";
    if (diagBtn) diagBtn.style.display = "";
    showErrToast(msg);
  } else {
    lastConsoleError = "";
    chip.textContent = "✓ " + JSON.stringify(value).slice(0, 80);
    chip.style.color = "var(--xm-faint)";
    if (diagBtn) diagBtn.style.display = "none";
    hideErrToast();
  }
};
$("console-toggle").addEventListener("click", () => {
  $("console").classList.toggle("open");
});
const triggerAiDiagnose = (e) => {
  e.stopPropagation();
  if (!lastConsoleError) return;
  hideErrToast();
  copilot == null ? void 0 : copilot.ask(`请帮我排查这个调用报错并给出解决步骤：
\`\`\`
${lastConsoleError}
\`\`\``, true);
};
(_e = document.getElementById("console-ai-btn")) == null ? void 0 : _e.addEventListener("click", triggerAiDiagnose);
(_f = document.getElementById("xm-err-ai-btn")) == null ? void 0 : _f.addEventListener("click", triggerAiDiagnose);
(_g = document.getElementById("xm-err-close-btn")) == null ? void 0 : _g.addEventListener("click", hideErrToast);
const panels = [];
const listeners = /* @__PURE__ */ new Set();
const lastPanelByWorkbench = /* @__PURE__ */ new Map();
let activeId = null;
let copilot = null;
const notify = () => listeners.forEach((l) => l());
const sortedPanels = () => [...panels].sort((a, b) => (a.def.order ?? a.def.seq ?? 0) - (b.def.order ?? b.def.seq ?? 0));
const workbenchForPanel = (panelId) => panelId ? WORKBENCHES.find((wb) => wb.panelIds.includes(panelId)) : void 0;
const ui = {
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
    var _a2;
    const i = panels.findIndex((p) => p.def.id === id);
    if (i < 0) return false;
    (_a2 = panels[i]) == null ? void 0 : _a2.el.remove();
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
function renderWorkbenchTabs() {
  const bar = $("wb-tabs");
  const wb = workbenchForPanel(activeId);
  if (!wb) {
    bar.style.display = "none";
    bar.innerHTML = "";
    return;
  }
  const members = wb.panelIds.map((pid) => panels.find((p) => p.def.id === pid)).filter((p) => Boolean(p));
  if (members.length <= 1) {
    bar.style.display = "none";
    bar.innerHTML = "";
    return;
  }
  bar.style.display = "";
  bar.innerHTML = "";
  for (const m of members) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wb-tab" + (m.def.id === activeId ? " active" : "");
    btn.dataset.view = m.def.id;
    btn.innerHTML = `${m.def.icon ?? ""}<span>${m.def.title}</span>`;
    btn.addEventListener("click", () => activate(m.def.id));
    bar.appendChild(btn);
  }
}
function renderNav() {
  const nav = $("nav");
  nav.innerHTML = "";
  const activeWb = workbenchForPanel(activeId);
  const gMain = document.createElement("div");
  gMain.className = "nav-group";
  gMain.textContent = "工作台";
  nav.appendChild(gMain);
  const claimed = /* @__PURE__ */ new Set();
  for (const wb of WORKBENCHES) {
    const available = wb.panelIds.filter((pid) => panels.some((p) => p.def.id === pid));
    if (available.length === 0) continue;
    available.forEach((pid) => claimed.add(pid));
    const btn = document.createElement("button");
    btn.className = "nav-item" + ((activeWb == null ? void 0 : activeWb.id) === wb.id ? " active" : "");
    btn.dataset.workbench = wb.id;
    btn.title = wb.title;
    btn.innerHTML = `${wb.icon}<span>${wb.title}</span>`;
    btn.addEventListener("click", () => {
      const remembered = lastPanelByWorkbench.get(wb.id);
      const target = remembered && available.includes(remembered) ? remembered : available[0];
      activate(target);
      if (isNarrowViewport() && !sidebarCollapsed) {
        sidebarCollapsed = true;
        applySidebarState(false);
      }
    });
    nav.appendChild(btn);
  }
  const extras = sortedPanels().filter((p) => !claimed.has(p.def.id));
  if (extras.length > 0) {
    const gExtra = document.createElement("div");
    gExtra.className = "nav-group";
    gExtra.textContent = "自定义面板";
    nav.appendChild(gExtra);
    for (const p of extras) {
      const btn = document.createElement("button");
      btn.className = "nav-item" + (p.def.id === activeId ? " active" : "");
      btn.dataset.view = p.def.id;
      btn.title = p.def.title;
      btn.innerHTML = `${p.def.icon ?? ""}<span>${p.def.title}</span>`;
      btn.addEventListener("click", () => activate(p.def.id));
      nav.appendChild(btn);
    }
  }
  renderWorkbenchTabs();
}
const PANEL_ALIASES = {
  bake: { target: "monitor", event: "xmedia:monitor-tab", payload: { tab: "bake" } },
  sync: { target: "player", event: "xmedia:player-layout", payload: { layout: 4 } },
  engine: { target: "mtxconfig" }
};
function activate(id) {
  const alias = PANEL_ALIASES[id];
  if (alias) {
    activate(alias.target);
    if (alias.event) setTimeout(() => shellCtx.emit(alias.event, alias.payload), 20);
    return;
  }
  const entry = panels.find((p) => p.def.id === id);
  if (!entry) return;
  activeId = id;
  const wb = workbenchForPanel(id);
  if (wb) lastPanelByWorkbench.set(wb.id, id);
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
  renderNav();
  if (location.hash.slice(1) !== id) history.replaceState(null, "", "#" + id);
  shellCtx.emit("xmedia:view-activated", { id });
  copilot == null ? void 0 : copilot.refreshContext();
}
let mtxBannerDismissed = false;
const applyMtxStatusUi = (status, fallbackErr, forceShow = false) => {
  const dot = document.getElementById("side-mtx-dot");
  const label = document.getElementById("side-mtx");
  const row = document.getElementById("side-mtx-row");
  const banner = document.getElementById("xm-mtx-banner");
  const msgEl = document.getElementById("xm-mtx-banner-msg");
  const online = Boolean(status == null ? void 0 : status.online);
  if (online) {
    mtxBannerDismissed = false;
    const text = (status == null ? void 0 : status.pid) ? `流服务在线 · pid ${status.pid}` : "流服务在线";
    if (dot) dot.className = "dot ok";
    if (label) label.textContent = text;
    if (row) row.title = text;
    banner == null ? void 0 : banner.classList.remove("show");
  } else {
    if (forceShow) mtxBannerDismissed = false;
    if (dot) dot.className = "dot bad";
    if (label) label.textContent = "流服务离线";
    if (row) row.title = "流服务离线";
    if (msgEl) {
      const detail = (status == null ? void 0 : status.error) || fallbackErr;
      msgEl.textContent = detail ? `实时推流、拉流、录像与慢动作回放暂不可用（${detail}）。` : "实时推流、WHEP/HLS 拉流、录像与慢动作回放功能暂不可用，点击右侧一键启动即可恢复。";
    }
    if (!mtxBannerDismissed) banner == null ? void 0 : banner.classList.add("show");
  }
  shellCtx.emit("xmedia:mtx-status", { online, ...status ?? {} });
};
const refreshMtxHealth = async (forceShow = false) => {
  try {
    const res = await call("mediamtx.status");
    if (res == null ? void 0 : res.error) {
      const errMsg = typeof res.error === "object" && "message" in res.error ? String(res.error.message ?? "") : String(res.error);
      applyMtxStatusUi(null, errMsg, forceShow);
      return;
    }
    applyMtxStatusUi((res == null ? void 0 : res.status) ?? { online: false }, void 0, forceShow);
  } catch (e) {
    applyMtxStatusUi(null, e instanceof Error ? e.message : String(e), forceShow);
  }
};
const refreshSideHealth = async () => {
  const row = document.getElementById("side-engine-row");
  try {
    const res = await fetch(`/api/health${query}`);
    const health = await res.json();
    const engine = health.xmedia;
    const dot = $("side-dot");
    const label = $("side-engine");
    if (engine == null ? void 0 : engine.running) {
      const text = `引擎运行中 · pid ${engine.pid ?? ""}`;
      dot.className = "dot ok";
      label.textContent = text;
      if (row) row.title = text;
    } else {
      dot.className = "dot bad";
      label.textContent = "引擎未运行";
      if (row) row.title = "引擎未运行";
    }
  } catch {
    $("side-dot").className = "dot bad";
    $("side-engine").textContent = "宿主不可达";
    if (row) row.title = "宿主不可达";
  }
  void refreshMtxHealth();
};
(_h = document.getElementById("xm-mtx-start-btn")) == null ? void 0 : _h.addEventListener("click", async () => {
  const btn = document.getElementById("xm-mtx-start-btn");
  if (!btn || btn.disabled) return;
  const prevText = btn.textContent || "⚡ 一键启动流服务";
  btn.disabled = true;
  btn.textContent = "启动中…";
  try {
    const res = await call("mediamtx.start");
    show(res);
    if (res && !res.error && res.status) {
      applyMtxStatusUi(res.status);
    } else {
      await refreshMtxHealth(true);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
});
(_i = document.getElementById("xm-mtx-recheck-btn")) == null ? void 0 : _i.addEventListener("click", () => {
  void refreshMtxHealth(true);
});
(_j = document.getElementById("xm-mtx-dismiss-btn")) == null ? void 0 : _j.addEventListener("click", () => {
  var _a2;
  mtxBannerDismissed = true;
  (_a2 = document.getElementById("xm-mtx-banner")) == null ? void 0 : _a2.classList.remove("show");
});
async function loadPlugins() {
  const seqBase = 10;
  const cacheBust = Date.now().toString(36);
  let manifest;
  try {
    manifest = await (await fetch(`./plugins/manifest.json?v=${cacheBust}`, { cache: "no-store" })).json();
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
    var _a2;
    const id = file.replace(/\.js$/, "");
    const seq = seqBase * (i + 1);
    try {
      const pluginUrl = new URL(`./plugins/${file}?v=${cacheBust}`, document.baseURI).href;
      const mod = await import(
        /* @vite-ignore */
        pluginUrl
      );
      ui.register({ seq, group: ((_a2 = mod.default) == null ? void 0 : _a2.group) ?? "面板", ...mod.default });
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
      var _a2;
      (_a2 = busListeners.get(event)) == null ? void 0 : _a2.delete(wrapped);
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
  activate,
  activeView: () => activeId,
  askCopilot: (prompt, autoSend = true) => copilot == null ? void 0 : copilot.ask(prompt, autoSend)
};
window.xmediaCtx = shellCtx;
copilot = mountCopilot(shellCtx);
mountDshClients(shellCtx);
ui.subscribe(renderNav);
void refreshSideHealth();
setInterval(() => {
  if (document.visibilityState === "visible") void refreshSideHealth();
}, 1e4);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void refreshSideHealth();
});
const canActivate = (id) => Boolean(PANEL_ALIASES[id]) || panels.some((p) => p.def.id === id);
const boot = () => {
  var _a2;
  const wanted = location.hash.slice(1);
  const target = canActivate(wanted) ? wanted : (_a2 = sortedPanels()[0]) == null ? void 0 : _a2.def.id;
  if (target) activate(target);
};
void loadPlugins();
window.addEventListener("hashchange", () => {
  const wanted = location.hash.slice(1);
  if (canActivate(wanted)) activate(wanted);
});
