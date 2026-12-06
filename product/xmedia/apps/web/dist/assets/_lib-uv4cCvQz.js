const shortPath = (p) => p.length > 34 ? "…" + p.slice(-33) : p;
function fmtBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit] ?? "B"}`;
}
function tracksSummary(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return "—";
  return tracks.map((tr) => `${tr.type}:${tr.codec}`).join(" ");
}
const pad = (n) => String(n).padStart(2, "0");
function fmtDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function fmtClock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function fmtDur(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor(total % 3600 / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
function entryDurationMs(entry) {
  return typeof (entry == null ? void 0 : entry.durationSeconds) === "number" && Number.isFinite(entry.durationSeconds) && entry.durationSeconds > 0 ? entry.durationSeconds * 1e3 : 0;
}
export {
  fmtClock as a,
  fmtDur as b,
  fmtBytes as c,
  entryDurationMs as e,
  fmtDay as f,
  shortPath as s,
  tracksSummary as t
};
//# sourceMappingURL=_lib-uv4cCvQz.js.map
