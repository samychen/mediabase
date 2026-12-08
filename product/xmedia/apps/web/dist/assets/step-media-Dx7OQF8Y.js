function escHtml(s) {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
function renderMarkdown(raw) {
  const blocks = [];
  const withTokens = raw.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = blocks.length;
    const tag = lang ? `<div style="font-size:10px;color:var(--xm-faint);margin-bottom:4px">${escHtml(lang)}</div>` : "";
    blocks.push(`<pre style="margin:8px 0;padding:10px 12px;background:#f4f6fa;border:1px solid var(--xm-border);border-radius:8px;overflow:auto">${tag}<code>${escHtml(code.replace(/\n$/, ""))}</code></pre>`);
    return `@@CODE${idx}@@`;
  });
  const inline = (line) => line.replace(/`([^`]+)`/g, '<code style="padding:1px 5px;background:#eef2f8;border-radius:4px;font-family:var(--xm-mono);font-size:12px">$1</code>').replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  const lines = escHtml(withTokens).split("\n");
  const out = [];
  let inList = false;
  for (const line of lines) {
    const codeMatch = /^@@CODE(\d+)@@$/.exec(line.trim());
    if (codeMatch) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      out.push(blocks[Number(codeMatch[1])] ?? "");
      continue;
    }
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (hMatch) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      const size = hMatch[1].length === 1 ? "16px" : hMatch[1].length === 2 ? "14.5px" : "13.5px";
      out.push(`<div style="font-weight:700;font-size:${size};margin:10px 0 4px">${inline(hMatch[2])}</div>`);
      continue;
    }
    const liMatch = /^\s*[-*•]\s+(.+)$/.exec(line);
    if (liMatch) {
      if (!inList) {
        out.push('<ul style="margin:4px 0 6px;padding-left:18px">');
        inList = true;
      }
      out.push(`<li style="margin:2px 0">${inline(liMatch[1])}</li>`);
      continue;
    }
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
    if (line.trim() === "") out.push('<div style="height:6px"></div>');
    else out.push(`<div>${inline(line)}</div>`);
  }
  if (inList) out.push("</ul>");
  return out.join("").replace(/@@CODE(\d+)@@/g, (_m, i) => blocks[Number(i)] ?? "");
}
const CUA_QUICK_SCENARIOS = [
  {
    id: "screenshot",
    label: "📸 截屏并分析当前桌面",
    prompt: "请调用 Cua Driver 截图工具截取当前桌面画面，并简要说明屏幕上正在运行的关键应用与窗口状态（不要使用 shell/grep 搜索代码仓库）。"
  },
  {
    id: "obs",
    label: "🎬 检查 OBS / 推流端窗口",
    prompt: "请调用 Cua Driver 桌面工具列出当前窗口，查找 OBS Studio 或推流软件并截屏检查其推流状态与画布（不要使用 shell/grep 搜索代码仓库）。"
  },
  {
    id: "apps",
    label: "🪟 列出当前运行应用",
    prompt: "请直接调用 Cua Driver 只读工具（如 cua.list_apps / cua.get_windows）列出当前本机正在运行的桌面应用与窗口清单。"
  },
  {
    id: "browser",
    label: "🌐 检查浏览器播放器状态",
    prompt: "请调用 Cua Driver 截图工具查看当前浏览器窗口，协助排查视频播放器是否有黑屏、卡顿或报错提示（不要使用 shell/grep 搜索代码仓库）。"
  }
];
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;
const RAW_B64_RE = /^[A-Za-z0-9+/=\s]{64,}$/;
function toImageSrc(raw, fallbackMime = "image/png") {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = DATA_URL_RE.exec(trimmed);
  if (m) {
    return { src: trimmed, mimeType: m[1].toLowerCase() };
  }
  if (RAW_B64_RE.test(trimmed)) {
    const clean = trimmed.replace(/\s+/g, "");
    const mime = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(fallbackMime) ? fallbackMime.toLowerCase() : "image/png";
    return { src: `data:${mime};base64,${clean}`, mimeType: mime };
  }
  return null;
}
function extractStepImages(result, maxImages = 6) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (img, label) => {
    if (!img || out.length >= maxImages) return;
    const key = img.src.slice(0, 128) + ":" + img.src.length;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(label ? { ...img, label } : img);
  };
  const walk = (node, depth) => {
    if (out.length >= maxImages || depth > 8 || node === null || node === void 0) return;
    if (typeof node === "string") {
      if (node.startsWith("data:image/")) push(toImageSrc(node));
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node === "object") {
      const obj = node;
      if (obj.type === "image" && typeof obj.data === "string") {
        const mime2 = typeof obj.mimeType === "string" ? obj.mimeType : "image/png";
        push(toImageSrc(obj.data, mime2));
        return;
      }
      const mime = typeof obj.mimeType === "string" ? obj.mimeType : typeof obj.mime_type === "string" ? obj.mime_type : "image/png";
      for (const key of ["screenshot", "image", "image_base64", "base64", "dataUrl", "data_url"]) {
        const val = obj[key];
        if (typeof val === "string") {
          push(toImageSrc(val, mime), key);
        }
      }
      for (const [k, v] of Object.entries(obj)) {
        if (k === "data" && obj.type === "image") continue;
        if (v && typeof v === "object") walk(v, depth + 1);
      }
    }
  };
  walk(result, 0);
  return out;
}
function sanitizeStepResultForDisplay(value, depth = 0) {
  if (depth > 8 || value === null || value === void 0) return value;
  if (typeof value === "string") {
    if (value.startsWith("data:image/") && value.length > 256) {
      const mime = value.slice(5, value.indexOf(";")) || "image";
      return `[${mime} · ${Math.max(1, Math.round(value.length / 1024))}KB]`;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeStepResultForDisplay(item, depth + 1));
  if (typeof value === "object") {
    const obj = value;
    if (obj.type === "image" && typeof obj.data === "string" && obj.data.length > 256) {
      const mime = typeof obj.mimeType === "string" ? obj.mimeType : "image/png";
      return { ...obj, data: `[${mime} · ${Math.max(1, Math.round(obj.data.length / 1024))}KB]` };
    }
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if ((k === "screenshot" || k === "image" || k === "image_base64" || k === "base64" || k === "dataUrl" || k === "data_url") && typeof v === "string" && v.length > 256) {
        out[k] = `[image · ${Math.max(1, Math.round(v.length / 1024))}KB]`;
      } else {
        out[k] = sanitizeStepResultForDisplay(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}
export {
  CUA_QUICK_SCENARIOS as C,
  extractStepImages as a,
  escHtml as e,
  renderMarkdown as r,
  sanitizeStepResultForDisplay as s
};
