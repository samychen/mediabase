// @mediabase/ops-core — threshold alert engine & structured AI diagnostic context builder.

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { OpsNodeSnapshot } from './gateway.js'
import type { NodeMetricSample } from './metrics.js'
import type { OpsAuditEntry } from './security.js'

export type AlertSeverity = 'info' | 'warning' | 'critical'
export type AlertStatus = 'firing' | 'resolved'

export interface OpsAlert {
  id: string
  ruleId: string
  nodeId: string
  severity: AlertSeverity
  status: AlertStatus
  title: string
  message: string
  firedAt: number
  updatedAt: number
  resolvedAt?: number
  value?: number | string
}

export interface AlertThresholds {
  cpuPercentWarning?: number
  cpuPercentCritical?: number
  memoryPercentWarning?: number
  memoryPercentCritical?: number
  diskPercentWarning?: number
  diskPercentCritical?: number
}

export interface AlertEngineOptions {
  thresholds?: AlertThresholds
  maxHistory?: number
}

export interface OpsDiagnosticBundle {
  generatedAt: number
  nodeId: string
  node: OpsNodeSnapshot | null
  activeAlerts: OpsAlert[]
  latestMetrics: NodeMetricSample | null
  metricTrend: Array<{
    ts: number
    cpuPercent: number
    memoryPercent: number
    loadAvg1m: number
  }>
  recentAudit: OpsAuditEntry[]
  recentLogs: string[]
  summary: string
}

export class AlertEngine extends EventEmitter {
  private readonly thresholds: Required<AlertThresholds>
  private readonly maxHistory: number
  private readonly activeByKey = new Map<string, OpsAlert>()
  private readonly history: OpsAlert[] = []

  constructor(options: AlertEngineOptions = {}) {
    super()
    this.thresholds = {
      cpuPercentWarning: options.thresholds?.cpuPercentWarning ?? 80,
      cpuPercentCritical: options.thresholds?.cpuPercentCritical ?? 92,
      memoryPercentWarning: options.thresholds?.memoryPercentWarning ?? 85,
      memoryPercentCritical: options.thresholds?.memoryPercentCritical ?? 95,
      diskPercentWarning: options.thresholds?.diskPercentWarning ?? 85,
      diskPercentCritical: options.thresholds?.diskPercentCritical ?? 95,
    }
    this.maxHistory = Math.max(20, options.maxHistory ?? 500)
  }

  evaluateMetrics(sample: NodeMetricSample): OpsAlert[] {
    const triggered: OpsAlert[] = []

    // CPU threshold
    this.evaluateThreshold(
      sample.nodeId,
      'cpu.high',
      sample.cpu.usagePercent,
      this.thresholds.cpuPercentWarning,
      this.thresholds.cpuPercentCritical,
      'High CPU Utilization',
      (val) => `CPU usage is ${val}% (load1m=${sample.cpu.loadAvg1m})`,
      triggered,
    )

    // Memory threshold
    this.evaluateThreshold(
      sample.nodeId,
      'memory.high',
      sample.memory.usagePercent,
      this.thresholds.memoryPercentWarning,
      this.thresholds.memoryPercentCritical,
      'High Memory Utilization',
      (val) => `Memory usage is ${val}% (${Math.round(sample.memory.usedBytes / 1048576)} MiB used)`,
      triggered,
    )

    // Disk thresholds
    const maxDisk = sample.disks.reduce((acc, d) => (d.usagePercent > acc.usagePercent ? d : acc), {
      mount: '/',
      usagePercent: 0,
    })
    if (sample.disks.length > 0) {
      this.evaluateThreshold(
        sample.nodeId,
        'disk.high',
        maxDisk.usagePercent,
        this.thresholds.diskPercentWarning,
        this.thresholds.diskPercentCritical,
        'High Disk Utilization',
        (val) => `Disk ${maxDisk.mount} usage is ${val}%`,
        triggered,
      )
    }

    // Product probes health
    for (const probe of sample.probes) {
      const ruleId = `probe.failed:${probe.probe}`
      if (!probe.ok) {
        const alert = this.fireOrUpdate(
          sample.nodeId,
          ruleId,
          'critical',
          `Probe "${probe.probe}" Failed`,
          probe.error ?? 'probe returned ok=false',
          probe.probe,
        )
        triggered.push(alert)
      } else {
        this.resolveByKey(sample.nodeId, ruleId)
      }
    }

    return triggered
  }

  recordHeartbeatTimeout(nodeId: string): OpsAlert {
    return this.fireOrUpdate(
      nodeId,
      'node.heartbeat_timeout',
      'critical',
      'Node Heartbeat Timeout',
      `Node "${nodeId}" stopped sending heartbeats and was evicted`,
    )
  }

  clearHeartbeatTimeout(nodeId: string): void {
    this.resolveByKey(nodeId, 'node.heartbeat_timeout')
  }

  resolveById(alertId: string): boolean {
    for (const [key, alert] of this.activeByKey.entries()) {
      if (alert.id === alertId) {
        alert.status = 'resolved'
        alert.resolvedAt = Date.now()
        alert.updatedAt = alert.resolvedAt
        this.activeByKey.delete(key)
        this.emit('alert-resolved', { ...alert })
        return true
      }
    }
    return false
  }

  list(options: { nodeId?: string; status?: AlertStatus; limit?: number } = {}): OpsAlert[] {
    let items = this.history
    if (options.nodeId) items = items.filter((a) => a.nodeId === options.nodeId)
    if (options.status) items = items.filter((a) => a.status === options.status)
    const limit = Math.max(1, options.limit ?? 100)
    return items.slice(Math.max(0, items.length - limit)).map((a) => ({ ...a }))
  }

  activeForNode(nodeId: string): OpsAlert[] {
    const out: OpsAlert[] = []
    for (const alert of this.activeByKey.values()) {
      if (alert.nodeId === nodeId) out.push({ ...alert })
    }
    return out
  }

  private evaluateThreshold(
    nodeId: string,
    ruleId: string,
    value: number,
    warnThreshold: number,
    critThreshold: number,
    title: string,
    formatMessage: (val: number) => string,
    triggered: OpsAlert[],
  ): void {
    if (value >= critThreshold) {
      triggered.push(this.fireOrUpdate(nodeId, ruleId, 'critical', title, formatMessage(value), value))
    } else if (value >= warnThreshold) {
      triggered.push(this.fireOrUpdate(nodeId, ruleId, 'warning', title, formatMessage(value), value))
    } else {
      this.resolveByKey(nodeId, ruleId)
    }
  }

  private fireOrUpdate(
    nodeId: string,
    ruleId: string,
    severity: AlertSeverity,
    title: string,
    message: string,
    value?: number | string,
  ): OpsAlert {
    const key = `${nodeId}::${ruleId}`
    const now = Date.now()
    const existing = this.activeByKey.get(key)
    if (existing) {
      existing.severity = severity
      existing.message = message
      existing.updatedAt = now
      if (value !== undefined) existing.value = value
      return { ...existing }
    }

    const alert: OpsAlert = {
      id: randomUUID(),
      ruleId,
      nodeId,
      severity,
      status: 'firing',
      title,
      message,
      firedAt: now,
      updatedAt: now,
      ...(value !== undefined ? { value } : {}),
    }
    this.activeByKey.set(key, alert)
    this.history.push(alert)
    if (this.history.length > this.maxHistory) {
      this.history.splice(0, this.history.length - this.maxHistory)
    }
    this.emit('alert', { ...alert })
    return { ...alert }
  }

  private resolveByKey(nodeId: string, ruleId: string): void {
    const key = `${nodeId}::${ruleId}`
    const existing = this.activeByKey.get(key)
    if (!existing) return
    existing.status = 'resolved'
    existing.resolvedAt = Date.now()
    existing.updatedAt = existing.resolvedAt
    this.activeByKey.delete(key)
    this.emit('alert-resolved', { ...existing })
  }
}

/**
 * Assemble a structured, token-efficient diagnostic snapshot for AI Agent root-cause analysis.
 */
export function buildDiagnosticContext(input: {
  nodeId: string
  node: OpsNodeSnapshot | null
  latestMetrics: NodeMetricSample | null
  recentMetrics: NodeMetricSample[]
  activeAlerts: OpsAlert[]
  recentAudit: OpsAuditEntry[]
  recentLogs?: string[]
}): OpsDiagnosticBundle {
  const metricTrend = input.recentMetrics.slice(-12).map((s) => ({
    ts: s.ts,
    cpuPercent: s.cpu.usagePercent,
    memoryPercent: s.memory.usagePercent,
    loadAvg1m: s.cpu.loadAvg1m,
  }))

  const parts: string[] = []
  parts.push(`node=${input.nodeId} status=${input.node?.status ?? 'offline'}`)
  if (input.latestMetrics) {
    parts.push(
      `cpu=${input.latestMetrics.cpu.usagePercent}% mem=${input.latestMetrics.memory.usagePercent}%`,
    )
  }
  parts.push(`activeAlerts=${input.activeAlerts.length}`)
  if (input.activeAlerts.length > 0) {
    parts.push(`alerts=[${input.activeAlerts.map((a) => `${a.severity}:${a.ruleId}`).join(', ')}]`)
  }

  return {
    generatedAt: Date.now(),
    nodeId: input.nodeId,
    node: input.node,
    activeAlerts: input.activeAlerts,
    latestMetrics: input.latestMetrics,
    metricTrend,
    recentAudit: input.recentAudit.slice(-20),
    recentLogs: (input.recentLogs ?? []).slice(-50),
    summary: parts.join(' | '),
  }
}
