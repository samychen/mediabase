// @mediabase/ops-core — bounded per-node time-series metrics ring buffer,
// time-window downsampling, snapshot persistence, and Prometheus exposition export.

import fs from 'node:fs'
import path from 'node:path'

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
  /** Maximum samples retained per node (default: 2880, e.g. 4h at 5s cadence). */
  maxSamplesPerNode?: number
}

export class MetricsRingBuffer {
  private readonly maxSamplesPerNode: number
  private readonly store = new Map<string, NodeMetricSample[]>()

  constructor(options: MetricsBufferOptions = {}) {
    this.maxSamplesPerNode = Math.max(1, options.maxSamplesPerNode ?? 2880)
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

  /**
   * Query samples within the trailing `windowMs` time window, evenly downsampled
   * to at most `maxPoints` samples for smooth UI charting.
   */
  historyRange(nodeId: string, windowMs: number, maxPoints = 120): NodeMetricSample[] {
    const list = this.store.get(nodeId)
    if (!list || list.length === 0) return []
    const cutoff = Date.now() - Math.max(10_000, windowMs)
    const filtered = list.filter((s) => s.ts >= cutoff)
    if (filtered.length <= maxPoints) return filtered
    const out: NodeMetricSample[] = []
    const step = (filtered.length - 1) / (maxPoints - 1)
    for (let i = 0; i < maxPoints; i++) {
      out.push(filtered[Math.round(i * step)]!)
    }
    return out
  }

  saveSnapshot(filePath: string, maxPerNode = 180): void {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      const data: Record<string, NodeMetricSample[]> = {}
      for (const [nodeId, list] of this.store.entries()) {
        data[nodeId] = list.slice(-maxPerNode)
      }
      fs.writeFileSync(filePath, JSON.stringify({ version: 1, savedAt: Date.now(), data }), 'utf8')
    } catch {
      // ignore snapshot write failures
    }
  }

  loadSnapshot(filePath: string): void {
    try {
      if (!fs.existsSync(filePath)) return
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
        data?: Record<string, NodeMetricSample[]>
      }
      if (!parsed.data || typeof parsed.data !== 'object') return
      for (const [nodeId, samples] of Object.entries(parsed.data)) {
        if (!Array.isArray(samples)) continue
        for (const s of samples) {
          if (s && s.nodeId === nodeId && typeof s.ts === 'number') {
            this.push(s)
          }
        }
      }
    } catch {
      // ignore corrupted snapshot
    }
  }

  clearNode(nodeId: string): void {
    this.store.delete(nodeId)
  }

  nodeCount(): number {
    return this.store.size
  }
}

function escapePromLabel(v: string): string {
  return v.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')
}

/**
 * Render current fleet metrics, synthetic checks, and firing alert counts in
 * standard Prometheus text exposition format (0.0.4).
 */
export function renderPrometheusMetrics(input: {
  latestByNode: Record<string, NodeMetricSample>
  firingAlertsCount: number
  syntheticResults?: Array<{ id: string; name: string; type: string; ok: boolean; latencyMs: number; sslDaysRemaining?: number }>
}): string {
  const lines: string[] = []
  lines.push('# HELP mediabase_ops_alerts_firing Number of currently firing ops alerts')
  lines.push('# TYPE mediabase_ops_alerts_firing gauge')
  lines.push(`mediabase_ops_alerts_firing ${input.firingAlertsCount}`)

  lines.push('# HELP mediabase_node_cpu_usage_percent Node CPU utilization percentage')
  lines.push('# TYPE mediabase_node_cpu_usage_percent gauge')
  lines.push('# HELP mediabase_node_memory_usage_percent Node memory utilization percentage')
  lines.push('# TYPE mediabase_node_memory_usage_percent gauge')
  lines.push('# HELP mediabase_node_disk_usage_percent Node filesystem utilization percentage')
  lines.push('# TYPE mediabase_node_disk_usage_percent gauge')
  lines.push('# HELP mediabase_node_network_rx_bytes_per_sec Node aggregate network receive rate in bytes/s')
  lines.push('# TYPE mediabase_node_network_rx_bytes_per_sec gauge')
  lines.push('# HELP mediabase_node_network_tx_bytes_per_sec Node aggregate network transmit rate in bytes/s')
  lines.push('# TYPE mediabase_node_network_tx_bytes_per_sec gauge')

  for (const [nodeId, m] of Object.entries(input.latestByNode)) {
    const n = escapePromLabel(nodeId)
    lines.push(`mediabase_node_cpu_usage_percent{node="${n}"} ${m.cpu.usagePercent}`)
    lines.push(`mediabase_node_memory_usage_percent{node="${n}"} ${m.memory.usagePercent}`)
    for (const d of m.disks) {
      lines.push(`mediabase_node_disk_usage_percent{node="${n}",mount="${escapePromLabel(d.mount)}"} ${d.usagePercent}`)
    }
    if (m.network && m.network.length > 0) {
      const rx = m.network.reduce((s, i) => s + i.rxBytesPerSec, 0)
      const tx = m.network.reduce((s, i) => s + i.txBytesPerSec, 0)
      lines.push(`mediabase_node_network_rx_bytes_per_sec{node="${n}"} ${rx}`)
      lines.push(`mediabase_node_network_tx_bytes_per_sec{node="${n}"} ${tx}`)
    }
    if (m.gpus) {
      for (const g of m.gpus) {
        if (g.utilizationPercent !== undefined) {
          lines.push(
            `mediabase_node_gpu_utilization_percent{node="${n}",gpu="${g.index}",name="${escapePromLabel(g.name)}"} ${g.utilizationPercent}`,
          )
        }
        if (g.temperatureC !== undefined) {
          lines.push(
            `mediabase_node_gpu_temperature_celsius{node="${n}",gpu="${g.index}",name="${escapePromLabel(g.name)}"} ${g.temperatureC}`,
          )
        }
      }
    }
  }

  if (input.syntheticResults && input.syntheticResults.length > 0) {
    lines.push('# HELP mediabase_synthetic_up Synthetic probe health (1=ok, 0=fail)')
    lines.push('# TYPE mediabase_synthetic_up gauge')
    lines.push('# HELP mediabase_synthetic_latency_ms Synthetic probe latency in milliseconds')
    lines.push('# TYPE mediabase_synthetic_latency_ms gauge')
    for (const r of input.syntheticResults) {
      const lbl = `id="${escapePromLabel(r.id)}",name="${escapePromLabel(r.name)}",type="${escapePromLabel(r.type)}"`
      lines.push(`mediabase_synthetic_up{${lbl}} ${r.ok ? 1 : 0}`)
      lines.push(`mediabase_synthetic_latency_ms{${lbl}} ${r.latencyMs}`)
      if (r.sslDaysRemaining !== undefined) {
        lines.push(`mediabase_synthetic_ssl_days_remaining{${lbl}} ${r.sslDaysRemaining}`)
      }
    }
  }

  return `${lines.join('\n')}\n`
}
