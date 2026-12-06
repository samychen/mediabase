import { e as entryDurationMs } from "../../assets/_lib-uv4cCvQz.js";
const SYNC_MAX_SLOTS = 9;
const SYNC_PAYLOAD_VERSION = 2;
function entryWindow(entry) {
  const startMs = Date.parse(entry.startIso);
  if (Number.isNaN(startMs)) return null;
  return { startMs, endMs: startMs + entryDurationMs(entry) };
}
function chainWindows(slot) {
  const out = [];
  for (let i = 0; i < slot.entries.length; i++) {
    const entry = slot.entries[i];
    if (entry === void 0) continue;
    const w = entryWindow(entry);
    if (w !== null) out.push({ ...w, index: i });
  }
  return out;
}
function slotWindow(slot) {
  const windows = chainWindows(slot);
  if (windows.length === 0) return null;
  let startMs = Infinity;
  let endMs = -Infinity;
  for (const w of windows) {
    if (w.startMs < startMs) startMs = w.startMs;
    if (w.endMs > endMs) endMs = w.endMs;
  }
  return { startMs, endMs };
}
function syncRange(slots, layout) {
  let range = null;
  for (let i = 0; i < layout && i < slots.length; i++) {
    const slot = slots[i];
    if (slot === null || slot === void 0) continue;
    const w = slotWindow(slot);
    if (w === null) continue;
    range = range === null ? { startMs: w.startMs, endMs: w.endMs } : { startMs: Math.min(range.startMs, w.startMs), endMs: Math.max(range.endMs, w.endMs) };
  }
  return range;
}
function locateInSlot(globalMs, slot) {
  const windows = chainWindows(slot);
  if (windows.length === 0) return null;
  const first = windows[0];
  const last = windows[windows.length - 1];
  if (!first || !last) return null;
  if (globalMs < first.startMs || globalMs > last.endMs) return null;
  for (let i = 0; i < windows.length; i++) {
    const w = windows[i];
    if (!w) continue;
    if (globalMs >= w.startMs && globalMs <= w.endMs) {
      return { entryIndex: w.index, rel: (globalMs - w.startMs) / 1e3 };
    }
    const next = windows[i + 1];
    if (next !== void 0 && globalMs > w.endMs && globalMs < next.startMs) {
      return { entryIndex: w.index, rel: null };
    }
  }
  return { entryIndex: last.index, rel: null };
}
function locateInChain(slot, elapsedSec) {
  const entries = slot == null ? void 0 : slot.entries;
  if (!Array.isArray(entries) || entries.length === 0) return null;
  if (!Number.isFinite(elapsedSec) || elapsedSec < 0) return null;
  let acc = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e === null || typeof e !== "object") continue;
    const dur = entryDurationMs(e) / 1e3;
    if (!Number.isFinite(dur) || dur <= 0) continue;
    if (elapsedSec < acc + dur) return { entryIndex: i, rel: elapsedSec - acc };
    acc += dur;
  }
  return { entryIndex: entries.length - 1, rel: null };
}
function chainSeconds(slot) {
  let total = 0;
  for (const entry of slot.entries) total += entryDurationMs(entry);
  return total / 1e3;
}
function validSlotPayload(raw) {
  if (raw === null || typeof raw !== "object") return false;
  const r = raw;
  if (r.v !== SYNC_PAYLOAD_VERSION) return false;
  if (typeof r.path !== "string" || r.path === "") return false;
  if (!Array.isArray(r.entries) || r.entries.length === 0) return false;
  return r.entries.every((e) => e !== null && typeof e === "object" && typeof e.startIso === "string" && Number.isFinite(e.durationSeconds) && typeof e.url === "string");
}
function encodeSyncPayload(slot) {
  return JSON.stringify({ v: SYNC_PAYLOAD_VERSION, path: slot.path, entries: slot.entries });
}
function parseSyncPayload(json) {
  let raw;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!validSlotPayload(raw)) return null;
  return { path: raw.path, entries: raw.entries };
}
function firstFreeSlot(slots, layout) {
  for (let i = 0; i < layout && i < slots.length; i++) {
    if (slots[i] === null || slots[i] === void 0) return i;
  }
  return -1;
}
export {
  SYNC_MAX_SLOTS,
  SYNC_PAYLOAD_VERSION,
  chainSeconds,
  encodeSyncPayload,
  firstFreeSlot,
  locateInChain,
  locateInSlot,
  parseSyncPayload,
  slotWindow,
  syncRange
};
//# sourceMappingURL=sync-math.js.map
