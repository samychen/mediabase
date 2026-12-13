// @mediabase/ops-agent — cross-platform host, hardware, container, service & probe metrics collector.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { promisify } from 'node:util'
import type {
  ContainerEntry,
  CpuMetrics,
  DiskIoMetrics,
  DiskMetrics,
  GpuMetrics,
  ListeningPortEntry,
  MemoryMetrics,
  NetworkInterfaceMetrics,
  NodeMetricSample,
  ProbeReading,
  ProcessEntry,
  ServiceEntry,
  TcpConnectionStats,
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

interface NetByteSnapshot {
  ts: number
  counters: Map<string, { rxBytes: number; txBytes: number }>
}

interface DiskIoSnapshot {
  ts: number
  readBytes: number
  writeBytes: number
  readOps: number
  writeOps: number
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

function readDiskUsageFallback(mounts: readonly string[]): DiskMetrics[] {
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

const IGNORED_FS_PREFIXES = [
  'devfs',
  'map ',
  'tmpfs',
  'devtmpfs',
  'overlay',
  'squashfs',
  'proc',
  'sysfs',
  'cgroup',
  'nsfs',
  'udev',
  'shm',
]

const IGNORED_MOUNT_PREFIXES = [
  '/dev',
  '/proc',
  '/sys',
  '/run',
  '/snap',
  '/System/Volumes/VM',
  '/System/Volumes/Preboot',
  '/System/Volumes/Update',
  '/System/Volumes/xarts',
  '/System/Volumes/iSCPreboot',
  '/System/Volumes/Hardware',
  '/private/var/vm',
]

/**
 * Parse POSIX `df -kP` output into real mounted filesystems (excluding virtual/pseudo mounts).
 */
export function parseDfOutput(stdout: string): DiskMetrics[] {
  const seenMounts = new Set<string>()
  const out: DiskMetrics[] = []
  const lines = stdout.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]?.trim()
    if (!line) continue
    const parts = line.split(/\s+/)
    if (parts.length < 6) continue
    const filesystem = parts[0]!
    const totalKb = Number(parts[1])
    const usedKb = Number(parts[2])
    const availKb = Number(parts[3])
    const mount = parts.slice(5).join(' ')
    if (!Number.isFinite(totalKb) || totalKb <= 0) continue
    if (IGNORED_FS_PREFIXES.some((p) => filesystem.toLowerCase().startsWith(p))) continue
    if (IGNORED_MOUNT_PREFIXES.some((p) => mount === p || mount.startsWith(`${p}/`))) continue
    if (seenMounts.has(mount)) continue
    seenMounts.add(mount)

    const totalBytes = totalKb * 1024
    const freeBytes = Math.max(0, availKb * 1024)
    const usedBytes = Number.isFinite(usedKb) ? Math.max(0, usedKb * 1024) : Math.max(0, totalBytes - freeBytes)
    const usagePercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0
    out.push({ mount, filesystem, totalBytes, usedBytes, freeBytes, usagePercent })
  }
  return out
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

/**
 * Parse Linux `/proc/net/dev` into per-interface cumulative byte counters.
 */
export function parseLinuxProcNetDev(content: string): Map<string, { rxBytes: number; txBytes: number }> {
  const out = new Map<string, { rxBytes: number; txBytes: number }>()
  for (const line of content.split('\n')) {
    const idx = line.indexOf(':')
    if (idx < 0) continue
    const iface = line.slice(0, idx).trim()
    if (!iface || iface === 'lo') continue
    const nums = line
      .slice(idx + 1)
      .trim()
      .split(/\s+/)
    if (nums.length < 10) continue
    const rxBytes = Number(nums[0])
    const txBytes = Number(nums[8])
    if (Number.isFinite(rxBytes) && Number.isFinite(txBytes)) {
      out.set(iface, { rxBytes, txBytes })
    }
  }
  return out
}

/**
 * Parse macOS `netstat -ibn` into per-interface cumulative byte counters (Link rows).
 */
export function parseDarwinNetstatIbn(stdout: string): Map<string, { rxBytes: number; txBytes: number }> {
  const out = new Map<string, { rxBytes: number; txBytes: number }>()
  for (const line of stdout.split('\n')) {
    if (!line.includes('<Link#')) continue
    const parts = line.trim().split(/\s+/)
    if (parts.length < 10) continue
    const iface = parts[0]!
    if (!iface || iface.startsWith('lo') || iface.startsWith('gif') || iface.startsWith('stf')) continue
    // Format with Address: Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll
    // Format without Address: Name Mtu Network Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll
    const hasMac = parts.length >= 11 && (parts[3]!.includes(':') || parts[3] === '-')
    const ibytesIdx = hasMac ? 6 : 5
    const obytesIdx = hasMac ? 9 : 8
    const rxBytes = Number(parts[ibytesIdx])
    const txBytes = Number(parts[obytesIdx])
    if (Number.isFinite(rxBytes) && Number.isFinite(txBytes) && (rxBytes > 0 || txBytes > 0)) {
      const prev = out.get(iface)
      if (!prev || rxBytes + txBytes > prev.rxBytes + prev.txBytes) {
        out.set(iface, { rxBytes, txBytes })
      }
    }
  }
  return out
}

/**
 * Parse Linux `/proc/diskstats` into aggregate cumulative disk I/O counters (whole block devices).
 */
export function parseLinuxDiskStats(content: string): {
  readBytes: number
  writeBytes: number
  readOps: number
  writeOps: number
} {
  let readBytes = 0
  let writeBytes = 0
  let readOps = 0
  let writeOps = 0
  for (const line of content.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 14) continue
    const dev = parts[2]!
    // Count physical disks (sdX, vdX, xvdX, nvmeXnY), skip partitions & loop/ram
    if (/^(loop|ram|dm-)/.test(dev)) continue
    if (/^(sd|vd|xvd)[a-z]+\d+$/.test(dev)) continue
    if (/^nvme\d+n\d+p\d+$/.test(dev)) continue
    const rOps = Number(parts[3])
    const rSectors = Number(parts[5])
    const wOps = Number(parts[7])
    const wSectors = Number(parts[9])
    if (Number.isFinite(rOps)) readOps += rOps
    if (Number.isFinite(wOps)) writeOps += wOps
    if (Number.isFinite(rSectors)) readBytes += rSectors * 512
    if (Number.isFinite(wSectors)) writeBytes += wSectors * 512
  }
  return { readBytes, writeBytes, readOps, writeOps }
}

/**
 * Parse TCP socket states from `ss -tan` (Linux) or `netstat -an -p tcp` (macOS).
 */
export function parseTcpStates(stdout: string): TcpConnectionStats {
  let established = 0
  let listen = 0
  let timeWait = 0
  let closeWait = 0
  let total = 0
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim().toUpperCase()
    if (!line) continue
    if (line.includes('ESTABLISHED') || line.startsWith('ESTAB ')) {
      established++
      total++
    } else if (line.includes('LISTEN')) {
      listen++
      total++
    } else if (line.includes('TIME_WAIT') || line.includes('TIME-WAIT')) {
      timeWait++
      total++
    } else if (line.includes('CLOSE_WAIT') || line.includes('CLOSE-WAIT')) {
      closeWait++
      total++
    } else if (line.startsWith('TCP') || line.includes('SYN-') || line.includes('SYN_') || line.includes('FIN_')) {
      total++
    }
  }
  return { established, listen, timeWait, closeWait, total }
}

/**
 * Parse `nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,utilization.encoder,utilization.decoder --format=csv,noheader,nounits`.
 */
export function parseNvidiaSmiCsv(stdout: string): GpuMetrics[] {
  const out: GpuMetrics[] = []
  const parseNum = (s?: string): number | undefined => {
    if (!s) return undefined
    const v = Number(s.trim())
    return Number.isFinite(v) ? v : undefined
  }
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const cols = trimmed.split(',').map((c) => c.trim())
    if (cols.length < 5) continue
    const index = parseNum(cols[0]) ?? out.length
    const name = cols[1] || `GPU ${index}`
    const utilizationPercent = parseNum(cols[2])
    const memoryUsedMb = parseNum(cols[3])
    const memoryTotalMb = parseNum(cols[4])
    const temperatureC = parseNum(cols[5])
    const encoderPercent = parseNum(cols[6])
    const decoderPercent = parseNum(cols[7])
    out.push({
      index,
      name,
      vendor: 'nvidia',
      ...(utilizationPercent !== undefined ? { utilizationPercent } : {}),
      ...(memoryUsedMb !== undefined ? { memoryUsedMb } : {}),
      ...(memoryTotalMb !== undefined ? { memoryTotalMb } : {}),
      ...(temperatureC !== undefined ? { temperatureC } : {}),
      ...(encoderPercent !== undefined ? { encoderPercent } : {}),
      ...(decoderPercent !== undefined ? { decoderPercent } : {}),
    })
  }
  return out
}

/**
 * Parse `ps -eo pid=,pcpu=,pmem=,rss=,comm=` into sorted Top-N processes.
 */
export function parseTopProcesses(stdout: string, limit = 15): ProcessEntry[] {
  const entries: ProcessEntry[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split(/\s+/)
    if (parts.length < 5) continue
    const pid = Number(parts[0])
    const cpuPercent = Number(parts[1])
    const memPercent = Number(parts[2])
    const rssKb = Number(parts[3])
    const command = parts.slice(4).join(' ')
    if (!Number.isFinite(pid) || pid <= 0) continue
    const baseName = command.split('/').pop() || command
    entries.push({
      pid,
      name: baseName.slice(0, 48),
      cpuPercent: Number.isFinite(cpuPercent) ? Math.round(cpuPercent * 10) / 10 : 0,
      memPercent: Number.isFinite(memPercent) ? Math.round(memPercent * 10) / 10 : 0,
      rssKb: Number.isFinite(rssKb) ? rssKb : 0,
      command: command.slice(0, 120),
    })
  }
  entries.sort((a, b) => b.cpuPercent - a.cpuPercent || b.rssKb - a.rssKb)
  return entries.slice(0, Math.max(1, limit))
}

/**
 * Parse listening TCP/UDP ports from `ss -tulpn` (Linux) or `lsof -nP -iTCP -sTCP:LISTEN` (macOS).
 */
export function parseListeningPorts(stdout: string, platform: 'linux' | 'darwin'): ListeningPortEntry[] {
  const seen = new Set<string>()
  const out: ListeningPortEntry[] = []

  if (platform === 'darwin') {
    const lines = stdout.split('\n')
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]?.trim()
      if (!line) continue
      const parts = line.split(/\s+/)
      if (parts.length < 9) continue
      const proc = parts[0]!
      const pid = Number(parts[1])
      const nameCol = parts[8]!
      const colonIdx = nameCol.lastIndexOf(':')
      if (colonIdx < 0) continue
      const address = nameCol.slice(0, colonIdx)
      const port = Number(nameCol.slice(colonIdx + 1))
      if (!Number.isFinite(port) || port <= 0) continue
      const key = `tcp:${address}:${port}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        protocol: 'tcp',
        address,
        port,
        ...(Number.isFinite(pid) ? { pid } : {}),
        process: proc,
      })
    }
  } else {
    const lines = stdout.split('\n')
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]?.trim()
      if (!line) continue
      const parts = line.split(/\s+/)
      if (parts.length < 5) continue
      const protocol = parts[0]!.toLowerCase().startsWith('udp') ? 'udp' : 'tcp'
      const local = parts[4]!
      const colonIdx = local.lastIndexOf(':')
      if (colonIdx < 0) continue
      const address = local.slice(0, colonIdx)
      const port = Number(local.slice(colonIdx + 1))
      if (!Number.isFinite(port) || port <= 0) continue
      const procChunk = parts.slice(6).join(' ')
      const procMatch = /"([^"]+)",pid=(\d+)/.exec(procChunk)
      const key = `${protocol}:${address}:${port}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        protocol,
        address,
        port,
        ...(procMatch?.[2] ? { pid: Number(procMatch[2]) } : {}),
        ...(procMatch?.[1] ? { process: procMatch[1] } : {}),
      })
    }
  }

  out.sort((a, b) => a.port - b.port)
  return out.slice(0, 40)
}

/**
 * Parse `docker ps -a --format "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}"` output.
 */
export function parseDockerPs(stdout: string, statsMap?: Map<string, { cpuPercent: number; memUsage: string }>): ContainerEntry[] {
  const out: ContainerEntry[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [id, name, image, state, status] = trimmed.split('\t')
    if (!id || !name) continue
    const stat = statsMap?.get(id) ?? statsMap?.get(name)
    out.push({
      id: id.slice(0, 12),
      name,
      image: image ?? '',
      state: state ?? 'unknown',
      status: status ?? '',
      ...(stat ? { cpuPercent: stat.cpuPercent, memUsage: stat.memUsage } : {}),
    })
  }
  return out.slice(0, 40)
}

/**
 * Parse `systemctl list-units --type=service --no-pager --no-legend --plain` (Linux)
 * or `launchctl list` (macOS) into unified ServiceEntry items.
 */
export function parseServicesOutput(stdout: string, platform: 'linux' | 'darwin'): ServiceEntry[] {
  const out: ServiceEntry[] = []
  if (platform === 'linux') {
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const parts = trimmed.split(/\s+/)
      if (parts.length < 4) continue
      const name = parts[0]!.replace(/\.service$/, '')
      const active = parts[2]!
      const subState = parts[3]!
      out.push({ name, manager: 'systemd', status: active, subState })
    }
  } else {
    const lines = stdout.split('\n')
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]?.trim()
      if (!line) continue
      const parts = line.split(/\s+/)
      if (parts.length < 3) continue
      const pidCol = parts[0]!
      const exitCol = parts[1]!
      const label = parts[2]!
      // Skip noisy Apple internal daemons unless running user/third-party agents
      if (label.startsWith('com.apple.') && pidCol === '-') continue
      const running = pidCol !== '-' && Number.isFinite(Number(pidCol))
      out.push({
        name: label,
        manager: 'launchd',
        status: running ? 'active' : exitCol === '0' ? 'inactive' : 'failed',
        subState: running ? `pid=${pidCol}` : `exit=${exitCol}`,
      })
    }
  }
  // Prioritize failed/active non-apple services, cap at 30
  out.sort((a, b) => {
    const score = (s: ServiceEntry) => (s.status === 'failed' ? 0 : s.status === 'active' ? 1 : 2)
    return score(a) - score(b) || a.name.localeCompare(b.name)
  })
  return out.slice(0, 30)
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

async function readDisksAll(fallbackMounts: readonly string[]): Promise<DiskMetrics[]> {
  try {
    const { stdout } = await execFileAsync('df', ['-kP'], { timeout: 2500 })
    const parsed = parseDfOutput(stdout)
    if (parsed.length > 0) return parsed
  } catch {
    // fallback below
  }
  return readDiskUsageFallback(fallbackMounts)
}

async function readNetCounters(): Promise<Map<string, { rxBytes: number; txBytes: number }>> {
  try {
    if (process.platform === 'linux') {
      const content = await fs.promises.readFile('/proc/net/dev', 'utf8')
      return parseLinuxProcNetDev(content)
    }
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('netstat', ['-ibn'], { timeout: 2500 })
      return parseDarwinNetstatIbn(stdout)
    }
  } catch {
    // ignore
  }
  return new Map()
}

async function readDiskIoCounters(): Promise<{
  readBytes: number
  writeBytes: number
  readOps: number
  writeOps: number
} | null> {
  try {
    if (process.platform === 'linux') {
      const content = await fs.promises.readFile('/proc/diskstats', 'utf8')
      return parseLinuxDiskStats(content)
    }
  } catch {
    // ignore
  }
  return null
}

async function readTcpConnectionStats(): Promise<TcpConnectionStats | undefined> {
  try {
    if (process.platform === 'linux') {
      const { stdout } = await execFileAsync('ss', ['-tan'], { timeout: 2500 })
      return parseTcpStates(stdout)
    }
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('netstat', ['-an', '-p', 'tcp'], { timeout: 2500 })
      return parseTcpStates(stdout)
    }
  } catch {
    // ignore
  }
  return undefined
}

async function readTopProcesses(limit = 15): Promise<ProcessEntry[]> {
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,pcpu=,pmem=,rss=,comm='], {
      timeout: 3000,
      maxBuffer: 2 * 1024 * 1024,
    })
    return parseTopProcesses(stdout, limit)
  } catch {
    return []
  }
}

async function readListeningPorts(): Promise<ListeningPortEntry[]> {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], {
        timeout: 3000,
        maxBuffer: 1024 * 1024,
      })
      return parseListeningPorts(stdout, 'darwin')
    }
    if (process.platform === 'linux') {
      const { stdout } = await execFileAsync('ss', ['-tulpn'], {
        timeout: 3000,
        maxBuffer: 1024 * 1024,
      })
      return parseListeningPorts(stdout, 'linux')
    }
  } catch {
    // ignore
  }
  return []
}

async function readDockerContainers(): Promise<ContainerEntry[]> {
  try {
    const { stdout } = await execFileAsync(
      'docker',
      ['ps', '-a', '--format', '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}'],
      { timeout: 3000 },
    )
    if (!stdout.trim()) return []
    const statsMap = new Map<string, { cpuPercent: number; memUsage: string }>()
    try {
      const statsRes = await execFileAsync(
        'docker',
        ['stats', '--no-stream', '--format', '{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}'],
        { timeout: 3500 },
      )
      for (const line of statsRes.stdout.split('\n')) {
        const [id, cpuStr, memUsage] = line.trim().split('\t')
        if (!id) continue
        const cpuPercent = Number((cpuStr ?? '0').replace('%', ''))
        statsMap.set(id.slice(0, 12), {
          cpuPercent: Number.isFinite(cpuPercent) ? Math.round(cpuPercent * 10) / 10 : 0,
          memUsage: memUsage ?? '',
        })
      }
    } catch {
      // stats optional
    }
    return parseDockerPs(stdout, statsMap)
  } catch {
    return []
  }
}

async function readSystemServices(): Promise<ServiceEntry[]> {
  try {
    if (process.platform === 'linux') {
      const { stdout } = await execFileAsync(
        'systemctl',
        ['list-units', '--type=service', '--no-pager', '--no-legend', '--plain'],
        { timeout: 3000, maxBuffer: 1024 * 1024 },
      )
      return parseServicesOutput(stdout, 'linux')
    }
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('launchctl', ['list'], {
        timeout: 3000,
        maxBuffer: 1024 * 1024,
      })
      return parseServicesOutput(stdout, 'darwin')
    }
  } catch {
    // ignore
  }
  return []
}

export interface MetricsCollectorOptions {
  nodeId: string
  mounts?: string[]
  probes?: OpsMetricProbe[]
  /** Collect extended telemetry (net/diskIO/tcp/gpu/processes/ports/containers/services). Default: true. */
  extended?: boolean
}

export class MetricsCollector {
  private readonly nodeId: string
  private readonly mounts: string[]
  private readonly extended: boolean
  private readonly probes = new Map<string, OpsMetricProbe>()
  private prevCpu: CpuTickSnapshot | null = null
  private prevNet: NetByteSnapshot | null = null
  private prevDiskIo: DiskIoSnapshot | null = null
  private cachedDarwinGpus: GpuMetrics[] | null = null
  private nvidiaAvailable: boolean | null = null
  private cachedPorts: ListeningPortEntry[] = []
  private cachedContainers: ContainerEntry[] = []
  private cachedServices: ServiceEntry[] = []
  private tickCount = 0

  constructor(options: MetricsCollectorOptions) {
    this.nodeId = options.nodeId
    this.mounts = options.mounts && options.mounts.length > 0 ? options.mounts : ['/']
    this.extended = options.extended ?? true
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

  private async readGpuMetrics(): Promise<GpuMetrics[]> {
    if (this.nvidiaAvailable !== false) {
      try {
        const { stdout } = await execFileAsync(
          'nvidia-smi',
          [
            '--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,utilization.encoder,utilization.decoder',
            '--format=csv,noheader,nounits',
          ],
          { timeout: 2500 },
        )
        this.nvidiaAvailable = true
        const parsed = parseNvidiaSmiCsv(stdout)
        if (parsed.length > 0) return parsed
      } catch {
        // Fallback to simpler nvidia-smi query (some drivers omit encoder/decoder)
        try {
          const { stdout } = await execFileAsync(
            'nvidia-smi',
            [
              '--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu',
              '--format=csv,noheader,nounits',
            ],
            { timeout: 2500 },
          )
          this.nvidiaAvailable = true
          const parsed = parseNvidiaSmiCsv(stdout)
          if (parsed.length > 0) return parsed
        } catch {
          this.nvidiaAvailable = false
        }
      }
    }

    if (process.platform === 'darwin') {
      if (this.cachedDarwinGpus !== null) return this.cachedDarwinGpus
      try {
        const { stdout } = await execFileAsync('system_profiler', ['SPDisplaysDataType', '-json'], {
          timeout: 4000,
        })
        const json = JSON.parse(stdout) as {
          SPDisplaysDataType?: Array<{
            sppci_model?: string
            _name?: string
            sppci_vendor?: string
            sppci_cores?: string
          }>
        }
        const items = json.SPDisplaysDataType ?? []
        this.cachedDarwinGpus = items.map((item, idx) => ({
          index: idx,
          name: item.sppci_model || item._name || `Apple GPU ${idx}`,
          vendor: (item.sppci_vendor ?? 'apple').toLowerCase().includes('apple') ? 'apple' : String(item.sppci_vendor ?? 'darwin'),
        }))
        return this.cachedDarwinGpus
      } catch {
        this.cachedDarwinGpus = []
      }
    }

    return []
  }

  async collect(): Promise<NodeMetricSample> {
    const now = Date.now()
    const tick = this.tickCount++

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

    const [memory, disks] = await Promise.all([
      readMemoryMetrics(),
      this.extended ? readDisksAll(this.mounts) : Promise.resolve(readDiskUsageFallback(this.mounts)),
    ])

    let network: NetworkInterfaceMetrics[] | undefined
    let diskIo: DiskIoMetrics | undefined
    let tcp: TcpConnectionStats | undefined
    let gpus: GpuMetrics[] | undefined
    let topProcesses: ProcessEntry[] | undefined
    let listeningPorts: ListeningPortEntry[] | undefined
    let containers: ContainerEntry[] | undefined
    let services: ServiceEntry[] | undefined

    if (this.extended) {
      const refreshSlow = tick % 3 === 0
      const [netCounters, diskIoRaw, tcpStats, gpuList, procList, portsRes, containersRes, servicesRes] =
        await Promise.all([
          readNetCounters(),
          readDiskIoCounters(),
          readTcpConnectionStats(),
          this.readGpuMetrics(),
          readTopProcesses(15),
          refreshSlow ? readListeningPorts() : Promise.resolve(this.cachedPorts),
          refreshSlow ? readDockerContainers() : Promise.resolve(this.cachedContainers),
          refreshSlow ? readSystemServices() : Promise.resolve(this.cachedServices),
        ])

      // Compute network rates
      if (netCounters.size > 0) {
        const elapsedSec = this.prevNet ? Math.max(0.1, (now - this.prevNet.ts) / 1000) : 0
        const netList: NetworkInterfaceMetrics[] = []
        for (const [iface, curr] of netCounters.entries()) {
          const prev = this.prevNet?.counters.get(iface)
          const rxRate =
            prev && elapsedSec > 0 && curr.rxBytes >= prev.rxBytes
              ? Math.round((curr.rxBytes - prev.rxBytes) / elapsedSec)
              : 0
          const txRate =
            prev && elapsedSec > 0 && curr.txBytes >= prev.txBytes
              ? Math.round((curr.txBytes - prev.txBytes) / elapsedSec)
              : 0
          netList.push({
            iface,
            rxBytesPerSec: rxRate,
            txBytesPerSec: txRate,
            totalRxBytes: curr.rxBytes,
            totalTxBytes: curr.txBytes,
          })
        }
        netList.sort((a, b) => b.rxBytesPerSec + b.txBytesPerSec - (a.rxBytesPerSec + a.txBytesPerSec) || b.totalRxBytes - a.totalRxBytes)
        network = netList.slice(0, 8)
        this.prevNet = { ts: now, counters: netCounters }
      }

      // Compute disk I/O rates
      if (diskIoRaw) {
        if (this.prevDiskIo) {
          const elapsedSec = Math.max(0.1, (now - this.prevDiskIo.ts) / 1000)
          diskIo = {
            readBytesPerSec: Math.max(0, Math.round((diskIoRaw.readBytes - this.prevDiskIo.readBytes) / elapsedSec)),
            writeBytesPerSec: Math.max(0, Math.round((diskIoRaw.writeBytes - this.prevDiskIo.writeBytes) / elapsedSec)),
            readOpsPerSec: Math.max(0, Math.round(((diskIoRaw.readOps - this.prevDiskIo.readOps) / elapsedSec) * 10) / 10),
            writeOpsPerSec: Math.max(0, Math.round(((diskIoRaw.writeOps - this.prevDiskIo.writeOps) / elapsedSec) * 10) / 10),
          }
        } else {
          diskIo = { readBytesPerSec: 0, writeBytesPerSec: 0, readOpsPerSec: 0, writeOpsPerSec: 0 }
        }
        this.prevDiskIo = { ts: now, ...diskIoRaw }
      }

      tcp = tcpStats
      if (gpuList.length > 0) gpus = gpuList
      if (procList.length > 0) topProcesses = procList
      if (refreshSlow) {
        this.cachedPorts = portsRes
        this.cachedContainers = containersRes
        this.cachedServices = servicesRes
      }
      if (this.cachedPorts.length > 0) listeningPorts = this.cachedPorts
      if (this.cachedContainers.length > 0) containers = this.cachedContainers
      if (this.cachedServices.length > 0) services = this.cachedServices
    }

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
      ts: now,
      uptimeSec: Math.floor(os.uptime()),
      cpu,
      memory,
      disks,
      probes: probeResults,
      ...(network !== undefined ? { network } : {}),
      ...(diskIo !== undefined ? { diskIo } : {}),
      ...(tcp !== undefined ? { tcp } : {}),
      ...(gpus !== undefined ? { gpus } : {}),
      ...(topProcesses !== undefined ? { topProcesses } : {}),
      ...(listeningPorts !== undefined ? { listeningPorts } : {}),
      ...(containers !== undefined ? { containers } : {}),
      ...(services !== undefined ? { services } : {}),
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
