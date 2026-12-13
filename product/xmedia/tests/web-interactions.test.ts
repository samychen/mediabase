// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../apps/web/src/plugins/lib/media-slot.js', () => ({
  fmtTimecode: (s: number) => `00:00:${String(Math.floor(s)).padStart(2, '0')}.00`,
  tuneWhepLowLatency: vi.fn(),
  MediaSlot: class {
    video: HTMLVideoElement | null = null
    isLive = true
    transport = 'WHEP'
    fps = 0
    speed = 1
    chainIndex = 0
    loadedItemId: string | null = null
    attachLive(): void {
      this.isLive = true
      this.video = document.createElement('video')
    }
    attachRecorded(): void {
      this.isLive = false
      this.video = document.createElement('video')
    }
    attachDirectUrl(): void {
      this.isLive = false
      this.video = document.createElement('video')
    }
    resumeAt(): void {}
    resetZoom(): void {}
    teardown(): void {
      this.video = null
      this.loadedItemId = null
    }
  },
}))

vi.mock('../apps/web/public/whep.js', () => ({
  startWhep: vi.fn(async () => ({ close: vi.fn() })),
  nativeHlsSupported: () => false,
}))

vi.mock('../apps/web/src/plugins/lib/mini-chart.js', () => ({
  MiniChart: class {
    push(): void {}
    resize(): void {}
    clear(): void {}
  },
}))

import asrPlugin from '../apps/web/src/plugins/asr.ts'
import configPlugin from '../apps/web/src/plugins/config.ts'
import livePlugin from '../apps/web/src/plugins/live.ts'
import livecgPlugin from '../apps/web/src/plugins/livecg.ts'
import mamPlugin from '../apps/web/src/plugins/mam.ts'
import marketPlugin from '../apps/web/src/plugins/market.ts'
import mixerPlugin from '../apps/web/src/plugins/mixer.ts'
import monitorPlugin from '../apps/web/src/plugins/monitor.ts'
import playerPlugin from '../apps/web/src/plugins/player.ts'
import replayPlugin from '../apps/web/src/plugins/replay.ts'
import streamPlugin from '../apps/web/src/plugins/stream.ts'
import studioPlugin from '../apps/web/src/plugins/studio.ts'
import type { XMediaContext } from '../apps/web/src/types.ts'

interface MockCtxBundle {
  ctx: XMediaContext
  activeListenerCount: (event?: string) => number
}

function createMockContext(
  handler: (method: string, params?: Record<string, unknown>) => unknown,
  activeViewId = 'replay',
): MockCtxBundle {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const ctx: XMediaContext = {
    call: (async (method: string, params?: Record<string, unknown>) => {
      return (handler(method, params) ?? {})
    }) as XMediaContext['call'],
    on: <T = unknown>(event: string, fn: (payload: T) => void) => {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      const wrapped = fn as (payload: unknown) => void
      set.add(wrapped)
      return () => {
        set?.delete(wrapped)
      }
    },
    emit: (event: string, payload?: unknown) => {
      listeners.get(event)?.forEach((fn) => fn(payload))
    },
    show: vi.fn(),
    ui: {
      register: () => () => true,
      unregister: () => true,
      list: () => [],
      subscribe: () => () => {},
    },
    activate: vi.fn(),
    activeView: () => activeViewId,
  }
  const activeListenerCount = (event?: string): number => {
    if (event !== undefined) return listeners.get(event)?.size ?? 0
    let total = 0
    for (const set of listeners.values()) total += set.size
    return total
  }
  return { ctx, activeListenerCount }
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

afterEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('mixer.ts DOM interaction regressions', () => {
  it('preserves card DOM node on first click so dblclick reliably switches PGM', async () => {
    const root = document.createElement('div')
    root.id = 'view-mixer'
    document.body.appendChild(root)

    const { ctx } = createMockContext((method) => {
      if (method === 'mediamtx.endpoints') return { endpoints: { hls: null, webrtc: null, playback: null } }
      if (method === 'mediamtx.paths.list') {
        return {
          paths: [
            { name: 'cam1', ready: true, readers: 1 },
            { name: 'cam2', ready: true, readers: 0 },
            { name: 'cam3', ready: true, readers: 0 },
          ],
        }
      }
      if (method === 'mediamtx.mixer.status') return { mixer: { phase: 'idle' } }
      return {}
    }, 'mixer')

    mixerPlugin.mount(root, ctx)
    await flushMicrotasks()

    const cam3CardBefore = root.querySelector<HTMLElement>('.xm-mx-src[data-path="cam3"]')
    expect(cam3CardBefore).not.toBeNull()
    expect(root.querySelector('#mx-pgm-name')?.textContent).toBe('cam1')

    cam3CardBefore!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    const cam3CardAfter = root.querySelector<HTMLElement>('.xm-mx-src[data-path="cam3"]')
    expect(cam3CardAfter).toBe(cam3CardBefore)
    expect(root.querySelector('#mx-pvw-name')?.textContent).toBe('cam3')
    expect(root.querySelector('#mx-pgm-name')?.textContent).toBe('cam1')

    cam3CardAfter!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(root.querySelector('#mx-pgm-name')?.textContent).toBe('cam3')
    expect(root.querySelector('#mx-feedback')?.classList.contains('show')).toBe(true)
    expect(root.querySelector('#mx-feedback')?.textContent).toContain('cam3')

    cam3CardAfter!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    root.querySelector<HTMLButtonElement>('#mx-cut-btn')!.click()
    expect(root.querySelector('#mx-feedback')?.classList.contains('warn')).toBe(true)
    expect(root.querySelector('#mx-feedback')?.textContent).toContain('同一路信号')

    mixerPlugin.unmount?.(root)
    root.remove()
  })
})

describe('replay.ts DOM interaction regressions', () => {
  it('shows clear toast feedback instead of silent no-op when clicking jog/mode buttons without recordings', async () => {
    const root = document.createElement('div')
    root.id = 'view-replay'
    document.body.appendChild(root)

    const { ctx, activeListenerCount } = createMockContext((method) => {
      if (method === 'mediamtx.endpoints') return { endpoints: { hls: null, webrtc: null, playback: null } }
      if (method === 'mediamtx.paths.list') return { paths: [{ name: 'cam1', ready: true, record: false }] }
      if (method === 'mediamtx.recordings.list') return { recordings: [] }
      if (method === 'mediamtx.replay.playlist.get') {
        return {
          playlist: {
            revision: 1,
            playing: false,
            activeItemId: null,
            loopPlaylist: false,
            items: [],
            updatedAt: new Date().toISOString(),
          },
        }
      }
      if (method === 'mediamtx.replay.playlist.pushStatus') {
        return { playout: { jobId: null, phase: 'idle', targetPath: 'pgm-replay', rtmpUrl: '', itemCount: 0, totalDurationSec: 0, pid: null, startedAt: null, endedAt: null, error: null } }
      }
      return {}
    }, 'replay')

    replayPlugin.mount(root, ctx)
    await flushMicrotasks()

    const toast = root.querySelector<HTMLElement>('#rp-toast')!
    root.querySelector<HTMLButtonElement>('#rp-jog-m1')!.click()
    expect(toast.classList.contains('show')).toBe(true)
    expect(toast.textContent).toContain('录像')

    root.querySelector<HTMLButtonElement>('#rp-pvw-mode')!.click()
    root.querySelector<HTMLButtonElement>('#rp-pvw-mode')!.click()
    expect(toast.classList.contains('show')).toBe(true)
    expect(toast.textContent).toContain('暂无可用录像')

    replayPlugin.unmount?.(root)
    expect(activeListenerCount()).toBe(0)
    root.remove()
  })
})

describe('player.ts DOM interactions & unmount leak guard', () => {
  it('switches 1/4/9 layouts, validates empty external stream input, and cleans up all listeners on unmount', async () => {
    const root = document.createElement('div')
    root.id = 'view-player'
    document.body.appendChild(root)

    const addWinSpy = vi.spyOn(window, 'addEventListener')
    const rmWinSpy = vi.spyOn(window, 'removeEventListener')
    const { ctx, activeListenerCount } = createMockContext(() => ({}), 'player')

    playerPlugin.mount(root, ctx)
    await flushMicrotasks()

    const grid = root.querySelector<HTMLElement>('#sy-grid')!
    expect(grid.dataset.layout).toBe('1')
    expect(grid.children.length).toBe(1)

    root.querySelector<HTMLButtonElement>('button[data-layout-btn="4"]')!.click()
    expect(grid.dataset.layout).toBe('4')
    expect(grid.children.length).toBe(4)

    root.querySelector<HTMLButtonElement>('button[data-layout-btn="9"]')!.click()
    expect(grid.dataset.layout).toBe('9')
    expect(grid.children.length).toBe(9)

    root.querySelector<HTMLButtonElement>('#sy-ext-add')!.click()
    expect(root.querySelector('#sy-ext-msg')?.textContent).toContain('请填流直链或已有路径名')

    expect(activeListenerCount()).toBeGreaterThan(0)
    expect(addWinSpy.mock.calls.filter(([ev]) => ev === 'keydown').length).toBe(1)

    playerPlugin.unmount?.(root)
    expect(activeListenerCount()).toBe(0)
    expect(rmWinSpy.mock.calls.filter(([ev]) => ev === 'keydown').length).toBe(1)

    ctx.emit('xmedia:player-layout', { layout: 1 })
    expect(grid.dataset.layout).toBe('9')
    root.remove()
  })
})

describe('stream.ts DOM interactions & unmount leak guard', () => {
  it('switches subtabs, saves an alert rule, and disposes timers/listeners on unmount', async () => {
    const root = document.createElement('div')
    root.id = 'view-stream'
    document.body.appendChild(root)

    const addDocSpy = vi.spyOn(document, 'addEventListener')
    const rmDocSpy = vi.spyOn(document, 'removeEventListener')
    const { ctx, activeListenerCount } = createMockContext((method) => {
      if (method === 'mediamtx.status') return { status: { online: false } }
      if (method === 'mediamtx.ingest.groups.list') return { groups: [] }
      if (method === 'xmedia.delay.list') return { delays: [] }
      return {}
    }, 'stream')

    streamPlugin.mount(root, ctx)
    await flushMicrotasks()

    const alertsTab = root.querySelector<HTMLButtonElement>('button[data-stream-tab="alerts"]')!
    alertsTab.click()
    expect(alertsTab.classList.contains('active')).toBe(true)
    expect(root.querySelector('[data-stream-pane="alerts"]')?.classList.contains('active')).toBe(true)

    root.querySelector<HTMLButtonElement>('#alert-add')!.click()
    const form = root.querySelector<HTMLFormElement>('#alert-form')!
    expect(form.style.display).toBe('')
    root.querySelector<HTMLInputElement>('#af-name')!.value = '码率骤降测试规则'
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(root.querySelector('#alert-list')?.textContent).toContain('码率骤降测试规则')

    expect(activeListenerCount()).toBeGreaterThan(0)
    expect(addDocSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange').length).toBeGreaterThanOrEqual(1)

    streamPlugin.unmount?.(root)
    expect(activeListenerCount()).toBe(0)
    expect(rmDocSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange').length).toBeGreaterThanOrEqual(1)
    root.remove()
  })
})

describe('config.ts (mtxconfig) DOM interactions & unmount leak guard', () => {
  it('renders config diff preview on edit, resets draft, and stops polling/events on unmount', async () => {
    const root = document.createElement('div')
    root.id = 'view-mtxconfig'
    document.body.appendChild(root)

    const fetchMock = vi.fn(async () => ({
      json: async () => ({ xmedia: { running: true, pid: 1234, uptimeMs: 12000 } }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const addDocSpy = vi.spyOn(document, 'addEventListener')
    const rmDocSpy = vi.spyOn(document, 'removeEventListener')
    const { ctx, activeListenerCount } = createMockContext((method) => {
      if (method === 'mediamtx.config.global.get') {
        return { config: { rtspAddress: ':8554', webrtc: true } }
      }
      if (method === 'mediamtx.servers.list') {
        return { servers: [{ name: 'local', url: 'https://mtx.local:9997', expiresAt: null }], active: 'local' }
      }
      return {}
    }, 'mtxconfig')

    configPlugin.mount(root, ctx)
    await flushMicrotasks()

    const saveBtn = root.querySelector<HTMLButtonElement>('#cf-save')!
    const resetBtn = root.querySelector<HTMLButtonElement>('#cf-reset')!
    expect(saveBtn.disabled).toBe(true)

    const rtspInput = root.querySelector<HTMLInputElement>('input[data-cf-key="rtspAddress"]')!
    expect(rtspInput).not.toBeNull()
    rtspInput.value = ':8555'
    rtspInput.dispatchEvent(new Event('change', { bubbles: true }))
    expect(saveBtn.disabled).toBe(false)
    expect(resetBtn.disabled).toBe(false)
    expect(root.querySelector<HTMLElement>('#cf-diff-box')?.style.display).toBe('')
    expect(root.querySelector('#cf-diff-body')?.textContent).toContain(':8555')

    resetBtn.click()
    expect(saveBtn.disabled).toBe(true)
    expect(root.querySelector<HTMLElement>('#cf-diff-box')?.style.display).toBe('none')

    const fetchCallsBeforeUnmount = fetchMock.mock.calls.length
    expect(activeListenerCount()).toBeGreaterThan(0)
    expect(addDocSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange').length).toBeGreaterThanOrEqual(1)

    configPlugin.unmount?.(root)
    expect(activeListenerCount()).toBe(0)
    expect(rmDocSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange').length).toBeGreaterThanOrEqual(1)

    ctx.emit('xmedia:view-activated', { id: 'mtxconfig' })
    await flushMicrotasks()
    expect(fetchMock.mock.calls.length).toBe(fetchCallsBeforeUnmount)
    root.remove()
  })
})

describe('monitor.ts, studio.ts, market.ts unmount lifecycle cleanup', () => {
  it('switches monitor subtabs and cleans up listeners on unmount', async () => {
    const root = document.createElement('div')
    document.body.appendChild(root)

    const { ctx, activeListenerCount } = createMockContext((method) => {
      if (method === 'xmedia.publish.jobs') return []
      return {}
    }, 'monitor')

    monitorPlugin.mount(root, ctx)
    await flushMicrotasks()

    const bakeTab = root.querySelector<HTMLButtonElement>('button[data-subtab="bake"]')!
    bakeTab.click()
    expect(bakeTab.getAttribute('aria-selected')).toBe('true')
    expect(root.querySelector('[data-subpane="bake"]')?.classList.contains('active')).toBe(true)

    expect(activeListenerCount()).toBeGreaterThan(0)
    monitorPlugin.unmount?.(root)
    expect(activeListenerCount()).toBe(0)
    root.remove()
  })

  it('removes window theme/settings listeners cleanly for studio.ts and market.ts on unmount', async () => {
    const addWinSpy = vi.spyOn(window, 'addEventListener')
    const rmWinSpy = vi.spyOn(window, 'removeEventListener')

    const studioRoot = document.createElement('div')
    document.body.appendChild(studioRoot)
    const studioCtx = createMockContext(() => ({ running: false }), 'studio').ctx
    studioPlugin.mount(studioRoot, studioCtx)
    await flushMicrotasks()
    expect(addWinSpy.mock.calls.some(([ev]) => ev === 'xmedia:theme-changed')).toBe(true)
    studioPlugin.unmount?.(studioRoot)
    expect(rmWinSpy.mock.calls.some(([ev]) => ev === 'xmedia:theme-changed')).toBe(true)
    studioRoot.remove()

    const marketRoot = document.createElement('div')
    document.body.appendChild(marketRoot)
    const marketCtx = createMockContext((method) => {
      if (method === 'plugins.market.sources') return { sources: [] }
      if (method === 'plugins.market.installed') return { items: [], pluginsDir: '/tmp/plugins' }
      if (method === 'plugins.list') return []
      if (method === 'plugins.market.search') return { items: [], total: 0, categories: [], sources: [] }
      if (method === 'cua.status') return { installed: false, binary: null, connected: false, reconnecting: false, reconnectAttempts: 0, pid: null, tools: [], config: { autoConnect: false, autoReconnect: true } }
      return {}
    }, 'market').ctx
    marketPlugin.mount(marketRoot, marketCtx)
    await flushMicrotasks()
    expect(addWinSpy.mock.calls.some(([ev]) => ev === 'xmedia:dsh-settings-changed')).toBe(true)
    marketPlugin.unmount?.(marketRoot)
    expect(rmWinSpy.mock.calls.some(([ev]) => ev === 'xmedia:dsh-settings-changed')).toBe(true)
    marketRoot.remove()
  })
})

describe('live.ts, asr.ts, livecg.ts, mam.ts interactions & unmount leak guard', () => {
  it('applies 4K HEVC preset with autoProxy, toggles settings drawer, and cleans up live.ts on unmount', async () => {
    const root = document.createElement('div')
    root.id = 'view-live'
    document.body.appendChild(root)

    const addDocSpy = vi.spyOn(document, 'addEventListener')
    const rmDocSpy = vi.spyOn(document, 'removeEventListener')
    const { ctx, activeListenerCount } = createMockContext((method) => {
      if (method === 'mediamtx.status') return { status: { online: false } }
      if (method === 'xmedia.engine.state') return { binaryStale: false }
      if (method === 'xmedia.publish.viewers') return { path: 'live', publish: '', whep: '', hls: '' }
      if (method === 'xmedia.publish.jobs' || method === 'xmedia.compose.jobs' || method === 'xmedia.events') return []
      if (method === 'xmedia.publish.status') return { running: false, done: false }
      return {}
    }, 'live')

    livePlugin.mount(root, ctx)
    await flushMicrotasks()

    root.querySelector<HTMLButtonElement>('button[data-quick-preset="uhd-4k"]')!.click()
    expect(root.querySelector<HTMLInputElement>('#live-auto-proxy')?.checked).toBe(true)
    expect(root.querySelector('#player-state')?.textContent).toContain('4K 超清')

    const drawer = root.querySelector<HTMLElement>('#studio-settings-drawer')!
    root.querySelector<HTMLButtonElement>('#studio-settings-btn')!.click()
    expect(drawer.classList.contains('open')).toBe(true)
    root.querySelector<HTMLButtonElement>('#studio-settings-close')!.click()
    expect(drawer.classList.contains('open')).toBe(false)

    expect(activeListenerCount()).toBeGreaterThan(0)
    expect(addDocSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange').length).toBeGreaterThanOrEqual(1)

    livePlugin.unmount?.(root)
    expect(activeListenerCount()).toBe(0)
    expect(rmDocSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange').length).toBeGreaterThanOrEqual(1)
    root.remove()
  })

  it('mounts and cleanly unmounts asr.ts, livecg.ts, and mam.ts without listener leaks', async () => {
    const asrRoot = document.createElement('div')
    asrRoot.id = 'view-asr'
    document.body.appendChild(asrRoot)
    const asrBundle = createMockContext((method) => {
      if (method === 'mediamtx.paths.list') return { paths: [] }
      return {}
    }, 'asr')
    asrPlugin.mount(asrRoot, asrBundle.ctx)
    await flushMicrotasks()
    expect(asrRoot.querySelector('.xm-asr-wrap')).not.toBeNull()
    asrPlugin.unmount?.(asrRoot)
    expect(asrBundle.activeListenerCount()).toBe(0)
    asrRoot.remove()

    const cgRoot = document.createElement('div')
    cgRoot.id = 'view-livecg'
    document.body.appendChild(cgRoot)
    const cgBundle = createMockContext(() => ({}), 'livecg')
    livecgPlugin.mount(cgRoot, cgBundle.ctx)
    await flushMicrotasks()
    const tplBtns = cgRoot.querySelectorAll<HTMLButtonElement>('.xm-cg-tpl')
    expect(tplBtns.length).toBeGreaterThan(1)
    tplBtns[1]!.click()
    const tplBtnsAfter = cgRoot.querySelectorAll<HTMLButtonElement>('.xm-cg-tpl')
    expect(tplBtnsAfter[1]!.classList.contains('active')).toBe(true)
    livecgPlugin.unmount?.(cgRoot)
    expect(cgBundle.activeListenerCount()).toBe(0)
    cgRoot.remove()

    const mamRoot = document.createElement('div')
    mamRoot.id = 'view-mam'
    document.body.appendChild(mamRoot)
    const mamBundle = createMockContext((method) => {
      if (method === 'mediamtx.recordings.list') return { recordings: [] }
      if (method === 'mediamtx.paths.list') return { paths: [] }
      return {}
    }, 'mam')
    mamPlugin.mount(mamRoot, mamBundle.ctx)
    await flushMicrotasks()
    expect(mamRoot.querySelector('.xm-mam-wrap')).not.toBeNull()
    mamPlugin.unmount?.(mamRoot)
    expect(mamBundle.activeListenerCount()).toBe(0)
    mamRoot.remove()
  })
})
