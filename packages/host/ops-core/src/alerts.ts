// @mediabase/ops-core — threshold & custom rule alert engine, auto-remediation triggers,
// repeat notifications, storm aggregation, maintenance silences, HMAC-signed multi-channel
// webhook notifier, fleet inspection report, and AI diagnostic builder.

import { createHmac, randomUUID } from 'node:crypto'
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
  nodePattern?: string
  durationMs?: number
  cooldownMs?: number
  /** Optional scheduled/playbook job ID to trigger automatically when this rule fires. */
  remediationJobId?: string
  /** Optional repeat notification interval in ms while alert remains firing & unsilenced. */
  repeatIntervalMs?: number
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
  /** Optional HMAC signing secret (Feishu / DingTalk robot signature verification). */
  secret?: string
  headers?: Record<string, string>
}

export interface NotificationDispatchResult {
  channelId: string
  channelName: string
  ok: boolean
  statusCode?: number
  error?: string
}

export interface OpsSilence {
  id: string
  name: string
  nodePattern?: string
  rulePattern?: string
  startsAt: number
  endsAt: number
  createdBy?: string
}

export interface AggregatedAlertGroup {
  ruleId: string
  title: string
  severity: AlertSeverity
  count: number
  nodes: string[]
  latestAt: number
}

export interface FleetInspectionFinding {
  severity: AlertSeverity
  category: 'node' | 'alert' | 'synthetic' | 'disk' | 'container' | 'service'
  target: string
  title: string
  recommendation: string
}

export interface FleetInspectionReport {
  generatedAt: number
  score: number
  grade: 'A' | 'B' | 'C' | 'D' | 'F'
  onlineNodes: number
  offlineNodes: number
  firingAlerts: number
  syntheticHealthy: number
  syntheticTotal: number
  findings: FleetInspectionFinding[]
  markdown: string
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
  silenced?: boolean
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
  silences?: OpsSilence[]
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
 * Compute HMAC-SHA256 webhook signature for Feishu or DingTalk robot channels.
 */
export function signChannelWebhook(
  type: NotificationChannelType,
  secret: string,
  timestampMs = Date.now(),
): { timestamp: string; sign: string } | null {
  const s = secret.trim()
  if (!s) return null
  if (type === 'feishu') {
    const tsSec = String(Math.floor(timestampMs / 1000))
    const sign = createHmac('sha256', `${tsSec}\n${s}`).update('').digest('base64')
    return { timestamp: tsSec, sign }
  }
  if (type === 'dingtalk') {
    const tsMs = String(timestampMs)
    const sign = createHmac('sha256', s).update(`${tsMs}\n${s}`).digest('base64')
    return { timestamp: tsMs, sign }
  }
  return null
}

export function formatNotificationPayload(
  type: NotificationChannelType,
  alert: OpsAlert,
  event: 'firing' | 'resolved' | 'test',
  secret?: string,
  timestampMs = Date.now(),
): Record<string, unknown> {
  const statusTag = event === 'resolved' ? '已恢复' : event === 'test' ? '测试通知' : '告警触发'
  const headline = `[${statusTag}][${alert.severity.toUpperCase()}] ${alert.nodeId} · ${alert.title}`
  const timeStr = new Date(alert.updatedAt || timestampMs).toISOString()
  const detailLines = [
    headline,
    `规则: ${alert.ruleId}`,
    `详情: ${alert.message}`,
    ...(alert.value !== undefined ? [`当前值: ${String(alert.value)}`] : []),
    `时间: ${timeStr}`,
  ]
  const textBody = detailLines.join('\n')

  switch (type) {
    case 'feishu': {
      const sig = secret ? signChannelWebhook('feishu', secret, timestampMs) : null
      return {
        ...(sig ? { timestamp: sig.timestamp, sign: sig.sign } : {}),
        msg_type: 'text',
        content: { text: textBody },
      }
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
      return { text: textBody }
    case 'webhook':
    default:
      return { event, timestamp: timestampMs, alert }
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
  private readonly silences = new Map<string, OpsSilence>()
  private readonly pendingSince = new Map<string, number>()
  private readonly lastNotifiedAt = new Map<string, number>()
  private readonly lastRemediationAt = new Map<string, number>()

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
    if (options.rules) for (const r of options.rules) this.rules.set(r.id, { ...r })
    if (options.channels) for (const c of options.channels) this.channels.set(c.id, { ...c })
    if (options.silences) for (const s of options.silences) this.silences.set(s.id, { ...s })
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
      ...(input.remediationJobId?.trim() ? { remediationJobId: input.remediationJobId.trim() } : {}),
      ...(input.repeatIntervalMs !== undefined ? { repeatIntervalMs: Math.max(0, input.repeatIntervalMs) } : {}),
    }
    this.rules.set(id, rule)
    return { ...rule }
  }

  deleteRule(ruleId: string): boolean {
    return this.rules.delete(ruleId)
  }

  // --- Notification Channels CRUD ---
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
      ...(input.secret?.trim() ? { secret: input.secret.trim() } : {}),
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

  // --- Maintenance Silences CRUD ---
  listSilences(onlyActive = false): OpsSilence[] {
    const now = Date.now()
    const items = [...this.silences.values()]
    const filtered = onlyActive ? items.filter((s) => s.startsAt <= now && s.endsAt >= now) : items
    return filtered.map((s) => ({ ...s }))
  }

  upsertSilence(input: Omit<OpsSilence, 'id'> & { id?: string }): OpsSilence {
    const id = input.id?.trim() || randomUUID()
    const now = Date.now()
    const silence: OpsSilence = {
      id,
      name: input.name.trim() || '维护静默窗口',
      startsAt: Number.isFinite(input.startsAt) ? input.startsAt : now,
      endsAt: Number.isFinite(input.endsAt) ? input.endsAt : now + 3600_000,
      ...(input.nodePattern?.trim() ? { nodePattern: input.nodePattern.trim() } : {}),
      ...(input.rulePattern?.trim() ? { rulePattern: input.rulePattern.trim() } : {}),
      ...(input.createdBy ? { createdBy: input.createdBy } : {}),
    }
    this.silences.set(id, silence)
    return { ...silence }
  }

  deleteSilence(silenceId: string): boolean {
    return this.silences.delete(silenceId)
  }

  isSilenced(alert: Pick<OpsAlert, 'nodeId' | 'ruleId'>, now = Date.now()): boolean {
    for (const s of this.silences.values()) {
      if (now < s.startsAt || now > s.endsAt) continue
      const nodeOk = !s.nodePattern || alert.nodeId.includes(s.nodePattern)
      const ruleOk = !s.rulePattern || alert.ruleId.includes(s.rulePattern)
      if (nodeOk && ruleOk) return true
    }
    return false
  }

  /**
   * Group currently firing alerts by ruleId to summarize alert storms.
   */
  aggregateFiringAlerts(): AggregatedAlertGroup[] {
    const groups = new Map<string, AggregatedAlertGroup>()
    for (const a of this.activeByKey.values()) {
      const existing = groups.get(a.ruleId)
      if (existing) {
        existing.count += 1
        if (!existing.nodes.includes(a.nodeId)) existing.nodes.push(a.nodeId)
        existing.latestAt = Math.max(existing.latestAt, a.updatedAt)
        if (SEVERITY_RANK[a.severity] > SEVERITY_RANK[existing.severity]) {
          existing.severity = a.severity
        }
      } else {
        groups.set(a.ruleId, {
          ruleId: a.ruleId,
          title: a.title,
          severity: a.severity,
          count: 1,
          nodes: [a.nodeId],
          latestAt: a.updatedAt,
        })
      }
    }
    return [...groups.values()].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.count - a.count)
  }

  /**
   * Re-dispatch notifications for long-firing unsilenced alerts whose rule configures repeatIntervalMs.
   */
  evaluateRepeatNotifications(now = Date.now()): number {
    let resent = 0
    for (const [key, alert] of this.activeByKey.entries()) {
      if (!alert.ruleId.startsWith('custom:')) continue
      const rule = this.rules.get(alert.ruleId.slice(7))
      if (!rule || !rule.repeatIntervalMs || rule.repeatIntervalMs <= 0) continue
      if (this.isSilenced(alert, now)) continue
      const last = this.lastNotifiedAt.get(key) ?? alert.firedAt
      if (now - last >= rule.repeatIntervalMs) {
        this.lastNotifiedAt.set(key, now)
        void this.dispatchNotifications(alert, 'firing', 0, key)
        resent += 1
      }
    }
    return resent
  }

  exportState(): { rules: OpsAlertRule[]; channels: AlertNotificationChannel[]; silences: OpsSilence[] } {
    return {
      rules: this.listRules(),
      channels: this.listChannels(),
      silences: this.listSilences(),
    }
  }

  importState(state: {
    rules?: OpsAlertRule[]
    channels?: AlertNotificationChannel[]
    silences?: OpsSilence[]
  }): void {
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
    if (Array.isArray(state.silences)) {
      this.silences.clear()
      for (const s of state.silences) {
        if (s && s.id && typeof s.endsAt === 'number') this.silences.set(s.id, { ...s })
      }
    }
  }

  evaluateMetrics(sample: NodeMetricSample): OpsAlert[] {
    const triggered: OpsAlert[] = []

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
        if (rule.remediationJobId && !alert.silenced) {
          const remCooldown = Math.max(60_000, rule.cooldownMs ?? 300_000)
          const lastRem = this.lastRemediationAt.get(key) ?? 0
          if (now - lastRem >= remCooldown) {
            this.lastRemediationAt.set(key, now)
            this.emit('remediation-trigger', {
              ruleId: rule.id,
              jobId: rule.remediationJobId,
              alert: { ...alert },
            })
          }
        }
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

  evaluateJobRun(jobId: string, jobName: string, ok: boolean, failedNodes: string[]): OpsAlert | null {
    const ruleId = `job.failed:${jobId}`
    if (!ok) {
      return this.fireOrUpdate(
        failedNodes[0] || 'fleet',
        ruleId,
        'warning',
        `Scheduled Job "${jobName}" Failed`,
        `Job failed on: ${failedNodes.join(', ') || 'no online targets'}`,
        failedNodes.length,
      )
    }
    for (const key of [...this.activeByKey.keys()]) {
      if (key.endsWith(`::${ruleId}`)) {
        const nid = key.split('::')[0] ?? 'fleet'
        this.resolveByKey(nid, ruleId)
      }
    }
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
    const now = Date.now()
    return items.slice(Math.max(0, items.length - limit)).map((a) => ({
      ...a,
      silenced: this.isSilenced(a, now),
    }))
  }

  activeForNode(nodeId: string): OpsAlert[] {
    const out: OpsAlert[] = []
    const now = Date.now()
    for (const alert of this.activeByKey.values()) {
      if (alert.nodeId === nodeId) out.push({ ...alert, silenced: this.isSilenced(alert, now) })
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
    const silenced = this.isSilenced({ nodeId, ruleId }, now)
    const existing = this.activeByKey.get(key)
    if (existing) {
      const escalated = SEVERITY_RANK[severity] > SEVERITY_RANK[existing.severity]
      existing.severity = severity
      existing.message = message
      existing.updatedAt = now
      existing.silenced = silenced
      if (value !== undefined) existing.value = value
      if (escalated && !silenced) {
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
      silenced,
      ...(value !== undefined ? { value } : {}),
    }
    this.activeByKey.set(key, alert)
    this.history.push(alert)
    if (this.history.length > this.maxHistory) {
      this.history.splice(0, this.history.length - this.maxHistory)
    }
    this.emit('alert', { ...alert })
    if (!silenced) {
      void this.dispatchNotifications(alert, 'firing', cooldownMs, key)
    }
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
    if (!this.isSilenced(existing)) {
      void this.dispatchNotifications(existing, 'resolved')
    }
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
      const ts = Date.now()
      const payload = formatNotificationPayload(ch.type, alert, event, ch.secret, ts)
      let targetUrl = ch.url
      if (ch.type === 'dingtalk' && ch.secret) {
        const sig = signChannelWebhook('dingtalk', ch.secret, ts)
        if (sig) {
          const sep = targetUrl.includes('?') ? '&' : '?'
          targetUrl = `${targetUrl}${sep}timestamp=${encodeURIComponent(sig.timestamp)}&sign=${encodeURIComponent(sig.sign)}`
        }
      }
      const resp = await this.fetchImpl(targetUrl, {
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

/**
 * Generate a global fleet health inspection report (0-100 score, grade, prioritized
 * findings & remediation guidance, and Markdown summary).
 */
export function buildFleetInspectionReport(input: {
  nodes: OpsNodeSnapshot[]
  latestByNode: Record<string, NodeMetricSample>
  firingAlerts: OpsAlert[]
  syntheticResults: SyntheticCheckResult[]
}): FleetInspectionReport {
  const findings: FleetInspectionFinding[] = []
  let penalty = 0

  const onlineNodes = input.nodes.filter((n) => n.status === 'online').length
  const offlineNodes = input.nodes.filter((n) => n.status === 'offline' || n.status === 'stale').length

  for (const n of input.nodes) {
    if (n.status === 'offline' || n.status === 'stale') {
      penalty += 12
      findings.push({
        severity: 'critical',
        category: 'node',
        target: n.nodeId,
        title: `节点 ${n.nodeId} 当前处于 ${n.status} 状态`,
        recommendation: '检查目标机器网络连通性、ops-agent 服务进程状态及认证令牌配置。',
      })
    }
    const m = input.latestByNode[n.nodeId]
    if (!m) continue
    for (const d of m.disks) {
      if (d.usagePercent >= 90) {
        penalty += 10
        findings.push({
          severity: 'critical',
          category: 'disk',
          target: `${n.nodeId}:${d.mount}`,
          title: `磁盘分区 ${d.mount} 使用率达 ${d.usagePercent}%`,
          recommendation: '清理过期录像/日志或扩容磁盘卷，防止服务因磁盘满而中断。',
        })
      } else if (d.usagePercent >= 80) {
        penalty += 4
        findings.push({
          severity: 'warning',
          category: 'disk',
          target: `${n.nodeId}:${d.mount}`,
          title: `磁盘分区 ${d.mount} 使用率偏高 (${d.usagePercent}%)`,
          recommendation: '排查大文件增长趋势并配置日志轮转策略。',
        })
      }
    }
    for (const c of m.containers ?? []) {
      if (c.state !== 'running') {
        penalty += 6
        findings.push({
          severity: 'warning',
          category: 'container',
          target: `${n.nodeId}/${c.name}`,
          title: `容器 ${c.name} 非运行状态 (${c.state})`,
          recommendation: '检查容器退出日志并确认是否需要重启或清理废弃容器。',
        })
      }
    }
    for (const s of m.services ?? []) {
      if (s.status === 'failed') {
        penalty += 8
        findings.push({
          severity: 'critical',
          category: 'service',
          target: `${n.nodeId}/${s.name}`,
          title: `系统服务 ${s.name} 处于 failed 状态`,
          recommendation: `在终端或日志页查看 ${s.name} 的近期错误日志并修复启动异常。`,
        })
      }
    }
  }

  for (const a of input.firingAlerts) {
    penalty += a.severity === 'critical' ? 10 : a.severity === 'warning' ? 5 : 2
    findings.push({
      severity: a.severity,
      category: 'alert',
      target: `${a.nodeId}/${a.ruleId}`,
      title: `${a.title}: ${a.message}`,
      recommendation: '结合该节点趋势图、Top 进程与实时日志定位根因，或一键交给 AI Copilot 分析。',
    })
  }

  const syntheticHealthy = input.syntheticResults.filter((r) => r.ok).length
  for (const r of input.syntheticResults) {
    if (!r.ok) {
      penalty += 8
      findings.push({
        severity: 'critical',
        category: 'synthetic',
        target: r.name,
        title: `拨测 "${r.name}" (${r.target}) 异常: ${r.error ?? 'failed'}`,
        recommendation: '检查目标服务可用性、反向代理配置或及时续签即将过期的 SSL 证书。',
      })
    }
  }

  const score = Math.max(0, Math.min(100, 100 - penalty))
  const grade: FleetInspectionReport['grade'] =
    score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F'

  findings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])

  const mdLines = [
    `## 全局运维健康巡检报告（评分 ${score}/100 · 等级 ${grade}）`,
    `- 在线节点：${onlineNodes}，离线/失联：${offlineNodes}`,
    `- 触发中告警：${input.firingAlerts.length}`,
    `- 拨测健康：${syntheticHealthy}/${input.syntheticResults.length}`,
    '',
    findings.length === 0
      ? '全部巡检项正常，未发现异常风险。'
      : '### 风险与处置建议\n' +
        findings
          .slice(0, 20)
          .map((f) => `- **[${f.severity.toUpperCase()}]** \`${f.target}\` — ${f.title}（建议：${f.recommendation}）`)
          .join('\n'),
  ]

  return {
    generatedAt: Date.now(),
    score,
    grade,
    onlineNodes,
    offlineNodes,
    firingAlerts: input.firingAlerts.length,
    syntheticHealthy,
    syntheticTotal: input.syntheticResults.length,
    findings,
    markdown: mdLines.join('\n'),
  }
}
