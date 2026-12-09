var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
const CSS_VAR_RE = /^var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\s*\)$/;
function resolveCanvasColor(color, lookupVar, fallback = "#3b82f6") {
  var _a;
  const trimmed = color.trim();
  if (!trimmed) return fallback;
  const match = CSS_VAR_RE.exec(trimmed);
  if (!match) return trimmed;
  const varName = match[1];
  const inlineFallback = (_a = match[2]) == null ? void 0 : _a.trim();
  const resolver = (name) => {
    if (typeof document === "undefined" || typeof getComputedStyle !== "function") return "";
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  };
  const resolved = resolver(varName).trim();
  if (resolved) return resolved;
  return inlineFallback || fallback;
}
class MiniChart {
  constructor(canvas, opts = {}) {
    __publicField(this, "canvas");
    __publicField(this, "ctx");
    __publicField(this, "maxPoints");
    __publicField(this, "color");
    __publicField(this, "defaultHeight");
    __publicField(this, "data", []);
    __publicField(this, "maxValue", 1);
    __publicField(this, "customFormat");
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.maxPoints = opts.maxPoints ?? 60;
    this.color = opts.color ?? "var(--xm-accent)";
    this.defaultHeight = opts.defaultHeight ?? 70;
    this.customFormat = opts.formatValue;
    this.resize();
    window.addEventListener("resize", () => this.resize());
    window.addEventListener("xmedia:theme-changed", () => this.draw());
  }
  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    if (rect.width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round((this.canvas.clientHeight || parent.clientHeight || this.defaultHeight) * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }
  push(value) {
    this.data.push(value);
    if (this.data.length > this.maxPoints) this.data.shift();
    this.maxValue = Math.max(1, ...this.data, this.maxValue * 0.99);
    this.draw();
  }
  draw() {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    if (w <= 0 || h <= 0) return;
    ctx.clearRect(0, 0, w, h);
    if (this.data.length < 2) return;
    const strokeColor = resolveCanvasColor(this.color);
    const stepX = w / (this.maxPoints - 1);
    ctx.save();
    ctx.strokeStyle = resolveCanvasColor("var(--xm-border)", void 0, "rgba(128,128,128,0.2)");
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h - 1);
    ctx.lineTo(w, h - 1);
    ctx.moveTo(0, Math.round(h / 2) + 0.5);
    ctx.lineTo(w, Math.round(h / 2) + 0.5);
    ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    this.data.forEach((v, i) => {
      const x = i * stepX;
      const y = h - v / this.maxValue * h * 0.85 - h * 0.08;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    const lastX = (this.data.length - 1) * stepX;
    ctx.lineTo(lastX, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = strokeColor;
    ctx.globalAlpha = 0.14;
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    this.data.forEach((v, i) => {
      const x = i * stepX;
      const y = h - v / this.maxValue * h * 0.85 - h * 0.08;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    const last = this.data[this.data.length - 1] ?? 0;
    ctx.fillStyle = strokeColor;
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "right";
    ctx.fillText(this.formatValue(last), w - 4, 13);
  }
  formatValue(v) {
    if (this.customFormat) return this.customFormat(v);
    if (v >= 1e9) return (v / 1e9).toFixed(1) + "G";
    if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
    return String(Math.round(v));
  }
}
export {
  MiniChart as M
};
