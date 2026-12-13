// @mediabase/ops-core — Cordis host plugin providing base-framework node gateway,
// multiplexed control channels, heartbeat supervision, synthetic probes, live logs,
// custom alert rules, webhook notifications, and control-plane API/tools
// shared by all mediabase products (`product/*`).

import os from 'node:os'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { RpcCode, RpcError } from '@mediabase/rpc'
import { parse, z, type Schema } from '@mediabase/schema'
import type {} from '@mediabase/api'
import type {} from '@mediabase/log'
import type {} from '@mediabase/tools'
import type {
  AlertMetricKey,
  AlertNotificationChannel,
  AlertOperator,
  AlertSeverity,
  AlertStatus,
  NotificationChannelType,
  NotificationDispatchResult,
  OpsAlert,
  OpsAlertRule,
  OpsDiagnosticBundle,
} from './alerts.js'
import {
  OpsGateway,
  type ExecCommandOptions,
  type ExecCommandResult,
  type OpsGatewayAddress,
  type OpsGatewayTlsOptions,
  type OpsNodeSnapshot,
  type TailLogsOptions,
  type TailLogsResult,
} from './gateway.js'
import type { NodeMetricSample } from './metrics.js'
import type { MuxStream } from './protocol.js'
import type { OpsAuditEntry } from './security.js'
import type { SyntheticCheckResult, SyntheticCheckType, SyntheticTarget } from './synthetic.js'

export {
  DEFAULT_MAX_FRAME_BYTES,
  FRAME_HEADER_BYTES,
  FrameDecoder,
  FrameType,
  MuxSession,
  MuxStream,
  PROTOCOL_VERSION,
  decodeJsonPayload,
  encodeFrame,
  encodeJsonFrame,
  type AuthErrPayload,
  type AuthOkPayload,
  type AuthPayload,
  type FrameTypeValue,
  type MuxSessionOptions,
  type PingPayload,
  type PongPayload,
  type StreamOpenPayload,
  type WireFrame,
} from './protocol.js'
export { verifyClientCertificate, verifyToken, type ClientCertCheckResult } from './auth.js'
export {
  MetricsRingBuffer,
  type ContainerEntry,
  type CpuMetrics,
  type DiskIoMetrics,
  type DiskMetrics,
  type GpuMetrics,
  type ListeningPortEntry,
  type MemoryMetrics,
  type MetricsBufferOptions,
  type NetworkInterfaceMetrics,
  type NodeMetricSample,
  type ProbeReading,
  type ProcessEntry,
  type ServiceEntry,
  type TcpConnectionStats,
} from './metrics.js'
export {
  CommandPolicy,
  DEFAULT_BLOCKED_COMMAND_RULES,
  OpsAuditLog,
  PortForwardPolicy,
  type CommandEvaluation,
  type CommandPolicyOptions,
  type CommandRule,
  type OpsAuditEntry,
  type OpsAuditLogOptions,
  type PortForwardEvaluation,
  type PortForwardPolicyOptions,
} from './security.js'
export {
  AlertEngine,
  buildDiagnosticContext,
  formatNotificationPayload,
  type AlertEngineOptions,
  type AlertMetricKey,
  type AlertNotificationChannel,
  type AlertOperator,
  type AlertSeverity,
  type AlertStatus,
  type AlertThresholds,
  type NotificationChannelType,
  type NotificationDispatchResult,
  type OpsAlert,
  type OpsAlertRule,
  type OpsDiagnosticBundle,
} from './alerts.js'
export {
  SyntheticMonitor,
  parseHostPort,
  probeSslCertificate,
  probeTcpPort,
  type SyntheticCheckResult,
  type SyntheticCheckType,
  type SyntheticMonitorOptions,
  type SyntheticTarget,
} from './synthetic.js'
export {
  OpsGateway,
  type ExecCommandOptions,
  type ExecCommandResult,
  type OpsGatewayAddress,
  type OpsGatewayOptions,
  type OpsGatewayTlsOptions,
  type OpsNodeSnapshot,
  type TailLogsOptions,
  type TailLogsResult,
} from './gateway.js'

export interface OpsStatus {
  enabled: boolean
  listening: boolean
  host: string
  port: number
  tls: boolean
  onlineCount: number
  totalCount: number
}

export interface OpsService {
  readonly gateway: OpsGateway | null
  status(): OpsStatus
  listNodes(): OpsNodeSnapshot[]
  getNode(nodeId: string): OpsNodeSnapshot | undefined
  pingNode(nodeId: string, timeoutMs?: number): Promise<number>
  openNodeStream(nodeId: string, channel: string, metadata?: Record<string, unknown>): MuxStream
  openPortForward(nodeId: string, targetHost: string, targetPort: number): MuxStream
  execCommand(nodeId: string, command: string, options?: ExecCommandOptions): Promise<ExecCommandResult>
  tailLogs(nodeId: string, options: TailLogsOptions): Promise<TailLogsResult>
  disconnectNode(nodeId: string): boolean
  latestMetrics(nodeId?: string): NodeMetricSample | Record<string, NodeMetricSample> | undefined
  metricsHistory(nodeId: string, limit?: number): NodeMetricSample[]
  listAudit(options?: { nodeId?: string; limit?: number }): OpsAuditEntry[]
  listAlerts(options?: { nodeId?: string; status?: AlertStatus; limit?: number }): OpsAlert[]
  resolveAlert(alertId: string): boolean
  listAlertRules(): OpsAlertRule[]
  upsertAlertRule(input: Omit<OpsAlertRule, 'id'> & { id?: string }): OpsAlertRule
  deleteAlertRule(ruleId: string): boolean
  listNotificationChannels(): AlertNotificationChannel[]
  upsertNotificationChannel(input: Omit<AlertNotificationChannel, 'id'> & { id?: string }): AlertNotificationChannel
  deleteNotificationChannel(channelId: string): boolean
  testNotificationChannel(channelId: string): Promise<NotificationDispatchResult>
  listSynthetic(): { targets: SyntheticTarget[]; results: SyntheticCheckResult[] }
  upsertSynthetic(input: Omit<SyntheticTarget, 'id'> & { id?: string }): SyntheticTarget
  deleteSynthetic(id: string): boolean
  runSynthetic(id?: string): Promise<SyntheticCheckResult[]>
  buildDiagnosticBundle(nodeId: string, recentLogs?: string[]): OpsDiagnosticBundle | null
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Mediabase base-framework ops gateway & node registry service. */
    ops?: OpsService
  }
}

/** Plugin name (stable identity). */
export const name = 'ops-core'

/** Services required before apply() runs. */
export const inject = ['api', 'tools', 'capabilities', 'log'] as const

export interface OpsCoreConfig {
  enabled?: boolean
  host?: string
  port?: number
  tokens?: string[]
  tlsCertPath?: string
  tlsKeyPath?: string
  tlsCaPath?: string
  requireMtls?: boolean
  allowedFingerprints?: string[]
  handshakeTimeoutMs?: number
  heartbeatIntervalMs?: number
  heartbeatTimeoutMs?: number
  statePath?: string
}

export const Config: Schema<OpsCoreConfig, OpsCoreConfig> = z.object({
  enabled: z.boolean().default(false).description('enable ops-core gateway listener (set OPS_ENABLED=1)'),
  host: z.string().default('127.0.0.1').description('gateway bind address'),
  port: z.number().default(9443).description('gateway TCP/TLS port'),
  tokens: z.array(z.string()).default([]).description('allowed agent registration tokens'),
  tlsCertPath: z.string().description('TLS server certificate PEM path'),
  tlsKeyPath: z.string().description('TLS server private key PEM path'),
  tlsCaPath: z.string().description('TLS CA certificate PEM path for mTLS'),
  requireMtls: z.boolean().default(false).description('require mutual TLS client certificates'),
  allowedFingerprints: z.array(z.string()).default([]).description('optional SHA-256 fingerprint allowlist for mTLS'),
  handshakeTimeoutMs: z.number().default(10_000).description('agent auth handshake timeout in ms'),
  heartbeatIntervalMs: z.number().default(15_000).description('expected agent heartbeat interval in ms'),
  heartbeatTimeoutMs: z.number().default(45_000).description('evict silent nodes after this duration in ms'),
  statePath: z.string().description('JSON file path to persist alert rules, webhook channels & synthetic checks'),
})

export function apply(ctx: Context, rawConfig: OpsCoreConfig = {}): void {
  const config = parse(Config, rawConfig)
  const log = ctx.log.child(name)
  const enabled = Boolean(config.enabled)

  let gateway: OpsGateway | null = null
  let bound: OpsGatewayAddress | null = null

  if (enabled) {
    const tlsOpts: OpsGatewayTlsOptions | undefined =
      config.tlsCertPath && config.tlsKeyPath
        ? {
            certPath: config.tlsCertPath,
            keyPath: config.tlsKeyPath,
            ...(config.tlsCaPath !== undefined ? { caPath: config.tlsCaPath } : {}),
            requireMtls: Boolean(config.requireMtls),
            ...(config.allowedFingerprints && config.allowedFingerprints.length > 0
              ? { allowedFingerprints: config.allowedFingerprints }
              : {}),
          }
        : undefined

    const resolvedStatePath =
      config.statePath || path.join(os.homedir(), '.mediabase', 'ops-state.json')

    gateway = new OpsGateway({
      host: config.host ?? '127.0.0.1',
      port: config.port ?? 9443,
      tokens: config.tokens ?? [],
      ...(tlsOpts !== undefined ? { tls: tlsOpts } : {}),
      handshakeTimeoutMs: config.handshakeTimeoutMs ?? 10_000,
      heartbeatIntervalMs: config.heartbeatIntervalMs ?? 15_000,
      heartbeatTimeoutMs: config.heartbeatTimeoutMs ?? 45_000,
      statePath: resolvedStatePath,
    })

    gateway.on('node-connected', (node: OpsNodeSnapshot) => {
      log.info(`ops node connected: ${node.nodeId} (${node.platform}/${node.arch}, ${node.remoteAddress})`)
    })
    gateway.on('node-disconnected', ({ nodeId }: { nodeId: string }) => {
      log.info(`ops node disconnected: ${nodeId}`)
    })
    gateway.on('node-timeout', ({ nodeId }: { nodeId: string }) => {
      log.warn(`ops node heartbeat timeout: ${nodeId}`)
    })
    gateway.on('alert', (alert: OpsAlert) => {
      log.warn(`ops alert [${alert.severity}] ${alert.nodeId}/${alert.ruleId}: ${alert.message}`)
    })
    gateway.on('alert-resolved', (alert: OpsAlert) => {
      log.info(`ops alert resolved ${alert.nodeId}/${alert.ruleId}`)
    })

    void gateway
      .start()
      .then((addr) => {
        bound = addr
        log.info(`ops-core gateway listening on ${addr.tls ? 'tls' : 'tcp'}://${addr.host}:${addr.port}`)
      })
      .catch((err) => {
        log.error(`ops-core gateway failed to start: ${err instanceof Error ? err.message : String(err)}`)
      })
  }

  const requireGateway = (): OpsGateway => {
    if (!gateway) {
      throw new RpcError(RpcCode.UNAVAILABLE, 'ops-core gateway is not enabled')
    }
    return gateway
  }

  const service: OpsService = {
    get gateway(): OpsGateway | null {
      return gateway
    },
    status(): OpsStatus {
      const nodes = gateway ? gateway.listNodes() : []
      return {
        enabled,
        listening: gateway?.isListening ?? false,
        host: bound?.host ?? config.host ?? '127.0.0.1',
        port: bound?.port ?? config.port ?? 9443,
        tls: bound?.tls ?? Boolean(config.tlsCertPath && config.tlsKeyPath),
        onlineCount: nodes.filter((n) => n.status === 'online').length,
        totalCount: nodes.length,
      }
    },
    listNodes(): OpsNodeSnapshot[] {
      return gateway ? gateway.listNodes() : []
    },
    getNode(nodeId: string): OpsNodeSnapshot | undefined {
      return gateway?.getNode(nodeId)
    },
    async pingNode(nodeId: string, timeoutMs = 5000): Promise<number> {
      const gw = requireGateway()
      try {
        return await gw.pingNode(nodeId, timeoutMs)
      } catch (err) {
        throw new RpcError(RpcCode.NOT_FOUND, err instanceof Error ? err.message : String(err))
      }
    },
    openNodeStream(nodeId: string, channel: string, metadata?: Record<string, unknown>): MuxStream {
      return requireGateway().openNodeStream(nodeId, channel, metadata)
    },
    openPortForward(nodeId: string, targetHost: string, targetPort: number): MuxStream {
      return requireGateway().openPortForward(nodeId, targetHost, targetPort)
    },
    async execCommand(nodeId: string, command: string, options?: ExecCommandOptions): Promise<ExecCommandResult> {
      const gw = requireGateway()
      try {
        return await gw.execNodeCommand(nodeId, command, options)
      } catch (err) {
        throw new RpcError(RpcCode.NOT_FOUND, err instanceof Error ? err.message : String(err))
      }
    },
    async tailLogs(nodeId: string, options: TailLogsOptions): Promise<TailLogsResult> {
      const gw = requireGateway()
      try {
        return await gw.tailNodeLogs(nodeId, options)
      } catch (err) {
        throw new RpcError(RpcCode.NOT_FOUND, err instanceof Error ? err.message : String(err))
      }
    },
    disconnectNode(nodeId: string): boolean {
      return gateway ? gateway.disconnectNode(nodeId) : false
    },
    latestMetrics(nodeId?: string): NodeMetricSample | Record<string, NodeMetricSample> | undefined {
      if (!gateway) return nodeId ? undefined : {}
      return nodeId ? gateway.metrics.latest(nodeId) : gateway.metrics.latestAll()
    },
    metricsHistory(nodeId: string, limit = 60): NodeMetricSample[] {
      return gateway ? gateway.metrics.history(nodeId, limit) : []
    },
    listAudit(options?: { nodeId?: string; limit?: number }): OpsAuditEntry[] {
      return gateway ? gateway.audit.list(options) : []
    },
    listAlerts(options?: { nodeId?: string; status?: AlertStatus; limit?: number }): OpsAlert[] {
      return gateway ? gateway.alerts.list(options) : []
    },
    resolveAlert(alertId: string): boolean {
      return gateway ? gateway.alerts.resolveById(alertId) : false
    },
    listAlertRules(): OpsAlertRule[] {
      return gateway ? gateway.alerts.listRules() : []
    },
    upsertAlertRule(input: Omit<OpsAlertRule, 'id'> & { id?: string }): OpsAlertRule {
      const gw = requireGateway()
      const rule = gw.alerts.upsertRule(input)
      gw.saveState()
      return rule
    },
    deleteAlertRule(ruleId: string): boolean {
      const gw = requireGateway()
      const deleted = gw.alerts.deleteRule(ruleId)
      if (deleted) gw.saveState()
      return deleted
    },
    listNotificationChannels(): AlertNotificationChannel[] {
      return gateway ? gateway.alerts.listChannels() : []
    },
    upsertNotificationChannel(
      input: Omit<AlertNotificationChannel, 'id'> & { id?: string },
    ): AlertNotificationChannel {
      const gw = requireGateway()
      const ch = gw.alerts.upsertChannel(input)
      gw.saveState()
      return ch
    },
    deleteNotificationChannel(channelId: string): boolean {
      const gw = requireGateway()
      const deleted = gw.alerts.deleteChannel(channelId)
      if (deleted) gw.saveState()
      return deleted
    },
    async testNotificationChannel(channelId: string): Promise<NotificationDispatchResult> {
      return requireGateway().alerts.testChannel(channelId)
    },
    listSynthetic(): { targets: SyntheticTarget[]; results: SyntheticCheckResult[] } {
      if (!gateway) return { targets: [], results: [] }
      return {
        targets: gateway.synthetic.listTargets(),
        results: gateway.synthetic.listResults(),
      }
    },
    upsertSynthetic(input: Omit<SyntheticTarget, 'id'> & { id?: string }): SyntheticTarget {
      const gw = requireGateway()
      const target = gw.synthetic.upsertTarget(input)
      gw.saveState()
      return target
    },
    deleteSynthetic(id: string): boolean {
      const gw = requireGateway()
      const deleted = gw.synthetic.deleteTarget(id)
      if (deleted) gw.saveState()
      return deleted
    },
    async runSynthetic(id?: string): Promise<SyntheticCheckResult[]> {
      const gw = requireGateway()
      if (id) {
        const one = await gw.synthetic.runOne(id)
        return one ? [one] : []
      }
      return gw.synthetic.runAll()
    },
    buildDiagnosticBundle(nodeId: string, recentLogs?: string[]): OpsDiagnosticBundle | null {
      return gateway ? gateway.buildDiagnosticBundle(nodeId, recentLogs) : null
    },
  }

  ctx.reflect.provide('ops', service)

  const disposers = [
    ctx.api.register({
      name: 'ops.status',
      description: '查询基础框架 ops-core 节点网关运行状态与在线节点数',
      params: z.object({}),
      handler: () => service.status(),
    }),
    ctx.api.register({
      name: 'ops.nodes.list',
      description: '列出当前已注册连接到 ops-core 网关的所有运维节点',
      params: z.object({}),
      handler: () => service.listNodes(),
    }),
    ctx.api.register({
      name: 'ops.nodes.get',
      description: '按 nodeId 查询单个运维节点详情与心跳延迟',
      params: z.object({
        nodeId: z.string().required().description('节点唯一标识'),
      }),
      handler: (p) => {
        const node = service.getNode(p.nodeId)
        if (!node) throw new RpcError(RpcCode.NOT_FOUND, `ops-core: 未知节点 "${p.nodeId}"`)
        return node
      },
    }),
    ctx.api.register({
      name: 'ops.nodes.ping',
      description: '向指定在线节点发送多路复用心跳探测并返回 RTT（毫秒）',
      params: z.object({
        nodeId: z.string().required().description('节点唯一标识'),
        timeoutMs: z.number().default(5000).description('探测超时毫秒数'),
      }),
      handler: async (p) => ({
        nodeId: p.nodeId,
        rttMs: await service.pingNode(p.nodeId, p.timeoutMs),
      }),
    }),
    ctx.api.register({
      name: 'ops.nodes.disconnect',
      description: '主动断开指定运维节点的长连接会话',
      mutates: true,
      params: z.object({
        nodeId: z.string().required().description('节点唯一标识'),
      }),
      handler: (p) => ({
        nodeId: p.nodeId,
        disconnected: service.disconnectNode(p.nodeId),
      }),
    }),
    ctx.api.register({
      name: 'ops.metrics.latest',
      description: '获取指定节点或全部节点的最新系统指标、硬件、进程、端口、容器、服务与探针快照',
      params: z.object({
        nodeId: z.string().description('可选节点 ID，不传则返回全部节点最新快照'),
      }),
      handler: (p) => service.latestMetrics(p.nodeId),
    }),
    ctx.api.register({
      name: 'ops.metrics.history',
      description: '获取指定节点的时序指标历史样本',
      params: z.object({
        nodeId: z.string().required().description('节点唯一标识'),
        limit: z.number().default(120).description('返回最近样本条数'),
      }),
      handler: (p) => service.metricsHistory(p.nodeId, p.limit),
    }),
    ctx.api.register({
      name: 'ops.terminal.exec',
      description: '在指定在线节点执行受命令策略与审计日志保护的远程诊断命令',
      mutates: true,
      params: z.object({
        nodeId: z.string().required().description('节点唯一标识'),
        command: z.string().required().description('要执行的命令（经命令黑名单策略校验）'),
        cwd: z.string().description('可选工作目录'),
        timeoutMs: z.number().default(30000).description('命令超时毫秒数'),
      }),
      handler: (p) =>
        service.execCommand(p.nodeId, p.command, {
          ...(p.cwd !== undefined ? { cwd: p.cwd } : {}),
          timeoutMs: p.timeoutMs,
        }),
    }),
    ctx.api.register({
      name: 'ops.logs.tail',
      description: '安全查看指定在线节点的日志文件、systemd journald 或系统日志尾部',
      params: z.object({
        nodeId: z.string().required().description('节点唯一标识'),
        source: z.string().default('system').description('日志来源：file | journald | system'),
        target: z.string().description('文件路径（file）或 unit 名（journald）'),
        lines: z.number().default(100).description('返回行数（1-500）'),
        filter: z.string().description('可选关键字过滤'),
      }),
      handler: (p) => {
        const src = p.source === 'file' || p.source === 'journald' ? p.source : 'system'
        return service.tailLogs(p.nodeId, {
          source: src,
          ...(p.target !== undefined ? { target: p.target } : {}),
          lines: p.lines,
          ...(p.filter !== undefined ? { filter: p.filter } : {}),
        })
      },
    }),
    ctx.api.register({
      name: 'ops.synthetic.list',
      description: '查询所有 HTTP/TCP/SSL 拨测目标及最新探测结果',
      params: z.object({}),
      handler: () => service.listSynthetic(),
    }),
    ctx.api.register({
      name: 'ops.synthetic.upsert',
      description: '创建或更新 HTTP/TCP/SSL 拨测目标',
      mutates: true,
      params: z.object({
        id: z.string().description('可选 ID（更新时传入）'),
        name: z.string().required().description('拨测名称'),
        type: z.string().required().description('类型：http | tcp | ssl'),
        target: z.string().required().description('目标 URL 或 host:port'),
        enabled: z.boolean().default(true).description('是否启用'),
        intervalMs: z.number().default(60000).description('探测周期（毫秒）'),
        timeoutMs: z.number().default(5000).description('超时（毫秒）'),
        expectedStatus: z.number().description('可选期望 HTTP 状态码'),
        sslWarnDays: z.number().default(14).description('SSL 证书剩余天数告警阈值'),
      }),
      handler: (p) => {
        const type: SyntheticCheckType = p.type === 'tcp' || p.type === 'ssl' ? p.type : 'http'
        return service.upsertSynthetic({
          ...(p.id !== undefined ? { id: p.id } : {}),
          name: p.name,
          type,
          target: p.target,
          enabled: p.enabled,
          intervalMs: p.intervalMs,
          timeoutMs: p.timeoutMs,
          ...(p.expectedStatus !== undefined ? { expectedStatus: p.expectedStatus } : {}),
          sslWarnDays: p.sslWarnDays,
        })
      },
    }),
    ctx.api.register({
      name: 'ops.synthetic.delete',
      description: '删除指定拨测目标',
      mutates: true,
      params: z.object({
        id: z.string().required().description('拨测目标 ID'),
      }),
      handler: (p) => ({ id: p.id, deleted: service.deleteSynthetic(p.id) }),
    }),
    ctx.api.register({
      name: 'ops.synthetic.run',
      description: '立即执行指定或全部拨测目标并返回结果',
      mutates: true,
      params: z.object({
        id: z.string().description('可选拨测目标 ID，不传则执行全部'),
      }),
      handler: (p) => service.runSynthetic(p.id),
    }),
    ctx.api.register({
      name: 'ops.audit.list',
      description: '查询最近的运维操作与拦截审计日志',
      params: z.object({
        nodeId: z.string().description('可选节点 ID 过滤'),
        limit: z.number().default(100).description('返回最近条数'),
      }),
      handler: (p) =>
        service.listAudit({
          ...(p.nodeId !== undefined ? { nodeId: p.nodeId } : {}),
          limit: p.limit,
        }),
    }),
    ctx.api.register({
      name: 'ops.alerts.list',
      description: '查询运维节点的告警历史与当前触发中的告警',
      params: z.object({
        nodeId: z.string().description('可选节点 ID 过滤'),
        status: z.string().description('可选告警状态过滤（firing | resolved）'),
        limit: z.number().default(100).description('返回最近条数'),
      }),
      handler: (p) =>
        service.listAlerts({
          ...(p.nodeId !== undefined ? { nodeId: p.nodeId } : {}),
          ...(p.status === 'firing' || p.status === 'resolved' ? { status: p.status } : {}),
          limit: p.limit,
        }),
    }),
    ctx.api.register({
      name: 'ops.alerts.resolve',
      description: '手动确认并消除指定告警',
      mutates: true,
      params: z.object({
        alertId: z.string().required().description('告警 ID'),
      }),
      handler: (p) => ({
        alertId: p.alertId,
        resolved: service.resolveAlert(p.alertId),
      }),
    }),
    ctx.api.register({
      name: 'ops.alerts.rules.list',
      description: '查询所有自定义告警规则',
      params: z.object({}),
      handler: () => service.listAlertRules(),
    }),
    ctx.api.register({
      name: 'ops.alerts.rules.upsert',
      description: '创建或更新自定义告警规则',
      mutates: true,
      params: z.object({
        id: z.string().description('可选规则 ID'),
        name: z.string().required().description('规则名称'),
        enabled: z.boolean().default(true).description('是否启用'),
        metric: z.string().required().description('指标名（cpu|memory|disk|gpu_util|gpu_temp|net_rx_mbps|net_tx_mbps|tcp_established|container_down）'),
        operator: z.string().default('>=').description('比较符（>=|>|<=|<）'),
        threshold: z.number().required().description('阈值'),
        severity: z.string().default('warning').description('级别（info|warning|critical）'),
        nodePattern: z.string().description('可选节点名称包含匹配'),
        durationMs: z.number().default(0).description('持续触发时长（毫秒）'),
        cooldownMs: z.number().default(0).description('通知静默期（毫秒）'),
      }),
      handler: (p) =>
        service.upsertAlertRule({
          ...(p.id !== undefined ? { id: p.id } : {}),
          name: p.name,
          enabled: p.enabled,
          metric: p.metric as AlertMetricKey,
          operator: (p.operator === '>' || p.operator === '<=' || p.operator === '<' ? p.operator : '>=') as AlertOperator,
          threshold: p.threshold,
          severity: (p.severity === 'critical' || p.severity === 'info' ? p.severity : 'warning') as AlertSeverity,
          ...(p.nodePattern !== undefined ? { nodePattern: p.nodePattern } : {}),
          durationMs: p.durationMs,
          cooldownMs: p.cooldownMs,
        }),
    }),
    ctx.api.register({
      name: 'ops.alerts.rules.delete',
      description: '删除指定自定义告警规则',
      mutates: true,
      params: z.object({
        ruleId: z.string().required().description('规则 ID'),
      }),
      handler: (p) => ({ ruleId: p.ruleId, deleted: service.deleteAlertRule(p.ruleId) }),
    }),
    ctx.api.register({
      name: 'ops.alerts.channels.list',
      description: '查询所有告警通知渠道（飞书/钉钉/企微/Slack/Webhook）',
      params: z.object({}),
      handler: () => service.listNotificationChannels(),
    }),
    ctx.api.register({
      name: 'ops.alerts.channels.upsert',
      description: '创建或更新告警通知渠道',
      mutates: true,
      params: z.object({
        id: z.string().description('可选渠道 ID'),
        name: z.string().required().description('渠道名称'),
        type: z.string().required().description('类型：feishu | dingtalk | wecom | slack | webhook'),
        url: z.string().required().description('Webhook URL'),
        enabled: z.boolean().default(true).description('是否启用'),
        minSeverity: z.string().default('warning').description('最低推送级别（info|warning|critical）'),
        notifyOnResolve: z.boolean().default(true).description('恢复时是否推送'),
      }),
      handler: (p) => {
        const type: NotificationChannelType =
          p.type === 'feishu' || p.type === 'dingtalk' || p.type === 'wecom' || p.type === 'slack'
            ? p.type
            : 'webhook'
        const minSeverity: AlertSeverity =
          p.minSeverity === 'critical' || p.minSeverity === 'info' ? p.minSeverity : 'warning'
        return service.upsertNotificationChannel({
          ...(p.id !== undefined ? { id: p.id } : {}),
          name: p.name,
          type,
          url: p.url,
          enabled: p.enabled,
          minSeverity,
          notifyOnResolve: p.notifyOnResolve,
        })
      },
    }),
    ctx.api.register({
      name: 'ops.alerts.channels.delete',
      description: '删除指定告警通知渠道',
      mutates: true,
      params: z.object({
        channelId: z.string().required().description('渠道 ID'),
      }),
      handler: (p) => ({ channelId: p.channelId, deleted: service.deleteNotificationChannel(p.channelId) }),
    }),
    ctx.api.register({
      name: 'ops.alerts.channels.test',
      description: '向指定通知渠道发送测试告警消息',
      mutates: true,
      params: z.object({
        channelId: z.string().required().description('渠道 ID'),
      }),
      handler: (p) => service.testNotificationChannel(p.channelId),
    }),
    ctx.api.register({
      name: 'ops.diagnose.context',
      description: '汇总指定节点的在线状态、活跃告警、指标趋势与审计记录，用于 AI 根因诊断',
      params: z.object({
        nodeId: z.string().required().description('节点唯一标识'),
        recentLogs: z.array(z.string()).description('可选附带的最近日志行'),
      }),
      handler: (p) => {
        const bundle = service.buildDiagnosticBundle(p.nodeId, p.recentLogs)
        if (!bundle) throw new RpcError(RpcCode.UNAVAILABLE, 'ops-core gateway is not enabled')
        return bundle
      },
    }),
    ctx.tools.register({
      name: 'ops.status',
      description: '查看 mediabase 运维网关（ops-core）当前状态与在线节点数',
      mutates: false,
      params: z.object({}),
      execute: () => service.status(),
    }),
    ctx.tools.register({
      name: 'ops.nodes.list',
      description: '列出当前在线的 ops-agent 运维节点及其系统平台、标签与心跳状态',
      mutates: false,
      params: z.object({}),
      execute: () => service.listNodes(),
    }),
    ctx.tools.register({
      name: 'ops.metrics.latest',
      description: '查询运维节点的最新 CPU、内存、磁盘、网络、GPU、进程、端口、容器与产品探针指标',
      mutates: false,
      params: z.object({
        nodeId: z.string().description('可选节点 ID'),
      }),
      execute: (p) => service.latestMetrics(typeof p['nodeId'] === 'string' ? p['nodeId'] : undefined),
    }),
    ctx.tools.register({
      name: 'ops.synthetic.list',
      description: '查看 HTTP/TCP/SSL 拨测目标及最新可用性与证书剩余天数',
      mutates: false,
      params: z.object({}),
      execute: () => service.listSynthetic(),
    }),
    ctx.tools.register({
      name: 'ops.audit.list',
      description: '查看最近运维终端执行、拦截、日志查看与端口转发的审计记录',
      mutates: false,
      params: z.object({
        nodeId: z.string().description('可选节点 ID'),
        limit: z.number().default(50).description('返回条数'),
      }),
      execute: (p) =>
        service.listAudit({
          ...(typeof p['nodeId'] === 'string' ? { nodeId: p['nodeId'] } : {}),
          ...(typeof p['limit'] === 'number' ? { limit: p['limit'] } : {}),
        }),
    }),
    ctx.tools.register({
      name: 'ops.alerts.list',
      description: '查看当前触发中或历史运维告警（CPU/内存/磁盘/GPU/自定义规则/拨测/探针/心跳超时）',
      mutates: false,
      params: z.object({
        nodeId: z.string().description('可选节点 ID'),
        status: z.string().description('可选告警状态（firing | resolved）'),
        limit: z.number().default(50).description('返回条数'),
      }),
      execute: (p) =>
        service.listAlerts({
          ...(typeof p['nodeId'] === 'string' ? { nodeId: p['nodeId'] } : {}),
          ...(p['status'] === 'firing' || p['status'] === 'resolved' ? { status: p['status'] } : {}),
          ...(typeof p['limit'] === 'number' ? { limit: p['limit'] } : {}),
        }),
    }),
    ctx.tools.register({
      name: 'ops.diagnose.context',
      description: '获取指定节点的结构化故障诊断上下文（节点快照、活跃告警、指标趋势与审计记录）',
      mutates: false,
      params: z.object({
        nodeId: z.string().required().description('节点唯一标识'),
      }),
      execute: (p) => {
        const nodeId = typeof p['nodeId'] === 'string' ? p['nodeId'] : ''
        const bundle = service.buildDiagnosticBundle(nodeId)
        if (!bundle) return { error: 'ops-core gateway is not enabled' }
        return bundle
      },
    }),
  ]

  ctx.capabilities.register({
    id: 'ops-core',
    title: '基础框架运维网关',
    description:
      '跨产品共享的 TLS/mTLS 节点长连接网关、全量主机/GPU/容器/服务指标、HTTP/TCP/SSL 拨测、安全日志查看、受控终端、自定义告警规则、多渠道 Webhook 通知与 AI 诊断能力',
    services: ['ops'],
    api: [
      'ops.status',
      'ops.nodes.list',
      'ops.nodes.get',
      'ops.nodes.ping',
      'ops.nodes.disconnect',
      'ops.metrics.latest',
      'ops.metrics.history',
      'ops.terminal.exec',
      'ops.logs.tail',
      'ops.synthetic.list',
      'ops.synthetic.upsert',
      'ops.synthetic.delete',
      'ops.synthetic.run',
      'ops.audit.list',
      'ops.alerts.list',
      'ops.alerts.resolve',
      'ops.alerts.rules.list',
      'ops.alerts.rules.upsert',
      'ops.alerts.rules.delete',
      'ops.alerts.channels.list',
      'ops.alerts.channels.upsert',
      'ops.alerts.channels.delete',
      'ops.alerts.channels.test',
      'ops.diagnose.context',
    ],
  })

  ctx.effect(
    () => () => {
      disposers.forEach((d) => d())
      if (gateway) {
        void gateway.stop()
      }
    },
    `${name}: lifecycle`,
  )
}
