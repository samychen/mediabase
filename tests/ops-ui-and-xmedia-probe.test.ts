import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as uiPlugin from '../packages/client/ui/src/index.ts'
import * as uiOpsPlugin from '../packages/client/ui-ops/src/index.tsx'
import { createXmediaMediaProbe } from '../product/xmedia/packages/host/engine/src/ops-probe.ts'
import type { HwAccelCapabilities } from '../product/xmedia/packages/host/engine/src/hwaccel.ts'

const MOCK_NVENC: HwAccelCapabilities = {
  platform: 'linux',
  arch: 'x64',
  vendor: 'nvidia',
  nvenc: true,
  cuda: true,
  vaapi: false,
  qsv: false,
  videotoolbox: false,
  vaapiDevice: null,
  nvidiaGpu: 'NVIDIA RTX 4090',
  forceSoftware: false,
  preferredH264: 'h264_nvenc',
  preferredHevc: 'hevc_nvenc',
  encoders: ['h264_nvenc', 'hevc_nvenc', 'libx264'],
}

const MOCK_SOFTWARE: HwAccelCapabilities = {
  platform: 'linux',
  arch: 'x64',
  vendor: 'none',
  nvenc: false,
  cuda: false,
  vaapi: false,
  qsv: false,
  videotoolbox: false,
  vaapiDevice: null,
  nvidiaGpu: null,
  forceSoftware: false,
  preferredH264: 'libx264',
  preferredHevc: 'libx265',
  encoders: ['libx264'],
}

describe('@mediabase/ui-ops client plugin', () => {
  it('registers ops-console panel in ctx.ui right area and disposes cleanly', async () => {
    const ctx = new Context()
    const uiFork = ctx.plugin(uiPlugin)
    ctx.reflect.provide('rpc', {
      call: async () => ({ enabled: false }),
      connected: () => true,
      handshake: () => ({ client: 1, host: 1, compatible: true }),
    })
    const opsFork = ctx.plugin(uiOpsPlugin)
    await new Promise((r) => setTimeout(r, 10))

    const ui = ctx.get('ui')
    expect(ui).toBeDefined()
    const rightPanels = ui!.list('right')
    expect(rightPanels.some((p) => p.id === 'ops-console')).toBe(true)

    await opsFork.dispose()
    expect(ui!.list('right').some((p) => p.id === 'ops-console')).toBe(false)
    await uiFork.dispose()
  })
})

describe('XMedia ops-agent media probe', () => {
  it('reports NVENC capabilities and MediaMTX active paths/readers when healthy', async () => {
    const probe = createXmediaMediaProbe({
      mtxApiBase: 'http://127.0.0.1:9997',
      detectHwAccel: () => MOCK_NVENC,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            items: [
              { ready: true, readers: [{ id: 'r1' }, { id: 'r2' }] },
              { ready: false, readers: [] },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch,
    })

    const reading = await probe.collect()
    expect(reading.ok).toBe(true)
    expect(reading.probe).toBe('xmedia-media')
    expect(reading.metrics['nvenc']).toBe(true)
    expect(reading.metrics['preferredH264']).toBe('h264_nvenc')
    expect(reading.metrics['mtxReachable']).toBe(true)
    expect(reading.metrics['activePaths']).toBe(1)
    expect(reading.metrics['totalReaders']).toBe(2)
  })

  it('marks probe unhealthy when MediaMTX is unreachable or required hwaccel is missing', async () => {
    const probeOffline = createXmediaMediaProbe({
      detectHwAccel: () => MOCK_SOFTWARE,
      requireHwAccel: true,
      fetchFn: (async () => {
        throw new Error('ECONNREFUSED')
      }) as typeof fetch,
    })

    const reading = await probeOffline.collect()
    expect(reading.ok).toBe(false)
    expect(reading.metrics['mtxReachable']).toBe(false)
    expect(reading.error).toContain('ECONNREFUSED')
    expect(reading.error).toContain('no hardware video accelerator detected')
  })
})
