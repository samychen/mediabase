// mse.ts — fMP4 Media Source Extensions playback with fast native ISO-BMFF parser
// and lazy-loaded mp4box.js fallback for exotic codecs (AV1/VP9/Opus).
import type { MP4BoxArrayBuffer, MP4BoxInfo } from 'mp4box'

export type MseState = 'opening' | 'playing' | 'ended' | 'error'

function u32(buf: Uint8Array, off: number): number {
  return ((buf[off] ?? 0) << 24) | ((buf[off + 1] ?? 0) << 16) | ((buf[off + 2] ?? 0) << 8) | (buf[off + 3] ?? 0)
}

function writeU32(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 24) & 0xff
  buf[off + 1] = (val >>> 16) & 0xff
  buf[off + 2] = (val >>> 8) & 0xff
  buf[off + 3] = val & 0xff
}

function hex2(n: number): string {
  return n.toString(16).padStart(2, '0').toUpperCase()
}

function findBox(
  buf: Uint8Array,
  start: number,
  end: number,
  path: string[],
): { start: number; end: number; partial: boolean } | null {
  let range = { start, end, partial: false }
  for (let depth = 0; depth < path.length; depth++) {
    const type = path[depth]
    let off = range.start
    let found: { start: number; end: number; partial: boolean } | null = null
    while (off + 8 <= range.end) {
      let size = u32(buf, off) >>> 0
      if (size === 1) break
      if (size === 0) size = range.end - off
      const t = String.fromCharCode(buf[off + 4] ?? 0, buf[off + 5] ?? 0, buf[off + 6] ?? 0, buf[off + 7] ?? 0)
      if (off + size > range.end) {
        if (t === type) found = { start: off + 8, end: range.end, partial: true }
        break
      }
      if (t === type) {
        found = { start: off + 8, end: off + size, partial: false }
        break
      }
      off += size
    }
    if (found === null) return null
    range = found
    if (range.partial) return range
  }
  return range
}

function avcCodec(buf: Uint8Array, entryStart: number, entryEnd: number): string | null {
  const c = findBox(buf, entryStart, entryEnd, ['avcC'])
  if (c === null || c.partial || c.end - c.start < 4) return null
  return `avc1.${hex2(buf[c.start + 1] ?? 0)}${hex2(buf[c.start + 2] ?? 0)}${hex2(buf[c.start + 3] ?? 0)}`
}

function hevcCodec(buf: Uint8Array, entryStart: number, entryEnd: number): string | null {
  const c = findBox(buf, entryStart, entryEnd, ['hvcC'])
  if (c === null || c.partial || c.end - c.start < 13) return null
  const p = c.start
  const profileByte = buf[p + 1] ?? 0
  const tier = (profileByte & 0x20) !== 0
  const compat = (u32(buf, p + 2) >>> 0)
  const level = buf[p + 12] ?? 0
  const constraints: number[] = []
  for (let i = 6; i < 12; i++) constraints.push(buf[p + i] ?? 0)
  while (constraints.length > 1 && constraints[constraints.length - 1] === 0) constraints.pop()
  const allZero = constraints.every((b) => b === 0)
  const constraintPart = allZero ? 'B0' : `B${constraints.map((b) => hex2(b)).join('')}`
  return `hvc1.${profileByte}.${compat.toString(16).toUpperCase()}.${tier ? 'H' : 'L'}${level}.${constraintPart}`
}

function aacCodec(buf: Uint8Array, entryStart: number, entryEnd: number): string | null {
  const c = findBox(buf, entryStart, entryEnd, ['esds'])
  if (c === null || c.partial) return null
  for (let i = c.start; i + 2 < c.end; i++) {
    if (buf[i] !== 0x04) continue
    let j = i + 1
    let len = 0
    for (let k = 0; k < 4 && j < c.end; k++) {
      const b = buf[j++] ?? 0
      len = (len << 7) | (b & 0x7f)
      if ((b & 0x80) === 0) break
    }
    if (len > 0 && j < c.end) {
      const oti = buf[j]
      if (oti === 0x40) return 'mp4a.40.2'
      return null
    }
  }
  return null
}

function fallbackCodecString(init: Uint8Array, moovStart: number, moovEnd: number): string | null {
  let video: string | null = null
  let audio: string | null = null
  let off = moovStart
  while (off + 8 <= moovEnd && (video === null || audio === null)) {
    const size = u32(init, off) >>> 0
    if (size < 8 || off + size > moovEnd) break
    const type = String.fromCharCode(init[off + 4] ?? 0, init[off + 5] ?? 0, init[off + 6] ?? 0, init[off + 7] ?? 0)
    if (type === 'trak') {
      const stsd = findBox(init, off + 8, off + size, ['mdia', 'minf', 'stbl', 'stsd'])
      if (stsd !== null && !stsd.partial) {
        let e = stsd.start + 8
        while (e + 8 <= stsd.end) {
          const esize = u32(init, e) >>> 0
          if (esize < 8 || e + esize > stsd.end) break
          const etype = String.fromCharCode(init[e + 4] ?? 0, init[e + 5] ?? 0, init[e + 6] ?? 0, init[e + 7] ?? 0)
          const payloadStart = e + 8 + (etype === 'mp4a' ? 28 : 78)
          if (etype === 'avc1' || etype === 'avc3') {
            if (video === null) video = avcCodec(init, payloadStart, e + esize)
          } else if (etype === 'hvc1' || etype === 'hev1') {
            if (video === null) video = hevcCodec(init, payloadStart, e + esize)
          } else if (etype === 'mp4a') {
            if (audio === null) audio = aacCodec(init, payloadStart, e + esize)
          }
          e += esize
        }
      }
    }
    off += size
  }
  if (video === null) return null
  return `video/mp4; codecs="${audio !== null ? `${video},${audio}` : video}"`
}

/**
 * Synchronously parse an fMP4 init segment via zero-dependency ISO-BMFF box inspection
 * (H.264 / HEVC + AAC). Returns:
 *   string    — exact `video/mp4; codecs="…"`
 *   null      — init complete but no recognizable video codec (caller may use mp4box fallback)
 *   undefined — init segment not yet fully buffered
 */
export function fmp4CodecString(init: Uint8Array): string | null | undefined {
  const ftyp = findBox(init, 0, init.length, ['ftyp'])
  if (ftyp === null) return undefined
  const moov = findBox(init, 0, init.length, ['moov'])
  if (moov === null || moov.partial) return undefined
  return fallbackCodecString(init, moov.start, moov.end)
}

/**
 * Async fallback using dynamically imported `mp4box` for non-H.264/HEVC tracks (AV1/VP9/Opus).
 */
async function parseCodecWithMp4Box(init: Uint8Array): Promise<string | null> {
  try {
    const mod = await import('mp4box')
    const MP4Box = mod.default
    const mp4 = MP4Box.createFile(false)
    let info: MP4BoxInfo | null = null
    mp4.onReady = (parsed) => {
      info = parsed
    }
    const ab = init.slice().buffer as MP4BoxArrayBuffer
    ab.fileStart = 0
    mp4.appendBuffer(ab)
    mp4.flush()
    const parsedInfo = info as MP4BoxInfo | null
    if (parsedInfo !== null && parsedInfo.tracks.length > 0) {
      const videoCodec = parsedInfo.videoTracks[0]?.codec ?? null
      const audioCodec = parsedInfo.audioTracks[0]?.codec ?? null
      if (videoCodec !== null) {
        const codecs = audioCodec !== null ? `${videoCodec},${audioCodec}` : videoCodec
        return `video/mp4; codecs="${codecs}"`
      }
    }
  } catch {
    // Ignore mp4box parse/load errors and fall back to generic video/mp4.
  }
  return null
}

const MAX_INIT_SCAN = 256 * 1024
const MAX_BUFFERED_AHEAD = 8 * 1024 * 1024
const EVICT_BEHIND = 60
const EVICT_KEEP = 30
const MAX_MOOF_BUFFER = 4 * 1024 * 1024

function fixTrunZeroDurations(buf: Uint8Array, trunOff: number, trunEnd: number): boolean {
  if (trunOff + 16 > trunEnd) return false
  const flags = u32(buf, trunOff + 8) & 0xffffff
  if ((flags & 0x100) === 0) return false
  const count = u32(buf, trunOff + 12) >>> 0
  let p = trunOff + 16
  if ((flags & 0x001) !== 0) p += 4
  if ((flags & 0x004) !== 0) p += 4
  const stride =
    ((flags & 0x100) !== 0 ? 4 : 0) +
    ((flags & 0x200) !== 0 ? 4 : 0) +
    ((flags & 0x400) !== 0 ? 4 : 0) +
    ((flags & 0x800) !== 0 ? 4 : 0)
  if (count === 0 || stride === 0 || p + count * stride > trunEnd) return false

  const durs = new Array<number>(count)
  let hasZero = false
  for (let i = 0; i < count; i++) {
    const d = u32(buf, p + i * stride) >>> 0
    durs[i] = d
    if (d === 0) hasZero = true
  }
  if (!hasZero) return false

  let i = 0
  while (i < count) {
    if ((durs[i] ?? 0) > 0) {
      let j = i + 1
      while (j < count && (durs[j] ?? 0) === 0) j++
      const span = j - i
      if (span > 1) {
        const total = durs[i] ?? 0
        const base = Math.max(1, Math.floor(total / span))
        const rem = Math.max(0, total - base * span)
        for (let k = i; k < j; k++) {
          durs[k] = base + (k === j - 1 ? rem : 0)
        }
      }
      i = j
    } else {
      let j = i
      while (j < count && (durs[j] ?? 0) === 0) j++
      if (j < count) {
        const span = j - i + 1
        const total = durs[j] ?? 0
        const base = Math.max(1, Math.floor(total / span))
        const rem = Math.max(0, total - base * span)
        for (let k = i; k <= j; k++) {
          durs[k] = base + (k === j ? rem : 0)
        }
        i = j + 1
      } else {
        for (let k = i; k < count; k++) durs[k] = 1
        i = count
      }
    }
  }

  for (let k = 0; k < count; k++) {
    writeU32(buf, p + k * stride, durs[k] ?? 1)
  }
  return true
}

/**
 * Safari/CoreMedia strictly rejects fMP4 `trun` boxes containing zero-duration
 * samples (duplicate DTS) with MEDIA_ERR_DECODE (3). Redistribute any zero
 * sample_duration values in-place across their surrounding non-zero duration
 * while preserving the exact moof total duration and all box offsets.
 */
export function sanitizeMoofZeroDurations(moof: Uint8Array): boolean {
  let patched = false
  const walk = (start: number, end: number): void => {
    let off = start
    while (off + 8 <= end) {
      const size = u32(moof, off) >>> 0
      if (size < 8 || off + size > end) break
      const type = String.fromCharCode(
        moof[off + 4] ?? 0,
        moof[off + 5] ?? 0,
        moof[off + 6] ?? 0,
        moof[off + 7] ?? 0,
      )
      if (type === 'moof' || type === 'traf') {
        walk(off + 8, off + size)
      } else if (type === 'trun') {
        if (fixTrunZeroDurations(moof, off, off + size)) patched = true
      }
      off += size
    }
  }
  walk(0, moof.length)
  return patched
}

/**
 * Streaming ISO-BMFF top-level box filter that buffers only `moof` boxes (~1KB)
 * to sanitize zero-duration `trun` entries while passing `ftyp`/`moov`/`mdat`
 * bytes straight through without extra buffering.
 */
export class Fmp4TrunSanitizer {
  private header = new Uint8Array(16)
  private headerLen = 0
  private mode: 'header' | 'moof' | 'skip' | 'passthrough' = 'header'
  private moofBuf: Uint8Array | null = null
  private moofFilled = 0
  private skipRemaining = 0

  push(chunk: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = []
    if (chunk.length === 0) return out
    if (this.mode === 'passthrough') {
      out.push(chunk)
      return out
    }

    let pos = 0
    while (pos < chunk.length) {
      if (this.mode === 'passthrough') {
        out.push(pos === 0 ? chunk : chunk.subarray(pos))
        break
      }

      if (this.mode === 'skip') {
        const take = Math.min(this.skipRemaining, chunk.length - pos)
        out.push(pos === 0 && take === chunk.length ? chunk : chunk.subarray(pos, pos + take))
        pos += take
        this.skipRemaining -= take
        if (this.skipRemaining === 0) {
          this.mode = 'header'
          this.headerLen = 0
        }
        continue
      }

      if (this.mode === 'moof' && this.moofBuf !== null) {
        const need = this.moofBuf.length - this.moofFilled
        const take = Math.min(need, chunk.length - pos)
        this.moofBuf.set(chunk.subarray(pos, pos + take), this.moofFilled)
        this.moofFilled += take
        pos += take
        if (this.moofFilled === this.moofBuf.length) {
          sanitizeMoofZeroDurations(this.moofBuf)
          out.push(this.moofBuf)
          this.moofBuf = null
          this.moofFilled = 0
          this.mode = 'header'
          this.headerLen = 0
        }
        continue
      }

      const needHeader = this.headerLen < 8 ? 8 - this.headerLen : 16 - this.headerLen
      const take = Math.min(needHeader, chunk.length - pos)
      this.header.set(chunk.subarray(pos, pos + take), this.headerLen)
      this.headerLen += take
      pos += take

      if (this.headerLen < 8) continue
      const size32 = u32(this.header, 0) >>> 0
      if (size32 === 1 && this.headerLen < 16) continue

      const type = String.fromCharCode(
        this.header[4] ?? 0,
        this.header[5] ?? 0,
        this.header[6] ?? 0,
        this.header[7] ?? 0,
      )
      let boxSize: number
      if (size32 === 1) {
        const hi = u32(this.header, 8) >>> 0
        const lo = u32(this.header, 12) >>> 0
        boxSize = hi * 0x100000000 + lo
      } else {
        boxSize = size32
      }

      if (boxSize < this.headerLen || !Number.isSafeInteger(boxSize)) {
        out.push(this.header.slice(0, this.headerLen))
        this.headerLen = 0
        this.mode = 'passthrough'
        continue
      }

      if (type === 'moof' && boxSize <= MAX_MOOF_BUFFER) {
        const buf = new Uint8Array(boxSize)
        buf.set(this.header.subarray(0, this.headerLen), 0)
        this.moofBuf = buf
        this.moofFilled = this.headerLen
        this.headerLen = 0
        if (this.moofFilled === boxSize) {
          sanitizeMoofZeroDurations(buf)
          out.push(buf)
          this.moofBuf = null
          this.moofFilled = 0
          this.mode = 'header'
        } else {
          this.mode = 'moof'
        }
      } else {
        out.push(this.header.slice(0, this.headerLen))
        this.skipRemaining = boxSize - this.headerLen
        this.headerLen = 0
        this.mode = this.skipRemaining > 0 ? 'skip' : 'header'
      }
    }

    return out
  }

  flush(): Uint8Array[] {
    const out: Uint8Array[] = []
    if (this.headerLen > 0) {
      out.push(this.header.slice(0, this.headerLen))
      this.headerLen = 0
    }
    if (this.moofBuf !== null && this.moofFilled > 0) {
      out.push(this.moofBuf.subarray(0, this.moofFilled))
      this.moofBuf = null
      this.moofFilled = 0
    }
    return out
  }
}

/**
 * Safari/WebKit's CoreMedia decoder throws MEDIA_ERR_DECODE (3) when two
 * independent MediaMTX fMP4 `/get` files (`ftyp+moov+moof...`) are spliced
 * into a single SourceBuffer via `timestampOffset`. Play one window per
 * MediaSource on Safari instead.
 */
export function isSafariWebKit(): boolean {
  return typeof navigator !== 'undefined' && /^((?!chrome|android).)*safari/i.test(navigator.userAgent)
}

export class MsePlayer {
  video: HTMLVideoElement
  onState: (state: MseState, detail?: string) => void
  controller: AbortController
  disposed: boolean
  dataEnded: boolean
  ended: boolean
  objectUrl: string | null
  onPlaying: (() => void) | null
  onVideoError: (() => void) | null
  onNativeEnded: (() => void) | null

  constructor(video: HTMLVideoElement, onState: (state: MseState, detail?: string) => void) {
    this.video = video
    this.onState = onState
    this.controller = new AbortController()
    this.disposed = false
    this.dataEnded = false
    this.ended = false
    this.objectUrl = null
    this.onPlaying = null
    this.onVideoError = null
    this.onNativeEnded = null
  }

  async play(url: string): Promise<void> {
    return this.playChain([url])
  }

  async playChain(urls: string[]): Promise<void> {
    if (!Array.isArray(urls) || urls.length === 0) {
      this.onState('error', 'empty-playlist')
      return
    }
    if (typeof MediaSource === 'undefined') {
      this.onState('error', 'mse-unsupported')
      return
    }
    const video = this.video
    const ms = new MediaSource()
    this.objectUrl = URL.createObjectURL(ms)
    video.srcObject = null
    video.src = this.objectUrl

    const opened = new Promise<void>((resolve, reject) => {
      ms.addEventListener('sourceopen', () => resolve(), { once: true })
      ms.addEventListener('sourceclose', () => reject(new Error('mediasource closed')), { once: true })
    })

    try {
      await opened
    } catch (e) {
      this.fail(e)
      return
    }
    if (this.disposed) return

    const queue: Uint8Array[] = []
    let queuedBytes = 0
    let streamDone = false
    const waiters = new Set<() => void>()
    let sb: SourceBuffer | null = null
    let currentMime = ''

    const notifyWaiters = (): void => {
      if (waiters.size === 0) return
      const list = [...waiters]
      waiters.clear()
      for (const fn of list) fn()
    }

    const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
      const out = new Uint8Array(a.length + b.length)
      out.set(a, 0)
      out.set(b, a.length)
      return out
    }

    const isOpen = (): boolean => !this.disposed && ms.readyState === 'open'

    const hasBuffer = (): boolean => {
      if (!isOpen() || sb === null) return false
      for (let i = 0; i < ms.sourceBuffers.length; i++) {
        if (ms.sourceBuffers[i] === sb) return true
      }
      return false
    }

    const overBuffer = (): boolean => isOpen() && queuedBytes > MAX_BUFFERED_AHEAD

    const waitNextUpdate = (): Promise<void> => new Promise((resolve) => {
      if (!isOpen()) {
        resolve()
        return
      }
      waiters.add(resolve)
    })

    const waitIdle = async (): Promise<void> => {
      while (isOpen() && (queue.length > 0 || (sb !== null && sb.updating))) {
        await waitNextUpdate()
      }
    }

    const finish = (): void => {
      if (this.dataEnded || !isOpen() || !streamDone) return
      if (sb !== null && sb.updating) return
      this.dataEnded = true
      try {
        if (ms.readyState === 'open') ms.endOfStream()
      } catch {
        // ignore pending append race
      }
    }

    const evict = (aggressive = false): boolean => {
      try {
        if (!hasBuffer() || sb === null || sb.updating || sb.buffered.length === 0) return false
        const start = sb.buffered.start(0)
        const behind = video.currentTime - start
        const threshold = aggressive ? 5 : EVICT_BEHIND
        const keep = aggressive ? 2 : EVICT_KEEP
        const removeEnd = video.currentTime - keep
        if (behind > threshold && removeEnd > start) {
          sb.remove(start, removeEnd)
          return true
        }
      } catch {
        // retry on next updateend
      }
      return false
    }

    const pump = (): void => {
      if (!hasBuffer() || sb === null || sb.updating || queue.length === 0) return
      const next = queue.shift()
      if (!next) return
      queuedBytes -= next.length
      try {
        sb.appendBuffer(next as unknown as BufferSource)
      } catch (e) {
        const name = e instanceof DOMException ? e.name : ''
        if (name === 'QuotaExceededError') {
          queue.unshift(next)
          queuedBytes += next.length
          if (evict(true)) return
        }
        this.fail(e)
      }
    }

    const enqueue = (parts: Uint8Array[]): void => {
      for (const part of parts) {
        if (part.length === 0) continue
        queue.push(part)
        queuedBytes += part.length
      }
    }

    this.onPlaying = () => this.onState('playing')
    this.onNativeEnded = () => {
      if (this.disposed || this.ended) return
      this.ended = true
      this.onState('ended')
    }
    this.onVideoError = () => {
      const err = video.error
      this.fail(new Error(err !== null ? `media error ${err.code}${err.message ? ` (${err.message})` : ''}` : 'playback error'))
    }
    video.addEventListener('playing', this.onPlaying, { once: true })
    video.addEventListener('ended', this.onNativeEnded)
    video.addEventListener('error', this.onVideoError)
    ms.addEventListener('sourceclose', () => notifyWaiters(), { once: true })

    this.onState('opening')

    try {
      for (let wi = 0; wi < urls.length; wi++) {
        if (!isOpen()) return
        const url = urls[wi]
        if (!url) continue
        let res: Response
        try {
          res = await fetch(url, { signal: this.controller.signal })
        } catch (e) {
          this.fail(e)
          return
        }
        if (!res.ok || res.body === null) {
          this.fail(new Error(`playback server answered ${res.status}`))
          return
        }
        if (!isOpen()) return

        const reader = res.body.getReader()
        const sanitizer = new Fmp4TrunSanitizer()
        let head: Uint8Array<ArrayBufferLike> = new Uint8Array(0)
        let mime: string | null | undefined
        for (;;) {
          mime = fmp4CodecString(head)
          if (mime !== undefined || head.length >= MAX_INIT_SCAN) break
          const chunk = await reader.read()
          if (chunk.done) break
          if (chunk.value) head = concat(head, chunk.value)
        }
        if (!isOpen()) return
        if (mime === null && head.length > 0) {
          mime = await parseCodecWithMp4Box(head)
          if (!isOpen()) return
        }
        const finalMime = typeof mime === 'string' ? mime : 'video/mp4'
        if (!MediaSource.isTypeSupported(finalMime)) {
          this.fail(new Error(`browser cannot play ${finalMime}`))
          return
        }

        if (sb === null) {
          if (!isOpen()) return
          try {
            sb = ms.addSourceBuffer(finalMime)
            currentMime = finalMime
          } catch (e) {
            this.fail(e)
            return
          }
          sb.addEventListener('updateend', () => {
            if (!evict(false)) pump()
            notifyWaiters()
            if (queue.length === 0 && streamDone && (sb === null || !sb.updating)) finish()
          })
          sb.addEventListener('error', () => this.fail(new Error('source buffer error')))
          if (head.length > 0) enqueue(sanitizer.push(head))
          pump()
          video.play().catch((e) => this.fail(e))
        } else {
          await waitIdle()
          if (!hasBuffer()) return
          try {
            // Reset WebKit's MSE parser state (PARSING_MEDIA_SEGMENT -> WAITING_FOR_SEGMENT)
            // before mutating timestampOffset / changeType across independent fMP4 windows.
            sb.abort()
            if (sb.updating) await waitIdle()
            if (!hasBuffer()) return
            if (finalMime !== currentMime && typeof (sb as SourceBuffer & { changeType?: (t: string) => void }).changeType === 'function') {
              ;(sb as SourceBuffer & { changeType: (t: string) => void }).changeType(finalMime)
              currentMime = finalMime
            }
            const end = sb.buffered.length > 0 ? sb.buffered.end(sb.buffered.length - 1) : 0
            sb.timestampOffset = end
          } catch (e) {
            this.fail(e)
            return
          }
          if (head.length > 0) enqueue(sanitizer.push(head))
          pump()
        }

        for (;;) {
          if (!isOpen()) return
          const chunk = await reader.read()
          if (!isOpen()) return
          if (chunk.done) break
          if (chunk.value) {
            enqueue(sanitizer.push(chunk.value))
            pump()
          }
          while (overBuffer()) {
            await waitNextUpdate()
          }
        }
        enqueue(sanitizer.flush())
        pump()
      }

      streamDone = true
      await waitIdle()
      if (queue.length === 0 && (sb === null || !sb.updating)) finish()
    } catch (e) {
      if (!this.disposed) this.fail(e)
    }
  }

  fail(e: unknown): void {
    if (this.disposed || this.ended) return
    const detail = e instanceof Error ? e.message : String(e)
    if (this.controller.signal.aborted) return
    if (/play\(\) request was interrupted|AbortError/i.test(detail)) return
    this.onState('error', detail)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.controller.abort()
    const video = this.video
    if (this.onPlaying !== null) video.removeEventListener('playing', this.onPlaying)
    if (this.onNativeEnded !== null) video.removeEventListener('ended', this.onNativeEnded)
    if (this.onVideoError !== null) video.removeEventListener('error', this.onVideoError)
    this.onPlaying = null
    this.onNativeEnded = null
    this.onVideoError = null
    video.removeAttribute('src')
    video.load()
    if (this.objectUrl !== null) {
      URL.revokeObjectURL(this.objectUrl)
      this.objectUrl = null
    }
  }
}
