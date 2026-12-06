import { e as entryDurationMs } from "../../assets/_lib-uv4cCvQz.js";
import { locateInChain, chainSeconds } from "./sync-math.js";
function chainTotalMs(entries) {
  return chainSeconds({ entries }) * 1e3;
}
function chainOffsetMs(entries, index) {
  let cum = 0;
  for (let i = 0; i < entries.length && i < index; i++) {
    const entry = entries[i];
    if (entry !== void 0) cum += entryDurationMs(entry);
  }
  return cum;
}
function chainLocate(entries, offsetMs) {
  if (entries.length === 0) return { index: 0, relMs: 0 };
  const total = chainTotalMs(entries);
  const clampedMs = Math.min(Math.max(Number.isFinite(offsetMs) ? offsetMs : 0, 0), total);
  const pos = locateInChain({ entries }, clampedMs / 1e3);
  if (pos === null) return { index: 0, relMs: 0 };
  if (pos.rel === null) {
    const lastIdx = entries.length - 1;
    return { index: lastIdx, relMs: entryDurationMs(entries[lastIdx]) };
  }
  return { index: pos.entryIndex, relMs: pos.rel * 1e3 };
}
export {
  chainLocate,
  chainOffsetMs,
  chainTotalMs
};
//# sourceMappingURL=chain.js.map
