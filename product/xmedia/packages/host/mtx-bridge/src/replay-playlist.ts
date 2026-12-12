import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { RpcCode, RpcError } from '@mediabase/rpc'

export type ReplayTransition = 'cut' | 'dissolve'
export type ReplayItemStatus = 'QUEUED' | 'ON_AIR_LOCKED' | 'PLAYED'

export interface ReplayPlaylistItem {
  id: string
  title: string
  path: string
  angleLabel: string
  startIso: string
  startMs: number
  durationSec: number
  speed: number
  transition: ReplayTransition
  transitionMs: number
  tag: string
  url: string
  status: ReplayItemStatus
  addedBy: string
  updatedAt: string
}

export interface ReplayPlaylistState {
  revision: number
  playing: boolean
  activeItemId: string | null
  loopPlaylist: boolean
  items: ReplayPlaylistItem[]
  updatedAt: string
}

export interface AddReplayItemInput {
  title?: string
  path: string
  angleLabel?: string
  startIso?: string
  startMs?: number
  durationSec?: number
  speed?: number
  transition?: ReplayTransition
  transitionMs?: number
  tag?: string
  url?: string
  addedBy?: string
  insertAfterActive?: boolean
}

export interface UpdateReplayItemPatch {
  title?: string
  path?: string
  angleLabel?: string
  startIso?: string
  startMs?: number
  durationSec?: number
  speed?: number
  transition?: ReplayTransition
  transitionMs?: number
  tag?: string
  url?: string
}

const clampSpeed = (raw: number | undefined, fallback = 0.5): number => {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(0.1, Math.min(4, Math.round(raw * 100) / 100))
}

const clampDuration = (raw: number | undefined, fallback = 6): number => {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(0.5, Math.min(3600, Math.round(raw * 100) / 100))
}

const clampTransitionMs = (raw: number | undefined, fallback = 500): number => {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(0, Math.min(3000, Math.round(raw)))
}

const normalizeTransition = (raw: unknown, fallback: ReplayTransition = 'dissolve'): ReplayTransition =>
  raw === 'cut' || raw === 'dissolve' ? raw : fallback

const cloneState = (s: ReplayPlaylistState): ReplayPlaylistState => ({
  ...s,
  items: s.items.map((it) => ({ ...it })),
})

function emptyState(): ReplayPlaylistState {
  return {
    revision: 0,
    playing: false,
    activeItemId: null,
    loopPlaylist: false,
    items: [],
    updatedAt: new Date().toISOString(),
  }
}

function sanitizePersistedState(raw: unknown): ReplayPlaylistState {
  if (raw === null || typeof raw !== 'object') return emptyState()
  const obj = raw as Record<string, unknown>
  const rawItems = Array.isArray(obj.items) ? obj.items : []
  const items: ReplayPlaylistItem[] = []
  for (const entry of rawItems) {
    if (entry === null || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const id = typeof rec.id === 'string' && rec.id.trim() !== '' ? rec.id.trim() : randomUUID()
    const path = typeof rec.path === 'string' ? rec.path.trim() : ''
    if (path === '') continue
    const status: ReplayItemStatus = rec.status === 'PLAYED' ? 'PLAYED' : 'QUEUED'
    items.push({
      id,
      title: typeof rec.title === 'string' && rec.title.trim() !== '' ? rec.title.trim() : path,
      path,
      angleLabel: typeof rec.angleLabel === 'string' && rec.angleLabel.trim() !== '' ? rec.angleLabel.trim() : path,
      startIso: typeof rec.startIso === 'string' ? rec.startIso : '',
      startMs: typeof rec.startMs === 'number' && Number.isFinite(rec.startMs) && rec.startMs >= 0 ? rec.startMs : 0,
      durationSec: clampDuration(typeof rec.durationSec === 'number' ? rec.durationSec : undefined, 6),
      speed: clampSpeed(typeof rec.speed === 'number' ? rec.speed : undefined, 0.5),
      transition: normalizeTransition(rec.transition, 'dissolve'),
      transitionMs: clampTransitionMs(typeof rec.transitionMs === 'number' ? rec.transitionMs : undefined, 500),
      tag: typeof rec.tag === 'string' ? rec.tag : '',
      url: typeof rec.url === 'string' ? rec.url : '',
      // Never resume a stale ON_AIR_LOCKED state after host reboot.
      status,
      addedBy: typeof rec.addedBy === 'string' && rec.addedBy !== '' ? rec.addedBy : 'operator',
      updatedAt: typeof rec.updatedAt === 'string' && rec.updatedAt !== '' ? rec.updatedAt : new Date().toISOString(),
    })
  }
  return {
    revision: typeof obj.revision === 'number' && Number.isInteger(obj.revision) && obj.revision >= 0 ? obj.revision : 0,
    playing: false,
    activeItemId: null,
    loopPlaylist: obj.loopPlaylist === true,
    items,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt !== '' ? obj.updatedAt : new Date().toISOString(),
  }
}

/**
 * Dual-Operator Shared Replay Playlist Store.
 *
 * Implements the SimplyLive / EVS-style active-cursor lock:
 * - Operator A controls playout (`play`, `next`, `stop`). The currently airing
 *   item is marked `ON_AIR_LOCKED`.
 * - Operator B can concurrently add, trim/update, reorder, and hot-insert
 *   queued items without interrupting playback.
 * - Attempting to update or remove an `ON_AIR_LOCKED` item is rejected with
 *   `RpcCode.CONFLICT`.
 * - `next()` always performs look-ahead on the live list after `activeItemId`,
 *   immediately picking up Operator B's hot-inserted or reordered items.
 */
export class ReplayPlaylistStore {
  private state: ReplayPlaylistState
  private readonly filePath: string
  private readonly onChange: ((state: ReplayPlaylistState) => void) | undefined

  constructor(filePath: string, onChange?: (state: ReplayPlaylistState) => void) {
    this.filePath = filePath
    this.onChange = onChange
    this.state = this.loadFromDisk()
  }

  private loadFromDisk(): ReplayPlaylistState {
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown
      return sanitizePersistedState(raw)
    } catch {
      return emptyState()
    }
  }

  private async commit(next: ReplayPlaylistState): Promise<ReplayPlaylistState> {
    const stamped: ReplayPlaylistState = {
      ...next,
      revision: this.state.revision + 1,
      updatedAt: new Date().toISOString(),
    }
    try {
      await mkdir(dirname(this.filePath), { recursive: true })
      await writeFile(this.filePath, JSON.stringify(stamped, null, 2))
    } catch (e) {
      throw new RpcError(
        RpcCode.INTERNAL,
        `cannot persist replay playlist at ${this.filePath}: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
    this.state = stamped
    const snapshot = cloneState(stamped)
    this.onChange?.(snapshot)
    return snapshot
  }

  getState(): ReplayPlaylistState {
    return cloneState(this.state)
  }

  async addItem(input: AddReplayItemInput): Promise<{ state: ReplayPlaylistState; item: ReplayPlaylistItem }> {
    const path = input.path.trim()
    if (path === '') {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'playlist item path must not be blank')
    }
    const now = new Date().toISOString()
    const item: ReplayPlaylistItem = {
      id: `rp-${randomUUID().slice(0, 8)}`,
      title: (input.title ?? '').trim() || `${input.angleLabel?.trim() || path} · ${input.tag?.trim() || '慢放片段'}`,
      path,
      angleLabel: (input.angleLabel ?? '').trim() || path,
      startIso: (input.startIso ?? '').trim(),
      startMs: typeof input.startMs === 'number' && Number.isFinite(input.startMs) && input.startMs >= 0 ? Math.round(input.startMs) : 0,
      durationSec: clampDuration(input.durationSec, 6),
      speed: clampSpeed(input.speed, 0.5),
      transition: normalizeTransition(input.transition, 'dissolve'),
      transitionMs: clampTransitionMs(input.transitionMs, 500),
      tag: (input.tag ?? '').trim(),
      url: (input.url ?? '').trim(),
      status: 'QUEUED',
      addedBy: (input.addedBy ?? '').trim() || 'operator-b',
      updatedAt: now,
    }

    const items = this.state.items.map((it) => ({ ...it }))
    if (input.insertAfterActive && this.state.activeItemId !== null) {
      const activeIdx = items.findIndex((it) => it.id === this.state.activeItemId)
      if (activeIdx >= 0) {
        items.splice(activeIdx + 1, 0, item)
      } else {
        items.push(item)
      }
    } else {
      items.push(item)
    }

    const state = await this.commit({ ...this.state, items })
    return { state, item: { ...item } }
  }

  async updateItem(id: string, patch: UpdateReplayItemPatch): Promise<{ state: ReplayPlaylistState; item: ReplayPlaylistItem }> {
    const idx = this.state.items.findIndex((it) => it.id === id)
    if (idx < 0) {
      throw new RpcError(RpcCode.NOT_FOUND, `no such playlist item: ${id}`)
    }
    const cur = this.state.items[idx]!
    if (cur.status === 'ON_AIR_LOCKED' || (this.state.playing && this.state.activeItemId === id)) {
      throw new RpcError(
        RpcCode.CONFLICT,
        `片段「${cur.title}」正在播出中（ON_AIR_LOCKED），禁止修改或裁剪`,
        { id, status: 'ON_AIR_LOCKED' },
      )
    }

    const updated: ReplayPlaylistItem = {
      ...cur,
      ...(patch.title !== undefined && patch.title.trim() !== '' ? { title: patch.title.trim() } : {}),
      ...(patch.path !== undefined && patch.path.trim() !== '' ? { path: patch.path.trim() } : {}),
      ...(patch.angleLabel !== undefined && patch.angleLabel.trim() !== '' ? { angleLabel: patch.angleLabel.trim() } : {}),
      ...(patch.startIso !== undefined ? { startIso: patch.startIso.trim() } : {}),
      ...(patch.startMs !== undefined && Number.isFinite(patch.startMs) && patch.startMs >= 0 ? { startMs: Math.round(patch.startMs) } : {}),
      ...(patch.durationSec !== undefined ? { durationSec: clampDuration(patch.durationSec, cur.durationSec) } : {}),
      ...(patch.speed !== undefined ? { speed: clampSpeed(patch.speed, cur.speed) } : {}),
      ...(patch.transition !== undefined ? { transition: normalizeTransition(patch.transition, cur.transition) } : {}),
      ...(patch.transitionMs !== undefined ? { transitionMs: clampTransitionMs(patch.transitionMs, cur.transitionMs) } : {}),
      ...(patch.tag !== undefined ? { tag: patch.tag.trim() } : {}),
      ...(patch.url !== undefined ? { url: patch.url.trim() } : {}),
      updatedAt: new Date().toISOString(),
    }

    const items = this.state.items.map((it, i) => (i === idx ? updated : { ...it }))
    const state = await this.commit({ ...this.state, items })
    return { state, item: { ...updated } }
  }

  async removeItem(id: string): Promise<{ state: ReplayPlaylistState }> {
    const cur = this.state.items.find((it) => it.id === id)
    if (!cur) {
      throw new RpcError(RpcCode.NOT_FOUND, `no such playlist item: ${id}`)
    }
    if (cur.status === 'ON_AIR_LOCKED' || (this.state.playing && this.state.activeItemId === id)) {
      throw new RpcError(
        RpcCode.CONFLICT,
        `片段「${cur.title}」正在播出中（ON_AIR_LOCKED），禁止删除`,
        { id, status: 'ON_AIR_LOCKED' },
      )
    }
    const items = this.state.items.filter((it) => it.id !== id).map((it) => ({ ...it }))
    const state = await this.commit({ ...this.state, items })
    return { state }
  }

  async reorder(orderedIds: string[]): Promise<{ state: ReplayPlaylistState }> {
    const byId = new Map(this.state.items.map((it) => [it.id, { ...it }]))
    const next: ReplayPlaylistItem[] = []
    const seen = new Set<string>()
    for (const id of orderedIds) {
      const item = byId.get(id)
      if (item && !seen.has(id)) {
        next.push(item)
        seen.add(id)
      }
    }
    for (const item of this.state.items) {
      if (!seen.has(item.id)) next.push({ ...item })
    }
    const state = await this.commit({ ...this.state, items: next })
    return { state }
  }

  async play(itemId?: string, loopPlaylist?: boolean): Promise<{ state: ReplayPlaylistState; activeItem: ReplayPlaylistItem | null }> {
    const items = this.state.items.map((it) => ({ ...it }))
    const nextLoop = loopPlaylist !== undefined ? loopPlaylist : this.state.loopPlaylist
    if (items.length === 0) {
      if (itemId !== undefined && itemId.trim() !== '') {
        throw new RpcError(RpcCode.NOT_FOUND, `no such playlist item: ${itemId}`)
      }
      const state = await this.commit({
        ...this.state,
        playing: false,
        activeItemId: null,
        loopPlaylist: nextLoop,
        items,
      })
      return { state, activeItem: null }
    }

    let targetIdx = -1
    if (itemId !== undefined && itemId.trim() !== '') {
      targetIdx = items.findIndex((it) => it.id === itemId.trim())
      if (targetIdx < 0) {
        throw new RpcError(RpcCode.NOT_FOUND, `no such playlist item: ${itemId}`)
      }
    } else {
      targetIdx = items.findIndex((it) => it.status === 'QUEUED')
      if (targetIdx < 0) targetIdx = 0
    }

    const now = new Date().toISOString()
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!
      if (i === targetIdx) {
        it.status = 'ON_AIR_LOCKED'
        it.updatedAt = now
      } else if (it.status === 'ON_AIR_LOCKED') {
        it.status = 'PLAYED'
        it.updatedAt = now
      }
    }

    const active = items[targetIdx]!
    const state = await this.commit({
      ...this.state,
      playing: true,
      activeItemId: active.id,
      loopPlaylist: nextLoop,
      items,
    })
    return { state, activeItem: { ...active } }
  }

  async next(): Promise<{ state: ReplayPlaylistState; activeItem: ReplayPlaylistItem | null }> {
    const items = this.state.items.map((it) => ({ ...it }))
    const now = new Date().toISOString()
    const curIdx = this.state.activeItemId !== null
      ? items.findIndex((it) => it.id === this.state.activeItemId)
      : -1

    if (curIdx >= 0) {
      items[curIdx]!.status = 'PLAYED'
      items[curIdx]!.updatedAt = now
    }

    // Look-ahead: pick the item immediately following the current active cursor
    // (or the next QUEUED item after it), reflecting Operator B's live edits.
    let nextIdx = -1
    if (curIdx >= 0 && curIdx + 1 < items.length) {
      nextIdx = curIdx + 1
    } else {
      nextIdx = items.findIndex((it) => it.status === 'QUEUED')
    }

    if (nextIdx < 0 && this.state.loopPlaylist && items.length > 0) {
      for (const it of items) it.status = 'QUEUED'
      nextIdx = 0
    }

    if (nextIdx < 0) {
      const state = await this.commit({
        ...this.state,
        playing: false,
        activeItemId: null,
        items,
      })
      return { state, activeItem: null }
    }

    const active = items[nextIdx]!
    active.status = 'ON_AIR_LOCKED'
    active.updatedAt = now
    const state = await this.commit({
      ...this.state,
      playing: true,
      activeItemId: active.id,
      items,
    })
    return { state, activeItem: { ...active } }
  }

  async stop(): Promise<{ state: ReplayPlaylistState }> {
    const now = new Date().toISOString()
    const items = this.state.items.map((it) => ({
      ...it,
      status: it.status === 'ON_AIR_LOCKED' ? 'PLAYED' as const : it.status,
      ...(it.status === 'ON_AIR_LOCKED' ? { updatedAt: now } : {}),
    }))
    const state = await this.commit({
      ...this.state,
      playing: false,
      activeItemId: null,
      items,
    })
    return { state }
  }

  async clear(mode: 'played' | 'queued' | 'all' = 'played'): Promise<{ state: ReplayPlaylistState }> {
    if (mode === 'all' && this.state.playing && this.state.activeItemId !== null) {
      throw new RpcError(
        RpcCode.CONFLICT,
        '当前播单正在播出中（ON_AIR_LOCKED），请先停播或仅清理已播/待播片段',
      )
    }
    const items = this.state.items
      .filter((it) => {
        if (it.status === 'ON_AIR_LOCKED') return true
        if (mode === 'all') return false
        if (mode === 'played') return it.status !== 'PLAYED'
        if (mode === 'queued') return it.status !== 'QUEUED'
        return true
      })
      .map((it) => ({ ...it }))
    const state = await this.commit({
      ...this.state,
      ...(mode === 'all' ? { playing: false, activeItemId: null } : {}),
      items,
    })
    return { state }
  }
}
