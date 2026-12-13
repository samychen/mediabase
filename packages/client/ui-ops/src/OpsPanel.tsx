// @mediabase/ui-ops / OpsPanel.tsx — Base-framework Ops Console React panel.
// Talks exclusively to host `ops.*` RPC methods via ctx.rpc so every mediabase
// product automatically inherits node monitoring, alerting, guarded remote
// terminal execution, audit inspection, and AI diagnostic context.

import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@mediabase/connection'

export interface OpsStatusView {
  enabled: boolean
  listening: boolean
  host: string
  port: number
  tls: boolean
  onlineCount: number
  totalCount: number
}

export interface OpsNodeView {
  nodeId: string
  hostname: string
  platform: string
  arch: string
  version: string
  remoteAddress: string
  rttMs: number | null
  status: 'online' | 'stale'
  labels: Record<string, string>
}

export interface OpsMetricView {
  nodeId: string
  ts: number
  cpu: { usagePercent: number; loadAvg1m: number; cores: number }
  memory: { usagePercent: number; usedBytes: number; totalBytes: number }
  disks: Array<{ mount: string; usagePercent: number }>
  probes: Array<{ probe: string; ok: boolean; error?: string }>
}

export interface OpsAlertView {
  id: string
  ruleId: string
  nodeId: string
  severity: 'info' | 'warning' | 'critical'
  status: 'firing' | 'resolved'
  title: string
  message: string
  firedAt: number
}

export interface OpsAuditView {
  id: string
  ts: number
  actor: string
  nodeId: string
  action: string
  target: string
  allowed: boolean
  detail?: string
}

export interface OpsExecResultView {
  allowed: boolean
  stdout: string
  stderr: string
  exitCode: number | null
  deniedReason?: string
}

export interface OpsDiagnosticView {
  generatedAt: number
  nodeId: string
  summary: string
  activeAlerts: OpsAlertView[]
}

const cardStyle: CSSProperties = {
  border: '1px solid var(--border, #30363d)',
  borderRadius: 6,
  padding: '8px 10px',
  marginBottom: 8,
  fontSize: 12,
  background: 'var(--surface-2, rgba(255,255,255,0.03))',
}

const monoStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontSize: 11,
}

const btnStyle: CSSProperties = {
  padding: '3px 8px',
  fontSize: 11,
  borderRadius: 4,
  border: '1px solid var(--border, #30363d)',
  background: 'var(--surface-3, rgba(255,255,255,0.06))',
  color: 'inherit',
  cursor: 'pointer',
}

export function OpsPanel({ ctx }: { ctx: Context }): JSX.Element {
  const [status, setStatus] = useState<OpsStatusView | null>(null)
  const [nodes, setNodes] = useState<OpsNodeView[]>([])
  const [metricsByNode, setMetricsByNode] = useState<Record<string, OpsMetricView>>({})
  const [alerts, setAlerts] = useState<OpsAlertView[]>([])
  const [audit, setAudit] = useState<OpsAuditView[]>([])
  const [selectedNodeId, setSelectedNodeId] = useState<string>('')
  const [command, setCommand] = useState<string>('uname -a')
  const [execResult, setExecResult] = useState<OpsExecResultView | null>(null)
  const [diagBundle, setDiagBundle] = useState<OpsDiagnosticView | null>(null)
  const [busy, setBusy] = useState<boolean>(false)
  const [error, setError] = useState<string>('')

  const refresh = useCallback(async () => {
    const rpc = ctx.get('rpc')
    if (!rpc) return
    try {
      const st = await rpc.call<OpsStatusView>('ops.status', {})
      setStatus(st)
      setError('')
      if (!st.enabled) {
        setNodes([])
        setAlerts([])
        setAudit([])
        return
      }
      const [nodeList, latestMap, alertList, auditList] = await Promise.all([
        rpc.call<OpsNodeView[]>('ops.nodes.list', {}),
        rpc.call<Record<string, OpsMetricView>>('ops.metrics.latest', {}),
        rpc.call<OpsAlertView[]>('ops.alerts.list', { status: 'firing', limit: 30 }),
        rpc.call<OpsAuditView[]>('ops.audit.list', { limit: 15 }),
      ])
      setNodes(nodeList)
      setMetricsByNode(latestMap ?? {})
      setAlerts(alertList)
      setAudit(auditList)
      if (!selectedNodeId && nodeList.length > 0 && nodeList[0]) {
        setSelectedNodeId(nodeList[0].nodeId)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [ctx, selectedNodeId])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => {
      void refresh()
    }, 5000)
    return () => clearInterval(timer)
  }, [refresh])

  const handlePing = async (nodeId: string) => {
    const rpc = ctx.get('rpc')
    if (!rpc) return
    try {
      await rpc.call('ops.nodes.ping', { nodeId, timeoutMs: 4000 })
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleResolveAlert = async (alertId: string) => {
    const rpc = ctx.get('rpc')
    if (!rpc) return
    try {
      await rpc.call('ops.alerts.resolve', { alertId })
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleExec = async () => {
    const rpc = ctx.get('rpc')
    if (!rpc || !selectedNodeId || !command.trim()) return
    setBusy(true)
    setError('')
    try {
      const res = await rpc.call<OpsExecResultView>('ops.terminal.exec', {
        nodeId: selectedNodeId,
        command: command.trim(),
        timeoutMs: 15_000,
      })
      setExecResult(res)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDiagnose = async () => {
    const rpc = ctx.get('rpc')
    if (!rpc || !selectedNodeId) return
    setBusy(true)
    setError('')
    try {
      const bundle = await rpc.call<OpsDiagnosticView>('ops.diagnose.context', {
        nodeId: selectedNodeId,
      })
      setDiagBundle(bundle)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (status && !status.enabled) {
    return (
      <div style={cardStyle}>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>运维网关未启用 (ops-core)</div>
        <div style={{ opacity: 0.78, lineHeight: 1.5 }}>
          设置环境变量 <code style={monoStyle}>OPS_ENABLED=1</code>（或带产品前缀如{' '}
          <code style={monoStyle}>XMEDIA_OPS_ENABLED=1</code>）后重启宿主即可启用多节点监控、受控终端与告警诊断。
        </div>
      </div>
    )
  }

  return (
    <div>
      {error && (
        <div style={{ ...cardStyle, borderColor: 'var(--danger, #f85149)', color: 'var(--danger, #f85149)' }}>
          {error}
        </div>
      )}

      {/* Gateway status */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>
            {status?.listening ? '● 网关在线' : '○ 等待网关'} ({status?.onlineCount ?? 0}/{status?.totalCount ?? 0})
          </strong>
          <button type="button" style={btnStyle} onClick={() => void refresh()}>
            刷新
          </button>
        </div>
        {status && (
          <div style={{ ...monoStyle, opacity: 0.75, marginTop: 4 }}>
            {status.tls ? 'tls' : 'tcp'}://{status.host}:{status.port}
          </div>
        )}
      </div>

      {/* Active alerts */}
      {alerts.length > 0 && (
        <div style={{ ...cardStyle, borderColor: '#d29922' }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>活跃告警 ({alerts.length})</div>
          {alerts.map((a) => (
            <div
              key={a.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 6,
                padding: '4px 0',
                borderTop: '1px solid var(--border, #30363d)',
              }}
            >
              <div>
                <span style={{ fontWeight: 600, color: a.severity === 'critical' ? '#f85149' : '#d29922' }}>
                  [{a.severity}]
                </span>{' '}
                {a.nodeId}: {a.title}
                <div style={{ opacity: 0.75, fontSize: 11 }}>{a.message}</div>
              </div>
              <button type="button" style={btnStyle} onClick={() => void handleResolveAlert(a.id)}>
                消除
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Online nodes & metrics */}
      <div style={cardStyle}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>在线节点 ({nodes.length})</div>
        {nodes.length === 0 ? (
          <div style={{ opacity: 0.7 }}>暂无已连接的 ops-agent 节点</div>
        ) : (
          nodes.map((node) => {
            const m = metricsByNode[node.nodeId]
            const selected = node.nodeId === selectedNodeId
            return (
              <div
                key={node.nodeId}
                onClick={() => setSelectedNodeId(node.nodeId)}
                style={{
                  padding: '6px 8px',
                  marginBottom: 4,
                  borderRadius: 4,
                  cursor: 'pointer',
                  border: selected
                    ? '1px solid var(--accent, #58a6ff)'
                    : '1px solid var(--border, #30363d)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontWeight: 600 }}>{node.nodeId}</span>
                  <button
                    type="button"
                    style={btnStyle}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handlePing(node.nodeId)
                    }}
                  >
                    Ping {node.rttMs !== null ? `${node.rttMs}ms` : ''}
                  </button>
                </div>
                <div style={{ ...monoStyle, opacity: 0.75, marginTop: 2 }}>
                  {node.platform}/{node.arch} · {node.status}
                </div>
                {m && (
                  <div style={{ ...monoStyle, marginTop: 4 }}>
                    CPU {m.cpu.usagePercent.toFixed(1)}% · MEM {m.memory.usagePercent.toFixed(1)}%
                    {m.probes.length > 0 && (
                      <> · Probes {m.probes.filter((p) => p.ok).length}/{m.probes.length} OK</>
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {/* Guarded remote terminal & AI diagnostic context */}
      {selectedNodeId && (
        <div style={cardStyle}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>
            受控终端 & AI 诊断 ({selectedNodeId})
          </div>
          <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
            <input
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="输入受控诊断命令..."
              style={{
                flex: 1,
                ...monoStyle,
                padding: '4px 6px',
                borderRadius: 4,
                border: '1px solid var(--border, #30363d)',
                background: 'transparent',
                color: 'inherit',
              }}
            />
            <button type="button" style={btnStyle} disabled={busy} onClick={() => void handleExec()}>
              执行
            </button>
            <button type="button" style={btnStyle} disabled={busy} onClick={() => void handleDiagnose()}>
              诊断包
            </button>
          </div>
          {execResult && (
            <pre
              style={{
                ...monoStyle,
                margin: '4px 0 0',
                padding: 6,
                borderRadius: 4,
                background: 'rgba(0,0,0,0.25)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
                maxHeight: 140,
                overflow: 'auto',
              }}
            >
              {!execResult.allowed
                ? `[DENIED] ${execResult.deniedReason ?? 'blocked by command policy'}`
                : (execResult.stdout || execResult.stderr || `(exit ${String(execResult.exitCode)})`)}
            </pre>
          )}
          {diagBundle && (
            <div style={{ ...monoStyle, marginTop: 6, opacity: 0.9 }}>
              <div>摘要: {diagBundle.summary}</div>
            </div>
          )}
        </div>
      )}

      {/* Recent audit log */}
      {audit.length > 0 && (
        <div style={cardStyle}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>最近审计 ({audit.length})</div>
          <div style={{ maxHeight: 120, overflow: 'auto', ...monoStyle }}>
            {audit.slice(-8).reverse().map((e) => (
              <div key={e.id} style={{ padding: '2px 0', opacity: e.allowed ? 0.85 : 1, color: e.allowed ? 'inherit' : '#f85149' }}>
                [{e.allowed ? 'OK' : 'DENY'}] {e.nodeId} {e.action}: {e.target}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
