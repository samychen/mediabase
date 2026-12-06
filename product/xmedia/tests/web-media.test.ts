import { describe, expect, it } from 'vitest'
import { fmp4CodecString } from '../apps/web/src/plugins/lib/mse.ts'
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
})
