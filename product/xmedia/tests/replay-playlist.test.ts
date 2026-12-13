import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReplayPlaylistStore, type ReplayPlaylistItem } from '../packages/host/mtx-bridge/src/replay-playlist.js'
import {
  buildReplayPlayoutPlan,
  ReplayPlayoutRouter,
  resolvePlayoutItemInput,
  type XmediaPlayoutEngine,
} from '../packages/host/mtx-bridge/src/replay-playout.js'
import { serializePublishOptions } from '../packages/host/engine/src/index.js'
import {
  chainPosToEpochMs,
  epochMsToChainPos,
  instantReplayTargetMs,
  type PlaybackEntry,
} from '../apps/web/src/plugins/lib/sync-math.js'
import { resolveMultiviewPath } from '../apps/web/src/plugins/lib/replay-tools.js'

const CONFLICT = -32004
const NOT_FOUND = -32001
const INVALID_PARAMS = -32602

const tempDirs: string[] = []

function makeStore(onChange?: (state: unknown) => void): { store: ReplayPlaylistStore; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'xmedia-replay-pl-'))
  tempDirs.push(dir)
  const file = join(dir, 'xmedia-replay-playlist.json')
  return { store: new ReplayPlaylistStore(file, onChange), file }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('ReplayPlaylistStore (Dual-Operator Shared Playlist)', () => {
  it('enforces ON_AIR_LOCKED conflict on update/remove while allowing Operator B to edit queued items', async () => {
    const onChange = vi.fn()
    const { store } = makeStore(onChange)

    const { item: item1 } = await store.addItem({
      path: 'cam1',
      angleLabel: 'CAM 1 主机位',
      title: '进球慢放',
      durationSec: 8,
      speed: 0.5,
      addedBy: 'operator-b',
    })
    const { item: item2 } = await store.addItem({
      path: 'cam2',
      angleLabel: 'CAM 2 门后',
      title: '门后视角',
      durationSec: 6,
      speed: 0.25,
      addedBy: 'operator-b',
    })

    // Operator A takes item1 ON AIR
    const played = await store.play(item1.id)
    expect(played.state.playing).toBe(true)
    expect(played.state.activeItemId).toBe(item1.id)
    expect(played.state.items[0]?.status).toBe('ON_AIR_LOCKED')
    expect(played.state.items[1]?.status).toBe('QUEUED')

    // Operator B cannot modify or delete item1 while ON_AIR_LOCKED
    await expect(store.updateItem(item1.id, { speed: 0.75 })).rejects.toMatchObject({
      code: CONFLICT,
    })
    await expect(store.removeItem(item1.id)).rejects.toMatchObject({
      code: CONFLICT,
    })
    await expect(store.clear('all')).rejects.toMatchObject({
      code: CONFLICT,
    })

    // Operator B CAN concurrently modify queued item2
    const updated = await store.updateItem(item2.id, { speed: 0.4, durationSec: 9, transition: 'cut' })
    expect(updated.item.speed).toBe(0.4)
    expect(updated.item.durationSec).toBe(9)
    expect(updated.item.transition).toBe('cut')
    expect(onChange).toHaveBeenCalled()
  })

  it('supports Operator B hot-insert and reorder with look-ahead next()', async () => {
    const { store } = makeStore()
    const { item: a } = await store.addItem({ path: 'cam1', title: '片段 A' })
    const { item: b } = await store.addItem({ path: 'cam2', title: '片段 B' })
    await store.play(a.id)

    // While A is ON AIR, Operator B hot-inserts C immediately after A
    const { item: c } = await store.addItem({
      path: 'cam3',
      title: '热插特写 C',
      insertAfterActive: true,
      addedBy: 'operator-b',
    })

    const mid = store.getState()
    expect(mid.items.map((x) => x.id)).toEqual([a.id, c.id, b.id])

    // Operator A finishes A -> look-ahead next() picks hot-inserted C!
    const afterNext1 = await store.next()
    expect(afterNext1.activeItem?.id).toBe(c.id)
    expect(afterNext1.state.items[0]?.status).toBe('PLAYED')
    expect(afterNext1.state.items[1]?.status).toBe('ON_AIR_LOCKED')

    // Operator B adds D and reorders D ahead of B while C is airing
    const { item: d } = await store.addItem({ path: 'cam4', title: '补拍 D' })
    await store.reorder([a.id, c.id, d.id, b.id])

    const afterNext2 = await store.next()
    expect(afterNext2.activeItem?.id).toBe(d.id)

    const afterNext3 = await store.next()
    expect(afterNext3.activeItem?.id).toBe(b.id)

    // End of playlist stops playback cleanly
    const afterEnd = await store.next()
    expect(afterEnd.activeItem).toBeNull()
    expect(afterEnd.state.playing).toBe(false)
    expect(afterEnd.state.activeItemId).toBeNull()
  })

  it('persists playlist items to disk and clears stale ON_AIR_LOCKED on reload', async () => {
    const { store, file } = makeStore()
    const { item } = await store.addItem({ path: 'cam1', title: '持久化测试', speed: 0.5 })
    await store.play(item.id)
    expect(store.getState().items[0]?.status).toBe('ON_AIR_LOCKED')

    // Reload from disk (simulating host restart)
    const reloaded = new ReplayPlaylistStore(file)
    const state = reloaded.getState()
    expect(state.items).toHaveLength(1)
    expect(state.items[0]?.title).toBe('持久化测试')
    expect(state.playing).toBe(false)
    expect(state.activeItemId).toBeNull()
    expect(state.items[0]?.status).toBe('QUEUED')
  })

  it('throws NOT_FOUND for unknown item ids', async () => {
    const { store } = makeStore()
    await expect(store.updateItem('missing-id', { speed: 1 })).rejects.toMatchObject({ code: NOT_FOUND })
    await expect(store.removeItem('missing-id')).rejects.toMatchObject({ code: NOT_FOUND })
    await expect(store.play('missing-id')).rejects.toMatchObject({ code: NOT_FOUND })
  })
})

function makeItem(overrides: Partial<ReplayPlaylistItem> = {}): ReplayPlaylistItem {
  return {
    id: 'item-1',
    path: 'cam1',
    angleLabel: 'CAM 1',
    title: 'Clip 1',
    startIso: '2026-06-01T10:00:00.000Z',
    startMs: 0,
    durationSec: 6,
    speed: 0.5,
    transition: 'dissolve',
    transitionMs: 500,
    tag: '',
    url: '',
    status: 'QUEUED',
    addedBy: 'operator-b',
    updatedAt: '2026-06-01T10:01:00.000Z',
    ...overrides,
  }
}

describe('buildReplayPlayoutPlan & resolvePlayoutItemInput (Server-side FFmpeg Playout)', () => {
  const playbackBase = 'http://localhost:9996'
  const rtmpUrl = 'rtmp://localhost:1935/pgm-replay'

  it('resolves direct URL or constructs MediaMTX playback URL from startIso', () => {
    const direct = makeItem({ url: `${playbackBase}/get?path=cam1&direct=1` })
    expect(resolvePlayoutItemInput(direct, null)).toBe(`${playbackBase}/get?path=cam1&direct=1`)

    const fromIso = makeItem({ path: '/cam2', startIso: '2026-06-01T10:00:05.000Z', durationSec: 8, url: '' })
    const resolved = resolvePlayoutItemInput(fromIso, `${playbackBase}/`)
    expect(resolved).toContain(`${playbackBase}/get?`)
    expect(resolved).toContain('path=cam2')
    expect(resolved).toContain('duration=8')
    expect(resolved).toContain('format=fmp4')

    expect(resolvePlayoutItemInput(makeItem({ startIso: '', url: '' }), playbackBase)).toBeNull()
  })

  it('builds single-clip slow-motion filtergraph with setpts, realtime pacing, and -an', () => {
    const plan = buildReplayPlayoutPlan(
      [makeItem({ durationSec: 4, speed: 0.5 })],
      { playbackBase, rtmpUrl, fps: 30 },
    )
    expect(plan.resolvedInputs).toHaveLength(1)
    expect(plan.totalDurationSec).toBe(8)
    const fcIdx = plan.args.indexOf('-filter_complex')
    expect(fcIdx).toBeGreaterThan(-1)
    const fc = plan.args[fcIdx + 1] ?? ''
    expect(fc).toContain('setpts=(PTS-STARTPTS)/0.5')
    expect(fc).toContain('settb=1/30')
    expect(fc).toContain('[v0]realtime[vout]')
    expect(plan.args).toContain('-an')
    expect(plan.args).toContain(rtmpUrl)
  })

  it('chains dissolve (xfade with duration clamping) and cut (concat) across multiple clips', () => {
    const items: ReplayPlaylistItem[] = [
      makeItem({ id: 'a', path: 'cam1', durationSec: 4, speed: 1, transition: 'cut', transitionMs: 0 }),
      makeItem({ id: 'b', path: 'cam2', durationSec: 1, speed: 1, transition: 'dissolve', transitionMs: 2000 }),
      makeItem({ id: 'c', path: 'cam3', durationSec: 3, speed: 0.5, transition: 'cut', transitionMs: 0 }),
    ]
    const plan = buildReplayPlayoutPlan(items, { playbackBase, rtmpUrl })
    expect(plan.resolvedInputs).toHaveLength(3)
    const fc = plan.args[plan.args.indexOf('-filter_complex') + 1] ?? ''
    expect(fc).toContain('[v0][v1]xfade=transition=fade:duration=0.45:offset=3.55[m1]')
    expect(fc).toContain('[m1][v2]concat=n=2:v=1:a=0[m2]')
    expect(fc).toContain('[m2]realtime[vout]')
    expect(plan.totalDurationSec).toBe(10.55)
  })

  it('supports 4K bitrates up to 50 Mbps and routes multiview tiles to _proxy when ready', () => {
    const plan = buildReplayPlayoutPlan([makeItem()], { playbackBase, rtmpUrl, videoBitrateKbps: 35000 })
    expect(plan.videoBitrateKbps).toBe(35000)
    const capped = buildReplayPlayoutPlan([makeItem()], { playbackBase, rtmpUrl, videoBitrateKbps: 90000 })
    expect(capped.videoBitrateKbps).toBe(50000)

    const readyProxies = new Set(['cam1_proxy'])
    expect(resolveMultiviewPath('cam1', readyProxies)).toEqual({ path: 'cam1_proxy', isProxy: true })
    expect(resolveMultiviewPath('cam2', readyProxies)).toEqual({ path: 'cam2', isProxy: false })
    expect(resolveMultiviewPath('cam1_proxy', readyProxies)).toEqual({ path: 'cam1_proxy', isProxy: false })
  })

  it('throws INVALID_PARAMS when no playable items can be resolved', () => {
    expect(() =>
      buildReplayPlayoutPlan([makeItem({ startIso: '', url: '' })], { playbackBase, rtmpUrl }),
    ).toThrowError(expect.objectContaining({ code: INVALID_PARAMS }))
  })
})

describe('sync-math absolute timestamp & instant replay helpers', () => {
  const cam1: PlaybackEntry[] = [
    { startIso: '2026-06-01T10:00:00.000Z', durationSeconds: 10, url: '/cam1-0' },
    { startIso: '2026-06-01T10:00:15.000Z', durationSeconds: 10, url: '/cam1-1' },
  ]
  const cam2: PlaybackEntry[] = [
    { startIso: '2026-06-01T10:00:03.000Z', durationSeconds: 20, url: '/cam2-0' },
  ]

  it('maps chain position across staggered angles via UTC startIso', () => {
    const epoch = chainPosToEpochMs(cam1, 8_000)
    expect(epoch).toBe(Date.parse('2026-06-01T10:00:08.000Z'))
    expect(epochMsToChainPos(cam2, epoch!)).toBe(5_000)

    const epoch2 = chainPosToEpochMs(cam1, 12_000)
    expect(epoch2).toBe(Date.parse('2026-06-01T10:00:17.000Z'))
    expect(epochMsToChainPos(cam2, epoch2!)).toBe(14_000)

    expect(epochMsToChainPos(cam2, Date.parse('2026-06-01T09:59:50.000Z'))).toBeNull()
  })

  it('snaps timestamps inside a recording gap to the preceding entry end', () => {
    const gapPos = epochMsToChainPos(cam1, Date.parse('2026-06-01T10:00:12.000Z'))
    expect(gapPos).toBe(10_000)
  })

  it('computes instantReplayTargetMs anchored to min(now, slotWindow.endMs)', () => {
    const now = Date.parse('2026-06-01T10:00:25.000Z')
    expect(instantReplayTargetMs(cam2, 5, now)).toBe(15_000)
    expect(instantReplayTargetMs(cam2, 10, now)).toBe(10_000)
    expect(instantReplayTargetMs(cam2, 15, now)).toBe(5_000)
    expect(instantReplayTargetMs(cam2, 60, now)).toBe(0)
  })
})

describe('ReplayPlayoutRouter (xmedia-kit C++ primary + FFmpeg CLI fallback)', () => {
  const playbackBase = 'http://localhost:9996'
  const rtmpUrl = 'rtmp://localhost:1935/pgm-replay'

  it('serializes replayPlayout flag in serializePublishOptions', () => {
    const wire = JSON.parse(serializePublishOptions({
      filterComplex: '[0:v]realtime[vout]',
      extraInputs: ['http://localhost:9996/get?path=cam2'],
      replayPlayout: true,
    })) as Record<string, unknown>
    expect(wire.replayPlayout).toBe(true)
    expect(wire.filterComplex).toBe('[0:v]realtime[vout]')
    expect(wire.extraInputs).toEqual(['http://localhost:9996/get?path=cam2'])
  })

  it('routes playout to native xmedia-kit C++ when engine is online and tracks lifecycle events', async () => {
    const publishStart = vi.fn(async (_input: string, opts: { jobId?: string; output?: string }) => ({
      jobId: opts.jobId ?? 'playout-test',
      output: opts.output ?? rtmpUrl,
    }))
    const publishStop = vi.fn(async (opts: { jobId?: string }) => ({
      jobId: opts.jobId ?? 'playout-test',
      stopped: true,
    }))
    const publishStatus = vi.fn(async (opts: { jobId?: string }) => ({
      jobId: opts.jobId ?? 'playout-test',
      running: false,
      done: true,
      ok: true,
      error: null,
    }))
    const mockEngine: XmediaPlayoutEngine = {
      engineState: () => ({ running: true, pid: 4242 }),
      publishStart,
      publishStop,
      publishStatus,
    }
    const statusHistory: string[] = []
    const router = new ReplayPlayoutRouter({
      getXmedia: () => mockEngine,
      onStatus: (st) => statusHistory.push(`${st.phase}:${st.engine}`),
    })

    const items = [
      makeItem({ id: 'a', path: 'cam1', durationSec: 4, speed: 0.5, transition: 'cut', transitionMs: 0 }),
      makeItem({ id: 'b', path: 'cam2', durationSec: 3, speed: 1, transition: 'dissolve', transitionMs: 500 }),
    ]
    const started = await router.start(items, { playbackBase, rtmpUrl, targetPath: 'pgm-replay', fps: 30 })
    expect(started.phase).toBe('running')
    expect(started.engine).toBe('xmedia-kit')
    expect(started.pid).toBe(4242)
    expect(started.itemCount).toBe(2)
    expect(publishStart).toHaveBeenCalledTimes(1)
    const [firstInput, startOpts] = publishStart.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(firstInput).toContain('path=cam1')
    expect(startOpts.replayPlayout).toBe(true)
    expect(startOpts.extraInputs).toHaveLength(1)
    expect(String(startOpts.filterComplex)).toContain('xfade=transition=fade')

    // PublishDone event marks native job done cleanly
    router.handlePublishEvent({ type: 'PublishDone', jobId: started.jobId, ok: true })
    expect(router.getStatus().phase).toBe('done')
    expect(router.getStatus().engine).toBe('xmedia-kit')

    // Restart and verify syncStatus() polls bridge and transitions to done
    const started2 = await router.start(items, { playbackBase, rtmpUrl, targetPath: 'pgm-replay' })
    expect(started2.phase).toBe('running')
    const synced = await router.syncStatus()
    expect(publishStatus).toHaveBeenCalledWith({ jobId: started2.jobId })
    expect(synced.phase).toBe('done')

    // Restart and verify explicit stop() calls publishStop
    const started3 = await router.start(items, { playbackBase, rtmpUrl, targetPath: 'pgm-replay' })
    const stopped = await router.stop()
    expect(publishStop).toHaveBeenCalledWith({ jobId: started3.jobId })
    expect(stopped.phase).toBe('stopped')
    expect(statusHistory).toContain('running:xmedia-kit')
    expect(statusHistory).toContain('done:xmedia-kit')
    expect(statusHistory).toContain('stopped:xmedia-kit')
  })

  it('falls back to FFmpeg CLI when xmedia-kit engine is offline', async () => {
    const mockEngine: XmediaPlayoutEngine = {
      engineState: () => ({ running: false, pid: null }),
      publishStart: vi.fn(),
      publishStop: vi.fn(),
      publishStatus: vi.fn(),
    }
    const router = new ReplayPlayoutRouter({
      getXmedia: () => mockEngine,
      ffmpegBin: '/nonexistent/ffmpeg-for-test',
    })
    const started = await router.start([makeItem()], { playbackBase, rtmpUrl, targetPath: 'pgm-replay' })
    expect(started.engine).toBe('ffmpeg-cli')
    expect(mockEngine.publishStart).not.toHaveBeenCalled()
    await router.stop()
    router.dispose()
  })
})
