// @mediabase/ops-agent — cross-platform host metrics collector & pluggable product probe API.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { promisify } from 'node:util'
import type {
  CpuMetrics,
  DiskMetrics,
  MemoryMetrics,
  NodeMetricSample,
  ProbeReading,
} from '../../ops-core/src/metrics.js'

const execFileAsync = promisify(execFile)

/**
 * Product-extensible metric probe interface.
 * Any mediabase product (e.g. xmedia) can register custom probes without touching base code.
 */
export interface OpsMetricProbe {
  readonly name: string
  collect(): Promise<Record<string, number | string | boolean>> | Record<string, number | string | boolean>
}

interface CpuTickSnapshot {
  idle: number
  total: number
}

function readCpuTicks(): CpuTickSnapshot {
  const cpus = os.cpus()
  let idle = 0
  let total = 0
  for (const cpu of cpus) {
    idle += cpu.times.idle
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle
  }
  return { idle, total }
}

function readDiskUsage(mounts: readonly string[]): DiskMetrics[] {
  const out: DiskMetrics[] = []
  for (const mount of mounts) {
    try {
      const stat = fs.statfsSync(mount)
      const totalBytes = Number(stat.blocks) * Number(stat.bsize)
      const freeBytes = Number(stat.bavail) * Number(stat.bsize)
      const usedBytes = Math.max(0, totalBytes - freeBytes)
      const usagePercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0
      out.push({ mount, totalBytes, usedBytes, freeBytes, usagePercent })
    } catch {
      // skip inaccessible mount
    }
  }
  return out
}

export interface MetricsCollectorOptions {
  nodeId: string
  mounts?: string[]
  probes?: OpsMetricProbe[]
}

/**
 * Parse macOS `vm_stat` output into real used memory (active + wired + compressed),
 * excluding reclaimable inactive/speculative/purgeable cache pages that `os.freemem()`
 * omits on Darwin. Returns null if the output cannot be parsed.
 */
export function parseDarwinVmStat(stdout: string, totalBytes: number): MemoryMetrics | null {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null
  const pageSizeMatch = /page size of\s+(\d+)\s+bytes/i.exec(stdout)
  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null

  const readPages = (label: string): number | null => {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`^${escaped}:\\s+(\\d+)\\.?$`, 'm')
    const m = re.exec(stdout)
    return m ? Number(m[1]) : null
  }

  const active = readPages('Pages active')
  const wired = readPages('Pages wired down')
  const compressed = readPages('Pages occupied by compressor') ?? 0
  if (active === null || wired === null) return null

  const rawUsedBytes = (active + wired + compressed) * pageSize
  const usedBytes = Math.max(0, Math.min(totalBytes, rawUsedBytes))
  const freeBytes = Math.max(0, totalBytes - usedBytes)
  const usagePercent = Math.round((usedBytes / totalBytes) * 1000) / 10
  return { totalBytes, usedBytes, freeBytes, usagePercent }
}

async function readMemoryMetrics(): Promise<MemoryMetrics> {
  const totalBytes = os.totalmem()
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('vm_stat', [], { timeout: 2000 })
      const parsed = parseDarwinVmStat(stdout, totalBytes)
      if (parsed) return parsed
    } catch {
      // fallback to os.freemem() below
    }
  }
  const freeBytes = os.freemem()
  const usedBytes = Math.max(0, totalBytes - freeBytes)
  const usagePercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0
  return { totalBytes, usedBytes, freeBytes, usagePercent }
}

export class MetricsCollector {
  private readonly nodeId: string
  private readonly mounts: string[]
  private readonly probes = new Map<string, OpsMetricProbe>()
  private prevCpu: CpuTickSnapshot | null = null

  constructor(options: MetricsCollectorOptions) {
    this.nodeId = options.nodeId
    this.mounts = options.mounts && options.mounts.length > 0 ? options.mounts : ['/']
    if (options.probes) {
      for (const probe of options.probes) {
        this.probes.set(probe.name, probe)
      }
    }
  }

  registerProbe(probe: OpsMetricProbe): () => void {
    this.probes.set(probe.name, probe)
    return () => {
      if (this.probes.get(probe.name) === probe) {
        this.probes.delete(probe.name)
      }
    }
  }

  async collect(): Promise<NodeMetricSample> {
    const nowCpu = readCpuTicks()
    let cpuPercent = 0
    if (this.prevCpu) {
      const idleDelta = nowCpu.idle - this.prevCpu.idle
      const totalDelta = nowCpu.total - this.prevCpu.total
      if (totalDelta > 0) {
        cpuPercent = Math.round(((totalDelta - idleDelta) / totalDelta) * 1000) / 10
      }
    }
    this.prevCpu = nowCpu

    const load = os.loadavg()
    const cpu: CpuMetrics = {
      usagePercent: Math.max(0, Math.min(100, cpuPercent)),
      cores: os.cpus().length,
      loadAvg1m: Math.round((load[0] ?? 0) * 100) / 100,
      loadAvg5m: Math.round((load[1] ?? 0) * 100) / 100,
      loadAvg15m: Math.round((load[2] ?? 0) * 100) / 100,
    }

    const memory = await readMemoryMetrics()

    const disks = readDiskUsage(this.mounts)

    const probeResults: ProbeReading[] = []
    for (const probe of this.probes.values()) {
      try {
        const metrics = await probe.collect()
        probeResults.push({ probe: probe.name, ok: true, metrics })
      } catch (err) {
        probeResults.push({
          probe: probe.name,
          ok: false,
          metrics: {},
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    return {
      nodeId: this.nodeId,
      ts: Date.now(),
      uptimeSec: Math.floor(os.uptime()),
      cpu,
      memory,
      disks,
      probes: probeResults,
    }
  }
}

/**
 * Built-in generic process resource probe: counts matching processes and aggregates
 * their CPU% and RSS memory (KB) across Linux & macOS via `ps`.
 * Products can instantiate e.g. `createProcessProbe('media-engine', ['xmedia-bridge', 'ffmpeg', 'mediamtx'])`.
 */
export function createProcessProbe(name: string, processKeywords: readonly string[]): OpsMetricProbe {
  const lowered = processKeywords.map((k) => k.toLowerCase()).filter((k) => k.length > 0)
  return {
    name,
    async collect() {
      if (lowered.length === 0) {
        return { matchedCount: 0, cpuPercent: 0, rssKb: 0 }
      }
      const { stdout } = await execFileAsync('ps', ['-eo', 'pcpu=,rss=,comm='], { timeout: 3000 })
      let matchedCount = 0
      let cpuPercent = 0
      let rssKb = 0
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const parts = trimmed.split(/\s+/)
        if (parts.length < 3) continue
        const pcpu = Number(parts[0])
        const rss = Number(parts[1])
        const comm = parts.slice(2).join(' ').toLowerCase()
        if (lowered.some((kw) => comm.includes(kw))) {
          matchedCount += 1
          if (Number.isFinite(pcpu)) cpuPercent += pcpu
          if (Number.isFinite(rss)) rssKb += rss
        }
      }
      return {
        matchedCount,
        cpuPercent: Math.round(cpuPercent * 10) / 10,
        rssKb,
      }
    },
  }
}
