// @mediabase/ui-ops / OpsPanel.tsx — Base-framework Ops Console React panel.
// Talks exclusively to host `ops.*` RPC methods via ctx.rpc so every mediabase
// product automatically inherits full-stack node monitoring, offline retention,
// time-window sparklines, fleet health inspection, guarded remote terminal, and AI diagnostics.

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
  offlineCount?: number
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
  status: 'online' | 'stale' | 'offline'
  labels: Record<string, string>
}

export interface OpsMetricView {
  nodeId: string
  ts: number
  cpu: { usagePercent: number; loadAvg1m: number; cores: number }
  memory: { usagePercent: number; usedBytes: number; totalBytes: number }
  disks: Array<{ mount: string; usagePercent: number }>
  probes: Array<{ probe: string; ok: boolean; error?: string }>
  network?: Array<{ iface: string; rxBytesPerSec: number; txBytesPerSec: number }>
  gpus?: Array<{ index: number; name: string; utilizationPercent?: number; temperatureC?: number }>
  topProcesses?: Array<{ pid: number; name: string; cpuPercent: number; rssKb: number }>
  containers?: Array<{ id: string; name: string; state: string }>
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
  silenced?: boolean
}

export interface OpsAuditView {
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

export interface OpsFleetInspectView {
  score: number
  grade: string
  onlineNodes: number
  offlineNodes: number
  firingAlerts: number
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

function MiniSparkline({ values, color }: { values: number[]; color: string }): JSX.Element {
  const w = 160
  const h = 28
  const pts = values
    .map((v, i) => {
      const x = values.length <= 1 ? w : (i / (values.length - 1)) * w
      const y = h - (Math.max(0, Math.min(100, v)) / 100) * (h - 4) - 2
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: h, display: 'block' }}>
      {pts && <polyline fill="none" stroke={color} strokeWidth={1.8} points={pts} />}
    </svg>
  )
}

export function OpsPanel({ ctx }: { ctx: Context }): JSX.Element {
  const [status, setStatus] = useState<OpsStatusView | null>(null)
  const [nodes, setNodes] = useState<OpsNodeView[]>([])
  const [metricsByNode, setMetricsByNode] = useState<Record<string, OpsMetricView>>({})
  const [history, setHistory] = useState<OpsMetricView[]>([])
  const [windowMs, setWindowMs] = useState<number>(15 * 60_000)
  const [alerts, setAlerts] = useState<OpsAlertView[]>([])
  const [audit, setAudit] = useState<OpsAuditView[]>([])
  const [selectedNodeId, setSelectedNodeId] = useState<string>('')
  const [command, setCommand] = useState<string>('uname -a')
  const [execResult, setExecResult] = useState<OpsExecResultView | null>(null)
  const [diagBundle, setDiagBundle] = useState<OpsDiagnosticView | null>(null)
  const [inspect, setInspect] = useState<OpsFleetInspectView | null>(null)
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
      const target = selectedNodeId || nodeList[0]?.nodeId || ''
      if (!selectedNodeId && target) setSelectedNodeId(target)
      if (target) {
        const hist = await rpc.call<OpsMetricView[]>('ops.metrics.history', {
          nodeId: target,
          windowMs,
          maxPoints: 60,
        })
        setHistory(Array.isArray(hist) ? hist : [])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [ctx, selectedNodeId, windowMs])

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

  const handleInspect = async () => {
    const rpc = ctx.get('rpc')
    if (!rpc) return
    setBusy(true)
    try {
      const rep = await rpc.call<OpsFleetInspectView>('ops.inspect.report', {})
      setInspect(rep)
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
          设置环境变量 <code style={monoStyle}>OPS_ENABLED=1</code> 后重启宿主即可启用全量监控、拨测、远程文件与告警诊断。
        </div>
      </div>
    )
  }

  const selectedMetric = selectedNodeId ? metricsByNode[selectedNodeId] : undefined

  return (
    <div>
      {error && (
        <div style={{ ...cardStyle, borderColor: 'var(--danger, #f85149)', color: 'var(--danger, #f85149)' }}>
          {error}
        </div>
      )}

      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <strong>
            {status?.listening ? '● 网关在线' : '○ 等待网关'} ({status?.onlineCount ?? 0}/{status?.totalCount ?? 0})
          </strong>
          <div style={{ display: 'flex', gap: 4 }}>
            <button type="button" style={btnStyle} disabled={busy} onClick={() => void handleInspect()}>
              健康巡检
            </button>
            <button type="button" style={btnStyle} onClick={() => void refresh()}>
              刷新
            </button>
          </div>
        </div>
        {status && (
          <div style={{ ...monoStyle, opacity: 0.75, marginTop: 4 }}>
            {status.tls ? 'tls' : 'tcp'}://{status.host}:{status.port}
            {inspect ? ` · 评分 ${inspect.score}/100 (${inspect.grade})` : ''}
          </div>
        )}
      </div>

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
                {a.silenced ? '[静默] ' : ''}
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

      <div style={cardStyle}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>节点集群 ({nodes.length})</div>
        {nodes.length === 0 ? (
          <div style={{ opacity: 0.7 }}>暂无已连接的 ops-agent 节点</div>
        ) : (
          nodes.map((node) => {
            const m = metricsByNode[node.nodeId]
            const selected = node.nodeId === selectedNodeId
            const rxKb = Math.round((m?.network?.reduce((s, n) => s + n.rxBytesPerSec, 0) ?? 0) / 1024)
            const txKb = Math.round((m?.network?.reduce((s, n) => s + n.txBytesPerSec, 0) ?? 0) / 1024)
            return (
              <div
                key={node.nodeId}
                onClick={() => setSelectedNodeId(node.nodeId)}
                style={{
                  padding: '6px 8px',
                  marginBottom: 4,
                  borderRadius: 4,
                  cursor: 'pointer',
                  opacity: node.status === 'offline' ? 0.72 : 1,
                  border: selected
                    ? '1px solid var(--accent, #58a6ff)'
                    : '1px solid var(--border, #30363d)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontWeight: 600 }}>{node.nodeId}</span>
                  {node.status !== 'offline' && (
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
                  )}
                </div>
                <div style={{ ...monoStyle, opacity: 0.75, marginTop: 2 }}>
                  {node.platform}/{node.arch} · {node.status}
                </div>
                {m && (
                  <div style={{ ...monoStyle, marginTop: 4 }}>
                    CPU {m.cpu.usagePercent.toFixed(1)}% · MEM {m.memory.usagePercent.toFixed(1)}% · NET ↓{rxKb}/↑{txKb} KB/s
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {selectedMetric && history.length > 1 && (
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <strong>趋势 ({selectedNodeId})</strong>
            <div style={{ display: 'flex', gap: 4 }}>
              {[
                { label: '15m', ms: 15 * 60_000 },
                { label: '1h', ms: 60 * 60_000 },
                { label: '24h', ms: 24 * 3600_000 },
              ].map((w) => (
                <button
                  key={w.label}
                  type="button"
                  style={{ ...btnStyle, opacity: windowMs === w.ms ? 1 : 0.6 }}
                  onClick={() => setWindowMs(w.ms)}
                >
                  {w.label}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <div style={{ ...monoStyle, color: '#3fb950' }}>CPU {selectedMetric.cpu.usagePercent.toFixed(1)}%</div>
              <MiniSparkline values={history.map((h) => h.cpu.usagePercent)} color="#3fb950" />
            </div>
            <div>
              <div style={{ ...monoStyle, color: '#58a6ff' }}>MEM {selectedMetric.memory.usagePercent.toFixed(1)}%</div>
              <MiniSparkline values={history.map((h) => h.memory.usagePercent)} color="#58a6ff" />
            </div>
          </div>
        </div>
      )}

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

      {audit.length > 0 && (
        <div style={cardStyle}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>最近审计 ({audit.length})</div>
          <div style={{ maxHeight: 120, overflow: 'auto', ...monoStyle }}>
            {audit.slice(-8).reverse().map((e, idx) => (
              <div key={`${e.ts}-${idx}`} style={{ padding: '2px 0', opacity: e.allowed ? 0.85 : 1, color: e.allowed ? 'inherit' : '#f85149' }}>
                [{e.allowed ? 'OK' : 'DENY'}] {e.nodeId} {e.action}: {e.target}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
