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
  filesystem?: string
  totalBytes: number
  usedBytes: number
  freeBytes: number
  usagePercent: number
}

export interface NetworkInterfaceMetrics {
  iface: string
  rxBytesPerSec: number
  txBytesPerSec: number
  totalRxBytes: number
  totalTxBytes: number
}

export interface DiskIoMetrics {
  readBytesPerSec: number
  writeBytesPerSec: number
  readOpsPerSec: number
  writeOpsPerSec: number
}

export interface TcpConnectionStats {
  established: number
  listen: number
  timeWait: number
  closeWait: number
  total: number
}

export interface GpuMetrics {
  index: number
  name: string
  vendor: string
  utilizationPercent?: number
  memoryUsedMb?: number
  memoryTotalMb?: number
  temperatureC?: number
  encoderPercent?: number
  decoderPercent?: number
}

export interface ProcessEntry {
  pid: number
  name: string
  cpuPercent: number
  memPercent: number
  rssKb: number
  command: string
}

export interface ListeningPortEntry {
  protocol: string
  address: string
  port: number
  pid?: number
  process?: string
}

export interface ContainerEntry {
  id: string
  name: string
  image: string
  state: string
  status: string
  cpuPercent?: number
  memUsage?: string
}

export interface ServiceEntry {
  name: string
  manager: 'systemd' | 'launchd'
  status: string
  subState?: string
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
  network?: NetworkInterfaceMetrics[]
  diskIo?: DiskIoMetrics
  tcp?: TcpConnectionStats
  gpus?: GpuMetrics[]
  topProcesses?: ProcessEntry[]
  listeningPorts?: ListeningPortEntry[]
  containers?: ContainerEntry[]
  services?: ServiceEntry[]
}

export interface MetricsBufferOptions {
  /** Maximum samples retained per node (default: 720, e.g. 1h at 5s cadence). */
  maxSamplesPerNode?: number
}

export class MetricsRingBuffer {
  private readonly maxSamplesPerNode: number
  private readonly store = new Map<string, NodeMetricSample[]>()

  constructor(options: MetricsBufferOptions = {}) {
    this.maxSamplesPerNode = Math.max(1, options.maxSamplesPerNode ?? 720)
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
