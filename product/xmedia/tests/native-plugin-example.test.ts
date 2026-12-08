import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inspectInstalledPackage } from '../../../packages/host/plugins/src/market.ts'

describe('xmedia-native example plugin: watermark-presets', () => {
  const pkgDir = resolve(import.meta.dirname, '../examples/plugins/watermark-presets')

  it('is classified as xmedia-native with Cordis apply() entry', () => {
    const meta = inspectInstalledPackage(pkgDir, 'xmedia-plugin-watermark-presets')
    expect(meta.compatibility).toBe('xmedia-native')
    expect(meta.hasCordisEntry).toBe(true)
    expect(meta.entryModule).toBe(join(pkgDir, 'index.mjs'))
  })

  it('registers API/tools, emits alerts, and cleans up cleanly on Cordis hot-reload', async () => {
    const modUrl = pathToFileURL(join(pkgDir, 'index.mjs')).href
    const mod = (await import(/* @vite-ignore */ modUrl)) as { apply: (ctx: unknown, cfg?: Record<string, unknown>) => void }
    const apiMap = new Map<string, { handler: (p?: unknown) => unknown }>()
    const toolMap = new Map<string, { execute: (a?: Record<string, unknown>) => unknown }>()
    const services = new Map<string, unknown>()
    const emitted: Array<{ ev: string; payload: unknown }> = []
    const cleanups: Array<() => void> = []

    const fakeCtx = {
      log: { child: () => ({ info: () => {}, warn: () => {} }) },
      reflect: { provide: (k: string, v: unknown) => { services.set(k, v) } },
      events: { emit: (ev: string, payload: unknown) => { emitted.push({ ev, payload }) } },
      api: {
        register: (spec: { name: string; handler: (p?: unknown) => unknown }) => {
          apiMap.set(spec.name, spec)
          return () => { apiMap.delete(spec.name) }
        },
      },
      tools: {
        register: (spec: { name: string; execute: (a?: Record<string, unknown>) => unknown }) => {
          toolMap.set(spec.name, spec)
          return () => { toolMap.delete(spec.name) }
        },
      },
      effect: (fn: () => (() => void) | void) => {
        const d = fn()
        if (typeof d === 'function') cleanups.push(d)
      },
    }

    mod.apply(fakeCtx, { minBitrateKbps: 500, minFps: 20 })
    expect(apiMap.has('xmedia.watermark.presets.list')).toBe(true)
    expect(toolMap.has('xmedia.watermark.applyPreset')).toBe(true)
    expect(toolMap.has('xmedia.stream.alertCheck')).toBe(true)

    const saved = apiMap.get('xmedia.watermark.presets.save')!.handler({
      id: 'studio-hd',
      title: '演播室高清角标',
      text: 'STUDIO HD',
      position: 'bottom-left',
    }) as { preset: { id: string; text: string } }
    expect(saved.preset.id).toBe('studio-hd')

    const applied = toolMap.get('xmedia.watermark.applyPreset')!.execute({
      id: 'studio-hd',
      text: 'STUDIO 4K',
    }) as { ok: boolean; watermark: { text: string; position: string } }
    expect(applied.ok).toBe(true)
    expect(applied.watermark.text).toBe('STUDIO 4K')
    expect(applied.watermark.position).toBe('bottom-left')

    const alert = toolMap.get('xmedia.stream.alertCheck')!.execute({
      path: 'cam1',
      online: true,
      bitrateKbps: 180,
      fps: 12,
      droppedFrames: 45,
    }) as { status: string; issues: string[] }
    expect(alert.status).toBe('alert')
    expect(alert.issues).toHaveLength(3)
    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.ev).toBe('xmedia.alert')

    // Hot-unload: every API method and tool must be disposed cleanly
    while (cleanups.length > 0) cleanups.pop()?.()
    expect(apiMap.size).toBe(0)
    expect(toolMap.size).toBe(0)

    // Hot-reload: re-apply restores clean state
    mod.apply(fakeCtx)
    expect(apiMap.has('xmedia.watermark.presets.list')).toBe(true)
    expect(toolMap.has('xmedia.watermark.presets')).toBe(true)
    while (cleanups.length > 0) cleanups.pop()?.()
  })
})

describe('process-sandbox example & create-plugin scaffold', () => {
  it('evaluates stream anomalies inside stream-alert-sandbox.mjs', async () => {
    const sbUrl = pathToFileURL(resolve(import.meta.dirname, '../examples/plugins/stream-alert-sandbox.mjs')).href
    const mod = (await import(/* @vite-ignore */ sbUrl)) as {
      api: { evaluateStream: (s: Record<string, unknown>) => { healthy: boolean; alerts: Array<{ code: string }> } }
    }
    const okRes = mod.api.evaluateStream({ path: 'live', online: true, bitrateKbps: 2400, fps: 30, droppedFrames: 0 })
    expect(okRes.healthy).toBe(true)
    expect(okRes.alerts).toHaveLength(0)

    const badRes = mod.api.evaluateStream({ path: 'live', online: false, bitrateKbps: 120, fps: 8, droppedFrames: 50 })
    expect(badRes.healthy).toBe(false)
    expect(badRes.alerts.map((a) => a.code)).toEqual(['OFFLINE', 'LOW_BITRATE', 'LOW_FPS', 'HIGH_DROP'])
  })

  it('scaffolds both native and sandbox plugins via create-plugin.mjs', async () => {
    const scriptUrl = pathToFileURL(resolve(import.meta.dirname, '../scripts/create-plugin.mjs')).href
    const { scaffoldXmediaPlugin } = (await import(/* @vite-ignore */ scriptUrl)) as {
      scaffoldXmediaPlugin: (o: { name: string; mode: string; targetDir: string }) => { pkgName: string; outDir: string; mode: string }
    }
    const tmp = mkdtempSync(join(tmpdir(), 'xm-scaffold-'))
    try {
      const nativeRes = scaffoldXmediaPlugin({ name: 'stream-notifier', mode: 'native', targetDir: join(tmp, 'native') })
      expect(nativeRes.pkgName).toBe('xmedia-plugin-stream-notifier')
      expect(existsSync(join(nativeRes.outDir, 'index.mjs'))).toBe(true)
      const meta = inspectInstalledPackage(nativeRes.outDir, nativeRes.pkgName)
      expect(meta.compatibility).toBe('xmedia-native')
      expect(meta.hasCordisEntry).toBe(true)

      const sbRes = scaffoldXmediaPlugin({ name: 'bitrate-guard', mode: 'sandbox', targetDir: join(tmp, 'sandbox') })
      expect(sbRes.pkgName).toBe('xmedia-plugin-bitrate-guard')
      expect(existsSync(join(sbRes.outDir, 'index.mjs'))).toBe(true)
      expect(existsSync(join(sbRes.outDir, 'README.zh.md'))).toBe(true)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
