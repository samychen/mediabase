// @mediabase/ops-core — bounded per-node time-series metrics ring buffer.

export interface CpuMetrics {
  usagePercent: number
  cores: number
  loadAvg1m: number
  loadAvg5m: number
  loadAvg15m: number
}

export interface MemoryMetrics {
  totalBytes: number
  usedBytes: number
  freeBytes: number
  usagePercent: number
}

export interface DiskMetrics {
  mount: string
  totalBytes: number
  usedBytes: number
  freeBytes: number
  usagePercent: number
}

export interface ProbeReading {
  probe: string
  ok: boolean
  metrics: Record<string, number | string | boolean>
  error?: string
}

export interface NodeMetricSample {
  nodeId: string
  ts: number
  uptimeSec: number
  cpu: CpuMetrics
  memory: MemoryMetrics
  disks: DiskMetrics[]
  probes: ProbeReading[]
}

export interface MetricsBufferOptions {
  /** Maximum samples retained per node (default: 360, e.g. 30m at 5s cadence). */
  maxSamplesPerNode?: number
}

export class MetricsRingBuffer {
  private readonly maxSamplesPerNode: number
  private readonly store = new Map<string, NodeMetricSample[]>()

  constructor(options: MetricsBufferOptions = {}) {
    this.maxSamplesPerNode = Math.max(1, options.maxSamplesPerNode ?? 360)
  }

  push(sample: NodeMetricSample): void {
    let list = this.store.get(sample.nodeId)
    if (!list) {
      list = []
      this.store.set(sample.nodeId, list)
    }
    list.push(sample)
    if (list.length > this.maxSamplesPerNode) {
      list.splice(0, list.length - this.maxSamplesPerNode)
    }
  }

  latest(nodeId: string): NodeMetricSample | undefined {
    const list = this.store.get(nodeId)
    if (!list || list.length === 0) return undefined
    return list[list.length - 1]
  }

  latestAll(): Record<string, NodeMetricSample> {
    const out: Record<string, NodeMetricSample> = {}
    for (const [nodeId, list] of this.store.entries()) {
      const last = list[list.length - 1]
      if (last) out[nodeId] = last
    }
    return out
  }

  history(nodeId: string, limit = 60): NodeMetricSample[] {
    const list = this.store.get(nodeId)
    if (!list || list.length === 0) return []
    const count = Math.max(1, Math.min(limit, list.length))
    return list.slice(list.length - count)
  }

  clearNode(nodeId: string): void {
    this.store.delete(nodeId)
  }

  nodeCount(): number {
    return this.store.size
  }
}
