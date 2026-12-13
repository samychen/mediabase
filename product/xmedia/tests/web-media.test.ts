import { describe, expect, it } from 'vitest'
import { fmp4CodecString, Fmp4TrunSanitizer } from '../apps/web/src/plugins/lib/mse.ts'
import { chainSeconds, locateInChain, locateInSlot, parseSyncPayload, encodeSyncPayload } from '../apps/web/src/plugins/lib/sync-math.ts'
import { chainLocate, chainOffsetMs, chainTotalMs } from '../apps/web/src/plugins/lib/chain.ts'
import { configDiff, groupConfig, seedDraft } from '../apps/web/src/plugins/lib/conf.ts'

function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length)
  const size = out.length
  out[0] = (size >>> 24) & 0xff
  out[1] = (size >>> 16) & 0xff
  out[2] = (size >>> 8) & 0xff
  out[3] = size & 0xff
  out[4] = type.charCodeAt(0)
  out[5] = type.charCodeAt(1)
  out[6] = type.charCodeAt(2)
  out[7] = type.charCodeAt(3)
  out.set(payload, 8)
  return out
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

describe('xmedia web media utilities', () => {
  it('fmp4CodecString parses ftyp + moov + avcC init segment', () => {
    const ftyp = box('ftyp', new Uint8Array([
      0x69, 0x73, 0x6f, 0x35, // isom/iso5
      0x00, 0x00, 0x02, 0x00,
      0x69, 0x73, 0x6f, 0x36,
    ]))
    // avcC: version=1, profile=0x42 (Baseline), compat=0xC0, level=0x1E (3.0)
    const avcC = box('avcC', new Uint8Array([0x01, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0x00, 0x00]))
    const avc1Payload = new Uint8Array(78 + avcC.length)
    avc1Payload.set(avcC, 78)
    const avc1 = box('avc1', avc1Payload)
    const stsdPayload = new Uint8Array(8 + avc1.length)
    stsdPayload[7] = 1 // entry_count = 1
    stsdPayload.set(avc1, 8)
    const stsd = box('stsd', stsdPayload)
    const moov = box('moov', box('trak', box('mdia', box('minf', box('stbl', stsd)))))
    const init = concatBytes(ftyp, moov)

    expect(fmp4CodecString(init.subarray(0, 12))).toBeUndefined()
    expect(fmp4CodecString(init.subarray(0, init.length - 4))).toBeUndefined()
    expect(fmp4CodecString(init)).toBe('video/mp4; codecs="avc1.42C01E"')
  })

  it('Fmp4TrunSanitizer redistributes zero-duration samples across arbitrary stream chunks', () => {
    const u32be = (v: number): Uint8Array => new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff])
    const readU32 = (b: Uint8Array, o: number): number => (((b[o] ?? 0) << 24) | ((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0)) >>> 0
    // trun flags=0x000301 (data_offset + sample_duration + sample_size), count=5
    const trunPayload = concatBytes(
      u32be(0x00000301),
      u32be(5),
      u32be(128), // data_offset
      u32be(2970), u32be(100),
      u32be(0), u32be(100),
      u32be(3060), u32be(100),
      u32be(0), u32be(100),
      u32be(0), u32be(100),
    )
    const moof = box('moof', box('traf', box('trun', trunPayload)))
    const mdat = box('mdat', new Uint8Array(64).fill(0xaa))
    const stream = concatBytes(box('ftyp', new Uint8Array(8)), moof, mdat)

    // Feed in tiny 7-byte chunks to verify box-boundary reassembly
    const sanitizer = new Fmp4TrunSanitizer()
    const chunks: Uint8Array[] = []
    for (let i = 0; i < stream.length; i += 7) {
      chunks.push(...sanitizer.push(stream.subarray(i, Math.min(i + 7, stream.length))))
    }
    chunks.push(...sanitizer.flush())
    const out = concatBytes(...chunks)
    expect(out.length).toBe(stream.length)

    // Read patched durations inside moof -> traf -> trun (offset: ftyp(16) + moof(8) + traf(8) + trun(8) + flags(4) + count(4) + dataOffset(4) = 52)
    const durs: number[] = []
    for (let i = 0; i < 5; i++) durs.push(readU32(out, 52 + i * 8))
    expect(durs).toEqual([1485, 1485, 1020, 1020, 1020])
    expect(durs.reduce((a, b) => a + b, 0)).toBe(2970 + 3060)
  })

  it('sync-math and chain helpers locate windows consistently', () => {
    const entries = [
      { startIso: '2026-12-06T00:00:00.000Z', durationSeconds: 5, url: '/a.mp4' },
      { startIso: '2026-12-06T00:00:10.000Z', durationSeconds: 10, url: '/b.mp4' },
    ]
    expect(chainSeconds({ entries })).toBe(15)
    expect(chainTotalMs(entries)).toBe(15000)
    expect(chainOffsetMs(entries, 1)).toBe(5000)

    expect(locateInChain({ entries }, 4.999)).toEqual({ entryIndex: 0, rel: 4.999 })
    expect(locateInChain({ entries }, 5)).toEqual({ entryIndex: 1, rel: 0 })
    expect(chainLocate(entries, 5000)).toEqual({ index: 1, relMs: 0 })
    expect(chainLocate(entries, 15000)).toEqual({ index: 1, relMs: 10000 })

    // Wall-clock mode detects gap between 00:00:05 and 00:00:10
    const gapMs = Date.parse('2026-12-06T00:00:07.000Z')
    expect(locateInSlot(gapMs, { entries })).toEqual({ entryIndex: 0, rel: null })

    // Payload round-trip
    const encoded = encodeSyncPayload({ path: 'cam1', entries })
    expect(parseSyncPayload(encoded)).toEqual({ path: 'cam1', entries })
    expect(parseSyncPayload('{"v":1}')).toBeNull()
  })

  it('conf helpers group and diff config cleanly', () => {
    const cfg = { logLevel: 'info', rtspAddress: ':8554', record: false, pathDefaults: {} }
    const groups = groupConfig(cfg)
    expect(groups.map((g) => g.group)).toContain('rtsp')
    const draft = seedDraft(cfg)
    draft.record = true
    expect(configDiff(cfg, draft)).toEqual({ record: true })
  })

  it('fmp4CodecString parses H.264 + AAC init segment synchronously without mp4box', () => {
    const ftyp = box('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x35, 0x00, 0x00, 0x02, 0x00]))
    const avcC = box('avcC', new Uint8Array([0x01, 0x64, 0x00, 0x1f, 0xff, 0xe1, 0x00, 0x00]))
    const avc1Payload = new Uint8Array(78 + avcC.length)
    avc1Payload.set(avcC, 78)
    const stsdV = new Uint8Array(8 + 8 + avc1Payload.length)
    stsdV[7] = 1
    stsdV.set(box('avc1', avc1Payload), 8)
    const trakV = box('trak', box('mdia', box('minf', box('stbl', box('stsd', stsdV)))))

    // Real ISO-BMFF mp4a: 28-byte AudioSampleEntry header + esds box (version/flags=0, DecoderConfigDescriptor 0x04, len=0x0d, OTI=0x40 AAC-LC)
    const esds = box('esds', new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x03, 0x19, 0x00, 0x01, 0x00, 0x04, 0x0d, 0x40, 0x15, 0x00, 0x00, 0x00]))
    const mp4aPayload = new Uint8Array(28 + esds.length)
    mp4aPayload.set(esds, 28)
    const stsdA = new Uint8Array(8 + 8 + mp4aPayload.length)
    stsdA[7] = 1
    stsdA.set(box('mp4a', mp4aPayload), 8)
    const trakA = box('trak', box('mdia', box('minf', box('stbl', box('stsd', stsdA)))))

    const init = concatBytes(ftyp, box('moov', concatBytes(trakV, trakA)))
    expect(fmp4CodecString(init)).toBe('video/mp4; codecs="avc1.64001F,mp4a.40.2"')
  })

  it('setVisibleInterval skips hidden ticks, catches up on visible, and stops on dispose', async () => {
    const { setVisibleInterval } = await import('../apps/web/src/plugins/lib/visible-interval.ts')
    let hidden = false
    const listeners = new Set<() => void>()
    const origDoc = globalThis.document
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get hidden() { return hidden },
        addEventListener(ev: string, fn: () => void) { if (ev === 'visibilitychange') listeners.add(fn) },
        removeEventListener(ev: string, fn: () => void) { if (ev === 'visibilitychange') listeners.delete(fn) },
      },
    })
    try {
      let ticks = 0
      const handle = setVisibleInterval(() => { ticks += 1 }, 15)
      await new Promise((r) => setTimeout(r, 40))
      expect(ticks).toBeGreaterThanOrEqual(1)

      hidden = true
      const pausedAt = ticks
      await new Promise((r) => setTimeout(r, 45))
      expect(ticks).toBe(pausedAt)

      hidden = false
      for (const fn of listeners) fn()
      expect(ticks).toBe(pausedAt + 1)

      handle.dispose()
      expect(listeners.size).toBe(0)
      const disposedAt = ticks
      await new Promise((r) => setTimeout(r, 35))
      expect(ticks).toBe(disposedAt)
    } finally {
      Object.defineProperty(globalThis, 'document', { configurable: true, value: origDoc })
    }
  })

  it('live-config 4k-hevc preset and autoProxy assemble expected publish params', async () => {
    const { BUILTIN_PRESETS, DEFAULT_CONFIG, buildPublishParams } = await import('../apps/web/src/plugins/lib/live-config.ts')
    const p4k = BUILTIN_PRESETS.find((p) => p.id === '4k-hevc')
    expect(p4k).toBeDefined()
    expect(p4k?.videoCodec).toBe('hevc')
    expect(p4k?.width).toBe(3840)
    expect(p4k?.height).toBe(2160)
    expect(p4k?.videoBitrate).toBe(18000)

    const cfg = {
      ...structuredClone(DEFAULT_CONFIG),
      transcodeMode: 'preset' as const,
      selectedPreset: '4k-hevc',
      autoProxy: true,
    }
    const params = buildPublishParams(cfg, { input: '/tmp/4k.mp4', jobId: 'j-4k', path: 'cam4k' })
    expect(params.videoCodec).toBe('hevc')
    expect(params.width).toBe(3840)
    expect(params.height).toBe(2160)
    expect(params.fps).toBe(30)
    expect(params.profile).toBe('main')
    expect(params.videoBitrate).toBe(18000)
    expect(params.autoProxy).toBe(true)

    const cfgNoProxy = { ...cfg, autoProxy: false }
    const paramsNoProxy = buildPublishParams(cfgNoProxy, { input: '/tmp/4k.mp4', jobId: 'j-4k-2', path: 'cam4k' })
    expect(paramsNoProxy.autoProxy).toBeUndefined()
  })
})
