// @mediabase/ops-core — Cordis host plugin providing base-framework node gateway,
// multiplexed control channels, heartbeat supervision, and control-plane API/tools
// shared by all mediabase products (`product/*`).

import type { Context } from '@deepseek-ai/cordis'
import { RpcCode, RpcError } from '@mediabase/rpc'
import { parse, z, type Schema } from '@mediabase/schema'
import type {} from '@mediabase/api'
import type {} from '@mediabase/log'
import type {} from '@mediabase/tools'
import {
  OpsGateway,
  type OpsGatewayAddress,
  type OpsGatewayTlsOptions,
  type OpsNodeSnapshot,
} from './gateway.js'
import type { NodeMetricSample } from './metrics.js'
import type { MuxStream } from './protocol.js'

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
  type CpuMetrics,
  type DiskMetrics,
  type MemoryMetrics,
  type MetricsBufferOptions,
  type NodeMetricSample,
  type ProbeReading,
} from './metrics.js'
export {
  OpsGateway,
  type OpsGatewayAddress,
  type OpsGatewayOptions,
  type OpsGatewayTlsOptions,
  type OpsNodeSnapshot,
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
  disconnectNode(nodeId: string): boolean
  latestMetrics(nodeId?: string): NodeMetricSample | Record<string, NodeMetricSample> | undefined
  metricsHistory(nodeId: string, limit?: number): NodeMetricSample[]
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

    gateway = new OpsGateway({
      host: config.host ?? '127.0.0.1',
      port: config.port ?? 9443,
      tokens: config.tokens ?? [],
      ...(tlsOpts !== undefined ? { tls: tlsOpts } : {}),
      handshakeTimeoutMs: config.handshakeTimeoutMs ?? 10_000,
      heartbeatIntervalMs: config.heartbeatIntervalMs ?? 15_000,
      heartbeatTimeoutMs: config.heartbeatTimeoutMs ?? 45_000,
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
      if (!gateway) {
        throw new RpcError(RpcCode.UNAVAILABLE, 'ops-core gateway is not enabled')
      }
      try {
        return await gateway.pingNode(nodeId, timeoutMs)
      } catch (err) {
        throw new RpcError(RpcCode.NOT_FOUND, err instanceof Error ? err.message : String(err))
      }
    },
    openNodeStream(nodeId: string, channel: string, metadata?: Record<string, unknown>): MuxStream {
      if (!gateway) {
        throw new RpcError(RpcCode.UNAVAILABLE, 'ops-core gateway is not enabled')
      }
      return gateway.openNodeStream(nodeId, channel, metadata)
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
      description: '获取指定节点或全部节点的最新系统指标与产品探针快照',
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
        limit: z.number().default(60).description('返回最近样本条数'),
      }),
      handler: (p) => service.metricsHistory(p.nodeId, p.limit),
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
      description: '查询运维节点的最新 CPU、内存、磁盘与产品进程探针指标',
      mutates: false,
      params: z.object({
        nodeId: z.string().description('可选节点 ID'),
      }),
      execute: (p) => service.latestMetrics(typeof p['nodeId'] === 'string' ? p['nodeId'] : undefined),
    }),
  ]

  ctx.capabilities.register({
    id: 'ops-core',
    title: '基础框架运维网关',
    description: '跨产品共享的 TLS/mTLS 节点长连接网关、多路复用信道、时序指标缓冲与心跳监控能力',
    services: ['ops'],
    api: [
      'ops.status',
      'ops.nodes.list',
      'ops.nodes.get',
      'ops.nodes.ping',
      'ops.nodes.disconnect',
      'ops.metrics.latest',
      'ops.metrics.history',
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
