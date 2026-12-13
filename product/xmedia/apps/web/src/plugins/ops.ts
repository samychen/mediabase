import type { UiPanelDef } from '../types.ts'

interface OpsStatusView {
  enabled?: boolean
  listening?: boolean
  host?: string
  port?: number
  tls?: boolean
  onlineCount?: number
  totalCount?: number
}

interface OpsNodeView {
  nodeId: string
  sessionId: string
  hostname: string
  platform: string
  arch: string
  version: string
  remoteAddress: string
  rttMs: number | null
  status: 'online' | 'stale'
  labels?: Record<string, string>
}

interface OpsProbeReadingView {
  probe: string
  ok: boolean
  metrics?: Record<string, unknown>
  error?: string
}

interface OpsMetricView {
  nodeId: string
  ts: number
  cpu: { usagePercent: number; loadAvg1m: number; cores: number }
  memory: { usagePercent: number; usedBytes: number; totalBytes: number }
  disks: Array<{ mount: string; usagePercent: number }>
  probes: OpsProbeReadingView[]
}

interface OpsAlertView {
  id: string
  ruleId: string
  nodeId: string
  severity: 'info' | 'warning' | 'critical'
  status: 'firing' | 'resolved'
  title: string
  message: string
  firedAt: number
}

interface OpsAuditView {
  id: string
  ts: number
  actor: string
  nodeId: string
  action: string
  target: string
  allowed: boolean
  detail?: string
}

interface OpsExecResultView {
  allowed?: boolean
  stdout?: string
  stderr?: string
  exitCode?: number | null
  deniedReason?: string
  matchedRule?: string
}

interface OpsDiagnosticBundleView {
  generatedAt: number
  nodeId: string
  summary: string
  activeAlerts: OpsAlertView[]
  latestMetrics: OpsMetricView | null
  recentAudit: OpsAuditView[]
}

const esc = (value: unknown): string =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

const fmtTime = (ts?: number): string => {
  if (!ts) return '-'
  try {
    return new Date(ts).toLocaleTimeString()
  } catch {
    return String(ts)
  }
}

const plugin: UiPanelDef = {
  id: 'ops',
  title: '运维监控',
  area: 'sidebar',
  group: '系统',
  order: 95,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',

  mount(el, ctx) {
    const { call, show } = ctx

    let selectedNodeId = ''
    let alertFilter: 'firing' | 'all' = 'firing'
    let lastBundle: OpsDiagnosticBundleView | null = null
    let lastNodes: OpsNodeView[] = []
    let lastMetrics: Record<string, OpsMetricView> = {}
    let lastAlerts: OpsAlertView[] = []
    let lastAudit: OpsAuditView[] = []
    let timer: ReturnType<typeof setInterval> | null = null

    el.innerHTML = `
      <header class="view-head">
        <h1>运维监控中心（ops-core）</h1>
        <p>跨产品基础框架多节点观测、实时指标与硬件探针、阈值告警、受控远程终端、AI 根因诊断与操作审计。</p>
      </header>

      <div class="panel" id="ops-status-panel">
        <div class="row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <strong id="ops-gw-badge">网关状态检测中…</strong>
            <span id="ops-gw-addr" class="label" style="font-family:monospace"></span>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <label class="label" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer">
              <input id="ops-auto-refresh" type="checkbox" checked /> 自动刷新 (5s)
            </label>
            <button id="ops-refresh-btn" class="btn" type="button">立即刷新</button>
          </div>
        </div>
        <div id="ops-disabled-hint" style="display:none;margin-top:10px;padding:10px 12px;border-radius:6px;border:1px solid var(--xm-border,rgba(255,255,255,0.12));font-size:13px;line-height:1.6">
          <strong>ops-core 节点网关当前未启用。</strong>启动 XMedia 宿主时设置环境变量即可开启：
          <pre style="margin:6px 0 0;padding:8px">XMEDIA_OPS_ENABLED=1 XMEDIA_OPS_TOKENS=your-secret pnpm run host:xmedia</pre>
          <div style="margin-top:6px;opacity:0.85">被管节点使用 <code>node ./runtime/ops-agent.cjs</code>（或 <code>OPS_SERVER_HOST=127.0.0.1 OPS_SERVER_PORT=9443 OPS_TOKEN=your-secret</code>）即可接入。</div>
        </div>
      </div>

      <div id="ops-active-body">
        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
            <h2 style="margin:0;font-size:15px">在线节点与实时指标 <span id="ops-nodes-count" class="label"></span></h2>
          </div>
          <div id="ops-nodes-list" style="display:grid;gap:8px"></div>
        </div>

        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">
            <h2 style="margin:0;font-size:15px">告警中心 <span id="ops-alerts-count" class="label"></span></h2>
            <div style="display:flex;gap:6px">
              <button id="ops-alerts-firing-btn" class="btn primary" type="button">触发中</button>
              <button id="ops-alerts-all-btn" class="btn" type="button">全部历史</button>
            </div>
          </div>
          <div id="ops-alerts-list"></div>
        </div>

        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">
            <h2 style="margin:0;font-size:15px">受控远程终端 &amp; AI 根因诊断</h2>
            <span id="ops-target-label" class="label">未选择节点</span>
          </div>
          <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
            <button class="btn ops-quick-cmd" data-cmd="uname -a" type="button">uname -a</button>
            <button class="btn ops-quick-cmd" data-cmd="uptime" type="button">uptime</button>
            <button class="btn ops-quick-cmd" data-cmd="df -h" type="button">df -h</button>
            <button class="btn ops-quick-cmd" data-cmd="nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader" type="button">nvidia-smi</button>
          </div>
          <div class="row" style="gap:8px;flex-wrap:wrap">
            <input id="ops-cmd-input" type="text" value="uname -a" placeholder="输入受命令黑名单与审计保护的诊断命令…" style="flex:1;min-width:220px;font-family:monospace" />
            <button id="ops-exec-btn" class="btn primary" type="button">执行命令</button>
            <button id="ops-diag-btn" class="btn" type="button">生成诊断包</button>
            <button id="ops-copilot-btn" class="btn" type="button">交给 AI Copilot 诊断</button>
          </div>
          <pre id="ops-exec-output" style="margin-top:10px;max-height:220px;overflow:auto;display:none"></pre>
          <pre id="ops-diag-output" style="margin-top:10px;max-height:240px;overflow:auto;display:none"></pre>
        </div>

        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
            <h2 style="margin:0;font-size:15px">最近操作审计日志 <span id="ops-audit-count" class="label"></span></h2>
          </div>
          <div id="ops-audit-list" style="max-height:220px;overflow:auto;font-family:monospace;font-size:12px"></div>
        </div>
      </div>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    const renderNodes = (): void => {
      const container = $id('ops-nodes-list')
      $id('ops-nodes-count').textContent = `(${lastNodes.length})`
      if (lastNodes.length === 0) {
        container.innerHTML = '<div class="label">暂无已连接的 ops-agent 节点。</div>'
        $id('ops-target-label').textContent = '未选择节点'
        return
      }
      if (!selectedNodeId || !lastNodes.some((n) => n.nodeId === selectedNodeId)) {
        selectedNodeId = lastNodes[0]!.nodeId
      }
      $id('ops-target-label').textContent = `当前目标节点：${selectedNodeId}`

      container.innerHTML = lastNodes
        .map((n) => {
          const m = lastMetrics[n.nodeId]
          const isSelected = n.nodeId === selectedNodeId
          const maxDisk = m && m.disks.length > 0
            ? m.disks.reduce((a, b) => (b.usagePercent > a.usagePercent ? b : a), m.disks[0]!)
            : null
          const probesHtml = m && m.probes.length > 0
            ? m.probes
                .map(
                  (p) =>
                    `<span style="display:inline-block;padding:1px 6px;border-radius:4px;margin-right:4px;font-size:11px;border:1px solid ${
                      p.ok ? 'rgba(63,185,80,0.5)' : 'rgba(248,81,73,0.6)'
                    };color:${p.ok ? '#3fb950' : '#f85149'}">${esc(p.probe)}: ${p.ok ? 'OK' : esc(p.error ?? 'FAIL')}</span>`,
                )
                .join('')
            : ''
          return `
            <div class="ops-node-card" data-node="${esc(n.nodeId)}" style="padding:10px 12px;border-radius:6px;cursor:pointer;border:1px solid ${
              isSelected ? 'var(--xm-accent,#58a6ff)' : 'var(--xm-border,rgba(255,255,255,0.12))'
            };background:${isSelected ? 'rgba(88,166,255,0.08)' : 'transparent'}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <div>
                  <strong>${esc(n.nodeId)}</strong>
                  <span class="label" style="margin-left:8px;font-family:monospace">${esc(n.platform)}/${esc(n.arch)} · ${esc(n.remoteAddress)}</span>
                  <span style="margin-left:8px;font-size:11px;color:${n.status === 'online' ? '#3fb950' : '#d29922'}">${esc(n.status)}</span>
                </div>
                <div style="display:flex;gap:6px">
                  <button class="btn ops-ping-btn" data-node="${esc(n.nodeId)}" type="button">Ping ${n.rttMs !== null ? `${n.rttMs}ms` : ''}</button>
                  <button class="btn ops-disconnect-btn" data-node="${esc(n.nodeId)}" type="button">断开</button>
                </div>
              </div>
              ${
                m
                  ? `<div style="margin-top:6px;font-family:monospace;font-size:12px;opacity:0.9">
                      CPU ${m.cpu.usagePercent.toFixed(1)}% (load1m ${m.cpu.loadAvg1m.toFixed(2)}) ·
                      MEM ${m.memory.usagePercent.toFixed(1)}% (${Math.round(m.memory.usedBytes / 1048576)}/${Math.round(m.memory.totalBytes / 1048576)} MiB)
                      ${maxDisk ? ` · DISK ${esc(maxDisk.mount)} ${maxDisk.usagePercent.toFixed(1)}%` : ''}
                    </div>`
                  : '<div class="label" style="margin-top:6px">等待首帧指标上报…</div>'
              }
              ${probesHtml ? `<div style="margin-top:6px">${probesHtml}</div>` : ''}
            </div>`
        })
        .join('')

      container.querySelectorAll<HTMLElement>('.ops-node-card').forEach((card) => {
        card.addEventListener('click', () => {
          const nid = card.dataset.node ?? ''
          if (!nid) return
          selectedNodeId = nid
          renderNodes()
        })
      })
      container.querySelectorAll<HTMLButtonElement>('.ops-ping-btn').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
          ev.stopPropagation()
          const nid = btn.dataset.node ?? ''
          if (!nid) return
          const res = await call('ops.nodes.ping', { nodeId: nid, timeoutMs: 4000 })
          show(res)
          await refresh()
        })
      })
      container.querySelectorAll<HTMLButtonElement>('.ops-disconnect-btn').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
          ev.stopPropagation()
          const nid = btn.dataset.node ?? ''
          if (!nid) return
          const res = await call('ops.nodes.disconnect', { nodeId: nid })
          show(res)
          await refresh()
        })
      })
    }

    const renderAlerts = (): void => {
      const container = $id('ops-alerts-list')
      $id('ops-alerts-count').textContent = `(${lastAlerts.length})`
      if (lastAlerts.length === 0) {
        container.innerHTML = `<div class="label">${alertFilter === 'firing' ? '当前无触发中的告警。' : '暂无历史告警记录。'}</div>`
        return
      }
      container.innerHTML = lastAlerts
        .slice()
        .reverse()
        .map((a) => {
          const color = a.severity === 'critical' ? '#f85149' : a.severity === 'warning' ? '#d29922' : '#58a6ff'
          return `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--xm-border,rgba(255,255,255,0.08))">
              <div>
                <span style="font-weight:600;color:${color}">[${esc(a.severity)}]</span>
                <strong>${esc(a.nodeId)}</strong> · ${esc(a.title)}
                <span class="label" style="margin-left:6px">${esc(a.status)} · ${fmtTime(a.firedAt)}</span>
                <div class="label" style="margin-top:2px">${esc(a.message)}</div>
              </div>
              ${
                a.status === 'firing'
                  ? `<button class="btn ops-resolve-alert-btn" data-alert="${esc(a.id)}" type="button">消除</button>`
                  : ''
              }
            </div>`
        })
        .join('')

      container.querySelectorAll<HTMLButtonElement>('.ops-resolve-alert-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const aid = btn.dataset.alert ?? ''
          if (!aid) return
          const res = await call('ops.alerts.resolve', { alertId: aid })
          show(res)
          await refresh()
        })
      })
    }

    const renderAudit = (): void => {
      const container = $id('ops-audit-list')
      $id('ops-audit-count').textContent = `(${lastAudit.length})`
      if (lastAudit.length === 0) {
        container.innerHTML = '<div class="label">暂无审计日志记录。</div>'
        return
      }
      container.innerHTML = lastAudit
        .slice()
        .reverse()
        .map(
          (e) =>
            `<div style="padding:3px 0;border-bottom:1px solid rgba(255,255,255,0.05);color:${
              e.allowed ? 'inherit' : '#f85149'
            }">${fmtTime(e.ts)} [${e.allowed ? 'OK' : 'DENY'}] ${esc(e.nodeId)} ${esc(e.action)} → ${esc(e.target)}${
              e.detail ? ` (${esc(e.detail)})` : ''
            }</div>`,
        )
        .join('')
    }

    const refresh = async (): Promise<void> => {
      const statusRes = await call<OpsStatusView>('ops.status')
      if (statusRes?.error) {
        $id('ops-gw-badge').textContent = '网关状态读取失败'
        $id('ops-gw-addr').textContent = statusRes.error.message ?? ''
        return
      }
      const enabled = Boolean(statusRes.enabled)
      $id('ops-disabled-hint').style.display = enabled ? 'none' : ''
      $id('ops-active-body').style.display = enabled ? '' : 'none'

      if (!enabled) {
        $id('ops-gw-badge').textContent = '○ 运维网关未启用'
        $id('ops-gw-addr').textContent = ''
        return
      }

      $id('ops-gw-badge').textContent = `${statusRes.listening ? '● 网关在线' : '○ 网关启动中'} · 在线节点 ${statusRes.onlineCount ?? 0}/${statusRes.totalCount ?? 0}`
      $id('ops-gw-addr').textContent = `${statusRes.tls ? 'tls' : 'tcp'}://${statusRes.host ?? '127.0.0.1'}:${statusRes.port ?? 9443}`

      const [nodesRes, metricsRes, alertsRes, auditRes] = await Promise.all([
        call<OpsNodeView[]>('ops.nodes.list'),
        call<Record<string, OpsMetricView>>('ops.metrics.latest'),
        call<OpsAlertView[]>(
          'ops.alerts.list',
          alertFilter === 'firing' ? { status: 'firing', limit: 50 } : { limit: 100 },
        ),
        call<OpsAuditView[]>('ops.audit.list', { limit: 30 }),
      ])

      lastNodes = Array.isArray(nodesRes) ? nodesRes : []
      lastMetrics = metricsRes && !metricsRes.error ? (metricsRes as Record<string, OpsMetricView>) : {}
      lastAlerts = Array.isArray(alertsRes) ? alertsRes : []
      lastAudit = Array.isArray(auditRes) ? auditRes : []

      renderNodes()
      renderAlerts()
      renderAudit()
    }

    $id('ops-refresh-btn').addEventListener('click', () => {
      void refresh()
    })

    $id('ops-alerts-firing-btn').addEventListener('click', () => {
      alertFilter = 'firing'
      $id('ops-alerts-firing-btn').classList.add('primary')
      $id('ops-alerts-all-btn').classList.remove('primary')
      void refresh()
    })

    $id('ops-alerts-all-btn').addEventListener('click', () => {
      alertFilter = 'all'
      $id('ops-alerts-all-btn').classList.add('primary')
      $id('ops-alerts-firing-btn').classList.remove('primary')
      void refresh()
    })

    el.querySelectorAll<HTMLButtonElement>('.ops-quick-cmd').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $id<HTMLInputElement>('ops-cmd-input')
        input.value = btn.dataset.cmd ?? ''
        input.focus()
      })
    })

    $id('ops-exec-btn').addEventListener('click', async () => {
      const cmd = $id<HTMLInputElement>('ops-cmd-input').value.trim()
      const outEl = $id('ops-exec-output')
      if (!selectedNodeId || !cmd) {
        outEl.style.display = ''
        outEl.textContent = '请先选择一个在线节点并输入命令。'
        return
      }
      outEl.style.display = ''
      outEl.textContent = `正在在 ${selectedNodeId} 执行: ${cmd} …`
      const res = await call<OpsExecResultView>('ops.terminal.exec', {
        nodeId: selectedNodeId,
        command: cmd,
        timeoutMs: 15_000,
      })
      show(res)
      if (res?.error) {
        outEl.textContent = `[RPC ERROR] ${res.error.message ?? JSON.stringify(res.error)}`
      } else if (res.allowed === false) {
        outEl.textContent = `[命令已被安全策略拦截] ${res.deniedReason ?? 'blocked'}${res.matchedRule ? ` (rule: ${res.matchedRule})` : ''}`
      } else {
        const parts: string[] = []
        if (res.stdout) parts.push(res.stdout)
        if (res.stderr) parts.push(`[stderr]\n${res.stderr}`)
        parts.push(`[exit ${String(res.exitCode ?? 0)}]`)
        outEl.textContent = parts.join('\n')
      }
      await refresh()
    })

    const fetchDiagnosticBundle = async (): Promise<OpsDiagnosticBundleView | null> => {
      const diagEl = $id('ops-diag-output')
      if (!selectedNodeId) {
        diagEl.style.display = ''
        diagEl.textContent = '请先选择一个在线节点。'
        return null
      }
      diagEl.style.display = ''
      diagEl.textContent = `正在汇总 ${selectedNodeId} 诊断上下文…`
      const res = await call<OpsDiagnosticBundleView>('ops.diagnose.context', { nodeId: selectedNodeId })
      show(res)
      if (res?.error) {
        diagEl.textContent = `[诊断上下文获取失败] ${res.error.message ?? JSON.stringify(res.error)}`
        return null
      }
      lastBundle = res
      diagEl.textContent = `${res.summary}\n\n${JSON.stringify(res, null, 2)}`
      return res
    }

    $id('ops-diag-btn').addEventListener('click', () => {
      void fetchDiagnosticBundle()
    })

    $id('ops-copilot-btn').addEventListener('click', async () => {
      const bundle = lastBundle && lastBundle.nodeId === selectedNodeId
        ? lastBundle
        : await fetchDiagnosticBundle()
      if (!bundle) return
      if (ctx.askCopilot) {
        ctx.askCopilot(
          `请根据以下 ops-core 节点诊断上下文，分析节点 "${bundle.nodeId}" 当前健康状况、告警根因并给出排查建议：\n\`\`\`json\n${JSON.stringify(bundle, null, 2)}\n\`\`\``,
          true,
        )
      }
    })

    void refresh()
    timer = setInterval(() => {
      const auto = $id<HTMLInputElement>('ops-auto-refresh')
      if (!auto?.checked) return
      if (document.visibilityState !== 'visible') return
      if (ctx.activeView && ctx.activeView() !== 'ops') return
      void refresh()
    }, 5000)

    ;(el as HTMLElement & { __opsCleanup?: () => void }).__opsCleanup = () => {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }
  },

  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __opsCleanup?: () => void }).__opsCleanup?.()
  },
}

export default plugin
