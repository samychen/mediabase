// Pure Media Asset Management (MAM) & Clip Library helpers:
// clip filtering, tag aggregation, waveform downsampling, and FFmpeg 9:16 / 1:1 smart-crop export builders.

export type ClipAspect = '16:9' | '9:16' | '1:1'
export type MamSortKey = 'newest' | 'duration' | 'rating'

export interface MamClip {
  id: string
  title: string
  path: string
  sourceStream: string
  startSec: number
  endSec: number
  durationSec: number
  createdAt: string
  tags: string[]
  rating: number // 0..5
  notes: string
  previewUrl?: string
}

export interface MamFilterCriteria {
  query?: string
  tag?: string
  minRating?: number
  sortBy?: MamSortKey
}

export function filterMamClips(
  clips: readonly MamClip[],
  criteria: MamFilterCriteria = {},
): MamClip[] {
  const q = (criteria.query ?? '').trim().toLowerCase()
  const tag = (criteria.tag ?? '').trim().toLowerCase()
  const minRating = criteria.minRating ?? 0
  const sortBy = criteria.sortBy ?? 'newest'

  const filtered = clips.filter((c) => {
    if (c.rating < minRating) return false
    if (tag && !c.tags.some((t) => t.toLowerCase() === tag)) return false
    if (q) {
      const hay = `${c.title} ${c.path} ${c.sourceStream} ${c.notes} ${c.tags.join(' ')}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  return [...filtered].sort((a, b) => {
    if (sortBy === 'duration') return b.durationSec - a.durationSec
    if (sortBy === 'rating') return b.rating - a.rating || b.createdAt.localeCompare(a.createdAt)
    return b.createdAt.localeCompare(a.createdAt)
  })
}

export function collectMamTags(clips: readonly MamClip[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>()
  for (const c of clips) {
    for (const raw of c.tags) {
      const t = raw.trim()
      if (!t) continue
      counts.set(t, (counts.get(t) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

export function parseTagInput(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(/[,，\s]+/)) {
    const t = part.trim()
    if (!t) continue
    const key = t.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(t)
  }
  return out
}

export function deriveAspectExportPath(inputPath: string, aspect: ClipAspect): string {
  const trimmed = inputPath.trim()
  if (!trimmed) return ''
  const suffix = aspect === '9:16' ? '.9x16.mp4' : aspect === '1:1' ? '.1x1.mp4' : '.16x9.mp4'
  const dot = trimmed.lastIndexOf('.')
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (dot > slash) return `${trimmed.slice(0, dot)}${suffix}`
  return `${trimmed}${suffix}`
}

/**
 * Generates an FFmpeg `-vf` smart-crop filter string for vertical (9:16),
 * square (1:1), or horizontal (16:9) social/broadcast delivery.
 * `focusX` in `[0, 1]` controls the horizontal crop center (0 = left, 0.5 = center, 1 = right).
 */
export function buildVerticalCropFilter(
  aspect: ClipAspect,
  focusX = 0.5,
  targetWidth?: number,
  targetHeight?: number,
): string {
  const fx = Math.min(1, Math.max(0, Number.isFinite(focusX) ? focusX : 0.5))
  const fxStr = fx.toFixed(3)

  if (aspect === '9:16') {
    const w = targetWidth ?? 1080
    const h = targetHeight ?? 1920
    return `crop=ih*9/16:ih:(iw-ih*9/16)*${fxStr}:0,scale=${w}:${h}:flags=lanczos,setsar=1`
  }

  if (aspect === '1:1') {
    const w = targetWidth ?? 1080
    const h = targetHeight ?? 1080
    return `crop=min(iw\\,ih):min(iw\\,ih):(iw-min(iw\\,ih))*${fxStr}:(ih-min(iw\\,ih))/2,scale=${w}:${h}:flags=lanczos,setsar=1`
  }

  const w = targetWidth ?? 1920
  const h = targetHeight ?? 1080
  return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`
}

export interface ClipExportOptions {
  aspect: ClipAspect
  focusX?: number
  inSec?: number
  outSec?: number
  outputPath?: string
  lossless?: boolean
  uhd4k?: boolean
}

export function mapAspectToClipPreset(
  aspect: ClipAspect,
  lossless = false,
  uhd4k = false,
): 'lossless' | 'archive_1080p' | 'archive_4k' | 'social_9x16' {
  if (aspect === '9:16') return 'social_9x16'
  if (lossless && aspect === '16:9') return 'lossless'
  if (uhd4k && aspect === '16:9') return 'archive_4k'
  return 'archive_1080p'
}

/**
 * Builds params conforming strictly to host `xmedia.clip.export` (`ClipExportParamsS`).
 */
export function buildClipExportParams(
  clip: MamClip,
  opts: ClipExportOptions,
): Record<string, unknown> {
  const inSec = Math.max(0, opts.inSec ?? clip.startSec)
  const rawOut = opts.outSec ?? clip.endSec
  const durationSec = rawOut > inSec ? Number((rawOut - inSec).toFixed(3)) : Math.max(1, clip.durationSec)
  const rawOutput = (opts.outputPath ?? '').trim() || deriveAspectExportPath(clip.path, opts.aspect)
  const output = rawOutput.startsWith('/') ? rawOutput : `/tmp/xmedia-clips/${rawOutput.replace(/^\.?\//, '')}`
  const preset = mapAspectToClipPreset(opts.aspect, opts.lossless === true, opts.uhd4k === true)

  const base: Record<string, unknown> = {
    jobId: `mam-export-${Date.now()}`,
    output,
    preset,
    startSec: Number(inSec.toFixed(3)),
    durationSec,
  }
  if (clip.previewUrl && /^https?:\/\//i.test(clip.previewUrl)) {
    base['inputs'] = [clip.previewUrl]
  } else if (clip.id.startsWith('mtx-') && clip.sourceStream && clip.createdAt) {
    base['clips'] = [
      {
        path: clip.sourceStream,
        startIso: clip.createdAt,
        durationSec,
      },
    ]
  } else {
    base['inputs'] = [clip.path]
  }
  return base
}

/**
 * Builds params conforming strictly to host `mediamtx.replay.playlist.add`.
 */
export function buildMamReplayPayload(
  clip: MamClip,
  inSec: number,
  outSec: number,
  speed = 0.5,
): Record<string, unknown> {
  const startMs = Math.max(0, Math.round(inSec * 1000))
  const durationSec = Math.max(1, Number(Math.max(1, outSec - inSec).toFixed(2)))
  return {
    title: clip.title,
    path: clip.sourceStream || 'cam1',
    ...(clip.id.startsWith('mtx-') && clip.createdAt ? { startIso: clip.createdAt } : {}),
    startMs,
    durationSec,
    speed,
    tag: clip.tags[0] ?? 'MAM',
    ...(clip.previewUrl ? { url: clip.previewUrl } : {}),
    addedBy: 'MAM',
  }
}

/**
 * Downsamples a PCM audio buffer into `buckets` normalized `[0, 1]` peak values
 * for canvas waveform rendering.
 */
export function downsampleWaveform(samples: ArrayLike<number>, buckets = 80): number[] {
  const count = Math.max(8, Math.min(512, Math.floor(buckets)))
  if (samples.length === 0) return new Array<number>(count).fill(0)
  const step = Math.max(1, Math.floor(samples.length / count))
  const out: number[] = []
  let globalMax = 1e-6
  for (let b = 0; b < count; b += 1) {
    const start = b * step
    const end = Math.min(samples.length, start + step)
    let peak = 0
    for (let i = start; i < end; i += 1) {
      const v = Math.abs(samples[i] ?? 0)
      if (v > peak) peak = v
    }
    if (peak > globalMax) globalMax = peak
    out.push(peak)
  }
  return out.map((v) => Number((v / globalMax).toFixed(3)))
}

/**
 * Deterministic preview waveform envelope when audio PCM is not yet decoded.
 */
export function buildSyntheticWaveform(seed: string, buckets = 80): number[] {
  const count = Math.max(8, Math.min(512, Math.floor(buckets)))
  let h = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const out: number[] = []
  for (let i = 0; i < count; i += 1) {
    h = Math.imul(h ^ (i + 1), 1664525) + 1013904223
    const base = ((h >>> 0) % 1000) / 1000
    const env = 0.25 + 0.75 * Math.sin((Math.PI * (i + 0.5)) / count)
    out.push(Number((0.12 + 0.88 * base * env).toFixed(3)))
  }
  return out
}
