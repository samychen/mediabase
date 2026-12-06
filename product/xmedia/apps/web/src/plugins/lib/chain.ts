import { entryDurationMs } from './_lib.js'
import { chainSeconds, locateInChain, type PlaybackEntry } from './sync-math.js'

export function chainTotalMs(entries: PlaybackEntry[]): number {
  return chainSeconds({ entries }) * 1000
}

export function chainOffsetMs(entries: PlaybackEntry[], index: number): number {
  let cum = 0
  for (let i = 0; i < entries.length && i < index; i++) {
    const entry = entries[i]
    if (entry !== undefined) cum += entryDurationMs(entry)
  }
  return cum
}

export function chainLocate(entries: PlaybackEntry[], offsetMs: number): { index: number; relMs: number } {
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
