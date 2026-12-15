import type { UiPanelDef } from '../types.ts'

interface OpsStatusView {
  enabled?: boolean
  listening?: boolean
  host?: string
  port?: number
  tls?: boolean
  onlineCount?: number
  offlineCount?: number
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
  status: 'online' | 'stale' | 'offline'
  disconnectedAt?: number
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
  silenced?: boolean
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
  repeatIntervalMs?: number
  remediationJobId?: string
}

interface OpsChannelView {
  id: string
  name: string
  type: string
  url: string
  secret?: string
  enabled: boolean
  minSeverity?: string
  notifyOnResolve?: boolean
}

interface OpsAggregatedAlertView {
  ruleId: string
  title: string
  severity: string
  count: number
  nodes: string[]
  latestAt: number
}

interface OpsSecurityPolicyView {
  defaultRole: 'viewer' | 'operator' | 'admin'
  requireProdConfirmation: boolean
}

interface OpsStreamTelemetryView {
  name: string
  ready: boolean
  sourceType?: string
  tracks?: number
  codecs?: string[]
  readers?: number
  bytesReceived?: number
  bytesSent?: number
  rxBitrateKbps?: number
  txBitrateKbps?: number
  disconnectCount?: number
}

interface TerminalOutputEvent {
  sessionId: string
  nodeId: string
  type: 'stdout' | 'stderr' | 'exit' | 'denied' | 'error'
  data?: string
  code?: number | null
  signal?: string | null
  reason?: string
  matchedRule?: string
  message?: string
}

interface LogLineEvent {
  followId: string
  nodeId: string
  type: 'line' | 'follow-started' | 'follow-ended' | 'error'
  line?: string
  error?: string
}

interface OpsSilenceView {
  id: string
  name: string
  nodePattern?: string
  rulePattern?: string
  startsAt: number
  endsAt: number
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

interface OpsTerminalStartView {
  sessionId?: string
  allowed?: boolean
  deniedReason?: string
  matchedRule?: string
}

interface OpsBatchResultView {
  nodeId: string
  ok: boolean
  allowed: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  deniedReason?: string
  error?: string
}

interface OpsJobView {
  id: string
  name: string
  command: string
  targetNodes: string[]
  intervalSec: number
  enabled: boolean
  lastRunAt?: number
  lastOk?: boolean
}

interface OpsJobRunView {
  runId: string
  jobId: string
  jobName: string
  command: string
  startedAt: number
  finishedAt: number
  ok: boolean
  results: OpsBatchResultView[]
}

interface FsEntryView {
  name: string
  path: string
  isDir: boolean
  size: number
  mtimeMs: number
}

interface FsListView {
  ok?: boolean
  dirPath?: string
  parentPath?: string | null
  entries?: FsEntryView[]
  error?: string
}

interface FsReadView {
  ok?: boolean
  filePath?: string
  encoding?: string
  size?: number
  truncated?: boolean
  content?: string
  error?: string
}

interface FsWriteView {
  ok?: boolean
  filePath?: string
  bytesWritten?: number
  sha256?: string
  backupPath?: string
  error?: string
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

interface FleetInspectionView {
  generatedAt: number
  score: number
  grade: 'A' | 'B' | 'C' | 'D' | 'F'
  onlineNodes: number
  offlineNodes: number
  firingAlerts: number
  syntheticHealthy: number
  syntheticTotal: number
  findings: Array<{
    severity: string
    category: string
    target: string
    title: string
    recommendation: string
  }>
  markdown: string
}

type DetailTab = 'overview' | 'procs' | 'services' | 'files' | 'jobs' | 'probes' | 'terminal' | 'alerts'

const TIME_WINDOWS: Array<{ label: string; ms: number }> = [
  { label: '15m', ms: 15 * 60_000 },
  { label: '1h', ms: 60 * 60_000 },
  { label: '6h', ms: 6 * 3600_000 },
  { label: '24h', ms: 24 * 3600_000 },
  { label: '7d', ms: 7 * 24 * 3600_000 },
]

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

const fmtDateTime = (ts?: number): string => {
  if (!ts) return '-'
  try {
    return new Date(ts).toLocaleString()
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

const fileToBase64 = async (file: File): Promise<string> => {
  const buf = await file.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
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
    const { call, show, on } = ctx

    let selectedNodeId = ''
    let nodeFilter = 'all'
    let windowMs = 15 * 60_000
    let alertFilter: 'firing' | 'all' = 'firing'
    let procSort: 'cpu' | 'rss' = 'cpu'
    let lastBundle: OpsDiagnosticBundleView | null = null
    let lastInspection: FleetInspectionView | null = null
    let lastNodes: OpsNodeView[] = []
    let lastMetrics: Record<string, OpsMetricView> = {}
    let lastHistory: OpsMetricView[] = []
    let lastAlerts: OpsAlertView[] = []
    let lastAggregatedAlerts: OpsAggregatedAlertView[] = []
    let lastRules: OpsAlertRuleView[] = []
    let lastChannels: OpsChannelView[] = []
    let lastSilences: OpsSilenceView[] = []
    let lastJobs: OpsJobView[] = []
    let lastJobRuns: OpsJobRunView[] = []
    let lastSynthetic: { targets: SyntheticTargetView[]; results: SyntheticResultView[] } = { targets: [], results: [] }
    let lastAudit: OpsAuditView[] = []
    let lastPolicy: OpsSecurityPolicyView = { defaultRole: 'admin', requireProdConfirmation: true }
    let lastLogLines: string[] = []
    let fsCurrentDir = ''
    let fsParentDir: string | null = null
    let fsEditingPath = ''
    let termCwdByNode: Record<string, string> = {}
    let cmdHistory: string[] = []
    let cmdHistIdx = -1
    let termTranscript: string[] = []
    let activeTermSessionId = ''
    let activeTermIsCdOnly = false
    let activeTermCdStdout = ''
    let activeLogFollowId = ''
    let timer: ReturnType<typeof setInterval> | null = null

    el.innerHTML = `
      <header class="view-head">
        <h1>运维监控中心（ops-core）</h1>
        <p>全栈多节点可观测性与远程运维平台：主机/GPU/音视频流/7天时序与原生 Prometheus 端点、进程与端口、容器与服务、远程文件编辑上传与一键 OTA、多节点批量与定时自愈作业、拨测与实时日志追踪、流式终端与 RBAC 审计。</p>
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
        <div id="ops-kpi-row" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:8px;margin-top:10px"></div>
        <div id="ops-disabled-hint" style="display:none;margin-top:10px;padding:10px 12px;border-radius:6px;border:1px solid var(--xm-border,rgba(255,255,255,0.12));font-size:13px;line-height:1.6">
          <strong>ops-core 节点网关当前未启用。</strong>启动 XMedia 宿主时开启 <code>XMEDIA_OPS_ENABLED=1</code> 并配置共享访问令牌即可启用。
        </div>
      </div>

      <div id="ops-active-body">
        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
            <h2 style="margin:0;font-size:15px">节点集群 <span id="ops-nodes-count" class="label"></span></h2>
            <span id="ops-target-label" class="label">未选择节点</span>
          </div>
          <div id="ops-node-filter-bar" class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px"></div>
          <div id="ops-nodes-list" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(310px,1fr));gap:8px"></div>
          <div id="ops-node-editor-box" style="display:none;margin-top:10px;padding:10px;border-radius:6px;border:1px solid var(--xm-accent,#58a6ff);background:rgba(88,166,255,0.06)"></div>
        </div>

        <div class="panel">
          <div class="row" id="ops-tab-bar" style="gap:6px;flex-wrap:wrap;margin-bottom:12px;border-bottom:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-bottom:8px">
            <button class="btn primary ops-tab-btn" data-tab="overview" type="button">概览与趋势</button>
            <button class="btn ops-tab-btn" data-tab="procs" type="button">进程与端口</button>
            <button class="btn ops-tab-btn" data-tab="services" type="button">容器与服务</button>
            <button class="btn ops-tab-btn" data-tab="files" type="button">文件管理</button>
            <button class="btn ops-tab-btn" data-tab="jobs" type="button">批量与任务</button>
            <button class="btn ops-tab-btn" data-tab="probes" type="button">拨测与日志</button>
            <button class="btn ops-tab-btn" data-tab="terminal" type="button">终端与审计</button>
            <button class="btn ops-tab-btn" data-tab="alerts" type="button">告警与自愈</button>
          </div>

          <div class="ops-tab-pane" data-pane="overview">
            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:6px">
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                <span class="label">时间窗口：</span>
                ${TIME_WINDOWS.map(
                  (tw, idx) =>
                    `<button class="btn ${idx === 0 ? 'primary' : ''} ops-win-btn" data-ms="${tw.ms}" type="button">${tw.label}</button>`,
                ).join('')}
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <span class="label" style="font-family:monospace;font-size:11px;padding:3px 6px;border-radius:4px;background:rgba(88,166,255,0.1)">Prometheus: GET /ops/metrics</span>
                <button id="ops-prom-export-btn" class="btn" type="button">导出 Prometheus 指标</button>
              </div>
            </div>
            <pre id="ops-prom-preview" style="display:none;margin:0 0 10px;padding:10px;max-height:200px;overflow:auto;font-size:11px;background:rgba(0,0,0,0.28);border-radius:6px"></pre>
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

          <div class="ops-tab-pane" data-pane="files" style="display:none">
            <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px;align-items:center">
              <button id="ops-fs-up-btn" class="btn" type="button">上级目录</button>
              <input id="ops-fs-path-input" type="text" placeholder="输入绝对目录路径（留空默认主目录）" style="flex:1;min-width:220px;font-family:monospace" />
              <button id="ops-fs-go-btn" class="btn primary" type="button">浏览目录</button>
              <input id="ops-fs-upload-input" type="file" style="display:none" />
              <button id="ops-fs-upload-btn" class="btn" type="button">上传文件到当前目录</button>
            </div>
            <div id="ops-fs-list" style="overflow:auto;max-height:260px;margin-bottom:10px"></div>
            <div id="ops-fs-editor-box" style="display:none;margin-top:8px">
              <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;flex-wrap:wrap">
                <span id="ops-fs-preview-head" class="label" style="font-family:monospace"></span>
                <div style="display:flex;gap:6px;align-items:center">
                  <button id="ops-fs-save-btn" class="btn primary" type="button">保存文件（自动 .bak 备份）</button>
                  <button id="ops-fs-close-btn" class="btn" type="button">关闭</button>
                </div>
              </div>
              <textarea id="ops-fs-editor" rows="12" style="width:100%;box-sizing:border-box;padding:10px;font-family:monospace;font-size:12px;background:rgba(0,0,0,0.28);color:inherit;border:1px solid var(--xm-border,rgba(255,255,255,0.14));border-radius:6px;resize:vertical"></textarea>
            </div>
          </div>

          <div class="ops-tab-pane" data-pane="jobs" style="display:none">
            <div style="margin-bottom:14px">
              <strong style="font-size:13px;display:block;margin-bottom:6px">多节点批量并发执行</strong>
              <div id="ops-batch-targets" class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px"></div>
              <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
                <input id="ops-batch-cmd" type="text" value="uptime" placeholder="输入要批量并发执行的受控命令" style="flex:1;min-width:220px;font-family:monospace" />
                <button id="ops-batch-run-btn" class="btn primary" type="button">批量并发执行</button>
              </div>
              <div id="ops-batch-results" style="overflow:auto"></div>
            </div>

            <div style="border-top:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-top:12px">
              <strong style="font-size:13px;display:block;margin-bottom:6px">定时维护作业 / 可复用 Playbook</strong>
              <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
                <input id="ops-job-name" type="text" placeholder="作业名称" style="width:150px" />
                <input id="ops-job-cmd" type="text" placeholder="执行命令（如 df -h）" style="flex:1;min-width:200px;font-family:monospace" />
                <input id="ops-job-interval" type="number" value="0" min="0" title="周期秒数（0 表示仅手动执行）" placeholder="周期秒(0手动)" style="width:110px" />
                <button id="ops-job-add-btn" class="btn primary" type="button">保存作业</button>
              </div>
              <div id="ops-jobs-list" style="margin-bottom:12px"></div>
              <strong style="font-size:13px;display:block;margin-bottom:6px">最近作业执行记录</strong>
              <div id="ops-job-runs-list" style="max-height:200px;overflow:auto;font-family:monospace;font-size:11px"></div>
            </div>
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
              <strong style="font-size:13px;display:block;margin-bottom:8px">节点实时日志查看与流式追踪（安全受控）</strong>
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
                <button id="ops-log-follow-btn" class="btn" type="button">实时追踪 (Follow)</button>
              </div>
              <pre id="ops-log-output" style="margin:0;padding:10px;max-height:280px;overflow:auto;font-size:11px;background:rgba(0,0,0,0.28);border-radius:6px">点击“拉取日志”查看尾部，或选择文件 / journald 开启“实时追踪 (Follow)”。</pre>
            </div>
          </div>

          <div class="ops-tab-pane" data-pane="terminal" style="display:none">
            <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px;align-items:center">
              <span id="ops-term-cwd-badge" class="label" style="font-family:monospace">cwd: (默认主目录)</span>
              <button id="ops-term-reset-cwd" class="btn" type="button">重置目录</button>
              <button class="btn ops-quick-cmd" data-cmd="uname -a" type="button">uname -a</button>
              <button class="btn ops-quick-cmd" data-cmd="uptime" type="button">uptime</button>
              <button class="btn ops-quick-cmd" data-cmd="df -h" type="button">df -h</button>
              <button class="btn ops-quick-cmd" data-cmd="pwd && ls -la" type="button">pwd &amp;&amp; ls</button>
              <button id="ops-term-clear-btn" class="btn" type="button">清空终端</button>
              <label class="label" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;margin-left:auto">
                <input id="ops-prod-confirm-cb" type="checkbox" /> 确认生产节点写/执行操作
              </label>
            </div>
            <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px">
              <input id="ops-cmd-input" type="text" value="uname -a" placeholder="输入诊断命令（实时流式输出，支持 cd、Ctrl+C 中断、↑/↓ 历史）…" style="flex:1;min-width:220px;font-family:monospace" />
              <button id="ops-exec-btn" class="btn primary" type="button">执行命令</button>
              <button id="ops-term-cancel-btn" class="btn" type="button" disabled>中断 (Ctrl+C)</button>
              <button id="ops-diag-btn" class="btn" type="button">单节点诊断包</button>
              <button id="ops-copilot-btn" class="btn" type="button">AI Copilot 分析</button>
              <button id="ops-inspect-btn" class="btn primary" type="button">全局健康巡检报告</button>
            </div>
            <pre id="ops-exec-output" style="margin:0 0 10px;padding:10px;max-height:240px;overflow:auto;font-size:12px;background:rgba(0,0,0,0.32);border-radius:6px">就绪。选择在线节点后输入受控命令（支持实时流式输出与中断）。</pre>
            <div id="ops-inspect-box" style="display:none;margin-bottom:12px;padding:10px;border-radius:6px;border:1px solid var(--xm-border,rgba(255,255,255,0.14));background:rgba(0,0,0,0.22)"></div>
            <pre id="ops-diag-output" style="margin:0 0 12px;padding:10px;max-height:200px;overflow:auto;display:none;font-size:11px;background:rgba(0,0,0,0.22);border-radius:6px"></pre>

            <div style="border-top:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-top:10px;margin-bottom:10px">
              <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
                <strong style="font-size:13px">RBAC 权限与生产护栏：</strong>
                <label class="label">默认角色
                  <select id="ops-policy-role" style="margin-left:4px">
                    <option value="admin">admin（完全控制）</option>
                    <option value="operator">operator（运维执行）</option>
                    <option value="viewer">viewer（仅只读观测）</option>
                  </select>
                </label>
                <label class="label" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer">
                  <input id="ops-policy-prod-guard" type="checkbox" checked /> 生产节点（env=prod）二次确认保护
                </label>
                <button id="ops-policy-save-btn" class="btn" type="button">保存安全策略</button>
              </div>
            </div>

            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px;flex-wrap:wrap;gap:6px">
              <strong style="font-size:13px">最近操作审计日志 <span id="ops-audit-count" class="label"></span></strong>
              <div style="display:flex;gap:6px">
                <button id="ops-audit-export-csv" class="btn" type="button">导出 CSV</button>
                <button id="ops-audit-export-json" class="btn" type="button">导出 JSON</button>
              </div>
            </div>
            <div id="ops-audit-list" style="max-height:180px;overflow:auto;font-family:monospace;font-size:11px"></div>
          </div>

          <div class="ops-tab-pane" data-pane="alerts" style="display:none">
            <div id="ops-alerts-agg-box" style="display:none;margin-bottom:10px;padding:8px 10px;border-radius:6px;border:1px solid rgba(248,81,73,0.4);background:rgba(248,81,73,0.08)"></div>

            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
              <strong style="font-size:13px">告警事件 <span id="ops-alerts-count" class="label"></span></strong>
              <div style="display:flex;gap:6px">
                <button id="ops-alerts-firing-btn" class="btn primary" type="button">触发中</button>
                <button id="ops-alerts-all-btn" class="btn" type="button">全部历史</button>
              </div>
            </div>
            <div id="ops-alerts-list" style="margin-bottom:14px"></div>

            <div style="border-top:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-top:12px;margin-bottom:14px">
              <strong style="font-size:13px;display:block;margin-bottom:8px">维护静默期（Mute 窗口内抑制 Webhook 推送）</strong>
              <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
                <input id="ops-sil-name" type="text" placeholder="静默原因（如版本发布）" style="width:170px" />
                <input id="ops-sil-node" type="text" placeholder="节点匹配(可选)" style="width:130px" />
                <input id="ops-sil-rule" type="text" placeholder="规则匹配(可选)" style="width:130px" />
                <input id="ops-sil-mins" type="number" value="60" min="1" title="静默分钟数" style="width:82px" />
                <span class="label">分钟</span>
                <button id="ops-sil-add-btn" class="btn primary" type="button">创建静默</button>
              </div>
              <div id="ops-silences-list"></div>
            </div>

            <div style="border-top:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-top:12px;margin-bottom:14px">
              <strong style="font-size:13px;display:block;margin-bottom:8px">自定义告警规则（支持自动自愈作业与重复提醒）</strong>
              <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
                <input id="ops-rule-name" type="text" placeholder="规则名称" style="width:130px" />
                <select id="ops-rule-metric" style="width:130px">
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
                <select id="ops-rule-op" style="width:62px">
                  <option value=">=">&gt;=</option>
                  <option value=">">&gt;</option>
                  <option value="<=">&lt;=</option>
                  <option value="<">&lt;</option>
                </select>
                <input id="ops-rule-threshold" type="number" value="85" style="width:68px" />
                <select id="ops-rule-sev" style="width:92px">
                  <option value="warning">warning</option>
                  <option value="critical">critical</option>
                  <option value="info">info</option>
                </select>
                <input id="ops-rule-dur" type="number" value="0" title="持续秒数" placeholder="持续秒" style="width:68px" />
                <input id="ops-rule-repeat" type="number" value="0" title="重复提醒间隔秒（0 表示不重复）" placeholder="重复秒" style="width:68px" />
                <input id="ops-rule-remed" type="text" title="触发时自动执行的维护作业 ID" placeholder="自愈作业ID(可选)" style="width:120px;font-family:monospace" />
                <input id="ops-rule-node" type="text" placeholder="节点匹配(可选)" style="width:110px" />
                <button id="ops-rule-add-btn" class="btn primary" type="button">保存规则</button>
              </div>
              <div id="ops-rules-list"></div>
            </div>

            <div style="border-top:1px solid var(--xm-border,rgba(255,255,255,0.1));padding-top:12px">
              <strong style="font-size:13px;display:block;margin-bottom:8px">告警通知渠道（飞书 / 钉钉支持 HMAC 加签 / 企业微信 / Slack / Webhook）</strong>
              <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
                <input id="ops-ch-name" type="text" placeholder="渠道名称" style="width:120px" />
                <select id="ops-ch-type" style="width:105px">
                  <option value="feishu">飞书机器人</option>
                  <option value="dingtalk">钉钉机器人</option>
                  <option value="wecom">企业微信</option>
                  <option value="slack">Slack</option>
                  <option value="webhook">通用 Webhook</option>
                </select>
                <input id="ops-ch-url" type="text" placeholder="Webhook URL" style="flex:1;min-width:200px;font-family:monospace" />
                <input id="ops-ch-secret" type="password" placeholder="HMAC 加签密钥(可选)" style="width:150px;font-family:monospace" />
                <select id="ops-ch-sev" style="width:94px">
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

    const getConfirmProd = (): boolean => Boolean($id<HTMLInputElement>('ops-prod-confirm-cb')?.checked)

    const switchTab = (tab: DetailTab): void => {
      el.querySelectorAll<HTMLButtonElement>('.ops-tab-btn').forEach((btn) => {
        btn.classList.toggle('primary', btn.dataset.tab === tab)
      })
      el.querySelectorAll<HTMLElement>('.ops-tab-pane').forEach((pane) => {
        pane.style.display = pane.dataset.pane === tab ? '' : 'none'
      })
      if (tab === 'files' && selectedNodeId && !fsCurrentDir) {
        void loadFsDirectory()
      }
    }

    const updateCwdBadge = (): void => {
      const cwd = selectedNodeId ? termCwdByNode[selectedNodeId] : undefined
      $id('ops-term-cwd-badge').textContent = cwd ? `cwd: ${cwd}` : 'cwd: (默认主目录)'
    }

    const renderKpis = (): void => {
      const firingCount = lastAlerts.filter((a) => a.status === 'firing').length
      const synResults = lastSynthetic.results
      const synOk = synResults.filter((r) => r.ok).length
      const online = lastNodes.filter((n) => n.status === 'online').length
      const offline = lastNodes.filter((n) => n.status === 'offline').length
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
          <div style="font-size:16px;font-weight:700;margin-top:2px;color:${color};font-family:monospace">${val}</div>
        </div>`

      $id('ops-kpi-row').innerHTML = [
        kpiCard('在线 / 离线节点', `${online} / ${offline}`, offline > 0 ? '#d29922' : '#3fb950'),
        kpiCard('触发中告警', String(firingCount), firingCount > 0 ? '#f85149' : '#3fb950'),
        kpiCard('拨测健康', synResults.length > 0 ? `${synOk} / ${synResults.length}` : '未配置', synOk === synResults.length ? '#3fb950' : '#d29922'),
        kpiCard('活跃流 / 观众', `${totalStreams} / ${totalReaders}`, '#58a6ff'),
        kpiCard('作业 / 角色', `${lastJobs.length} / ${lastPolicy.defaultRole}`),
      ].join('')
    }

    const openLabelEditor = (node: OpsNodeView): void => {
      const box = $id('ops-node-editor-box')
      const currentStr = Object.entries(node.labels ?? {})
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')
      box.style.display = ''
      box.innerHTML = `
        <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
          <strong>编辑节点标签（${esc(node.nodeId)}）</strong>
          <input id="ops-lbl-edit-input" type="text" value="${esc(currentStr)}" placeholder="格式：env=prod, group=transcode" style="flex:1;min-width:220px;font-family:monospace" />
          <button id="ops-lbl-save-btn" class="btn primary" type="button">保存标签</button>
          <button id="ops-lbl-cancel-btn" class="btn" type="button">取消</button>
        </div>`
      $id('ops-lbl-cancel-btn').addEventListener('click', () => {
        box.style.display = 'none'
      })
      $id('ops-lbl-save-btn').addEventListener('click', async () => {
        const raw = $id<HTMLInputElement>('ops-lbl-edit-input').value
        const labels: Record<string, string> = {}
        for (const part of raw.split(',')) {
          const [k, ...rest] = part.split('=')
          const key = k?.trim()
          const val = rest.join('=').trim()
          if (key && val) labels[key] = val
        }
        const res = await call('ops.nodes.setLabels', { nodeId: node.nodeId, labels })
        show(res)
        box.style.display = 'none'
        await refresh()
      })
    }

    const openOtaEditor = (node: OpsNodeView): void => {
      const box = $id('ops-node-editor-box')
      const isProd = node.labels?.env === 'prod'
      box.style.display = ''
      box.innerHTML = `
        <div style="display:grid;gap:8px">
          <div class="row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px">
            <strong>在线 OTA 原子更新（${esc(node.nodeId)} · 当前版本 ${esc(node.version)}${isProd ? ' · 生产节点' : ''}）</strong>
            <div style="display:flex;gap:8px;align-items:center">
              ${isProd ? `<label class="label" style="display:inline-flex;align-items:center;gap:4px;color:#f85149"><input id="ops-ota-prod-confirm" type="checkbox" /> 确认变更生产节点</label>` : ''}
              <button id="ops-ota-cancel-btn" class="btn" type="button">取消</button>
            </div>
          </div>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <input id="ops-ota-ver" type="text" placeholder="目标版本号（如 0.2.0）" style="width:150px" />
            <input id="ops-ota-target" type="text" placeholder="远程目标二进制/包路径" style="flex:1;min-width:200px;font-family:monospace" />
            <input id="ops-ota-file" type="file" style="max-width:220px" />
            <button id="ops-ota-upload-btn" class="btn primary" type="button">本地上传并 OTA</button>
          </div>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <input id="ops-ota-cand" type="text" placeholder="或填写远程已有候选文件路径" style="flex:1;min-width:180px;font-family:monospace" />
            <input id="ops-ota-sha" type="text" placeholder="期望 SHA-256 摘要" style="flex:1;min-width:220px;font-family:monospace" />
            <button id="ops-ota-apply-btn" class="btn" type="button">按远程路径 OTA</button>
          </div>
        </div>`
      $id('ops-ota-cancel-btn').addEventListener('click', () => {
        box.style.display = 'none'
      })
      $id('ops-ota-upload-btn').addEventListener('click', async () => {
        const targetVersion = $id<HTMLInputElement>('ops-ota-ver').value.trim() || 'latest'
        const targetPath = $id<HTMLInputElement>('ops-ota-target').value.trim()
        const file = $id<HTMLInputElement>('ops-ota-file').files?.[0]
        if (!targetPath || !file) return
        const confirmProd = isProd ? Boolean($id<HTMLInputElement>('ops-ota-prod-confirm')?.checked) : false
        const contentBase64 = await fileToBase64(file)
        const res = await call('ops.nodes.otaUpload', {
          nodeId: node.nodeId,
          targetPath,
          contentBase64,
          targetVersion,
          confirmProd,
        })
        show(res)
        box.style.display = 'none'
        await refresh()
      })
      $id('ops-ota-apply-btn').addEventListener('click', async () => {
        const targetVersion = $id<HTMLInputElement>('ops-ota-ver').value.trim()
        const targetPath = $id<HTMLInputElement>('ops-ota-target').value.trim()
        const candidatePath = $id<HTMLInputElement>('ops-ota-cand').value.trim()
        const expectedSha256 = $id<HTMLInputElement>('ops-ota-sha').value.trim()
        if (!targetPath || !candidatePath || !expectedSha256) return
        const confirmProd = isProd ? Boolean($id<HTMLInputElement>('ops-ota-prod-confirm')?.checked) : false
        const res = await call('ops.nodes.ota', {
          nodeId: node.nodeId,
          targetPath,
          candidatePath,
          expectedSha256,
          targetVersion: targetVersion || 'latest',
          confirmProd,
        })
        show(res)
        box.style.display = 'none'
        await refresh()
      })
    }

    const renderNodes = (): void => {
      const tagSet = new Set<string>()
      for (const n of lastNodes) {
        for (const [k, v] of Object.entries(n.labels ?? {})) {
          tagSet.add(`${k}=${v}`)
        }
      }
      const filterBar = $id('ops-node-filter-bar')
      const filterChips = [
        { id: 'all', label: `全部 (${lastNodes.length})` },
        { id: 'online', label: `在线 (${lastNodes.filter((n) => n.status === 'online').length})` },
        { id: 'offline', label: `离线 (${lastNodes.filter((n) => n.status === 'offline').length})` },
        ...[...tagSet].map((t) => ({ id: `tag:${t}`, label: t })),
      ]
      filterBar.innerHTML = filterChips
        .map(
          (c) =>
            `<button class="btn ${nodeFilter === c.id ? 'primary' : ''} ops-filter-btn" data-filter="${esc(c.id)}" type="button">${esc(c.label)}</button>`,
        )
        .join('')
      filterBar.querySelectorAll<HTMLButtonElement>('.ops-filter-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          nodeFilter = btn.dataset.filter ?? 'all'
          renderNodes()
        })
      })

      const filtered = lastNodes.filter((n) => {
        if (nodeFilter === 'online') return n.status === 'online'
        if (nodeFilter === 'offline') return n.status === 'offline'
        if (nodeFilter.startsWith('tag:')) {
          const [k, v] = nodeFilter.slice(4).split('=')
          return Boolean(k && n.labels && n.labels[k] === v)
        }
        return true
      })

      const container = $id('ops-nodes-list')
      $id('ops-nodes-count').textContent = `(${filtered.length}/${lastNodes.length})`
      if (filtered.length === 0) {
        container.innerHTML = '<div class="label">当前筛选条件下暂无节点。</div>'
        return
      }
      if (!selectedNodeId || !lastNodes.some((n) => n.nodeId === selectedNodeId)) {
        selectedNodeId = filtered[0]!.nodeId
      }
      $id('ops-target-label').textContent = `当前选中节点：${selectedNodeId}`
      updateCwdBadge()

      container.innerHTML = filtered
        .map((n) => {
          const m = lastMetrics[n.nodeId]
          const isSelected = n.nodeId === selectedNodeId
          const isOffline = n.status === 'offline'
          const maxDisk =
            m && m.disks.length > 0
              ? m.disks.reduce((a, b) => (b.usagePercent > a.usagePercent ? b : a), m.disks[0]!)
              : null
          const netRx = m?.network?.reduce((s, i) => s + i.rxBytesPerSec, 0) ?? 0
          const netTx = m?.network?.reduce((s, i) => s + i.txBytesPerSec, 0) ?? 0
          const gpu0 = m?.gpus?.[0]
          const labelsHtml = Object.entries(n.labels ?? {})
            .map(
              ([k, v]) =>
                `<span style="display:inline-block;padding:1px 5px;border-radius:3px;margin-right:4px;font-size:10px;background:${
                  k === 'env' && v === 'prod' ? 'rgba(248,81,73,0.2)' : 'rgba(88,166,255,0.14)'
                };color:${k === 'env' && v === 'prod' ? '#ff7b72' : '#79c0ff'}">${esc(k)}=${esc(v)}</span>`,
            )
            .join('')
          const statusColor = n.status === 'online' ? '#3fb950' : n.status === 'offline' ? '#8b949e' : '#d29922'
          return `
            <div class="ops-node-card" data-node="${esc(n.nodeId)}" style="padding:10px 12px;border-radius:6px;cursor:pointer;opacity:${
              isOffline ? '0.78' : '1'
            };border:1px solid ${
              isSelected ? 'var(--xm-accent,#58a6ff)' : 'var(--xm-border,rgba(255,255,255,0.12))'
            };background:${isSelected ? 'rgba(88,166,255,0.08)' : 'transparent'}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">
                <div>
                  <strong>${esc(n.nodeId)}</strong>
                  <span class="label" style="margin-left:6px;font-family:monospace;font-size:11px">${esc(n.platform)}/${esc(n.arch)}</span>
                  <span style="margin-left:6px;font-size:11px;color:${statusColor}">● ${esc(n.status)}</span>
                </div>
                <div style="display:flex;gap:4px;flex-wrap:wrap">
                  ${
                    !isOffline
                      ? `<button class="btn ops-ping-btn" data-node="${esc(n.nodeId)}" type="button">Ping ${n.rttMs !== null ? `${n.rttMs}ms` : ''}</button>
                         <button class="btn ops-ota-btn" data-node="${esc(n.nodeId)}" type="button">OTA</button>
                         <button class="btn ops-disconnect-btn" data-node="${esc(n.nodeId)}" type="button">断开</button>`
                      : `<button class="btn ops-forget-btn" data-node="${esc(n.nodeId)}" type="button">移除离线节点</button>`
                  }
                  <button class="btn ops-label-btn" data-node="${esc(n.nodeId)}" type="button">标签</button>
                </div>
              </div>
              ${labelsHtml ? `<div style="margin-top:4px">${labelsHtml}</div>` : ''}
              ${
                m
                  ? `<div style="margin-top:6px;font-family:monospace;font-size:11px;line-height:1.6;opacity:0.92">
                      CPU ${m.cpu.usagePercent.toFixed(1)}% (L1 ${m.cpu.loadAvg1m.toFixed(2)}) · MEM ${m.memory.usagePercent.toFixed(1)}% (${Math.round(m.memory.usedBytes / 1048576)}/${Math.round(m.memory.totalBytes / 1048576)} MiB)
                      ${maxDisk ? ` · DISK ${maxDisk.usagePercent.toFixed(1)}%` : ''}<br/>
                      NET ↓${fmtRate(netRx)} ↑${fmtRate(netTx)} · UP ${fmtUptime(m.uptimeSec)}
                      ${gpu0 ? ` · GPU ${esc(gpu0.name)}${gpu0.utilizationPercent !== undefined ? ` ${gpu0.utilizationPercent}%` : ''}` : ''}
                    </div>`
                  : `<div class="label" style="margin-top:6px">${
                      isOffline ? `离线时间：${fmtDateTime(n.disconnectedAt)}` : '等待首帧指标上报…'
                    }</div>`
              }
            </div>`
        })
        .join('')

      container.querySelectorAll<HTMLElement>('.ops-node-card').forEach((card) => {
        card.addEventListener('click', () => {
          const nid = card.dataset.node ?? ''
          if (!nid) return
          selectedNodeId = nid
          fsCurrentDir = ''
          renderNodes()
          void refreshHistoryAndDetail()
        })
      })
      container.querySelectorAll<HTMLButtonElement>('.ops-ping-btn').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
          ev.stopPropagation()
          const res = await call('ops.nodes.ping', { nodeId: btn.dataset.node ?? '', timeoutMs: 4000 })
          show(res)
          await refresh()
        })
      })
      container.querySelectorAll<HTMLButtonElement>('.ops-disconnect-btn').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
          ev.stopPropagation()
          const res = await call('ops.nodes.disconnect', { nodeId: btn.dataset.node ?? '' })
          show(res)
          await refresh()
        })
      })
      container.querySelectorAll<HTMLButtonElement>('.ops-forget-btn').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
          ev.stopPropagation()
          const res = await call('ops.nodes.forget', { nodeId: btn.dataset.node ?? '' })
          show(res)
          await refresh()
        })
      })
      container.querySelectorAll<HTMLButtonElement>('.ops-label-btn').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation()
          const node = lastNodes.find((x) => x.nodeId === btn.dataset.node)
          if (node) openLabelEditor(node)
        })
      })
      container.querySelectorAll<HTMLButtonElement>('.ops-ota-btn').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation()
          const node = lastNodes.find((x) => x.nodeId === btn.dataset.node)
          if (node) openOtaEditor(node)
        })
      })
    }

    const renderOverviewTab = (): void => {
      const m = selectedNodeId ? lastMetrics[selectedNodeId] : undefined
      const chartsEl = $id('ops-charts-grid')
      const detailEl = $id('ops-hardware-detail')

      if (!m) {
        chartsEl.innerHTML = '<div class="label">请选择一个节点以查看趋势与硬件详情。</div>'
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

      let mediaHtml = ''
      const mediaProbe = m.probes.find((p) => p.probe === 'xmedia-media')
      if (mediaProbe?.metrics) {
        let streams: OpsStreamTelemetryView[] = []
        const rawStreams = mediaProbe.metrics['streamsJson']
        if (typeof rawStreams === 'string' && rawStreams.trim()) {
          try {
            const parsed = JSON.parse(rawStreams)
            if (Array.isArray(parsed)) streams = parsed as OpsStreamTelemetryView[]
          } catch {
            // ignore malformed JSON
          }
        }
        const totalRxKbps = Number(mediaProbe.metrics['totalRxBitrateKbps'] ?? 0)
        const totalTxKbps = Number(mediaProbe.metrics['totalTxBitrateKbps'] ?? 0)
        const totalDisc = Number(mediaProbe.metrics['totalDisconnects'] ?? 0)
        mediaHtml = `<div style="border:1px solid var(--xm-border,rgba(255,255,255,0.1));border-radius:6px;padding:10px">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:6px">
            <strong style="font-size:13px">XMedia 音视频流实时遥测 (${streams.length} 路)</strong>
            <span class="label" style="font-family:monospace;font-size:11px">总入码率 ${totalRxKbps.toFixed(1)} kbps · 总出码率 ${totalTxKbps.toFixed(1)} kbps · 累计断流 ${totalDisc} 次</span>
          </div>
          ${
            streams.length === 0
              ? '<div class="label">当前无活跃音视频流。</div>'
              : `<table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px">
                  <thead><tr style="text-align:left;opacity:0.7"><th>流名称</th><th>状态</th><th>编码</th><th>观众</th><th>入码率</th><th>出码率</th><th>断流</th></tr></thead>
                  <tbody>
                    ${streams
                      .map(
                        (s) => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
                          <td><strong>${esc(s.name)}</strong></td>
                          <td style="color:${s.ready ? '#3fb950' : '#d29922'}">${s.ready ? 'READY' : 'IDLE'}</td>
                          <td class="label">${esc(s.codecs?.join(',') || `${s.tracks ?? 0} tracks`)}</td>
                          <td>${s.readers ?? 0}</td>
                          <td>${(s.rxBitrateKbps ?? 0).toFixed(1)} kbps</td>
                          <td>${(s.txBitrateKbps ?? 0).toFixed(1)} kbps</td>
                          <td style="color:${(s.disconnectCount ?? 0) > 0 ? '#f85149' : 'inherit'}">${s.disconnectCount ?? 0}</td>
                        </tr>`,
                      )
                      .join('')}
                  </tbody>
                </table>`
          }
        </div>`
      }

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

      detailEl.innerHTML = [mediaHtml, disksHtml, netHtml, gpuHtml].filter(Boolean).join('')
    }

    const renderProcsAndPortsTab = (): void => {
      const m = selectedNodeId ? lastMetrics[selectedNodeId] : undefined
      const procs = [...(m?.topProcesses ?? [])]
      if (procSort === 'rss') procs.sort((a, b) => b.rssKb - a.rssKb)
      else procs.sort((a, b) => b.cpuPercent - a.cpuPercent)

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
          ? '<div class="label">暂无监听端口数据。</div>'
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
          ? '<div class="label">未检测到运行中的 Docker 容器。</div>'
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

    const loadFsDirectory = async (dirPath?: string): Promise<void> => {
      const listEl = $id('ops-fs-list')
      if (!selectedNodeId) {
        listEl.innerHTML = '<div class="label">请先选择一个在线节点。</div>'
        return
      }
      listEl.innerHTML = '<div class="label">正在加载目录…</div>'
      const res = await call<FsListView>('ops.fs.list', {
        nodeId: selectedNodeId,
        ...(dirPath ? { dirPath } : {}),
      })
      if (res?.error) {
        listEl.innerHTML = `<div class="label" style="color:#f85149">${esc(res.error.message ?? JSON.stringify(res.error))}</div>`
        return
      }
      if (!res.ok) {
        listEl.innerHTML = `<div class="label" style="color:#f85149">${esc(res.error ?? '目录读取失败')}</div>`
        return
      }
      fsCurrentDir = res.dirPath ?? ''
      fsParentDir = res.parentPath ?? null
      $id<HTMLInputElement>('ops-fs-path-input').value = fsCurrentDir
      const entries = res.entries ?? []
      if (entries.length === 0) {
        listEl.innerHTML = '<div class="label">(空目录)</div>'
        return
      }
      listEl.innerHTML = `<table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px">
        <thead><tr style="text-align:left;opacity:0.7"><th>名称</th><th>大小</th><th>修改时间</th><th>操作</th></tr></thead>
        <tbody>
          ${entries
            .map(
              (e) => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
                <td>${e.isDir ? '📁 ' : '📄 '}<strong>${esc(e.name)}</strong></td>
                <td>${e.isDir ? '-' : fmtBytes(e.size)}</td>
                <td class="label">${fmtDateTime(e.mtimeMs)}</td>
                <td>
                  ${
                    e.isDir
                      ? `<button class="btn ops-fs-open-dir" data-path="${esc(e.path)}" type="button">进入</button>`
                      : `<button class="btn ops-fs-preview-file" data-path="${esc(e.path)}" type="button">编辑 / 预览</button>
                         <button class="btn ops-fs-dl-file" data-path="${esc(e.path)}" data-name="${esc(e.name)}" type="button">下载</button>`
                  }
                </td>
              </tr>`,
            )
            .join('')}
        </tbody>
      </table>`

      listEl.querySelectorAll<HTMLButtonElement>('.ops-fs-open-dir').forEach((btn) => {
        btn.addEventListener('click', () => void loadFsDirectory(btn.dataset.path ?? ''))
      })
      listEl.querySelectorAll<HTMLButtonElement>('.ops-fs-preview-file').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const fp = btn.dataset.path ?? ''
          const box = $id('ops-fs-editor-box')
          const editor = $id<HTMLTextAreaElement>('ops-fs-editor')
          fsEditingPath = fp
          $id('ops-fs-preview-head').textContent = `编辑：${fp}`
          box.style.display = ''
          editor.value = '读取中…'
          const r = await call<FsReadView>('ops.fs.read', { nodeId: selectedNodeId, filePath: fp, encoding: 'utf8' })
          if (r?.error) editor.value = `[RPC ERROR] ${r.error.message ?? ''}`
          else if (!r.ok) editor.value = `[读取失败] ${r.error ?? ''}`
          else {
            editor.value = r.content ?? ''
            if (r.truncated) {
              $id('ops-fs-preview-head').textContent = `编辑（已截断，建议下载修改后上传）：${fp}`
            }
          }
        })
      })
      listEl.querySelectorAll<HTMLButtonElement>('.ops-fs-dl-file').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const fp = btn.dataset.path ?? ''
          const fname = btn.dataset.name ?? 'download.bin'
          const r = await call<FsReadView>('ops.fs.read', { nodeId: selectedNodeId, filePath: fp, encoding: 'base64' })
          if (!r || r.error || !r.ok || !r.content) {
            show(r)
            return
          }
          const bin = atob(r.content)
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
          const blob = new Blob([bytes])
          const a = document.createElement('a')
          a.href = URL.createObjectURL(blob)
          a.download = fname
          a.click()
          setTimeout(() => URL.revokeObjectURL(a.href), 5000)
        })
      })
    }

    const renderJobsTab = (): void => {
      const onlineNodes = lastNodes.filter((n) => n.status === 'online')
      const targetsBox = $id('ops-batch-targets')
      if (onlineNodes.length === 0) {
        targetsBox.innerHTML = '<span class="label">暂无在线节点。</span>'
      } else {
        targetsBox.innerHTML = onlineNodes
          .map(
            (n) =>
              `<label class="label" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-family:monospace">
                <input type="checkbox" class="ops-batch-cb" value="${esc(n.nodeId)}" checked /> ${esc(n.nodeId)}
              </label>`,
          )
          .join('')
      }

      const jobsEl = $id('ops-jobs-list')
      if (lastJobs.length === 0) {
        jobsEl.innerHTML = '<div class="label">暂无维护作业或 Playbook。</div>'
      } else {
        jobsEl.innerHTML = lastJobs
          .map(
            (j) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-top:1px solid rgba(255,255,255,0.06);font-family:monospace;font-size:12px;gap:8px;flex-wrap:wrap">
              <div>
                <strong>${esc(j.name)}</strong> <span class="label">(${esc(j.id)})</span> · <code>${esc(j.command)}</code>
                <span class="label"> [${j.intervalSec > 0 ? `每 ${j.intervalSec}s` : '手动 Playbook'} · 目标: ${j.targetNodes.length > 0 ? esc(j.targetNodes.join(',')) : '全部在线'}]</span>
                ${j.lastRunAt ? `<span style="margin-left:6px;color:${j.lastOk ? '#3fb950' : '#f85149'}">上次 ${fmtTime(j.lastRunAt)} ${j.lastOk ? 'OK' : 'FAIL'}</span>` : ''}
              </div>
              <div style="display:flex;gap:6px">
                <button class="btn ops-job-run-one" data-id="${esc(j.id)}" type="button">立即执行</button>
                <button class="btn ops-job-del" data-id="${esc(j.id)}" type="button">删除</button>
              </div>
            </div>`,
          )
          .join('')
        jobsEl.querySelectorAll<HTMLButtonElement>('.ops-job-run-one').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const res = await call('ops.jobs.run', { id: btn.dataset.id ?? '' })
            show(res)
            await refresh()
          })
        })
        jobsEl.querySelectorAll<HTMLButtonElement>('.ops-job-del').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const res = await call('ops.jobs.delete', { id: btn.dataset.id ?? '' })
            show(res)
            await refresh()
          })
        })
      }

      const runsEl = $id('ops-job-runs-list')
      if (lastJobRuns.length === 0) {
        runsEl.innerHTML = '<div class="label">暂无作业执行历史。</div>'
      } else {
        runsEl.innerHTML = lastJobRuns
          .slice()
          .reverse()
          .map(
            (r) => `<div style="padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.05)">
              <span style="color:${r.ok ? '#3fb950' : '#f85149'}">[${r.ok ? 'OK' : 'FAIL'}]</span>
              ${fmtTime(r.startedAt)} <strong>${esc(r.jobName)}</strong> (${r.results.filter((x) => x.ok).length}/${r.results.length} 节点成功)
            </div>`,
          )
          .join('')
      }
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
          const res = await call('ops.synthetic.run', { id: btn.dataset.id ?? '' })
          show(res)
          await refresh()
        })
      })
      listEl.querySelectorAll<HTMLButtonElement>('.ops-syn-del').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const res = await call('ops.synthetic.delete', { id: btn.dataset.id ?? '' })
          show(res)
          await refresh()
        })
      })
    }

    const renderAlertsRulesChannelsTab = (): void => {
      const aggBox = $id('ops-alerts-agg-box')
      if (lastAggregatedAlerts.length === 0) {
        aggBox.style.display = 'none'
      } else {
        aggBox.style.display = ''
        aggBox.innerHTML = `<strong style="font-size:12px;color:#ff7b72">告警风暴聚合摘要（${lastAggregatedAlerts.length} 组触发中）：</strong>` +
          lastAggregatedAlerts
            .map(
              (g) => `<div style="font-family:monospace;font-size:11px;margin-top:4px">
                [${esc(g.severity)}] <strong>${esc(g.title)}</strong> × ${g.count}（涉及节点：${esc(g.nodes.join(', '))} · 最近 ${fmtTime(g.latestAt)}）
              </div>`,
            )
            .join('')
      }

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
                  ${a.silenced ? '<span style="color:#8b949e;margin-left:4px">[静默]</span>' : ''}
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
            const res = await call('ops.alerts.resolve', { alertId: btn.dataset.alert ?? '' })
            show(res)
            await refresh()
          })
        })
      }

      const silEl = $id('ops-silences-list')
      if (lastSilences.length === 0) {
        silEl.innerHTML = '<div class="label">当前无维护静默期窗口。</div>'
      } else {
        const now = Date.now()
        silEl.innerHTML = lastSilences
          .map((s) => {
            const active = s.startsAt <= now && s.endsAt >= now
            return `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-top:1px solid rgba(255,255,255,0.06);font-family:monospace;font-size:12px">
              <div>
                <strong style="color:${active ? '#d29922' : 'inherit'}">${active ? '[生效中] ' : ''}${esc(s.name)}</strong>
                <span class="label"> · 截止 ${fmtDateTime(s.endsAt)}${s.nodePattern ? ` · 节点~${esc(s.nodePattern)}` : ''}${s.rulePattern ? ` · 规则~${esc(s.rulePattern)}` : ''}</span>
              </div>
              <button class="btn ops-sil-del" data-id="${esc(s.id)}" type="button">删除</button>
            </div>`
          })
          .join('')
        silEl.querySelectorAll<HTMLButtonElement>('.ops-sil-del').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const res = await call('ops.alerts.silences.delete', { silenceId: btn.dataset.id ?? '' })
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
                <span class="label">[${esc(r.severity)}]${r.durationMs ? ` 持续 ${Math.round(r.durationMs / 1000)}s` : ''}${r.repeatIntervalMs ? ` 重复 ${Math.round(r.repeatIntervalMs / 1000)}s` : ''}${r.remediationJobId ? ` 自愈作业:${esc(r.remediationJobId)}` : ''}${r.nodePattern ? ` 节点~${esc(r.nodePattern)}` : ''}</span>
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
        chEl.innerHTML = '<div class="label">尚未配置通知渠道。</div>'
      } else {
        chEl.innerHTML = lastChannels
          .map(
            (c) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-top:1px solid rgba(255,255,255,0.06);font-family:monospace;font-size:12px;gap:8px;flex-wrap:wrap">
              <div>
                <strong>${esc(c.name)}</strong> <span class="label">[${esc(c.type)} · >=${esc(c.minSeverity ?? 'warning')}${c.secret ? ' · HMAC加签' : ''}]</span>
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

    const renderPolicyControls = (): void => {
      $id<HTMLSelectElement>('ops-policy-role').value = lastPolicy.defaultRole
      $id<HTMLInputElement>('ops-policy-prod-guard').checked = Boolean(lastPolicy.requireProdConfirmation)
    }

    const refreshHistoryAndDetail = async (): Promise<void> => {
      if (selectedNodeId) {
        const histRes = await call<OpsMetricView[]>('ops.metrics.history', {
          nodeId: selectedNodeId,
          windowMs,
          maxPoints: 120,
        })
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

      $id('ops-gw-badge').textContent = `${statusRes.listening ? '● 网关在线' : '○ 网关启动中'} · 在线 ${statusRes.onlineCount ?? 0} / 总计 ${statusRes.totalCount ?? 0}`
      $id('ops-gw-addr').textContent = `${statusRes.tls ? 'tls' : 'tcp'}://${statusRes.host ?? '127.0.0.1'}:${statusRes.port ?? 9443}`

      const [
        nodesRes,
        metricsRes,
        alertsRes,
        aggRes,
        rulesRes,
        channelsRes,
        silRes,
        synRes,
        jobsRes,
        runsRes,
        auditRes,
        policyRes,
      ] = await Promise.all([
        call<OpsNodeView[]>('ops.nodes.list'),
        call<Record<string, OpsMetricView>>('ops.metrics.latest'),
        call<OpsAlertView[]>(
          'ops.alerts.list',
          alertFilter === 'firing' ? { status: 'firing', limit: 50 } : { limit: 100 },
        ),
        call<OpsAggregatedAlertView[]>('ops.alerts.aggregated', {}),
        call<OpsAlertRuleView[]>('ops.alerts.rules.list'),
        call<OpsChannelView[]>('ops.alerts.channels.list'),
        call<OpsSilenceView[]>('ops.alerts.silences.list', {}),
        call<{ targets: SyntheticTargetView[]; results: SyntheticResultView[] }>('ops.synthetic.list'),
        call<OpsJobView[]>('ops.jobs.list'),
        call<OpsJobRunView[]>('ops.jobs.runs', { limit: 20 }),
        call<OpsAuditView[]>('ops.audit.list', { limit: 30 }),
        call<OpsSecurityPolicyView>('ops.security.policy', {}),
      ])

      lastNodes = Array.isArray(nodesRes) ? nodesRes : []
      lastMetrics = metricsRes && !metricsRes.error ? (metricsRes as Record<string, OpsMetricView>) : {}
      lastAlerts = Array.isArray(alertsRes) ? alertsRes : []
      lastAggregatedAlerts = Array.isArray(aggRes) ? aggRes : []
      lastRules = Array.isArray(rulesRes) ? rulesRes : []
      lastChannels = Array.isArray(channelsRes) ? channelsRes : []
      lastSilences = Array.isArray(silRes) ? silRes : []
      lastSynthetic =
        synRes && !synRes.error && Array.isArray(synRes.targets)
          ? { targets: synRes.targets, results: Array.isArray(synRes.results) ? synRes.results : [] }
          : { targets: [], results: [] }
      lastJobs = Array.isArray(jobsRes) ? jobsRes : []
      lastJobRuns = Array.isArray(runsRes) ? runsRes : []
      lastAudit = Array.isArray(auditRes) ? auditRes : []
      if (policyRes && !policyRes.error && policyRes.defaultRole) {
        lastPolicy = {
          defaultRole: policyRes.defaultRole,
          requireProdConfirmation: Boolean(policyRes.requireProdConfirmation),
        }
      }

      renderNodes()
      renderKpis()
      await refreshHistoryAndDetail()
      renderJobsTab()
      renderSyntheticTab()
      renderAlertsRulesChannelsTab()
      renderPolicyControls()
      renderAudit()
    }

    const offTerm = on<TerminalOutputEvent>('ops.terminal.output', (ev) => {
      if (!ev || !activeTermSessionId || ev.sessionId !== activeTermSessionId) return
      const outEl = $id('ops-exec-output')
      if (ev.type === 'stdout' && ev.data) {
        if (activeTermIsCdOnly) {
          activeTermCdStdout += ev.data
        } else {
          termTranscript.push(ev.data.replace(/\r?\n$/, ''))
        }
      } else if (ev.type === 'stderr' && ev.data) {
        termTranscript.push(`[stderr] ${ev.data.replace(/\r?\n$/, '')}`)
      } else if (ev.type === 'denied') {
        termTranscript.push(
          `[命令已被安全策略拦截] ${ev.reason ?? 'blocked'}${ev.matchedRule ? ` (rule: ${ev.matchedRule})` : ''}`,
        )
        activeTermSessionId = ''
        $id<HTMLButtonElement>('ops-term-cancel-btn').disabled = true
      } else if (ev.type === 'error') {
        termTranscript.push(`[错误] ${ev.message ?? 'unknown error'}`)
        activeTermSessionId = ''
        $id<HTMLButtonElement>('ops-term-cancel-btn').disabled = true
      } else if (ev.type === 'exit') {
        if (activeTermIsCdOnly && ev.code === 0 && activeTermCdStdout.trim()) {
          const nextDir = activeTermCdStdout.trim().split('\n').pop()!.trim()
          if (nextDir.startsWith('/')) {
            termCwdByNode[ev.nodeId] = nextDir
            updateCwdBadge()
            termTranscript.push(`[cwd -> ${nextDir}]`)
          }
        } else {
          termTranscript.push(`[exit ${String(ev.code ?? 0)}${ev.signal ? ` signal=${ev.signal}` : ''}]`)
        }
        activeTermSessionId = ''
        activeTermIsCdOnly = false
        activeTermCdStdout = ''
        $id<HTMLButtonElement>('ops-term-cancel-btn').disabled = true
      }
      termTranscript = termTranscript.slice(-200)
      outEl.textContent = termTranscript.join('\n')
      outEl.scrollTop = outEl.scrollHeight
    })

    const offLog = on<LogLineEvent>('ops.logs.line', (ev) => {
      if (!ev || !activeLogFollowId || ev.followId !== activeLogFollowId) return
      const out = $id('ops-log-output')
      if (ev.type === 'line' && ev.line !== undefined) {
        lastLogLines.push(ev.line)
        if (lastLogLines.length > 500) lastLogLines = lastLogLines.slice(-500)
        out.textContent = lastLogLines.join('\n')
        out.scrollTop = out.scrollHeight
      } else if (ev.type === 'error') {
        lastLogLines.push(`[追踪错误] ${ev.error ?? 'unknown'}`)
        out.textContent = lastLogLines.join('\n')
      } else if (ev.type === 'follow-ended') {
        activeLogFollowId = ''
        $id('ops-log-follow-btn').textContent = '实时追踪 (Follow)'
        $id('ops-log-follow-btn').classList.remove('primary')
      }
    })

    const offRemed = on<{ nodeId?: string; jobId?: string; ok?: boolean }>('ops.remediation', () => {
      void refresh()
    })

    $id('ops-refresh-btn').addEventListener('click', () => void refresh())

    el.querySelectorAll<HTMLButtonElement>('.ops-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as DetailTab | undefined
        if (tab) switchTab(tab)
      })
    })

    el.querySelectorAll<HTMLButtonElement>('.ops-win-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        windowMs = Number(btn.dataset.ms || 900_000)
        el.querySelectorAll<HTMLButtonElement>('.ops-win-btn').forEach((b) =>
          b.classList.toggle('primary', b === btn),
        )
        void refreshHistoryAndDetail()
      })
    })

    $id('ops-prom-export-btn').addEventListener('click', async () => {
      const pre = $id('ops-prom-preview')
      const res = await call<{ text?: string }>('ops.metrics.prometheus', {})
      if (res?.error) {
        show(res)
        return
      }
      const text = res.text ?? ''
      pre.style.display = ''
      pre.textContent = text || '(当前无指标样本)'
      if (text) {
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = `mediabase-ops-${Date.now()}.prom`
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 5000)
      }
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

    $id('ops-fs-go-btn').addEventListener('click', () => {
      const p = $id<HTMLInputElement>('ops-fs-path-input').value.trim()
      void loadFsDirectory(p || undefined)
    })
    $id('ops-fs-up-btn').addEventListener('click', () => {
      if (fsParentDir) void loadFsDirectory(fsParentDir)
    })
    $id('ops-fs-close-btn').addEventListener('click', () => {
      fsEditingPath = ''
      $id('ops-fs-editor-box').style.display = 'none'
    })
    $id('ops-fs-save-btn').addEventListener('click', async () => {
      if (!selectedNodeId || !fsEditingPath) return
      const content = $id<HTMLTextAreaElement>('ops-fs-editor').value
      const res = await call<FsWriteView>('ops.fs.write', {
        nodeId: selectedNodeId,
        filePath: fsEditingPath,
        content,
        encoding: 'utf8',
        createBackup: true,
        confirmProd: getConfirmProd(),
      })
      show(res)
      if (res && !res.error && res.ok) {
        await loadFsDirectory(fsCurrentDir || undefined)
      }
    })
    $id('ops-fs-upload-btn').addEventListener('click', () => {
      $id<HTMLInputElement>('ops-fs-upload-input').click()
    })
    $id<HTMLInputElement>('ops-fs-upload-input').addEventListener('change', async (ev) => {
      const input = ev.currentTarget as HTMLInputElement
      const file = input.files?.[0]
      if (!file || !selectedNodeId || !fsCurrentDir) return
      const base64 = await fileToBase64(file)
      const sep = fsCurrentDir.endsWith('/') ? '' : '/'
      const targetPath = `${fsCurrentDir}${sep}${file.name}`
      const res = await call<FsWriteView>('ops.fs.write', {
        nodeId: selectedNodeId,
        filePath: targetPath,
        content: base64,
        encoding: 'base64',
        createBackup: true,
        confirmProd: getConfirmProd(),
      })
      show(res)
      input.value = ''
      await loadFsDirectory(fsCurrentDir)
    })

    $id('ops-batch-run-btn').addEventListener('click', async () => {
      const cmd = $id<HTMLInputElement>('ops-batch-cmd').value.trim()
      if (!cmd) return
      const checked = [...el.querySelectorAll<HTMLInputElement>('.ops-batch-cb:checked')].map((c) => c.value)
      const outEl = $id('ops-batch-results')
      outEl.innerHTML = '<div class="label">正在多节点并发执行…</div>'
      const res = await call<OpsBatchResultView[]>('ops.terminal.batch', {
        command: cmd,
        targetNodes: checked,
        timeoutMs: 20_000,
        confirmProd: getConfirmProd(),
      })
      show(res)
      if (!Array.isArray(res)) {
        outEl.innerHTML = '<div class="label" style="color:#f85149">执行失败</div>'
        return
      }
      outEl.innerHTML = `<table style="width:100%;border-collapse:collapse;font-family:monospace;font-size:12px">
        <thead><tr style="text-align:left;opacity:0.7"><th>节点</th><th>结果</th><th>耗时</th><th>输出</th></tr></thead>
        <tbody>
          ${res
            .map(
              (r) => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
                <td><strong>${esc(r.nodeId)}</strong></td>
                <td style="color:${r.ok ? '#3fb950' : '#f85149'}">${r.ok ? 'OK' : `FAIL (${esc(r.deniedReason ?? r.error ?? `exit ${r.exitCode}`)})`}</td>
                <td>${r.durationMs}ms</td>
                <td style="white-space:pre-wrap;word-break:break-all">${esc((r.stdout || r.stderr || '').trim())}</td>
              </tr>`,
            )
            .join('')}
        </tbody>
      </table>`
    })

    $id('ops-job-add-btn').addEventListener('click', async () => {
      const name = $id<HTMLInputElement>('ops-job-name').value.trim()
      const command = $id<HTMLInputElement>('ops-job-cmd').value.trim()
      const intervalSec = Number($id<HTMLInputElement>('ops-job-interval').value || 0)
      if (!command) return
      const checked = [...el.querySelectorAll<HTMLInputElement>('.ops-batch-cb:checked')].map((c) => c.value)
      const res = await call('ops.jobs.upsert', {
        name: name || command.slice(0, 32),
        command,
        targetNodes: checked,
        intervalSec: Math.max(0, intervalSec),
        enabled: true,
      })
      show(res)
      $id<HTMLInputElement>('ops-job-name').value = ''
      $id<HTMLInputElement>('ops-job-cmd').value = ''
      await refresh()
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
      if (res?.error) out.textContent = `[RPC ERROR] ${res.error.message ?? JSON.stringify(res.error)}`
      else if (!res.ok) out.textContent = `[日志拉取失败] ${res.error ?? 'unknown error'}`
      else {
        lastLogLines = res.lines ?? []
        out.textContent = lastLogLines.length > 0 ? lastLogLines.join('\n') : '(无匹配日志行)'
      }
    })

    $id('ops-log-follow-btn').addEventListener('click', async () => {
      const btn = $id('ops-log-follow-btn')
      const out = $id('ops-log-output')
      if (activeLogFollowId) {
        const fid = activeLogFollowId
        activeLogFollowId = ''
        btn.textContent = '实时追踪 (Follow)'
        btn.classList.remove('primary')
        await call('ops.logs.unfollow', { followId: fid })
        return
      }
      if (!selectedNodeId) {
        out.textContent = '请先选择一个在线节点。'
        return
      }
      const rawSource = $id<HTMLSelectElement>('ops-log-source').value
      const source = rawSource === 'journald' ? 'journald' : 'file'
      const target = $id<HTMLInputElement>('ops-log-target').value.trim()
      const filter = $id<HTMLInputElement>('ops-log-filter').value.trim()
      if (!target) {
        out.textContent = '开启实时追踪请填写日志文件路径或 systemd unit 名称。'
        return
      }
      lastLogLines = [`[已开启实时追踪 ${selectedNodeId} (${source}: ${target})…]`]
      out.textContent = lastLogLines.join('\n')
      const res = await call<{ followId?: string }>('ops.logs.follow', {
        nodeId: selectedNodeId,
        source,
        target,
        ...(filter ? { filter } : {}),
      })
      if (res?.error || !res?.followId) {
        out.textContent = `[开启追踪失败] ${res?.error?.message ?? 'unknown error'}`
        return
      }
      activeLogFollowId = res.followId
      btn.textContent = '停止追踪'
      btn.classList.add('primary')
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
      const curCwd = termCwdByNode[selectedNodeId]
      termTranscript.push(`[${fmtTime(Date.now())}] ${selectedNodeId}:${curCwd ?? '~'}$ ${cmd}`)
      outEl.textContent = termTranscript.join('\n')
      outEl.scrollTop = outEl.scrollHeight

      const isCdOnly = /^cd(\s+.*)?$/.test(cmd)
      const actualCmd = isCdOnly ? `${cmd} && pwd` : cmd
      activeTermIsCdOnly = isCdOnly
      activeTermCdStdout = ''

      const res = await call<OpsTerminalStartView>('ops.terminal.start', {
        nodeId: selectedNodeId,
        command: actualCmd,
        ...(curCwd ? { cwd: curCwd } : {}),
        timeoutMs: 60_000,
        confirmProd: getConfirmProd(),
      })
      show(res)
      if (res?.error) {
        termTranscript.push(`[RPC ERROR] ${res.error.message ?? JSON.stringify(res.error)}`)
        outEl.textContent = termTranscript.join('\n')
      } else if (res.allowed === false) {
        termTranscript.push(
          `[命令已被安全策略拦截] ${res.deniedReason ?? 'blocked'}${res.matchedRule ? ` (rule: ${res.matchedRule})` : ''}`,
        )
        outEl.textContent = termTranscript.join('\n')
      } else if (res.sessionId) {
        activeTermSessionId = res.sessionId
        $id<HTMLButtonElement>('ops-term-cancel-btn').disabled = false
      }
      outEl.scrollTop = outEl.scrollHeight
    }

    $id('ops-exec-btn').addEventListener('click', () => void executeCommand())
    $id('ops-term-cancel-btn').addEventListener('click', async () => {
      if (!activeTermSessionId) return
      const res = await call('ops.terminal.cancel', { sessionId: activeTermSessionId, signal: 'SIGINT' })
      show(res)
    })
    $id('ops-term-reset-cwd').addEventListener('click', () => {
      if (selectedNodeId) delete termCwdByNode[selectedNodeId]
      updateCwdBadge()
    })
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

    $id('ops-policy-save-btn').addEventListener('click', async () => {
      const defaultRole = $id<HTMLSelectElement>('ops-policy-role').value as 'viewer' | 'operator' | 'admin'
      const requireProdConfirmation = $id<HTMLInputElement>('ops-policy-prod-guard').checked
      const res = await call<OpsSecurityPolicyView>('ops.security.policy', {
        defaultRole,
        requireProdConfirmation,
      })
      show(res)
      await refresh()
    })

    const exportAudit = async (format: 'csv' | 'json'): Promise<void> => {
      const res = await call<{ format?: string; content?: string }>('ops.audit.export', {
        format,
        limit: 500,
      })
      if (!res || res.error || !res.content) {
        show(res)
        return
      }
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8'
      const blob = new Blob([res.content], { type: mime })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `ops-audit-${Date.now()}.${format}`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 5000)
    }
    $id('ops-audit-export-csv').addEventListener('click', () => void exportAudit('csv'))
    $id('ops-audit-export-json').addEventListener('click', () => void exportAudit('json'))

    $id('ops-inspect-btn').addEventListener('click', async () => {
      const box = $id('ops-inspect-box')
      box.style.display = ''
      box.innerHTML = '<div class="label">正在生成全集群健康巡检报告…</div>'
      const rep = await call<FleetInspectionView>('ops.inspect.report', {})
      show(rep)
      if (!rep || rep.error) {
        box.innerHTML = `<div class="label" style="color:#f85149">巡检失败：${esc(rep?.error?.message ?? '')}</div>`
        return
      }
      lastInspection = rep
      const scoreColor = rep.score >= 90 ? '#3fb950' : rep.score >= 70 ? '#d29922' : '#f85149'
      box.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
          <div>
            <strong style="font-size:15px;color:${scoreColor}">全集群健康评分：${rep.score}/100（等级 ${esc(rep.grade)}）</strong>
            <span class="label" style="margin-left:8px">在线 ${rep.onlineNodes} · 离线 ${rep.offlineNodes} · 告警 ${rep.firingAlerts} · 拨测 ${rep.syntheticHealthy}/${rep.syntheticTotal}</span>
          </div>
          <button id="ops-inspect-copilot-btn" class="btn primary" type="button">巡检报告交给 AI Copilot</button>
        </div>
        ${
          rep.findings.length === 0
            ? '<div style="color:#3fb950;font-size:12px">全部巡检项健康，未发现异常风险。</div>'
            : rep.findings
                .map(
                  (f) => `<div style="padding:4px 0;border-top:1px solid rgba(255,255,255,0.06);font-size:12px">
                    <span style="color:${f.severity === 'critical' ? '#f85149' : '#d29922'};font-weight:600">[${esc(f.severity)}]</span>
                    <code>${esc(f.target)}</code> — ${esc(f.title)}
                    <div class="label" style="font-size:11px">建议：${esc(f.recommendation)}</div>
                  </div>`,
                )
                .join('')
        }`
      $id('ops-inspect-copilot-btn').addEventListener('click', () => {
        if (ctx.askCopilot && lastInspection) {
          ctx.askCopilot(
            `以下是 ops-core 生成的全集群健康巡检报告，请给出按优先级排序的排查与加固方案：\n\n${lastInspection.markdown}`,
            true,
          )
        }
      })
    })

    const fetchDiagnosticBundle = async (): Promise<OpsDiagnosticBundleView | null> => {
      const diagEl = $id('ops-diag-output')
      if (!selectedNodeId) {
        diagEl.style.display = ''
        diagEl.textContent = '请先选择一个节点。'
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
    $id('ops-sil-add-btn').addEventListener('click', async () => {
      const name = $id<HTMLInputElement>('ops-sil-name').value.trim()
      const nodePattern = $id<HTMLInputElement>('ops-sil-node').value.trim()
      const rulePattern = $id<HTMLInputElement>('ops-sil-rule').value.trim()
      const mins = Math.max(1, Number($id<HTMLInputElement>('ops-sil-mins').value || 60))
      const now = Date.now()
      const res = await call('ops.alerts.silences.upsert', {
        name: name || `维护静默 ${mins}m`,
        ...(nodePattern ? { nodePattern } : {}),
        ...(rulePattern ? { rulePattern } : {}),
        startsAt: now,
        endsAt: now + mins * 60_000,
      })
      show(res)
      $id<HTMLInputElement>('ops-sil-name').value = ''
      await refresh()
    })
    $id('ops-rule-add-btn').addEventListener('click', async () => {
      const name = $id<HTMLInputElement>('ops-rule-name').value.trim()
      const metric = $id<HTMLSelectElement>('ops-rule-metric').value
      const operator = $id<HTMLSelectElement>('ops-rule-op').value
      const threshold = Number($id<HTMLInputElement>('ops-rule-threshold').value || 85)
      const severity = $id<HTMLSelectElement>('ops-rule-sev').value
      const durSec = Number($id<HTMLInputElement>('ops-rule-dur').value || 0)
      const repeatSec = Number($id<HTMLInputElement>('ops-rule-repeat').value || 0)
      const remediationJobId = $id<HTMLInputElement>('ops-rule-remed').value.trim()
      const nodePattern = $id<HTMLInputElement>('ops-rule-node').value.trim()
      const res = await call('ops.alerts.rules.upsert', {
        name: name || `${metric} ${operator} ${threshold}`,
        enabled: true,
        metric,
        operator,
        threshold,
        severity,
        durationMs: Math.max(0, durSec * 1000),
        ...(repeatSec > 0 ? { repeatIntervalMs: repeatSec * 1000 } : {}),
        ...(remediationJobId ? { remediationJobId } : {}),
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
      const secret = $id<HTMLInputElement>('ops-ch-secret').value.trim()
      const minSeverity = $id<HTMLSelectElement>('ops-ch-sev').value
      if (!url) return
      const res = await call('ops.alerts.channels.upsert', {
        name: name || `${type} 通知`,
        type,
        url,
        ...(secret ? { secret } : {}),
        enabled: true,
        minSeverity,
        notifyOnResolve: true,
      })
      show(res)
      $id<HTMLInputElement>('ops-ch-name').value = ''
      $id<HTMLInputElement>('ops-ch-url').value = ''
      $id<HTMLInputElement>('ops-ch-secret').value = ''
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
      offTerm()
      offLog()
      offRemed()
      if (activeLogFollowId) {
        void call('ops.logs.unfollow', { followId: activeLogFollowId })
        activeLogFollowId = ''
      }
    }
  },

  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __opsCleanup?: () => void }).__opsCleanup?.()
  },
}

export default plugin
