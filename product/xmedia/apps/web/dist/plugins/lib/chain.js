// chain.js — millisecond adapter over sync-math.js's canonical chain logic.
// Keeps millisecond-unit helpers for player.js while delegating all window
// accumulation & offset location to sync-math.js (single source of truth).

import { entryDurationMs } from './_lib.js'
import { chainSeconds, locateInChain } from './sync-math.js'

/** Total playing time of the chain, in milliseconds. */
export function chainTotalMs(entries) {
  return chainSeconds({ entries }) * 1000
}

/** Where window `index` starts on the chain transport (clamped). */
export function chainOffsetMs(entries, index) {
  let cum = 0
  for (let i = 0; i < entries.length && i < index; i++) {
    const entry = entries[i]
    if (entry !== undefined) cum += entryDurationMs(entry)
  }
  return cum
}

/**
 * Map a transport offset (ms) to { index, relMs } using sync-math's
 * canonical `locateInChain` implementation.
 */
export function chainLocate(entries, offsetMs) {
  if (entries.length === 0) return { index: 0, relMs: 0 }
  const total = chainTotalMs(entries)
  const clampedMs = Math.min(Math.max(Number.isFinite(offsetMs) ? offsetMs : 0, 0), total)
  const pos = locateInChain({ entries }, clampedMs / 1000)
  if (pos === null) return { index: 0, relMs: 0 }
  if (pos.rel === null) {
    const lastIdx = entries.length - 1
    return { index: lastIdx, relMs: entryDurationMs(entries[lastIdx]) }
  }
  return { index: pos.entryIndex, relMs: pos.rel * 1000 }
}
