// Pure stream health & bitrate jitter helpers for the MediaMTX stream console.

export type StreamHealthLevel = 'ok' | 'warn' | 'crit' | 'idle'

export interface StreamHealthSummary {
  level: StreamHealthLevel
  label: string
  jitterPct: number
  avgBps: number
  detail: string
}

export interface PathHealthInput {
  ready?: boolean
  inboundBps?: number
  droppedFrames?: number
  tracksCount?: number
}

/**
 * Sliding-window bitrate jitter tracker per stream path.
 * Uses relative peak-to-peak spread ((max - min) / avg * 100) over recent samples.
 */
export class BitrateTracker {
  private readonly maxSamples: number
  private readonly history = new Map<string, number[]>()

  constructor(maxSamples = 8) {
    this.maxSamples = Math.max(2, Math.floor(maxSamples))
  }

  push(path: string, bps: number): { avgBps: number; jitterPct: number; samples: number } {
    const safe = Number.isFinite(bps) && bps > 0 ? bps : 0
    const arr = this.history.get(path) ?? []
    arr.push(safe)
    if (arr.length > this.maxSamples) arr.shift()
    this.history.set(path, arr)
    return this.stats(path)
  }

  stats(path: string): { avgBps: number; jitterPct: number; samples: number } {
    const arr = this.history.get(path) ?? []
    if (arr.length === 0) return { avgBps: 0, jitterPct: 0, samples: 0 }
    let sum = 0
    let min = Infinity
    let max = -Infinity
    for (const v of arr) {
      sum += v
      if (v < min) min = v
      if (v > max) max = v
    }
    const avgBps = sum / arr.length
    const jitterPct = avgBps > 0 && arr.length >= 2
      ? Math.round(((max - min) / avgBps) * 1000) / 10
      : 0
    return { avgBps: Math.round(avgBps), jitterPct, samples: arr.length }
  }

  prune(livePaths: ReadonlySet<string>): void {
    for (const key of Array.from(this.history.keys())) {
      if (!livePaths.has(key)) this.history.delete(key)
    }
  }
}

export function evaluatePathHealth(
  input: PathHealthInput,
  stats: { avgBps: number; jitterPct: number; samples: number },
): StreamHealthSummary {
  if (!input.ready) {
    return {
      level: 'idle',
      label: '离线',
      jitterPct: 0,
      avgBps: 0,
      detail: '无活跃发布者或首帧未到达',
    }
  }
  const drops = typeof input.droppedFrames === 'number' && input.droppedFrames > 0 ? input.droppedFrames : 0
  const bps = typeof input.inboundBps === 'number' && input.inboundBps > 0 ? input.inboundBps : 0

  if (drops > 5 || stats.jitterPct >= 45 || (stats.samples >= 3 && bps === 0 && stats.avgBps === 0)) {
    const reasons: string[] = []
    if (drops > 5) reasons.push(`丢帧 ${drops}`)
    if (stats.jitterPct >= 45) reasons.push(`码率抖动 ${stats.jitterPct}%`)
    if (bps === 0 && stats.avgBps === 0) reasons.push('无入流数据')
    return {
      level: 'crit',
      label: '告警',
      jitterPct: stats.jitterPct,
      avgBps: stats.avgBps,
      detail: reasons.join(' · ') || '流异常',
    }
  }

  if (drops > 0 || stats.jitterPct >= 20) {
    const reasons: string[] = []
    if (stats.jitterPct >= 20) reasons.push(`抖动 ${stats.jitterPct}%`)
    if (drops > 0) reasons.push(`丢帧 ${drops}`)
    return {
      level: 'warn',
      label: '抖动',
      jitterPct: stats.jitterPct,
      avgBps: stats.avgBps,
      detail: reasons.join(' · '),
    }
  }

  const tracksLabel = typeof input.tracksCount === 'number' && input.tracksCount > 0 ? `${input.tracksCount} 轨` : '正常'
  return {
    level: 'ok',
    label: '健康',
    jitterPct: stats.jitterPct,
    avgBps: stats.avgBps,
    detail: stats.samples >= 2 ? `抖动 ${stats.jitterPct}% · ${tracksLabel}` : `采样中 · ${tracksLabel}`,
  }
}

export function healthBadgeClass(level: StreamHealthLevel): string {
  if (level === 'ok') return 'done'
  if (level === 'warn') return 'pause'
  if (level === 'crit') return 'fail'
  return 'cancel'
}
