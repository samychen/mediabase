// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

vi.mock('../apps/web/src/plugins/lib/media-slot.js', () => ({
  fmtTimecode: (s: number) => `00:00:${String(Math.floor(s)).padStart(2, '0')}.00`,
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

import mixerPlugin from '../apps/web/src/plugins/mixer.ts'
import replayPlugin from '../apps/web/src/plugins/replay.ts'
import type { XMediaContext } from '../apps/web/src/types.ts'

function createMockContext(
  handler: (method: string, params?: Record<string, unknown>) => unknown,
): XMediaContext {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  return {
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
    activeView: () => 'replay',
  }
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

describe('mixer.ts DOM interaction regressions', () => {
  it('preserves card DOM node on first click so dblclick reliably switches PGM', async () => {
    const root = document.createElement('div')
    root.id = 'view-mixer'
    document.body.appendChild(root)

    const ctx = createMockContext((method) => {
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
    })

    mixerPlugin.mount(root, ctx)
    await flushMicrotasks()

    const cam3CardBefore = root.querySelector<HTMLElement>('.xm-mx-src[data-path="cam3"]')
    expect(cam3CardBefore).not.toBeNull()
    expect(root.querySelector('#mx-pgm-name')?.textContent).toBe('cam1')

    // 1st click selects PVW WITHOUT destroying card DOM node
    cam3CardBefore!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    const cam3CardAfter = root.querySelector<HTMLElement>('.xm-mx-src[data-path="cam3"]')
    expect(cam3CardAfter).toBe(cam3CardBefore)
    expect(root.querySelector('#mx-pvw-name')?.textContent).toBe('cam3')
    expect(root.querySelector('#mx-pgm-name')?.textContent).toBe('cam1')

    // 2nd click + dblclick on the exact same DOM node switches PGM to cam3
    cam3CardAfter!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(root.querySelector('#mx-pgm-name')?.textContent).toBe('cam3')
    expect(root.querySelector('#mx-feedback')?.classList.contains('show')).toBe(true)
    expect(root.querySelector('#mx-feedback')?.textContent).toContain('cam3')

    // Clicking CUT when PVW === PGM shows a clear warning instead of silent no-op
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

    const ctx = createMockContext((method) => {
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
    })

    replayPlugin.mount(root, ctx)
    await flushMicrotasks()

    const toast = root.querySelector<HTMLElement>('#rp-toast')!
    root.querySelector<HTMLButtonElement>('#rp-jog-m1')!.click()
    expect(toast.classList.contains('show')).toBe(true)
    expect(toast.textContent).toContain('录像')

    // Switch to live mode, then attempt to switch back to recording mode with 0 recordings
    root.querySelector<HTMLButtonElement>('#rp-pvw-mode')!.click()
    root.querySelector<HTMLButtonElement>('#rp-pvw-mode')!.click()
    expect(toast.classList.contains('show')).toBe(true)
    expect(toast.textContent).toContain('暂无可用录像')

    replayPlugin.unmount?.(root)
    root.remove()
  })
})
