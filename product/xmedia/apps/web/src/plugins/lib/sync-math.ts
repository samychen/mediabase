import { entryDurationMs } from './_lib.js'

export const SYNC_MAX_SLOTS = 9
export const SYNC_PAYLOAD_VERSION = 2

export interface PlaybackEntry {
  startIso: string
  durationSeconds: number
  url: string
}

export interface SyncSlot {
  path: string
  entries: PlaybackEntry[]
  live?: boolean
  jobId?: string
}

export interface SyncRange {
  startMs: number
  endMs: number
}

export interface SlotPosition {
  entryIndex: number
  rel: number | null
}

function entryWindow(entry: PlaybackEntry): SyncRange | null {
  const startMs = Date.parse(entry.startIso)
  if (Number.isNaN(startMs)) return null
  return { startMs, endMs: startMs + entryDurationMs(entry) }
}

function chainWindows(slot: Pick<SyncSlot, 'entries'>): Array<SyncRange & { index: number }> {
  const out: Array<SyncRange & { index: number }> = []
  for (let i = 0; i < slot.entries.length; i++) {
    const entry = slot.entries[i]
    if (entry === undefined) continue
    const w = entryWindow(entry)
    if (w !== null) out.push({ ...w, index: i })
  }
  return out
}

export function slotWindow(slot: Pick<SyncSlot, 'entries'>): SyncRange | null {
  const windows = chainWindows(slot)
  if (windows.length === 0) return null
  let startMs = Infinity
  let endMs = -Infinity
  for (const w of windows) {
    if (w.startMs < startMs) startMs = w.startMs
    if (w.endMs > endMs) endMs = w.endMs
  }
  return { startMs, endMs }
}

export function syncRange(slots: Array<SyncSlot | null | undefined>, layout: number): SyncRange | null {
  let range: SyncRange | null = null
  for (let i = 0; i < layout && i < slots.length; i++) {
    const slot = slots[i]
    if (slot === null || slot === undefined) continue
    const w = slotWindow(slot)
    if (w === null) continue
    range = range === null
      ? { startMs: w.startMs, endMs: w.endMs }
      : { startMs: Math.min(range.startMs, w.startMs), endMs: Math.max(range.endMs, w.endMs) }
  }
  return range
}

export function locateInSlot(globalMs: number, slot: Pick<SyncSlot, 'entries'>): SlotPosition | null {
  const windows = chainWindows(slot)
  if (windows.length === 0) return null
  const first = windows[0]
  const last = windows[windows.length - 1]
  if (!first || !last) return null
  if (globalMs < first.startMs || globalMs > last.endMs) return null
  for (let i = 0; i < windows.length; i++) {
    const w = windows[i]
    if (!w) continue
    if (globalMs >= w.startMs && globalMs <= w.endMs) {
      return { entryIndex: w.index, rel: (globalMs - w.startMs) / 1000 }
    }
    const next = windows[i + 1]
    if (next !== undefined && globalMs > w.endMs && globalMs < next.startMs) {
      return { entryIndex: w.index, rel: null }
    }
  }
  return { entryIndex: last.index, rel: null }
}

export function locateInChain(slot: Pick<SyncSlot, 'entries'> | null | undefined, elapsedSec: number): SlotPosition | null {
  const entries = slot?.entries
  if (!Array.isArray(entries) || entries.length === 0) return null
  if (!Number.isFinite(elapsedSec) || elapsedSec < 0) return null
  let acc = 0
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (e === null || typeof e !== 'object') continue
    const dur = entryDurationMs(e) / 1000
    if (!Number.isFinite(dur) || dur <= 0) continue
    if (elapsedSec < acc + dur) return { entryIndex: i, rel: elapsedSec - acc }
    acc += dur
  }
  return { entryIndex: entries.length - 1, rel: null }
}

export function chainSeconds(slot: Pick<SyncSlot, 'entries'>): number {
  let total = 0
  for (const entry of slot.entries) total += entryDurationMs(entry)
  return total / 1000
}

function validSlotPayload(raw: unknown): raw is { v: number; path: string; entries: PlaybackEntry[] } {
  if (raw === null || typeof raw !== 'object') return false
  const r = raw as Record<string, unknown>
  if (r.v !== SYNC_PAYLOAD_VERSION) return false
  if (typeof r.path !== 'string' || r.path === '') return false
  if (!Array.isArray(r.entries) || r.entries.length === 0) return false
  return r.entries.every((e) => e !== null && typeof e === 'object'
    && typeof (e as Record<string, unknown>).startIso === 'string'
    && Number.isFinite((e as Record<string, unknown>).durationSeconds)
    && typeof (e as Record<string, unknown>).url === 'string')
}

export function encodeSyncPayload(slot: Pick<SyncSlot, 'path' | 'entries'>): string {
  return JSON.stringify({ v: SYNC_PAYLOAD_VERSION, path: slot.path, entries: slot.entries })
}

export function parseSyncPayload(json: string): SyncSlot | null {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return null
  }
  if (!validSlotPayload(raw)) return null
  return { path: raw.path, entries: raw.entries }
}

export function firstFreeSlot(slots: Array<SyncSlot | null | undefined>, layout: number): number {
  for (let i = 0; i < layout && i < slots.length; i++) {
    if (slots[i] === null || slots[i] === undefined) return i
  }
  return -1
}

/**
 * Convert a chain-relative offset (ms from start of entries[0]) into an
 * absolute UTC wall-clock epoch timestamp (ms) via `entry.startIso`.
 */
export function chainPosToEpochMs(entries: readonly PlaybackEntry[], chainPosMs: number): number | null {
  if (entries.length === 0 || !Number.isFinite(chainPosMs)) return null
  const clamped = Math.max(0, chainPosMs)
  let acc = 0
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (!entry) continue
    const dur = entryDurationMs(entry)
    if (dur <= 0) continue
    const isLast = i === entries.length - 1
    if (clamped < acc + dur || isLast) {
      const base = Date.parse(entry.startIso)
      if (!Number.isFinite(base)) return null
      const relMs = Math.min(dur, Math.max(0, clamped - acc))
      return base + relMs
    }
    acc += dur
  }
  return null
}

/**
 * Map an absolute UTC wall-clock epoch timestamp (ms) onto a target angle's
 * chain-relative offset (ms). Reuses `locateInSlot` as the single source of truth.
 * Returns null if the target angle has no recording covering that timestamp.
 */
export function epochMsToChainPos(entries: readonly PlaybackEntry[], epochMs: number): number | null {
  if (entries.length === 0 || !Number.isFinite(epochMs)) return null
  const loc = locateInSlot(epochMs, { entries: entries as PlaybackEntry[] })
  if (loc === null) return null
  let offsetMs = 0
  for (let i = 0; i < loc.entryIndex && i < entries.length; i++) {
    offsetMs += entryDurationMs(entries[i])
  }
  if (loc.rel !== null) return offsetMs + loc.rel * 1000
  // Timestamp fell in a recording gap right after loc.entryIndex: snap to end of that entry.
  return offsetMs + entryDurationMs(entries[loc.entryIndex])
}

/**
 * Compute the chain-relative offset (ms) for Instant Replay (`-5s / -10s / -15s`).
 * Anchors against `min(nowEpochMs, slotWindow.endMs)` so slight recording flush lag
 * still lands cleanly inside the recorded buffer.
 */
export function instantReplayTargetMs(
  entries: readonly PlaybackEntry[],
  lookbackSec: number,
  nowEpochMs: number = Date.now(),
): number | null {
  if (entries.length === 0 || !Number.isFinite(lookbackSec) || lookbackSec <= 0) return null
  const totalMs = chainSeconds({ entries: entries as PlaybackEntry[] }) * 1000
  if (totalMs <= 0) return null
  const win = slotWindow({ entries: entries as PlaybackEntry[] })
  if (win !== null) {
    const anchorMs = Math.min(nowEpochMs, win.endMs)
    const targetEpoch = Math.max(win.startMs, anchorMs - lookbackSec * 1000)
    const mapped = epochMsToChainPos(entries, targetEpoch)
    if (mapped !== null) return Math.max(0, Math.min(totalMs, mapped))
  }
  return Math.max(0, totalMs - lookbackSec * 1000)
}

/** Format seconds into broadcast SMPTE-like timecode HH:MM:SS.FF (25fps nominal). */
export function fmtTimecode(sec: number, fps = 25): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0
  const base = Number.isFinite(fps) && fps > 0 ? Math.round(fps) : 25
  const totalFrames = Math.floor(safe * base)
  const ff = totalFrames % base
  const totalSec = Math.floor(totalFrames / base)
  const ss = totalSec % 60
  const mm = Math.floor(totalSec / 60) % 60
  const hh = Math.floor(totalSec / 3600)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}.${pad(ff)}`
}
