// @mediabase/ops-core — threshold & custom rule alert engine, multi-channel
// webhook notifier, and structured AI diagnostic context builder.

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { OpsNodeSnapshot } from './gateway.js'
import type { NodeMetricSample } from './metrics.js'
import type { OpsAuditEntry } from './security.js'
import type { SyntheticCheckResult } from './synthetic.js'

export type AlertSeverity = 'info' | 'warning' | 'critical'
export type AlertStatus = 'firing' | 'resolved'

export type AlertMetricKey =
  | 'cpu'
  | 'memory'
  | 'disk'
  | 'gpu_util'
  | 'gpu_temp'
  | 'net_rx_mbps'
  | 'net_tx_mbps'
  | 'tcp_established'
  | 'container_down'

export type AlertOperator = '>=' | '>' | '<=' | '<'

export interface OpsAlertRule {
  id: string
  name: string
  enabled: boolean
  metric: AlertMetricKey
  operator: AlertOperator
  threshold: number
  severity: AlertSeverity
  /** Optional nodeId substring filter (empty = applies to all nodes). */
  nodePattern?: string
  /** Sustained breach duration in ms before firing (default: 0). */
  durationMs?: number
  /** Notification cooldown in ms (default: 0). */
  cooldownMs?: number
}

export type NotificationChannelType = 'webhook' | 'feishu' | 'dingtalk' | 'wecom' | 'slack'

export interface AlertNotificationChannel {
  id: string
  name: string
  type: NotificationChannelType
  url: string
  enabled: boolean
  minSeverity?: AlertSeverity
  notifyOnResolve?: boolean
  headers?: Record<string, string>
}

export interface NotificationDispatchResult {
  channelId: string
  channelName: string
  ok: boolean
  statusCode?: number
  error?: string
}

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
  rules?: OpsAlertRule[]
  channels?: AlertNotificationChannel[]
  maxHistory?: number
  fetchFn?: typeof fetch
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

const SEVERITY_RANK: Record<AlertSeverity, number> = {
  info: 0,
  warning: 1,
  critical: 2,
}

/**
 * Format an alert notification payload for Feishu, DingTalk, WeCom, Slack, or generic JSON webhook.
 */
export function formatNotificationPayload(
  type: NotificationChannelType,
  alert: OpsAlert,
  event: 'firing' | 'resolved' | 'test',
): Record<string, unknown> {
  const statusTag = event === 'resolved' ? '已恢复' : event === 'test' ? '测试通知' : '告警触发'
  const headline = `[${statusTag}][${alert.severity.toUpperCase()}] ${alert.nodeId} · ${alert.title}`
  const timeStr = new Date(alert.updatedAt || Date.now()).toISOString()
  const detailLines = [
    headline,
    `规则: ${alert.ruleId}`,
    `详情: ${alert.message}`,
    ...(alert.value !== undefined ? [`当前值: ${String(alert.value)}`] : []),
    `时间: ${timeStr}`,
  ]
  const textBody = detailLines.join('\n')

  switch (type) {
    case 'feishu':
      return {
        msg_type: 'text',
        content: { text: textBody },
      }
    case 'dingtalk':
      return {
        msgtype: 'markdown',
        markdown: {
          title: headline,
          text: `### ${headline}\n\n- **节点**: ${alert.nodeId}\n- **规则**: ${alert.ruleId}\n- **详情**: ${alert.message}\n- **时间**: ${timeStr}`,
        },
      }
    case 'wecom':
      return {
        msgtype: 'markdown',
        markdown: {
          content: `**${headline}**\n> 节点：${alert.nodeId}\n> 规则：${alert.ruleId}\n> 详情：${alert.message}\n> 时间：${timeStr}`,
        },
      }
    case 'slack':
      return {
        text: textBody,
      }
    case 'webhook':
    default:
      return {
        event,
        timestamp: Date.now(),
        alert,
      }
  }
}

function compareMetric(value: number, op: AlertOperator, threshold: number): boolean {
  switch (op) {
    case '>=':
      return value >= threshold
    case '>':
      return value > threshold
    case '<=':
      return value <= threshold
    case '<':
      return value < threshold
  }
}

function extractRuleMetricValue(sample: NodeMetricSample, metric: AlertMetricKey): number | null {
  switch (metric) {
    case 'cpu':
      return sample.cpu.usagePercent
    case 'memory':
      return sample.memory.usagePercent
    case 'disk':
      if (sample.disks.length === 0) return null
      return Math.max(...sample.disks.map((d) => d.usagePercent))
    case 'gpu_util': {
      const vals = (sample.gpus ?? [])
        .map((g) => g.utilizationPercent)
        .filter((v): v is number => typeof v === 'number')
      return vals.length > 0 ? Math.max(...vals) : null
    }
    case 'gpu_temp': {
      const vals = (sample.gpus ?? [])
        .map((g) => g.temperatureC)
        .filter((v): v is number => typeof v === 'number')
      return vals.length > 0 ? Math.max(...vals) : null
    }
    case 'net_rx_mbps': {
      if (!sample.network || sample.network.length === 0) return null
      const totalRx = sample.network.reduce((s, n) => s + n.rxBytesPerSec, 0)
      return Math.round(((totalRx * 8) / 1_000_000) * 100) / 100
    }
    case 'net_tx_mbps': {
      if (!sample.network || sample.network.length === 0) return null
      const totalTx = sample.network.reduce((s, n) => s + n.txBytesPerSec, 0)
      return Math.round(((totalTx * 8) / 1_000_000) * 100) / 100
    }
    case 'tcp_established':
      return sample.tcp ? sample.tcp.established : null
    case 'container_down': {
      if (!sample.containers) return null
      return sample.containers.filter((c) => c.state !== 'running').length
    }
  }
}

export class AlertEngine extends EventEmitter {
  private readonly thresholds: Required<AlertThresholds>
  private readonly maxHistory: number
  private readonly fetchImpl: typeof fetch
  private readonly activeByKey = new Map<string, OpsAlert>()
  private readonly history: OpsAlert[] = []
  private readonly rules = new Map<string, OpsAlertRule>()
  private readonly channels = new Map<string, AlertNotificationChannel>()
  private readonly pendingSince = new Map<string, number>()
  private readonly lastNotifiedAt = new Map<string, number>()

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
    this.fetchImpl = options.fetchFn ?? fetch
    if (options.rules) {
      for (const r of options.rules) this.rules.set(r.id, { ...r })
    }
    if (options.channels) {
      for (const c of options.channels) this.channels.set(c.id, { ...c })
    }
  }

  // --- Custom Rules CRUD ---

  listRules(): OpsAlertRule[] {
    return [...this.rules.values()].map((r) => ({ ...r }))
  }

  upsertRule(input: Omit<OpsAlertRule, 'id'> & { id?: string }): OpsAlertRule {
    const id = input.id?.trim() || randomUUID()
    const rule: OpsAlertRule = {
      id,
      name: input.name.trim() || `${input.metric} ${input.operator} ${input.threshold}`,
      enabled: input.enabled ?? true,
      metric: input.metric,
      operator: input.operator || '>=',
      threshold: Number(input.threshold),
      severity: input.severity || 'warning',
      ...(input.nodePattern?.trim() ? { nodePattern: input.nodePattern.trim() } : {}),
      ...(input.durationMs !== undefined ? { durationMs: Math.max(0, input.durationMs) } : {}),
      ...(input.cooldownMs !== undefined ? { cooldownMs: Math.max(0, input.cooldownMs) } : {}),
    }
    this.rules.set(id, rule)
    return { ...rule }
  }

  deleteRule(ruleId: string): boolean {
    return this.rules.delete(ruleId)
  }

  // --- Notification Channels CRUD & Dispatch ---

  listChannels(): AlertNotificationChannel[] {
    return [...this.channels.values()].map((c) => ({ ...c }))
  }

  upsertChannel(input: Omit<AlertNotificationChannel, 'id'> & { id?: string }): AlertNotificationChannel {
    const id = input.id?.trim() || randomUUID()
    const ch: AlertNotificationChannel = {
      id,
      name: input.name.trim() || `${input.type} channel`,
      type: input.type,
      url: input.url.trim(),
      enabled: input.enabled ?? true,
      minSeverity: input.minSeverity ?? 'warning',
      notifyOnResolve: input.notifyOnResolve ?? true,
      ...(input.headers ? { headers: { ...input.headers } } : {}),
    }
    this.channels.set(id, ch)
    return { ...ch }
  }

  deleteChannel(channelId: string): boolean {
    return this.channels.delete(channelId)
  }

  async testChannel(channelId: string): Promise<NotificationDispatchResult> {
    const ch = this.channels.get(channelId)
    if (!ch) {
      return { channelId, channelName: '', ok: false, error: `channel "${channelId}" not found` }
    }
    const sampleAlert: OpsAlert = {
      id: 'test-alert',
      ruleId: 'ops.channel.test',
      nodeId: 'control-plane',
      severity: 'info',
      status: 'firing',
      title: 'Ops 通知渠道连通性测试',
      message: '这是一条来自 Mediabase / XMedia ops-core 的测试告警通知。',
      firedAt: Date.now(),
      updatedAt: Date.now(),
    }
    return this.sendToChannel(ch, sampleAlert, 'test')
  }

  exportState(): { rules: OpsAlertRule[]; channels: AlertNotificationChannel[] } {
    return {
      rules: this.listRules(),
      channels: this.listChannels(),
    }
  }

  importState(state: { rules?: OpsAlertRule[]; channels?: AlertNotificationChannel[] }): void {
    if (Array.isArray(state.rules)) {
      this.rules.clear()
      for (const r of state.rules) {
        if (r && r.id && r.metric) this.rules.set(r.id, { ...r })
      }
    }
    if (Array.isArray(state.channels)) {
      this.channels.clear()
      for (const c of state.channels) {
        if (c && c.id && c.url) this.channels.set(c.id, { ...c })
      }
    }
  }

  // --- Evaluation ---

  evaluateMetrics(sample: NodeMetricSample): OpsAlert[] {
    const triggered: OpsAlert[] = []

    // Built-in CPU threshold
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

    // Built-in Memory threshold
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

    // Built-in Disk threshold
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

    // User-defined custom rules
    const now = sample.ts || Date.now()
    for (const rule of this.rules.values()) {
      if (!rule.enabled) continue
      if (rule.nodePattern && !sample.nodeId.includes(rule.nodePattern)) continue
      const val = extractRuleMetricValue(sample, rule.metric)
      if (val === null) continue
      const key = `${sample.nodeId}::custom:${rule.id}`
      const breached = compareMetric(val, rule.operator, rule.threshold)
      if (breached) {
        const durationMs = rule.durationMs ?? 0
        if (durationMs > 0) {
          const firstSeen = this.pendingSince.get(key)
          if (firstSeen === undefined) {
            this.pendingSince.set(key, now)
            continue
          }
          if (now - firstSeen < durationMs) continue
        }
        const alert = this.fireOrUpdate(
          sample.nodeId,
          `custom:${rule.id}`,
          rule.severity,
          rule.name,
          `${rule.metric} is ${val} (rule: ${rule.operator} ${rule.threshold})`,
          val,
          rule.cooldownMs ?? 0,
        )
        triggered.push(alert)
      } else {
        this.pendingSince.delete(key)
        this.resolveByKey(sample.nodeId, `custom:${rule.id}`)
      }
    }

    return triggered
  }

  evaluateSyntheticResult(result: SyntheticCheckResult): OpsAlert | null {
    const ruleId = `synthetic:${result.id}`
    if (!result.ok) {
      const severity: AlertSeverity =
        result.sslDaysRemaining !== undefined && result.sslDaysRemaining > 3 && result.type === 'ssl'
          ? 'warning'
          : 'critical'
      return this.fireOrUpdate(
        'synthetic',
        ruleId,
        severity,
        `Synthetic Check "${result.name}" Failed`,
        result.error ?? `${result.type.toUpperCase()} check for ${result.target} failed`,
        result.statusCode ?? result.sslDaysRemaining ?? result.target,
      )
    }
    this.resolveByKey('synthetic', ruleId)
    return null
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
        void this.dispatchNotifications(alert, 'resolved')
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
    cooldownMs = 0,
  ): OpsAlert {
    const key = `${nodeId}::${ruleId}`
    const now = Date.now()
    const existing = this.activeByKey.get(key)
    if (existing) {
      const escalated = SEVERITY_RANK[severity] > SEVERITY_RANK[existing.severity]
      existing.severity = severity
      existing.message = message
      existing.updatedAt = now
      if (value !== undefined) existing.value = value
      if (escalated) {
        void this.dispatchNotifications(existing, 'firing', cooldownMs, key)
      }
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
    void this.dispatchNotifications(alert, 'firing', cooldownMs, key)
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
    void this.dispatchNotifications(existing, 'resolved')
  }

  private async dispatchNotifications(
    alert: OpsAlert,
    event: 'firing' | 'resolved',
    cooldownMs = 0,
    cooldownKey?: string,
  ): Promise<void> {
    if (this.channels.size === 0) return
    if (event === 'firing' && cooldownMs > 0 && cooldownKey) {
      const last = this.lastNotifiedAt.get(cooldownKey) ?? 0
      if (Date.now() - last < cooldownMs) return
      this.lastNotifiedAt.set(cooldownKey, Date.now())
    }
    for (const ch of this.channels.values()) {
      if (!ch.enabled) continue
      if (event === 'resolved' && ch.notifyOnResolve === false) continue
      const minRank = SEVERITY_RANK[ch.minSeverity ?? 'warning']
      if (SEVERITY_RANK[alert.severity] < minRank) continue
      void this.sendToChannel(ch, alert, event)
    }
  }

  private async sendToChannel(
    ch: AlertNotificationChannel,
    alert: OpsAlert,
    event: 'firing' | 'resolved' | 'test',
  ): Promise<NotificationDispatchResult> {
    try {
      const payload = formatNotificationPayload(ch.type, alert, event)
      const resp = await this.fetchImpl(ch.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(ch.headers ?? {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5_000),
      })
      return {
        channelId: ch.id,
        channelName: ch.name,
        ok: resp.ok,
        statusCode: resp.status,
        ...(!resp.ok ? { error: `HTTP ${resp.status}` } : {}),
      }
    } catch (err) {
      return {
        channelId: ch.id,
        channelName: ch.name,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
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
    if (input.latestMetrics.gpus && input.latestMetrics.gpus.length > 0) {
      const g = input.latestMetrics.gpus[0]!
      parts.push(`gpu=${g.name}${g.utilizationPercent !== undefined ? `(${g.utilizationPercent}%)` : ''}`)
    }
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
