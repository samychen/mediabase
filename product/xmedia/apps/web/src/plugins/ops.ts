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

interface NetworkIfView {
  iface: string
  rxBytesPerSec: number
  txBytesPerSec: number
  totalRxBytes: number
  totalTxBytes: number
}

interface DiskView {
  mount: string
  filesystem?: string
  totalBytes: number
  usedBytes: number
  freeBytes: number
  usagePercent: number
}

interface GpuView {
  index: number
  name: string
  vendor: string
  utilizationPercent?: number
  memoryUsedMb?: number
  memoryTotalMb?: number
  temperatureC?: number
  encoderPercent?: number
  decoderPercent?: number
}

interface ProcessView {
  pid: number
  name: string
  cpuPercent: number
  memPercent: number
  rssKb: number
  command: string
}

interface ListeningPortView {
  protocol: string
  address: string
  port: number
  pid?: number
  process?: string
}

interface ContainerView {
  id: string
  name: string
  image: string
  state: string
  status: string
  cpuPercent?: number
  memUsage?: string
}

interface ServiceView {
  name: string
  manager: string
  status: string
  subState?: string
}

interface OpsMetricView {
  nodeId: string
  ts: number
  uptimeSec?: number
  cpu: { usagePercent: number; loadAvg1m: number; loadAvg5m?: number; loadAvg15m?: number; cores: number }
  memory: { usagePercent: number; usedBytes: number; totalBytes: number }
  disks: DiskView[]
  probes: OpsProbeReadingView[]
  network?: NetworkIfView[]
  diskIo?: { readBytesPerSec: number; writeBytesPerSec: number; readOpsPerSec: number; writeOpsPerSec: number }
  tcp?: { established: number; listen: number; timeWait: number; closeWait: number; total: number }
  gpus?: GpuView[]
  topProcesses?: ProcessView[]
  listeningPorts?: ListeningPortView[]
  containers?: ContainerView[]
  services?: ServiceView[]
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

interface OpsAlertRuleView {
  id: string
  name: string
  enabled: boolean
  metric: string
  operator: string
  threshold: number
  severity: string
  nodePattern?: string
  durationMs?: number
  cooldownMs?: number
}

interface OpsChannelView {
  id: string
  name: string
  type: string
  url: string
  enabled: boolean
  minSeverity?: string
  notifyOnResolve?: boolean
}

interface SyntheticTargetView {
  id: string
  name: string
  type: 'http' | 'tcp' | 'ssl'
  target: string
  enabled: boolean
  intervalMs?: number
  sslWarnDays?: number
}

interface SyntheticResultView {
  id: string
  name: string
  type: 'http' | 'tcp' | 'ssl'
  target: string
  ok: boolean
  checkedAt: number
  latencyMs: number
  statusCode?: number
  sslDaysRemaining?: number
  sslValidTo?: string
  error?: string
}

interface OpsAuditView {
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

interface OpsLogTailView {
  ok?: boolean
  source?: string
  target?: string
  lines?: string[]
  truncated?: boolean
  error?: string
}

interface OpsDiagnosticBundleView {
  generatedAt: number
  nodeId: string
  summary: string
  activeAlerts: OpsAlertView[]
  latestMetrics: OpsMetricView | null
  recentAudit: OpsAuditView[]
}

type DetailTab = 'overview' | 'procs' | 'services' | 'probes' | 'terminal' | 'alerts'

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

const fmtBytes = (bytes?: number): string => {
  if (bytes === undefined || !Number.isFinite(bytes)) return '-'
  const abs = Math.abs(bytes)
  if (abs >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
  if (abs >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  if (abs >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${Math.round(bytes)} B`
}

const fmtRate = (bytesPerSec?: number): string => `${fmtBytes(bytesPerSec ?? 0)}/s`

const fmtUptime = (sec?: number): string => {
  if (!sec || !Number.isFinite(sec)) return '-'
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return d > 0 ? `${d}d ${h}h ${m}m` : `${h}h ${m}m`
}

function renderSparklineSvg(
  title: string,
  series: Array<{ label: string; color: string; values: number[] }>,
  unit: string,
  fixedMax?: number,
): string {
  const w = 320
  const h = 92
  const padL = 6
  const padR = 6
  const padT = 10
  const padB = 10
  const allVals = series.flatMap((s) => s.values)
  const maxVal = fixedMax ?? Math.max(1, ...allVals)

  const paths = series
    .map((s) => {
      if (s.values.length === 0) return ''
      const n = s.values.length
      const pts = s.values
        .map((v, i) => {
          const x = n === 1 ? w - padR : padL + (i / (n - 1)) * (w - padL - padR)
          const clamped = Math.max(0, Math.min(maxVal, v))
          const y = h - padB - (clamped / maxVal) * (h - padT - padB)
          return `${x.toFixed(1)},${y.toFixed(1)}`
        })
        .join(' ')
      return `<polyline fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" points="${pts}" />`
    })
    .join('')

  const legend = series
    .map((s) => {
      const latest = s.values.length > 0 ? s.values[s.values.length - 1]! : 0
      return `<span style="margin-left:10px;font-size:11px;font-family:monospace;color:${s.color}">${esc(s.label)} ${latest.toFixed(1)}${esc(unit)}</span>`
    })
    .join('')

  return `
    <div style="border:1px solid var(--xm-border,rgba(255,255,255,0.1));border-radius:6px;padding:8px 10px;background:rgba(0,0,0,0.16)">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;flex-wrap:wrap">
        <strong style="font-size:12px">${esc(title)}</strong>
        <div>${legend}</div>
      </div>
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:88px;display:block">
        <line x1="0" y1="${padT}" x2="${w}" y2="${padT}" stroke="rgba(255,255,255,0.06)" />
        <line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="rgba(255,255,255,0.06)" />
        <line x1="0" y1="${h - padB}" x2="${w}" y2="${h - padB}" stroke="rgba(255,255,255,0.06)" />
        ${paths || `<text x="12" y="${h / 2}" fill="rgba(255,255,255,0.4)" font-size="11">等待时序样本…</text>`}
      </svg>
    </div>`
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
    let procSort: 'cpu' | 'rss' = 'cpu'
    let lastBundle: OpsDiagnosticBundleView | null = null
    let lastNodes: OpsNodeView[] = []
    let lastMetrics: Record<string, OpsMetricView> = {}
    let lastHistory: OpsMetricView[] = []
    let lastAlerts: OpsAlertView[] = []
    let lastRules: OpsAlertRuleView[] = []
    let lastChannels: OpsChannelView[] = []
    let lastSynthetic: { targets: SyntheticTargetView[]; results: SyntheticResultView[] } = { targets: [], results: [] }
    let lastAudit: OpsAuditView[] = []
    let lastLogLines: string[] = []
    let cmdHistory: string[] = []
    let cmdHistIdx = -1
    let termTranscript: string[] = []
    let timer: ReturnType<typeof setInterval> | null = null

    el.innerHTML = `
      <header class="view-head">
        <h1>运维监控中心（ops-core）</h1>
        <p>全栈多节点可观测性：主机/硬件/GPU/网络/磁盘趋势、进程与端口、容器与服务、HTTP/TCP/SSL 拨测、实时日志、受控终端、自定义告警与多渠道通知。</p>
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
        <div id="ops-kpi-row" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin-top:10px"></div>
        <div id="ops-disabled-hint" style="display:none;margin-top:10px;padding:10px 12px;border-radius:6px;border:1px solid var(--xm-border,rgba(255,255,255,0.12));font-size:13px;line-height:1.6">
          <strong>ops-core 节点网关当前未启用。</strong>启动 XMedia 宿主时设置 <code>XMEDIA_OPS_ENABLED=1</code> 与共享令牌即可开启。
        </div>
      </div>

      <div id="ops-active-body">
        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
            <h2 style="margin:0;font-size:15px">在线节点列表 <span id="ops-nodes-count" class="label"></span></h2>
            <span id="ops-target-label" class="label">未选择节点</span>
          </div>
          <div id="ops-nodes-list" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:8px"></div>
        </div>

        <div class="panel">
          <div class="row" id="ops-tab-bar" style="gap:6px;flex-wrap:wrap;margin-bottom:12px;border-bottom:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-bottom:8px">
            <button class="btn primary ops-tab-btn" data-tab="overview" type="button">概览与趋势</button>
            <button class="btn ops-tab-btn" data-tab="procs" type="button">进程与端口</button>
            <button class="btn ops-tab-btn" data-tab="services" type="button">容器与服务</button>
            <button class="btn ops-tab-btn" data-tab="probes" type="button">拨测与日志</button>
            <button class="btn ops-tab-btn" data-tab="terminal" type="button">终端与 AI 诊断</button>
            <button class="btn ops-tab-btn" data-tab="alerts" type="button">告警与通知</button>
          </div>

          <div class="ops-tab-pane" data-pane="overview">
            <div id="ops-charts-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:10px;margin-bottom:12px"></div>
            <div id="ops-hardware-detail" style="display:grid;gap:10px"></div>
          </div>

          <div class="ops-tab-pane" data-pane="procs" style="display:none">
            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px">
              <strong style="font-size:13px">Top-N 进程资源榜</strong>
              <div style="display:flex;gap:6px">
                <button id="ops-sort-cpu" class="btn primary" type="button">按 CPU 排序</button>
                <button id="ops-sort-rss" class="btn" type="button">按内存排序</button>
              </div>
            </div>
            <div id="ops-procs-table" style="overflow:auto;margin-bottom:14px"></div>
            <strong style="font-size:13px;display:block;margin-bottom:6px">本机监听端口</strong>
            <div id="ops-ports-table" style="overflow:auto"></div>
          </div>

          <div class="ops-tab-pane" data-pane="services" style="display:none">
            <strong style="font-size:13px;display:block;margin-bottom:6px">Docker 容器状态</strong>
            <div id="ops-containers-table" style="overflow:auto;margin-bottom:14px"></div>
            <strong style="font-size:13px;display:block;margin-bottom:6px">系统服务（systemd / launchd）</strong>
            <div id="ops-services-table" style="overflow:auto"></div>
          </div>

          <div class="ops-tab-pane" data-pane="probes" style="display:none">
            <div style="margin-bottom:14px">
              <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
                <strong style="font-size:13px">HTTP / TCP / SSL 拨测与证书监控</strong>
                <button id="ops-syn-run-all" class="btn" type="button">立即全量拨测</button>
              </div>
              <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
                <input id="ops-syn-name" type="text" placeholder="名称（如 MediaMTX API）" style="width:150px" />
                <select id="ops-syn-type" style="width:90px">
                  <option value="http">HTTP(S)</option>
                  <option value="tcp">TCP</option>
                  <option value="ssl">SSL 证书</option>
                </select>
                <input id="ops-syn-target" type="text" placeholder="URL 或 host:port" style="flex:1;min-width:220px;font-family:monospace" />
                <input id="ops-syn-ssl-days" type="number" value="14" title="SSL 提前告警天数" style="width:72px" />
                <button id="ops-syn-add-btn" class="btn primary" type="button">添加拨测</button>
              </div>
              <div id="ops-syn-list" style="overflow:auto"></div>
            </div>

            <div style="border-top:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-top:12px">
              <strong style="font-size:13px;display:block;margin-bottom:8px">节点实时日志查看（安全受控）</strong>
              <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
                <select id="ops-log-source" style="width:120px">
                  <option value="system">系统日志</option>
                  <option value="file">日志文件</option>
                  <option value="journald">systemd unit</option>
                </select>
                <input id="ops-log-target" type="text" placeholder="日志文件路径或 unit 名" style="flex:1;min-width:200px;font-family:monospace" />
                <input id="ops-log-filter" type="text" placeholder="关键字过滤" style="width:130px" />
                <input id="ops-log-lines" type="number" value="100" min="10" max="500" style="width:72px" />
                <button id="ops-log-fetch-btn" class="btn primary" type="button">拉取日志</button>
              </div>
              <pre id="ops-log-output" style="margin:0;padding:10px;max-height:280px;overflow:auto;font-size:11px;background:rgba(0,0,0,0.28);border-radius:6px">点击“拉取日志”查看选中节点的实时日志尾部。</pre>
            </div>
          </div>

          <div class="ops-tab-pane" data-pane="terminal" style="display:none">
            <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
              <button class="btn ops-quick-cmd" data-cmd="uname -a" type="button">uname -a</button>
              <button class="btn ops-quick-cmd" data-cmd="uptime" type="button">uptime</button>
              <button class="btn ops-quick-cmd" data-cmd="df -h" type="button">df -h</button>
              <button class="btn ops-quick-cmd" data-cmd="ps -eo pid,pcpu,pmem,comm | head -n 20" type="button">Top 进程</button>
              <button class="btn ops-quick-cmd" data-cmd="nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader" type="button">nvidia-smi</button>
              <button id="ops-term-clear-btn" class="btn" type="button">清空终端</button>
            </div>
            <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px">
              <input id="ops-cmd-input" type="text" value="uname -a" placeholder="输入诊断命令（支持 ↑/↓ 历史记录，Enter 执行）…" style="flex:1;min-width:220px;font-family:monospace" />
              <button id="ops-exec-btn" class="btn primary" type="button">执行命令</button>
              <button id="ops-diag-btn" class="btn" type="button">生成诊断包</button>
              <button id="ops-copilot-btn" class="btn" type="button">交给 AI Copilot 诊断</button>
            </div>
            <pre id="ops-exec-output" style="margin:0 0 10px;padding:10px;max-height:260px;overflow:auto;font-size:12px;background:rgba(0,0,0,0.32);border-radius:6px">就绪。选择在线节点后输入受控命令执行。</pre>
            <pre id="ops-diag-output" style="margin:0 0 12px;padding:10px;max-height:220px;overflow:auto;display:none;font-size:11px;background:rgba(0,0,0,0.22);border-radius:6px"></pre>
            <strong style="font-size:13px;display:block;margin-bottom:6px">最近操作审计日志 <span id="ops-audit-count" class="label"></span></strong>
            <div id="ops-audit-list" style="max-height:180px;overflow:auto;font-family:monospace;font-size:11px"></div>
          </div>

          <div class="ops-tab-pane" data-pane="alerts" style="display:none">
            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
              <strong style="font-size:13px">告警事件 <span id="ops-alerts-count" class="label"></span></strong>
              <div style="display:flex;gap:6px">
                <button id="ops-alerts-firing-btn" class="btn primary" type="button">触发中</button>
                <button id="ops-alerts-all-btn" class="btn" type="button">全部历史</button>
              </div>
            </div>
            <div id="ops-alerts-list" style="margin-bottom:14px"></div>

            <div style="border-top:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-top:12px;margin-bottom:14px">
              <strong style="font-size:13px;display:block;margin-bottom:8px">自定义告警规则</strong>
              <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
                <input id="ops-rule-name" type="text" placeholder="规则名称" style="width:140px" />
                <select id="ops-rule-metric" style="width:140px">
                  <option value="cpu">CPU %</option>
                  <option value="memory">内存 %</option>
                  <option value="disk">磁盘 %</option>
                  <option value="gpu_util">GPU 利用率 %</option>
                  <option value="gpu_temp">GPU 温度 °C</option>
                  <option value="net_rx_mbps">网卡入流量 Mbps</option>
                  <option value="net_tx_mbps">网卡出流量 Mbps</option>
                  <option value="tcp_established">TCP 连接数</option>
                  <option value="container_down">异常容器数</option>
                </select>
                <select id="ops-rule-op" style="width:65px">
                  <option value=">=">&gt;=</option>
                  <option value=">">&gt;</option>
                  <option value="<=">&lt;=</option>
                  <option value="<">&lt;</option>
                </select>
                <input id="ops-rule-threshold" type="number" value="85" style="width:76px" />
                <select id="ops-rule-sev" style="width:96px">
                  <option value="warning">warning</option>
                  <option value="critical">critical</option>
                  <option value="info">info</option>
                </select>
                <input id="ops-rule-dur" type="number" value="0" title="持续秒数" placeholder="持续秒" style="width:76px" />
                <input id="ops-rule-node" type="text" placeholder="节点匹配(可选)" style="width:120px" />
                <button id="ops-rule-add-btn" class="btn primary" type="button">保存规则</button>
              </div>
              <div id="ops-rules-list"></div>
            </div>

            <div style="border-top:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-top:12px">
              <strong style="font-size:13px;display:block;margin-bottom:8px">告警通知渠道（飞书 / 钉钉 / 企业微信 / Slack / Webhook）</strong>
              <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
                <input id="ops-ch-name" type="text" placeholder="渠道名称" style="width:130px" />
                <select id="ops-ch-type" style="width:110px">
                  <option value="feishu">飞书机器人</option>
                  <option value="dingtalk">钉钉机器人</option>
                  <option value="wecom">企业微信</option>
                  <option value="slack">Slack</option>
                  <option value="webhook">通用 Webhook</option>
                </select>
                <input id="ops-ch-url" type="text" placeholder="Webhook URL" style="flex:1;min-width:220px;font-family:monospace" />
                <select id="ops-ch-sev" style="width:96px">
                  <option value="warning">>= warning</option>
                  <option value="critical">仅 critical</option>
                  <option value="info">全部级别</option>
                </select>
                <button id="ops-ch-add-btn" class="btn primary" type="button">添加渠道</button>
              </div>
              <div id="ops-channels-list"></div>
            </div>
          </div>
        </div>
      </div>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    const switchTab = (tab: DetailTab): void => {
      el.querySelectorAll<HTMLButtonElement>('.ops-tab-btn').forEach((btn) => {
        btn.classList.toggle('primary', btn.dataset.tab === tab)
      })
      el.querySelectorAll<HTMLElement>('.ops-tab-pane').forEach((pane) => {
        pane.style.display = pane.dataset.pane === tab ? '' : 'none'
      })
    }

    const renderKpis = (): void => {
      const firingCount = lastAlerts.filter((a) => a.status === 'firing').length
      const synResults = lastSynthetic.results
      const synOk = synResults.filter((r) => r.ok).length
      let totalStreams = 0
      let totalReaders = 0
      for (const m of Object.values(lastMetrics)) {
        const mp = m.probes.find((p) => p.probe === 'xmedia-media')
        if (mp?.metrics) {
          totalStreams += Number(mp.metrics['activePaths'] ?? 0)
          totalReaders += Number(mp.metrics['totalReaders'] ?? 0)
        }
      }
      const kpiCard = (label: string, val: string, color = 'inherit') =>
        `<div style="padding:8px 10px;border-radius:6px;border:1px solid var(--xm-border,rgba(255,255,255,0.1));background:rgba(0,0,0,0.16)">
          <div class="label" style="font-size:11px">${label}</div>
          <div style="font-size:17px;font-weight:700;margin-top:2px;color:${color};font-family:monospace">${val}</div>
        </div>`

      $id('ops-kpi-row').innerHTML = [
        kpiCard('在线节点', `${lastNodes.filter((n) => n.status === 'online').length} / ${lastNodes.length}`, '#3fb950'),
        kpiCard('触发中告警', String(firingCount), firingCount > 0 ? '#f85149' : '#3fb950'),
        kpiCard('拨测健康', synResults.length > 0 ? `${synOk} / ${synResults.length}` : '未配置', synOk === synResults.length ? '#3fb950' : '#d29922'),
        kpiCard('活跃流 / 观众', `${totalStreams} / ${totalReaders}`, '#58a6ff'),
        kpiCard('规则 / 通知渠道', `${lastRules.length} / ${lastChannels.length}`),
      ].join('')
    }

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
      $id('ops-target-label').textContent = `当前选中节点：${selectedNodeId}`

      container.innerHTML = lastNodes
        .map((n) => {
          const m = lastMetrics[n.nodeId]
          const isSelected = n.nodeId === selectedNodeId
          const maxDisk =
            m && m.disks.length > 0
              ? m.disks.reduce((a, b) => (b.usagePercent > a.usagePercent ? b : a), m.disks[0]!)
              : null
          const netRx = m?.network?.reduce((s, i) => s + i.rxBytesPerSec, 0) ?? 0
          const netTx = m?.network?.reduce((s, i) => s + i.txBytesPerSec, 0) ?? 0
          const gpu0 = m?.gpus?.[0]
          const probesHtml =
            m && m.probes.length > 0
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
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">
                <div>
                  <strong>${esc(n.nodeId)}</strong>
                  <span class="label" style="margin-left:6px;font-family:monospace;font-size:11px">${esc(n.platform)}/${esc(n.arch)}</span>
                  <span style="margin-left:6px;font-size:11px;color:${n.status === 'online' ? '#3fb950' : '#d29922'}">● ${esc(n.status)}</span>
                </div>
                <div style="display:flex;gap:4px">
                  <button class="btn ops-ping-btn" data-node="${esc(n.nodeId)}" type="button">Ping ${n.rttMs !== null ? `${n.rttMs}ms` : ''}</button>
                  <button class="btn ops-disconnect-btn" data-node="${esc(n.nodeId)}" type="button">断开</button>
                </div>
              </div>
              ${
                m
                  ? `<div style="margin-top:6px;font-family:monospace;font-size:11px;line-height:1.6;opacity:0.92">
                      CPU ${m.cpu.usagePercent.toFixed(1)}% (L1 ${m.cpu.loadAvg1m.toFixed(2)}) · MEM ${m.memory.usagePercent.toFixed(1)}% (${Math.round(m.memory.usedBytes / 1048576)}/${Math.round(m.memory.totalBytes / 1048576)} MiB)
                      ${maxDisk ? ` · DISK ${maxDisk.usagePercent.toFixed(1)}%` : ''}<br/>
                      NET ↓${fmtRate(netRx)} ↑${fmtRate(netTx)} · UP ${fmtUptime(m.uptimeSec)}
                      ${gpu0 ? ` · GPU ${esc(gpu0.name)}${gpu0.utilizationPercent !== undefined ? ` ${gpu0.utilizationPercent}%` : ''}` : ''}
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
          void refreshHistoryAndDetail()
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

    const renderOverviewTab = (): void => {
      const m = selectedNodeId ? lastMetrics[selectedNodeId] : undefined
      const chartsEl = $id('ops-charts-grid')
      const detailEl = $id('ops-hardware-detail')

      if (!m) {
        chartsEl.innerHTML = '<div class="label">请选择一个在线节点以查看趋势与硬件详情。</div>'
        detailEl.innerHTML = ''
        return
      }

      const cpuSeries = lastHistory.map((s) => s.cpu.usagePercent)
      const memSeries = lastHistory.map((s) => s.memory.usagePercent)
      const netRxSeries = lastHistory.map((s) => (s.network?.reduce((a, i) => a + i.rxBytesPerSec, 0) ?? 0) / 1024)
      const netTxSeries = lastHistory.map((s) => (s.network?.reduce((a, i) => a + i.txBytesPerSec, 0) ?? 0) / 1024)
      const diskRSeries = lastHistory.map((s) => (s.diskIo?.readBytesPerSec ?? 0) / 1024)
      const diskWSeries = lastHistory.map((s) => (s.diskIo?.writeBytesPerSec ?? 0) / 1024)
      const gpuUtilSeries = lastHistory.map((s) => s.gpus?.[0]?.utilizationPercent ?? 0)

      chartsEl.innerHTML = [
        renderSparklineSvg(
          'CPU / 内存使用率趋势',
          [
            { label: 'CPU', color: '#3fb950', values: cpuSeries },
            { label: 'MEM', color: '#58a6ff', values: memSeries },
          ],
          '%',
          100,
        ),
        renderSparklineSvg(
          '网卡吞吐趋势',
          [
            { label: 'Rx', color: '#39d353', values: netRxSeries },
            { label: 'Tx', color: '#f0883e', values: netTxSeries },
          ],
          ' KB/s',
        ),
        m.gpus && m.gpus.some((g) => g.utilizationPercent !== undefined)
          ? renderSparklineSvg(
              'GPU 利用率趋势',
              [{ label: 'GPU0', color: '#bc8cff', values: gpuUtilSeries }],
              '%',
              100,
            )
          : renderSparklineSvg(
              '磁盘读写吞吐趋势',
              [
                { label: 'Read', color: '#58a6ff', values: diskRSeries },
                { label: 'Write', color: '#f778ba', values: diskWSeries },
              ],
              ' KB/s',
            ),
      ].join('')

      const disksHtml =
        m.disks.length > 0
          ? `<div style="border:1px solid var(--xm-border,rgba(255,255,255,0.1));border-radius:6px;padding:10px">
              <strong style="font-size:13px">磁盘分区 (${m.disks.length})</strong>
              <div style="display:grid;gap:6px;margin-top:8px">
                ${m.disks
                  .map(
                    (d) => `
                    <div style="font-family:monospace;font-size:12px">
                      <div style="display:flex;justify-content:space-between">
                        <span>${esc(d.mount)} <span class="label">${esc(d.filesystem ?? '')}</span></span>
                        <span>${fmtBytes(d.usedBytes)} / ${fmtBytes(d.totalBytes)} (${d.usagePercent.toFixed(1)}%)</span>
                      </div>
                      <div style="height:6px;background:rgba(255,255,255,0.08);border-radius:3px;margin-top:3px;overflow:hidden">
                        <div style="height:100%;width:${Math.min(100, d.usagePercent)}%;background:${
                          d.usagePercent >= 90 ? '#f85149' : d.usagePercent >= 80 ? '#d29922' : '#3fb950'
                        }"></div>
                      </div>
                    </div>`,
                  )
                  .join('')}
              </div>
            </div>`
          : ''

      const tcpHtml = m.tcp
        ? `<span class="label" style="font-family:monospace;font-size:11px">TCP: ESTAB ${m.tcp.established} · LISTEN ${m.tcp.listen} · TIME_WAIT ${m.tcp.timeWait} · CLOSE_WAIT ${m.tcp.closeWait}</span>`
        : ''
      const netHtml =
        m.network && m.network.length > 0
          ? `<div style="border:1px solid var(--xm-border,rgba(255,255,255,0.1));border-radius:6px;padding:10px">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:6px">
                <strong style="font-size:13px">网卡流量</strong>
                ${tcpHtml}
              </div>
              <table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px">
                <thead><tr style="text-align:left;opacity:0.7"><th>接口</th><th>下行速率</th><th>上行速率</th><th>累计接收</th><th>累计发送</th></tr></thead>
                <tbody>
                  ${m.network
                    .map(
                      (ni) =>
                        `<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td>${esc(ni.iface)}</td><td>${fmtRate(ni.rxBytesPerSec)}</td><td>${fmtRate(ni.txBytesPerSec)}</td><td>${fmtBytes(ni.totalRxBytes)}</td><td>${fmtBytes(ni.totalTxBytes)}</td></tr>`,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : ''

      const gpuHtml =
        m.gpus && m.gpus.length > 0
          ? `<div style="border:1px solid var(--xm-border,rgba(255,255,255,0.1));border-radius:6px;padding:10px">
              <strong style="font-size:13px">GPU 与硬编解码器 (${m.gpus.length})</strong>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;margin-top:8px">
                ${m.gpus
                  .map(
                    (g) => `
                    <div style="padding:8px;border-radius:5px;background:rgba(0,0,0,0.18);font-family:monospace;font-size:12px">
                      <div><strong>#${g.index} ${esc(g.name)}</strong> <span class="label">(${esc(g.vendor)})</span></div>
                      <div style="margin-top:4px;opacity:0.9">
                        ${g.utilizationPercent !== undefined ? `Util ${g.utilizationPercent}% · ` : ''}
                        ${g.memoryUsedMb !== undefined && g.memoryTotalMb !== undefined ? `VRAM ${g.memoryUsedMb}/${g.memoryTotalMb} MiB · ` : ''}
                        ${g.temperatureC !== undefined ? `${g.temperatureC}°C` : '硬件就绪'}
                        ${g.encoderPercent !== undefined ? ` · ENC ${g.encoderPercent}%` : ''}
                        ${g.decoderPercent !== undefined ? ` · DEC ${g.decoderPercent}%` : ''}
                      </div>
                    </div>`,
                  )
                  .join('')}
              </div>
            </div>`
          : ''

      const mediaProbe = m.probes.find((p) => p.probe === 'xmedia-media')
      let streamsHtml = ''
      if (mediaProbe?.metrics && typeof mediaProbe.metrics['streamsJson'] === 'string') {
        try {
          const streams = JSON.parse(mediaProbe.metrics['streamsJson']) as Array<{
            name: string
            ready: boolean
            sourceType: string
            tracks: number
            readers: number
            bytesReceived: number
            bytesSent: number
          }>
          if (streams.length > 0) {
            streamsHtml = `<div style="border:1px solid var(--xm-border,rgba(255,255,255,0.1));border-radius:6px;padding:10px">
              <strong style="font-size:13px">XMedia MediaMTX 实时流明细 (${streams.length})</strong>
              <table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px;margin-top:6px">
                <thead><tr style="text-align:left;opacity:0.7"><th>流路径</th><th>状态</th><th>推流源</th><th>轨道</th><th>拉流数</th><th>入流量</th><th>出流量</th></tr></thead>
                <tbody>
                  ${streams
                    .map(
                      (s) => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
                        <td>${esc(s.name)}</td>
                        <td style="color:${s.ready ? '#3fb950' : '#d29922'}">${s.ready ? 'LIVE' : 'IDLE'}</td>
                        <td>${esc(s.sourceType)}</td>
                        <td>${s.tracks}</td>
                        <td>${s.readers}</td>
                        <td>${fmtBytes(s.bytesReceived)}</td>
                        <td>${fmtBytes(s.bytesSent)}</td>
                      </tr>`,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          }
        } catch {
          // ignore malformed json
        }
      }

      detailEl.innerHTML = [disksHtml, netHtml, gpuHtml, streamsHtml].filter(Boolean).join('')
    }

    const renderProcsAndPortsTab = (): void => {
      const m = selectedNodeId ? lastMetrics[selectedNodeId] : undefined
      const procs = [...(m?.topProcesses ?? [])]
      if (procSort === 'rss') {
        procs.sort((a, b) => b.rssKb - a.rssKb)
      } else {
        procs.sort((a, b) => b.cpuPercent - a.cpuPercent)
      }
      $id('ops-procs-table').innerHTML =
        procs.length === 0
          ? '<div class="label">暂无进程数据。</div>'
          : `<table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px">
              <thead><tr style="text-align:left;opacity:0.7"><th>PID</th><th>进程</th><th>CPU%</th><th>MEM%</th><th>RSS</th><th>命令</th></tr></thead>
              <tbody>
                ${procs
                  .map(
                    (p) => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
                      <td>${p.pid}</td>
                      <td><strong>${esc(p.name)}</strong></td>
                      <td style="color:${p.cpuPercent >= 50 ? '#f85149' : 'inherit'}">${p.cpuPercent.toFixed(1)}%</td>
                      <td>${p.memPercent.toFixed(1)}%</td>
                      <td>${(p.rssKb / 1024).toFixed(1)} MiB</td>
                      <td class="label" style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.command)}</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>`

      const ports = m?.listeningPorts ?? []
      $id('ops-ports-table').innerHTML =
        ports.length === 0
          ? '<div class="label">暂无监听端口数据（每 15 秒采集一次）。</div>'
          : `<table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px">
              <thead><tr style="text-align:left;opacity:0.7"><th>协议</th><th>监听地址</th><th>端口</th><th>PID</th><th>进程</th></tr></thead>
              <tbody>
                ${ports
                  .map(
                    (lp) => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
                      <td>${esc(lp.protocol.toUpperCase())}</td>
                      <td>${esc(lp.address)}</td>
                      <td><strong>${lp.port}</strong></td>
                      <td>${lp.pid ?? '-'}</td>
                      <td>${esc(lp.process ?? '-')}</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>`
    }

    const renderContainersAndServicesTab = (): void => {
      const m = selectedNodeId ? lastMetrics[selectedNodeId] : undefined
      const containers = m?.containers ?? []
      $id('ops-containers-table').innerHTML =
        containers.length === 0
          ? '<div class="label">未检测到运行中的 Docker 容器或未安装 Docker。</div>'
          : `<table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px">
              <thead><tr style="text-align:left;opacity:0.7"><th>ID</th><th>容器名</th><th>镜像</th><th>状态</th><th>详情</th><th>CPU / 内存</th></tr></thead>
              <tbody>
                ${containers
                  .map(
                    (c) => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
                      <td>${esc(c.id)}</td>
                      <td><strong>${esc(c.name)}</strong></td>
                      <td class="label">${esc(c.image)}</td>
                      <td style="color:${c.state === 'running' ? '#3fb950' : '#f85149'}">${esc(c.state)}</td>
                      <td>${esc(c.status)}</td>
                      <td>${c.cpuPercent !== undefined ? `${c.cpuPercent}%` : '-'} ${esc(c.memUsage ?? '')}</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>`

      const svcs = m?.services ?? []
      $id('ops-services-table').innerHTML =
        svcs.length === 0
          ? '<div class="label">暂无系统服务数据。</div>'
          : `<table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px">
              <thead><tr style="text-align:left;opacity:0.7"><th>服务名称</th><th>管理器</th><th>状态</th><th>子状态</th></tr></thead>
              <tbody>
                ${svcs
                  .map(
                    (s) => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
                      <td>${esc(s.name)}</td>
                      <td class="label">${esc(s.manager)}</td>
                      <td style="color:${s.status === 'active' ? '#3fb950' : s.status === 'failed' ? '#f85149' : '#d29922'}">${esc(s.status)}</td>
                      <td class="label">${esc(s.subState ?? '-')}</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>`
    }

    const renderSyntheticTab = (): void => {
      const resultMap = new Map(lastSynthetic.results.map((r) => [r.id, r]))
      const listEl = $id('ops-syn-list')
      if (lastSynthetic.targets.length === 0) {
        listEl.innerHTML = '<div class="label">尚未配置拨测目标，可在上方添加 HTTP(S)、TCP 或 SSL 证书检查。</div>'
        return
      }
      listEl.innerHTML = `<table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px">
        <thead><tr style="text-align:left;opacity:0.7"><th>名称</th><th>类型</th><th>目标</th><th>状态</th><th>耗时</th><th>SSL 剩余</th><th>操作</th></tr></thead>
        <tbody>
          ${lastSynthetic.targets
            .map((t) => {
              const r = resultMap.get(t.id)
              const sslText =
                r?.sslDaysRemaining !== undefined
                  ? `<span style="color:${r.sslDaysRemaining <= (t.sslWarnDays ?? 14) ? '#f85149' : '#3fb950'}">${r.sslDaysRemaining} 天</span>`
                  : '-'
              return `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
                <td><strong>${esc(t.name)}</strong></td>
                <td>${esc(t.type.toUpperCase())}</td>
                <td class="label">${esc(t.target)}</td>
                <td style="color:${!r ? 'inherit' : r.ok ? '#3fb950' : '#f85149'}">${
                  !r ? '待探测' : r.ok ? `OK${r.statusCode ? ` (${r.statusCode})` : ''}` : `FAIL (${esc(r.error ?? '')})`
                }</td>
                <td>${r ? `${r.latencyMs}ms` : '-'}</td>
                <td>${sslText}</td>
                <td>
                  <button class="btn ops-syn-run-one" data-id="${esc(t.id)}" type="button">探测</button>
                  <button class="btn ops-syn-del" data-id="${esc(t.id)}" type="button">删除</button>
                </td>
              </tr>`
            })
            .join('')}
        </tbody>
      </table>`

      listEl.querySelectorAll<HTMLButtonElement>('.ops-syn-run-one').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.id ?? ''
          if (!id) return
          const res = await call('ops.synthetic.run', { id })
          show(res)
          await refresh()
        })
      })
      listEl.querySelectorAll<HTMLButtonElement>('.ops-syn-del').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.id ?? ''
          if (!id) return
          const res = await call('ops.synthetic.delete', { id })
          show(res)
          await refresh()
        })
      })
    }

    const renderAlertsRulesChannelsTab = (): void => {
      const container = $id('ops-alerts-list')
      $id('ops-alerts-count').textContent = `(${lastAlerts.length})`
      if (lastAlerts.length === 0) {
        container.innerHTML = `<div class="label">${alertFilter === 'firing' ? '当前无触发中的告警。' : '暂无历史告警记录。'}</div>`
      } else {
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

      const rulesEl = $id('ops-rules-list')
      if (lastRules.length === 0) {
        rulesEl.innerHTML = '<div class="label">暂无自定义规则（内置 CPU/内存/磁盘/探针阈值规则默认生效）。</div>'
      } else {
        rulesEl.innerHTML = lastRules
          .map(
            (r) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-top:1px solid rgba(255,255,255,0.06);font-family:monospace;font-size:12px">
              <div>
                <strong>${esc(r.name)}</strong> · ${esc(r.metric)} ${esc(r.operator)} ${r.threshold}
                <span class="label">[${esc(r.severity)}]${r.durationMs ? ` 持续 ${Math.round(r.durationMs / 1000)}s` : ''}${r.nodePattern ? ` 节点~${esc(r.nodePattern)}` : ''}</span>
              </div>
              <button class="btn ops-rule-del" data-id="${esc(r.id)}" type="button">删除</button>
            </div>`,
          )
          .join('')
        rulesEl.querySelectorAll<HTMLButtonElement>('.ops-rule-del').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const res = await call('ops.alerts.rules.delete', { ruleId: btn.dataset.id ?? '' })
            show(res)
            await refresh()
          })
        })
      }

      const chEl = $id('ops-channels-list')
      if (lastChannels.length === 0) {
        chEl.innerHTML = '<div class="label">尚未配置通知渠道。添加飞书/钉钉/企业微信/Slack/Webhook 后，告警触发与恢复将自动推送。</div>'
      } else {
        chEl.innerHTML = lastChannels
          .map(
            (c) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-top:1px solid rgba(255,255,255,0.06);font-family:monospace;font-size:12px;gap:8px;flex-wrap:wrap">
              <div>
                <strong>${esc(c.name)}</strong> <span class="label">[${esc(c.type)} · >=${esc(c.minSeverity ?? 'warning')}]</span>
                <div class="label" style="font-size:11px;word-break:break-all">${esc(c.url)}</div>
              </div>
              <div style="display:flex;gap:6px">
                <button class="btn ops-ch-test" data-id="${esc(c.id)}" type="button">发送测试</button>
                <button class="btn ops-ch-del" data-id="${esc(c.id)}" type="button">删除</button>
              </div>
            </div>`,
          )
          .join('')
        chEl.querySelectorAll<HTMLButtonElement>('.ops-ch-test').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const res = await call('ops.alerts.channels.test', { channelId: btn.dataset.id ?? '' })
            show(res)
          })
        })
        chEl.querySelectorAll<HTMLButtonElement>('.ops-ch-del').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const res = await call('ops.alerts.channels.delete', { channelId: btn.dataset.id ?? '' })
            show(res)
            await refresh()
          })
        })
      }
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

    const refreshHistoryAndDetail = async (): Promise<void> => {
      if (selectedNodeId) {
        const histRes = await call<OpsMetricView[]>('ops.metrics.history', { nodeId: selectedNodeId, limit: 60 })
        lastHistory = Array.isArray(histRes) ? histRes : []
      } else {
        lastHistory = []
      }
      renderOverviewTab()
      renderProcsAndPortsTab()
      renderContainersAndServicesTab()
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
        $id('ops-kpi-row').innerHTML = ''
        return
      }

      $id('ops-gw-badge').textContent = `${statusRes.listening ? '● 网关在线' : '○ 网关启动中'} · 在线节点 ${statusRes.onlineCount ?? 0}/${statusRes.totalCount ?? 0}`
      $id('ops-gw-addr').textContent = `${statusRes.tls ? 'tls' : 'tcp'}://${statusRes.host ?? '127.0.0.1'}:${statusRes.port ?? 9443}`

      const [nodesRes, metricsRes, alertsRes, rulesRes, channelsRes, synRes, auditRes] = await Promise.all([
        call<OpsNodeView[]>('ops.nodes.list'),
        call<Record<string, OpsMetricView>>('ops.metrics.latest'),
        call<OpsAlertView[]>(
          'ops.alerts.list',
          alertFilter === 'firing' ? { status: 'firing', limit: 50 } : { limit: 100 },
        ),
        call<OpsAlertRuleView[]>('ops.alerts.rules.list'),
        call<OpsChannelView[]>('ops.alerts.channels.list'),
        call<{ targets: SyntheticTargetView[]; results: SyntheticResultView[] }>('ops.synthetic.list'),
        call<OpsAuditView[]>('ops.audit.list', { limit: 30 }),
      ])

      lastNodes = Array.isArray(nodesRes) ? nodesRes : []
      lastMetrics = metricsRes && !metricsRes.error ? (metricsRes as Record<string, OpsMetricView>) : {}
      lastAlerts = Array.isArray(alertsRes) ? alertsRes : []
      lastRules = Array.isArray(rulesRes) ? rulesRes : []
      lastChannels = Array.isArray(channelsRes) ? channelsRes : []
      lastSynthetic =
        synRes && !synRes.error && Array.isArray(synRes.targets)
          ? { targets: synRes.targets, results: Array.isArray(synRes.results) ? synRes.results : [] }
          : { targets: [], results: [] }
      lastAudit = Array.isArray(auditRes) ? auditRes : []

      renderNodes()
      renderKpis()
      await refreshHistoryAndDetail()
      renderSyntheticTab()
      renderAlertsRulesChannelsTab()
      renderAudit()
    }

    $id('ops-refresh-btn').addEventListener('click', () => void refresh())

    el.querySelectorAll<HTMLButtonElement>('.ops-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as DetailTab | undefined
        if (tab) switchTab(tab)
      })
    })

    $id('ops-sort-cpu').addEventListener('click', () => {
      procSort = 'cpu'
      $id('ops-sort-cpu').classList.add('primary')
      $id('ops-sort-rss').classList.remove('primary')
      renderProcsAndPortsTab()
    })
    $id('ops-sort-rss').addEventListener('click', () => {
      procSort = 'rss'
      $id('ops-sort-rss').classList.add('primary')
      $id('ops-sort-cpu').classList.remove('primary')
      renderProcsAndPortsTab()
    })

    $id('ops-syn-add-btn').addEventListener('click', async () => {
      const name = $id<HTMLInputElement>('ops-syn-name').value.trim()
      const type = $id<HTMLSelectElement>('ops-syn-type').value as 'http' | 'tcp' | 'ssl'
      const target = $id<HTMLInputElement>('ops-syn-target').value.trim()
      const sslWarnDays = Number($id<HTMLInputElement>('ops-syn-ssl-days').value || 14)
      if (!target) return
      const created = await call<SyntheticTargetView>('ops.synthetic.upsert', {
        name: name || target,
        type,
        target,
        enabled: true,
        sslWarnDays,
      })
      show(created)
      if (created && !created.error && created.id) {
        $id<HTMLInputElement>('ops-syn-name').value = ''
        $id<HTMLInputElement>('ops-syn-target').value = ''
        await call('ops.synthetic.run', { id: created.id })
      }
      await refresh()
    })
    $id('ops-syn-run-all').addEventListener('click', async () => {
      const res = await call('ops.synthetic.run', {})
      show(res)
      await refresh()
    })

    $id('ops-log-fetch-btn').addEventListener('click', async () => {
      const out = $id('ops-log-output')
      if (!selectedNodeId) {
        out.textContent = '请先选择一个在线节点。'
        return
      }
      const source = $id<HTMLSelectElement>('ops-log-source').value
      const target = $id<HTMLInputElement>('ops-log-target').value.trim()
      const filter = $id<HTMLInputElement>('ops-log-filter').value.trim()
      const lines = Number($id<HTMLInputElement>('ops-log-lines').value || 100)
      out.textContent = `正在从 ${selectedNodeId} 拉取 ${source} 日志…`
      const res = await call<OpsLogTailView>('ops.logs.tail', {
        nodeId: selectedNodeId,
        source,
        ...(target ? { target } : {}),
        ...(filter ? { filter } : {}),
        lines,
      })
      show(res)
      if (res?.error) {
        out.textContent = `[RPC ERROR] ${res.error.message ?? JSON.stringify(res.error)}`
      } else if (!res.ok) {
        out.textContent = `[日志拉取失败] ${res.error ?? 'unknown error'}`
      } else {
        lastLogLines = res.lines ?? []
        out.textContent = lastLogLines.length > 0 ? lastLogLines.join('\n') : '(无匹配日志行)'
      }
    })

    const executeCommand = async (): Promise<void> => {
      const input = $id<HTMLInputElement>('ops-cmd-input')
      const cmd = input.value.trim()
      const outEl = $id('ops-exec-output')
      if (!selectedNodeId || !cmd) {
        outEl.textContent = '请先选择一个在线节点并输入命令。'
        return
      }
      cmdHistory.push(cmd)
      cmdHistIdx = cmdHistory.length
      termTranscript.push(`[${fmtTime(Date.now())}] ${selectedNodeId}$ ${cmd}`)
      outEl.textContent = termTranscript.join('\n') + '\n…'
      outEl.scrollTop = outEl.scrollHeight

      const res = await call<OpsExecResultView>('ops.terminal.exec', {
        nodeId: selectedNodeId,
        command: cmd,
        timeoutMs: 15_000,
      })
      show(res)
      if (res?.error) {
        termTranscript.push(`[RPC ERROR] ${res.error.message ?? JSON.stringify(res.error)}`)
      } else if (res.allowed === false) {
        termTranscript.push(
          `[命令已被安全策略拦截] ${res.deniedReason ?? 'blocked'}${res.matchedRule ? ` (rule: ${res.matchedRule})` : ''}`,
        )
      } else {
        if (res.stdout) termTranscript.push(res.stdout.trimEnd())
        if (res.stderr) termTranscript.push(`[stderr]\n${res.stderr.trimEnd()}`)
        termTranscript.push(`[exit ${String(res.exitCode ?? 0)}]`)
      }
      termTranscript = termTranscript.slice(-120)
      outEl.textContent = termTranscript.join('\n')
      outEl.scrollTop = outEl.scrollHeight
      await refresh()
    }

    $id('ops-exec-btn').addEventListener('click', () => void executeCommand())
    $id('ops-term-clear-btn').addEventListener('click', () => {
      termTranscript = []
      $id('ops-exec-output').textContent = '终端输出已清空。'
    })
    $id<HTMLInputElement>('ops-cmd-input').addEventListener('keydown', (ev) => {
      const input = ev.currentTarget as HTMLInputElement
      if (ev.key === 'Enter') {
        ev.preventDefault()
        void executeCommand()
      } else if (ev.key === 'ArrowUp' && cmdHistory.length > 0) {
        ev.preventDefault()
        cmdHistIdx = Math.max(0, cmdHistIdx - 1)
        input.value = cmdHistory[cmdHistIdx] ?? ''
      } else if (ev.key === 'ArrowDown' && cmdHistory.length > 0) {
        ev.preventDefault()
        cmdHistIdx = Math.min(cmdHistory.length, cmdHistIdx + 1)
        input.value = cmdHistory[cmdHistIdx] ?? ''
      }
    })
    el.querySelectorAll<HTMLButtonElement>('.ops-quick-cmd').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $id<HTMLInputElement>('ops-cmd-input')
        input.value = btn.dataset.cmd ?? ''
        input.focus()
      })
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
      const res = await call<OpsDiagnosticBundleView>('ops.diagnose.context', {
        nodeId: selectedNodeId,
        ...(lastLogLines.length > 0 ? { recentLogs: lastLogLines.slice(-40) } : {}),
      })
      show(res)
      if (res?.error) {
        diagEl.textContent = `[诊断上下文获取失败] ${res.error.message ?? JSON.stringify(res.error)}`
        return null
      }
      lastBundle = res
      diagEl.textContent = `${res.summary}\n\n${JSON.stringify(res, null, 2)}`
      return res
    }

    $id('ops-diag-btn').addEventListener('click', () => void fetchDiagnosticBundle())
    $id('ops-copilot-btn').addEventListener('click', async () => {
      const bundle =
        lastBundle && lastBundle.nodeId === selectedNodeId ? lastBundle : await fetchDiagnosticBundle()
      if (!bundle) return
      if (ctx.askCopilot) {
        ctx.askCopilot(
          `请根据以下 ops-core 节点诊断上下文，分析节点 "${bundle.nodeId}" 当前健康状况、告警根因并给出排查建议：\n\`\`\`json\n${JSON.stringify(bundle, null, 2)}\n\`\`\``,
          true,
        )
      }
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
    $id('ops-rule-add-btn').addEventListener('click', async () => {
      const name = $id<HTMLInputElement>('ops-rule-name').value.trim()
      const metric = $id<HTMLSelectElement>('ops-rule-metric').value
      const operator = $id<HTMLSelectElement>('ops-rule-op').value
      const threshold = Number($id<HTMLInputElement>('ops-rule-threshold').value || 85)
      const severity = $id<HTMLSelectElement>('ops-rule-sev').value
      const durSec = Number($id<HTMLInputElement>('ops-rule-dur').value || 0)
      const nodePattern = $id<HTMLInputElement>('ops-rule-node').value.trim()
      const res = await call('ops.alerts.rules.upsert', {
        name: name || `${metric} ${operator} ${threshold}`,
        enabled: true,
        metric,
        operator,
        threshold,
        severity,
        durationMs: Math.max(0, durSec * 1000),
        ...(nodePattern ? { nodePattern } : {}),
      })
      show(res)
      $id<HTMLInputElement>('ops-rule-name').value = ''
      await refresh()
    })
    $id('ops-ch-add-btn').addEventListener('click', async () => {
      const name = $id<HTMLInputElement>('ops-ch-name').value.trim()
      const type = $id<HTMLSelectElement>('ops-ch-type').value
      const url = $id<HTMLInputElement>('ops-ch-url').value.trim()
      const minSeverity = $id<HTMLSelectElement>('ops-ch-sev').value
      if (!url) return
      const res = await call('ops.alerts.channels.upsert', {
        name: name || `${type} 通知`,
        type,
        url,
        enabled: true,
        minSeverity,
        notifyOnResolve: true,
      })
      show(res)
      $id<HTMLInputElement>('ops-ch-name').value = ''
      $id<HTMLInputElement>('ops-ch-url').value = ''
      await refresh()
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
