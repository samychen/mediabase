// @mediabase/ops-core — HTTP/HTTPS, TCP, and SSL certificate synthetic endpoint monitor.

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import net from 'node:net'
import tls from 'node:tls'

export type SyntheticCheckType = 'http' | 'tcp' | 'ssl'

export interface SyntheticTarget {
  id: string
  name: string
  type: SyntheticCheckType
  /** URL for 'http' (e.g. https://example.com/health), or host:port for 'tcp'/'ssl'. */
  target: string
  enabled: boolean
  /** Check interval in ms (default: 60000). */
  intervalMs?: number
  /** Request/connect timeout in ms (default: 5000). */
  timeoutMs?: number
  /** Expected HTTP status code (default: any 2xx-3xx). */
  expectedStatus?: number
  /** Warn/fail when SSL certificate expires within this many days (default: 14). */
  sslWarnDays?: number
}

export interface SyntheticCheckResult {
  id: string
  name: string
  type: SyntheticCheckType
  target: string
  ok: boolean
  checkedAt: number
  latencyMs: number
  statusCode?: number
  sslDaysRemaining?: number
  sslValidTo?: string
  sslSubject?: string
  error?: string
}

export interface SyntheticMonitorOptions {
  targets?: SyntheticTarget[]
  defaultIntervalMs?: number
  fetchFn?: typeof fetch
}

export function parseHostPort(target: string, defaultPort: number): { host: string; port: number } {
  const trimmed = target.trim()
  if (trimmed.includes('://')) {
    const u = new URL(trimmed)
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80
    return { host: u.hostname, port }
  }
  const lastColon = trimmed.lastIndexOf(':')
  if (lastColon > 0 && !trimmed.endsWith(']')) {
    const host = trimmed.slice(0, lastColon).replace(/^\[|\]$/g, '')
    const port = Number(trimmed.slice(lastColon + 1))
    if (Number.isFinite(port) && port > 0) {
      return { host, port }
    }
  }
  return { host: trimmed.replace(/^\[|\]$/g, ''), port: defaultPort }
}

export function probeSslCertificate(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<{ daysRemaining: number; validTo: string; subject: string }> {
  return new Promise((resolve, reject) => {
    let settled = false
    const socket = tls.connect(
      {
        host,
        port,
        servername: net.isIP(host) ? undefined : host,
        rejectUnauthorized: false,
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const cert = socket.getPeerCertificate()
        socket.end()
        if (!cert || !cert.valid_to) {
          reject(new Error('peer did not present a TLS certificate'))
          return
        }
        const validToMs = Date.parse(cert.valid_to)
        if (!Number.isFinite(validToMs)) {
          reject(new Error(`unparseable certificate valid_to: ${cert.valid_to}`))
          return
        }
        const daysRemaining = Math.floor((validToMs - Date.now()) / (86400 * 1000))
        const subject =
          typeof cert.subject?.CN === 'string'
            ? cert.subject.CN
            : Array.isArray(cert.subject?.CN)
              ? cert.subject.CN.join(',')
              : host
        resolve({
          daysRemaining,
          validTo: new Date(validToMs).toISOString(),
          subject,
        })
      },
    )

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new Error(`SSL probe timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    socket.once('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
  })
}

export function probeTcpPort(host: string, port: number, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    let settled = false
    const socket = net.createConnection({ host, port }, () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const latencyMs = Date.now() - start
      socket.end()
      resolve(latencyMs)
    })

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new Error(`TCP connect timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    socket.once('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
  })
}

export class SyntheticMonitor extends EventEmitter {
  private readonly targets = new Map<string, SyntheticTarget>()
  private readonly results = new Map<string, SyntheticCheckResult>()
  private readonly defaultIntervalMs: number
  private readonly fetchImpl: typeof fetch
  private timer: ReturnType<typeof setInterval> | null = null
  private lastRunByTarget = new Map<string, number>()

  constructor(options: SyntheticMonitorOptions = {}) {
    super()
    this.defaultIntervalMs = Math.max(5_000, options.defaultIntervalMs ?? 60_000)
    this.fetchImpl = options.fetchFn ?? fetch
    if (options.targets) {
      for (const t of options.targets) {
        this.targets.set(t.id, { ...t })
      }
    }
  }

  listTargets(): SyntheticTarget[] {
    return [...this.targets.values()].map((t) => ({ ...t }))
  }

  upsertTarget(input: Omit<SyntheticTarget, 'id'> & { id?: string }): SyntheticTarget {
    const id = input.id?.trim() || randomUUID()
    const target: SyntheticTarget = {
      id,
      name: input.name.trim() || input.target.trim(),
      type: input.type,
      target: input.target.trim(),
      enabled: input.enabled ?? true,
      ...(input.intervalMs !== undefined ? { intervalMs: Math.max(5_000, input.intervalMs) } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: Math.max(500, Math.min(30_000, input.timeoutMs)) } : {}),
      ...(input.expectedStatus !== undefined ? { expectedStatus: input.expectedStatus } : {}),
      ...(input.sslWarnDays !== undefined ? { sslWarnDays: Math.max(1, input.sslWarnDays) } : {}),
    }
    this.targets.set(id, target)
    return { ...target }
  }

  deleteTarget(id: string): boolean {
    this.results.delete(id)
    this.lastRunByTarget.delete(id)
    return this.targets.delete(id)
  }

  listResults(): SyntheticCheckResult[] {
    return [...this.results.values()].map((r) => ({ ...r }))
  }

  exportState(): SyntheticTarget[] {
    return this.listTargets()
  }

  importState(targets: SyntheticTarget[]): void {
    this.targets.clear()
    for (const t of targets) {
      if (t && t.id && t.target && t.type) {
        this.targets.set(t.id, { ...t })
      }
    }
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      const now = Date.now()
      for (const target of this.targets.values()) {
        if (!target.enabled) continue
        const interval = target.intervalMs ?? this.defaultIntervalMs
        const last = this.lastRunByTarget.get(target.id) ?? 0
        if (now - last >= interval) {
          this.lastRunByTarget.set(target.id, now)
          void this.runOne(target.id)
        }
      }
    }, 5_000)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  async runAll(): Promise<SyntheticCheckResult[]> {
    const enabled = [...this.targets.values()].filter((t) => t.enabled)
    return Promise.all(enabled.map((t) => this.executeTarget(t)))
  }

  async runOne(id: string): Promise<SyntheticCheckResult | null> {
    const target = this.targets.get(id)
    if (!target) return null
    return this.executeTarget(target)
  }

  private async executeTarget(target: SyntheticTarget): Promise<SyntheticCheckResult> {
    const startedAt = Date.now()
    const timeoutMs = Math.max(500, Math.min(30_000, target.timeoutMs ?? 5_000))
    const sslWarnDays = target.sslWarnDays ?? 14
    this.lastRunByTarget.set(target.id, startedAt)

    let result: SyntheticCheckResult

    try {
      if (target.type === 'http') {
        const resp = await this.fetchImpl(target.target, {
          method: 'GET',
          signal: AbortSignal.timeout(timeoutMs),
        })
        const latencyMs = Date.now() - startedAt
        const statusOk =
          target.expectedStatus !== undefined
            ? resp.status === target.expectedStatus
            : resp.status >= 200 && resp.status < 400

        let sslInfo: { daysRemaining: number; validTo: string; subject: string } | undefined
        if (target.target.toLowerCase().startsWith('https://')) {
          try {
            const { host, port } = parseHostPort(target.target, 443)
            sslInfo = await probeSslCertificate(host, port, Math.min(timeoutMs, 4000))
          } catch {
            // TLS inspection optional if HTTP already succeeded
          }
        }

        const sslExpired = sslInfo !== undefined && sslInfo.daysRemaining <= sslWarnDays
        const ok = statusOk && !sslExpired
        const errors: string[] = []
        if (!statusOk) errors.push(`HTTP ${resp.status}`)
        if (sslExpired && sslInfo) errors.push(`SSL expires in ${sslInfo.daysRemaining}d`)

        result = {
          id: target.id,
          name: target.name,
          type: 'http',
          target: target.target,
          ok,
          checkedAt: Date.now(),
          latencyMs,
          statusCode: resp.status,
          ...(sslInfo
            ? {
                sslDaysRemaining: sslInfo.daysRemaining,
                sslValidTo: sslInfo.validTo,
                sslSubject: sslInfo.subject,
              }
            : {}),
          ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
        }
      } else if (target.type === 'tcp') {
        const { host, port } = parseHostPort(target.target, 80)
        const latencyMs = await probeTcpPort(host, port, timeoutMs)
        result = {
          id: target.id,
          name: target.name,
          type: 'tcp',
          target: target.target,
          ok: true,
          checkedAt: Date.now(),
          latencyMs,
        }
      } else {
        const { host, port } = parseHostPort(target.target, 443)
        const sslInfo = await probeSslCertificate(host, port, timeoutMs)
        const latencyMs = Date.now() - startedAt
        const ok = sslInfo.daysRemaining > sslWarnDays
        result = {
          id: target.id,
          name: target.name,
          type: 'ssl',
          target: target.target,
          ok,
          checkedAt: Date.now(),
          latencyMs,
          sslDaysRemaining: sslInfo.daysRemaining,
          sslValidTo: sslInfo.validTo,
          sslSubject: sslInfo.subject,
          ...(!ok ? { error: `SSL certificate expires in ${sslInfo.daysRemaining} days` } : {}),
        }
      }
    } catch (err) {
      result = {
        id: target.id,
        name: target.name,
        type: target.type,
        target: target.target,
        ok: false,
        checkedAt: Date.now(),
        latencyMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      }
    }

    this.results.set(target.id, result)
    this.emit('result', { ...result })
    return { ...result }
  }
}
