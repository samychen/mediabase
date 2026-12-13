import { fmtBytes, fmtClock, fmtDay, fmtDur, tracksSummary } from './lib/_lib.js'
import { MiniChart } from './lib/mini-chart.js'
import { escHtml, pushPlaybackToLive } from './lib/replay-tools.js'
import { BitrateTracker, evaluatePathHealth, healthBadgeClass } from './lib/stream-health.js'
import { encodeSyncPayload, type PlaybackEntry } from './lib/sync-math.js'
import { setVisibleInterval, type VisibleIntervalHandle } from './lib/visible-interval.js'
import type { UiPanelDef } from '../types.ts'

const $id = <T extends HTMLElement = HTMLElement>(root: HTMLElement, id: string): T =>
  root.querySelector('#' + id)!

const fmtBitrate = (bps: number): string => {
  if (bps >= 1e9) return (bps / 1e9).toFixed(2) + ' Gbps'
  if (bps >= 1e6) return (bps / 1e6).toFixed(2) + ' Mbps'
  if (bps >= 1e3) return (bps / 1e3).toFixed(1) + ' Kbps'
  return bps + ' bps'
}

type StreamSubTab = 'paths' | 'sessions' | 'recordings' | 'alerts'

interface AlertRule {
  name: string
  metric: string
  op: string
  threshold: number
  unit: string
  duration: number
  severity: string
  webhook: string
  enabled: boolean
}

interface MtxStatus {
  online?: boolean
  managed?: boolean
  api?: string
  pid?: number
  config?: string
  error?: string
}

interface PathInfo {
  name: string
  ready?: boolean
  sourceType?: string
  source?: string
  tracks?: Array<{ type: string; codec: string }>
  readers?: number
  record?: boolean
  inboundBytes?: number
  outboundBytes?: number
  inboundBps?: number
  outboundBps?: number
  droppedFrames?: number
  width?: number
  height?: number
}

interface SessionInfo {
  id: string
  kind: string
  detail?: string
  remoteAddr?: string
  path?: string
  created?: string
  bytes?: number | null
  duration?: number
  kickable?: boolean
}

interface MetricsPayload {
  pathsReady?: number
  pathsNotReady?: number
  totalReaders?: number
  totalInboundBps?: number
  totalOutboundBps?: number
  totalSessions?: number
  avgLatencyMs?: number
}

const STORAGE_ALERTS = 'xmedia:stream:alerts'

function loadAlerts(): AlertRule[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_ALERTS) || '[]') as AlertRule[]
  } catch {
    return []
  }
}
function saveAlerts(alerts: AlertRule[]): void {
  localStorage.setItem(STORAGE_ALERTS, JSON.stringify(alerts))
}

const plugin: UiPanelDef = {
  id: 'stream',
  title: '流服务控制台',
  area: 'sidebar',
  group: '媒体面',
  order: 25,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49M7.76 16.24a6 6 0 0 1 0-8.49M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"/></svg>',

  mount(el, ctx) {
    const { call, show } = ctx
    const alerts = loadAlerts()
    const bitrateTracker = new BitrateTracker(8)

    let charts: Record<string, MiniChart> = {}
    let sessionDetailTimer: VisibleIntervalHandle | null = null
    let selectedPath: string | null = null
    let currentEntries: PlaybackEntry[] = []
    let activeTab: StreamSubTab = 'paths'

    const renderHTML = (): string => `
      <header class="view-head">
        <h1>流服务控制台</h1>
        <p>MediaMTX v3 统一管理：路径健康与拉流接入、实时会话、循环录制与收录编组、节目延时与告警规则。</p>
      </header>

      <div class="panel" style="padding-bottom:12px">
        <div class="row" style="margin-bottom:10px;gap:8px;align-items:center;flex-wrap:wrap">
          <span id="mtx-badge" class="badge pause" title="MediaMTX 流服务状态">流服务检测中…</span>
          <button id="mtx-start" class="btn primary" style="display:none">启动流服务</button>
          <button id="mtx-check" class="btn">检测状态</button>
          <button id="stream-refresh" class="btn">刷新全部</button>
          <span id="mtx-detail" class="label"></span>
        </div>
        <div id="metric-cards" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px"></div>
      </div>

      <div class="xm-subtabs" role="tablist" aria-label="流服务控制台视图">
        <button type="button" class="xm-subtab active" role="tab" aria-selected="true" data-stream-tab="paths">路径总览 <span id="tab-count-paths" class="label"></span></button>
        <button type="button" class="xm-subtab" role="tab" aria-selected="false" data-stream-tab="sessions">实时会话 <span id="tab-count-sessions" class="label"></span></button>
        <button type="button" class="xm-subtab" role="tab" aria-selected="false" data-stream-tab="recordings">录像管理</button>
        <button type="button" class="xm-subtab" role="tab" aria-selected="false" data-stream-tab="alerts">告警与延时 <span id="tab-count-alerts" class="label"></span></button>
      </div>

      <section class="xm-subpane active" data-stream-pane="paths">
        <div class="panel">
          <h2>接入拉流源 &amp; 远程 SRT 回传</h2>
          <div class="row" style="gap:8px;margin-bottom:8px;flex-wrap:wrap">
            <input id="add-name" size="14" placeholder="路径名 (cam3)">
            <input id="add-source" class="grow" placeholder="外部流 URL，如 rtsp://摄像头、rtmp://推流端、srt://回传源、http://flv/hls" style="font-family:var(--xm-mono)">
            <label class="label"><input type="checkbox" id="add-record"> 录制</label>
            <button id="add-submit" class="btn primary">接入</button>
          </div>
          <p class="hint" id="add-msg" style="color: var(--xm-muted)"></p>
          <div class="row" style="gap:8px;margin-top:8px;padding-top:8px;border-top:1px solid var(--xm-border,#222632);flex-wrap:wrap;align-items:center">
            <span class="label">SRT 远程回传</span>
            <code id="srt-pub-preview" style="font-size:11.5px;color:var(--xm-muted);word-break:break-all">srt://127.0.0.1:8890?streamid=publish:cam3&amp;pkt_size=1316</code>
            <button id="srt-copy-pub" class="btn" type="button" style="font-size:11.5px">复制 SRT 推流</button>
            <button id="srt-copy-read" class="btn" type="button" style="font-size:11.5px">复制 SRT 拉流</button>
          </div>
        </div>

        <div class="panel">
          <div class="row" style="margin-bottom: 8px;gap:8px;align-items:center;flex-wrap:wrap">
            <button id="paths-refresh" class="btn">刷新</button>
            <span class="label">每 4s 自动刷新</span>
            <div style="flex:1 1 200px"><input id="path-search" type="search" placeholder="搜索路径名/源/状态…" style="width:100%;padding:6px 10px"></div>
            <select id="path-filter" class="btn" style="min-width:120px"><option value="">全部状态</option><option value="ready">就绪</option><option value="not-ready">未就绪</option><option value="has-source">有源</option><option value="no-source">无源(发布点)</option></select>
          </div>

          <div id="batch-bar" style="display:none;margin-bottom:8px;padding:8px;background:var(--xm-accent-soft);border-radius:8px;gap:8px;align-items:center">
            <span class="label" id="batch-count">已选择 0 项</span>
            <button id="batch-record-on" class="btn primary" style="font-size:12px">开启录制</button>
            <button id="batch-record-off" class="btn" style="font-size:12px">关闭录制</button>
            <button id="batch-delete" class="btn" style="font-size:12px;color:var(--xm-danger);border-color:var(--xm-danger)">删除所选</button>
          </div>

          <div class="xm-table-wrap">
            <table class="jobs" id="stream-table">
              <thead>
                <tr>
                  <th style="width:36px"><input type="checkbox" id="select-all-paths"></th>
                  <th>路径</th><th>就绪</th><th>健康度</th><th>源类型</th><th>源地址</th><th>轨道</th><th>观看</th><th>录制</th><th>码率 / 分辨率</th><th>操作</th>
                </tr>
              </thead>
              <tbody id="stream-body"><tr><td colspan="11">读取中…</td></tr></tbody>
            </table>
          </div>
          <p class="hint">「健康度」基于滑动窗口码率抖动与丢帧自动计算；「观看」切到实时预览直连该路径。</p>
        </div>

        <details class="panel" open>
          <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">实时趋势曲线与服务连接信息</summary>
          <div style="margin-top:12px">
            <div id="charts" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-bottom:12px"></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px">
              <pre id="stream-info" style="margin:0;max-height:180px;overflow:auto">读取中…</pre>
              <pre id="stream-endpoints" style="margin:0;max-height:180px;overflow:auto"></pre>
            </div>
          </div>
        </details>
      </section>

      <section class="xm-subpane" data-stream-pane="sessions">
        <div class="panel">
          <h2>活跃会话 <span id="session-detail-title" class="label" style="font-weight:400"></span></h2>
          <div id="session-detail" style="display:none">
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:10px">
              <pre id="sess-info" style="margin:0;padding:10px;background:var(--xm-panel-soft);border-radius:8px;max-height:240px;overflow:auto"></pre>
              <div id="sess-charts" style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px"></div>
            </div>
            <button id="sess-back" class="btn" style="margin-bottom:8px">返回会话列表</button>
          </div>
          <div id="session-list">
            <div class="xm-table-wrap">
              <table class="jobs" id="sess-table">
                <thead><tr><th>类型</th><th>角色</th><th>远端</th><th>路径</th><th>建立于</th><th>字节</th><th>时长</th><th>操作</th></tr></thead>
                <tbody id="sess-body"><tr><td colspan="8">读取中…</td></tr></tbody>
              </table>
            </div>
            <p class="hint"><strong>推流</strong>=发布者（rtmp/rtsp/srt），<strong>观看</strong>=播放者（WHEP/webrtc/hls）。全部 8 种协议均可踢出，点击行查看会话详情。</p>
          </div>
        </div>
      </section>

      <section class="xm-subpane" data-stream-pane="recordings">
        <div class="panel">
          <h2>录制策略与多通道收录编组</h2>
          <div class="row" style="margin-bottom: 10px;gap:8px;flex-wrap:wrap;align-items:center">
            <span class="label">循环保留</span>
            <select id="rec-delete-after" class="btn" style="min-width:120px">
              <option value="1h">1 小时</option>
              <option value="6h">6 小时</option>
              <option value="24h" selected>24 小时</option>
              <option value="168h">7 天</option>
              <option value="0s">不自动清理</option>
            </select>
            <button id="rec-policy-save" class="btn">应用</button>
            <span id="rec-disk-stats" class="label" style="margin-left:auto">磁盘占用：读取中…</span>
          </div>
          <div style="padding:10px;border:1px solid var(--xm-border);border-radius:8px;background:var(--xm-panel-soft)">
            <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:6px">
              <span class="label" style="font-weight:600">多通道收录编组</span>
              <input id="ingest-group-name" size="14" placeholder="编组名 (如 赛事三机位)">
              <input id="ingest-group-paths" class="grow" placeholder="路径名，逗号分隔（留空则使用「路径总览」已勾选路径）" style="font-family:var(--xm-mono)">
              <button id="ingest-group-save" class="btn primary" type="button">保存编组</button>
            </div>
            <div id="ingest-group-list" class="hint">暂无收录编组</div>
          </div>
        </div>

        <div class="panel">
          <h2>录像段浏览器</h2>
          <div class="row" style="margin-bottom: 8px;gap:8px;flex-wrap:wrap">
            <select id="rec-path" style="flex:1 1 260px;min-width:0"><option value="">— 选择有录像的路径 —</option></select>
            <button id="rec-refresh" class="btn">刷新</button>
            <button id="rec-clear" class="btn" title="删除所有路径下的全部录像段，不可恢复">清空全部录像</button>
            <button id="export-csv" class="btn">导出 CSV</button>
            <button id="export-json" class="btn">导出 JSON</button>
          </div>
          <div id="rec-clear-msg" class="hint" style="display:none; color: var(--xm-danger)"></div>
          <div id="rec-days"></div>
          <p class="hint">「从此播放」将所选窗口串链交给「录像检索与剪辑」；「加入同步」直入多机位同步网格。</p>
        </div>
      </section>

      <section class="xm-subpane" data-stream-pane="alerts">
        <div class="panel">
          <h2>节目延时播出（Program Delay）</h2>
          <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
            <input id="delay-source" size="12" placeholder="源路径 (如 cam1)" style="font-family:var(--xm-mono)">
            <input id="delay-target" size="14" placeholder="目标路径 (默认 -delay)" style="font-family:var(--xm-mono)">
            <select id="delay-sec" class="btn" title="节目延时秒数">
              <option value="15">延时 15 秒</option>
              <option value="30" selected>延时 30 秒</option>
              <option value="60">延时 60 秒</option>
              <option value="120">延时 120 秒</option>
              <option value="300">延时 5 分钟</option>
            </select>
            <button id="delay-start" class="btn primary" type="button">⏱ 启动延时播出</button>
          </div>
          <div id="delay-list" class="hint">暂无运行中的节目延时任务</div>
        </div>

        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
            <h2 style="margin:0">告警规则（码率突变 / 掉线 / 高延迟 / 观看者激增）</h2>
            <button id="alert-add" class="btn primary" type="button">新建规则</button>
          </div>
          <form id="alert-form" style="display:none;padding:12px;margin-bottom:10px;border:1px solid var(--xm-border);border-radius:8px;background:var(--xm-panel-soft)">
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:8px">
              <div><label class="label" for="af-name">规则名称</label><input id="af-name" required placeholder="例如：入流码率骤降" style="width:100%"></div>
              <div><label class="label" for="af-metric">监控指标</label><select id="af-metric" class="btn" style="width:100%"><option value="inboundBps">inboundBps（入流码率）</option><option value="outboundBps">outboundBps（出流码率）</option><option value="readers">readers（观看者数）</option><option value="latencyMs">latencyMs（控制面延迟）</option><option value="droppedFrames">droppedFrames（丢帧）</option></select></div>
              <div><label class="label" for="af-op">触发条件</label><select id="af-op" class="btn" style="width:100%"><option value="drop_pct">骤降百分比 (drop_pct)</option><option value="rise_pct">骤升百分比 (rise_pct)</option><option value="gt">高于阈值 (gt)</option><option value="lt">低于阈值 (lt)</option></select></div>
              <div><label class="label" for="af-threshold">阈值</label><input id="af-threshold" type="number" step="any" value="50" style="width:100%"></div>
              <div><label class="label" for="af-unit">单位</label><input id="af-unit" value="%" placeholder="% / bps / ms" style="width:100%"></div>
              <div><label class="label" for="af-duration">持续(秒)</label><input id="af-duration" type="number" min="1" max="3600" value="30" style="width:100%"></div>
              <div><label class="label" for="af-severity">严重级</label><select id="af-severity" class="btn" style="width:100%"><option value="info">info</option><option value="warning" selected>warning</option><option value="critical">critical</option></select></div>
              <div><label class="label" for="af-webhook">Webhook URL（可选）</label><input id="af-webhook" placeholder="https://..." style="width:100%"></div>
            </div>
            <div class="row" style="gap:8px;align-items:center">
              <label class="label" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer"><input id="af-enabled" type="checkbox" checked> 启用该规则</label>
              <button id="af-save" class="btn primary" type="submit">保存规则</button>
              <button id="af-cancel" class="btn" type="button">取消</button>
            </div>
          </form>
          <div id="alert-list"></div>
        </div>
      </section>
    `

    el.innerHTML = renderHTML()

    const switchSubTab = (tab: StreamSubTab): void => {
      activeTab = tab
      el.querySelectorAll<HTMLButtonElement>('[data-stream-tab]').forEach((btn) => {
        const isAct = btn.dataset.streamTab === tab
        btn.classList.toggle('active', isAct)
        btn.setAttribute('aria-selected', String(isAct))
      })
      el.querySelectorAll<HTMLElement>('[data-stream-pane]').forEach((pane) => {
        pane.classList.toggle('active', pane.dataset.streamPane === tab)
      })
      if (tab === 'paths') requestAnimationFrame(resizeAllCharts)
    }

    el.querySelectorAll<HTMLButtonElement>('[data-stream-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.streamTab as StreamSubTab | undefined
        if (t) switchSubTab(t)
      })
    })
    const offStreamTab = ctx.on<{ tab?: StreamSubTab }>('xmedia:stream-tab', ({ tab }) => {
      if (tab) switchSubTab(tab)
    })

    let mtxOnline = false
    const renderMtx = (s: MtxStatus | null): void => {
      const badge = $id(el, 'mtx-badge')
      if (!s) {
        mtxOnline = false
        badge.className = 'badge fail'
        badge.textContent = '流服务状态未知'
        $id(el, 'mtx-start').style.display = ''
        return
      }
      mtxOnline = s.online === true
      badge.className = s.online ? 'badge run' : 'badge cancel'
      badge.textContent = s.online ? (s.managed ? '流服务运行中' : '流服务运行中（外部）') : '流服务未运行'
      $id(el, 'mtx-start').style.display = s.online ? 'none' : ''
      $id(el, 'mtx-detail').textContent = s.online
        ? `${s.api ?? ''}${s.pid ? ' · PID ' + s.pid : ''} · 配置 ${s.config ?? ''}`
        : (s.error || `未检测到服务：${s.api ?? ''}`)
    }

    const refreshMtx = async (): Promise<MtxStatus | null> => {
      try {
        const value = await call<{ status?: MtxStatus }>('mediamtx.status')
        renderMtx(value?.status ?? null)
        return value?.status ?? null
      } catch (e) {
        renderMtx(null)
        const msg = e instanceof Error ? e.message : String(e)
        $id(el, 'mtx-detail').textContent = msg.slice(0, 120)
        return null
      }
    }

    const refreshInfo = async (): Promise<void> => {
      try {
        const value = await call<{ info?: { version?: string; started?: string; apiBase?: string } }>('mediamtx.info')
        $id(el, 'stream-info').textContent = value?.error
          ? `MediaMTX API 不可达\n${JSON.stringify(value.error)}`
          : `版本 ${value.info?.version ?? '—'} · 启动于 ${value.info?.started ?? '—'}\nAPI  ${value.info?.apiBase ?? '—'}`
      } catch (e) {
        $id(el, 'stream-info').textContent = `MediaMTX API 不可达\n${String(e)}`
      }
    }

    let srtBaseUrl = 'srt://127.0.0.1:8890'
    const currentSrtUrls = (): { pub: string; read: string } => {
      const rawPath = $id<HTMLInputElement>(el, 'add-name').value.trim().replace(/^\/+/, '') || 'cam3'
      const base = srtBaseUrl.replace(/\/+$/, '')
      return {
        pub: `${base}?streamid=publish:${rawPath}&pkt_size=1316`,
        read: `${base}?streamid=read:${rawPath}`,
      }
    }
    const renderSrtPreview = (): void => {
      const { pub } = currentSrtUrls()
      $id(el, 'srt-pub-preview').textContent = pub
    }
    $id<HTMLInputElement>(el, 'add-name').addEventListener('input', renderSrtPreview)
    const bindSrtCopy = (btnId: string, kind: 'pub' | 'read', label: string): void => {
      $id(el, btnId).addEventListener('click', () => {
        const url = currentSrtUrls()[kind]
        void navigator.clipboard.writeText(url).then(() => {
          const btn = $id(el, btnId)
          btn.textContent = '✓ 已复制'
          setTimeout(() => { btn.textContent = label }, 1500)
        }).catch(() => {
          $id(el, 'add-msg').textContent = `复制失败，请手动复制：${url}`
        })
      })
    }
    bindSrtCopy('srt-copy-pub', 'pub', '复制 SRT 推流')
    bindSrtCopy('srt-copy-read', 'read', '复制 SRT 拉流')

    const refreshEndpoints = async (): Promise<void> => {
      try {
        const value = await call<{ endpoints?: Record<string, string | null> }>('mediamtx.endpoints')
        if (value?.error) { $id(el, 'stream-endpoints').textContent = ''; return }
        const eps = value.endpoints ?? {}
        if (typeof eps.srt === 'string' && eps.srt.trim()) {
          srtBaseUrl = eps.srt.trim()
          renderSrtPreview()
        }
        const rows = Object.entries(eps).filter(([, url]) => url !== null).map(([k, url]) => `  ${k.padEnd(9)} ${url}`)
        $id(el, 'stream-endpoints').textContent = rows.length > 0 ? `浏览器/推流端连接地址：\n${rows.join('\n')}` : ''
      } catch {
        $id(el, 'stream-endpoints').textContent = ''
      }
    }

    let allPaths: PathInfo[] = []
    let pathSearch = ''
    let pathFilter = ''
    let lastApiRttMs: number | undefined = undefined
    const selectedPaths = new Set<string>()
    const prevPathSample = new Map<string, { inBytes: number; outBytes: number; ts: number }>()
    const prevSessSample = new Map<string, { bytes: number; ts: number }>()

    const updateBatchButtons = (): void => {
      const allBoxes = $id(el, 'stream-body').querySelectorAll<HTMLInputElement>('.path-check')
      const checked = $id(el, 'stream-body').querySelectorAll<HTMLInputElement>('.path-check:checked')
      const bar = $id(el, 'batch-bar')
      const count = $id(el, 'batch-count')
      if (checked.length > 0) {
        bar.style.display = 'flex'
        count.textContent = `已选择 ${checked.length} 项`
      } else {
        bar.style.display = 'none'
      }
      $id<HTMLInputElement>(el, 'select-all-paths').checked = allBoxes.length > 0 && checked.length === allBoxes.length
    }

    const applyPathFilters = (): void => {
      let filtered = allPaths
      if (pathSearch) {
        const s = pathSearch.toLowerCase()
        filtered = filtered.filter((p) => (p.name ?? '').toLowerCase().includes(s)
          || (p.source ?? '').toLowerCase().includes(s)
          || (p.ready ? '就绪' : '未就绪').includes(s))
      }
      if (pathFilter === 'ready') filtered = filtered.filter((p) => p.ready)
      else if (pathFilter === 'not-ready') filtered = filtered.filter((p) => !p.ready)
      else if (pathFilter === 'has-source') filtered = filtered.filter((p) => p.source && p.source !== '')
      else if (pathFilter === 'no-source') filtered = filtered.filter((p) => !p.source || p.source === '')

      const body = $id(el, 'stream-body')
      if (filtered.length === 0) {
        body.innerHTML = '<tr><td colspan="11">无匹配路径</td></tr>'
        updateBatchButtons()
        return
      }
      body.innerHTML = filtered.map((p) => {
        const stats = bitrateTracker.stats(p.name)
        const health = evaluatePathHealth({
          ready: p.ready === true,
          inboundBps: p.inboundBps ?? 0,
          droppedFrames: p.droppedFrames ?? 0,
          tracksCount: Array.isArray(p.tracks) ? p.tracks.length : 0,
        }, stats)
        return `
        <tr data-path="${escHtml(p.name)}">
          <td><input type="checkbox" class="path-check" data-path="${escHtml(p.name)}" ${selectedPaths.has(p.name) ? 'checked' : ''}></td>
          <td class="path">${escHtml(p.name)}</td>
          <td><span class="badge ${p.ready ? 'done' : 'pause'}">${p.ready ? '就绪' : '未就绪'}</span></td>
          <td><span class="badge ${healthBadgeClass(health.level)}" title="${escHtml(health.detail)}">${health.label}</span><div class="label" style="font-size:10.5px;margin-top:2px">${escHtml(health.detail)}</div></td>
          <td>${escHtml(p.sourceType ?? '—')}</td>
          <td class="path" style="max-width:220px">${escHtml(p.source ?? '—')}</td>
          <td>${tracksSummary(p.tracks)}</td>
          <td>${p.readers ?? 0}</td>
          <td>${p.record ? '<span class="badge done">开</span>' : '<span class="badge cancel">关</span>'}</td>
          <td class="path">${fmtBitrate(p.inboundBps ?? 0)}/${fmtBitrate(p.outboundBps ?? 0)} · ${p.width ? `${p.width}×${p.height ?? ''}` : '—'}</td>
          <td>
            ${p.ready ? `<button class="btn" data-watch="${escHtml(p.name)}" title="在实时预览中观看">观看</button>` : ''}
            <button class="btn" data-patch="${escHtml(p.name)}" title="修改配置">改配</button>
            <button class="btn" data-del="${escHtml(p.name)}">删除</button>
          </td>
        </tr>
      `
      }).join('')
      updateBatchButtons()
    }

    const renderPaths = (paths: PathInfo[]): void => {
      const now = Date.now()
      const list = Array.isArray(paths) ? paths : []
      allPaths = list.map((p) => {
        const inB = typeof p.inboundBytes === 'number' ? p.inboundBytes : 0
        const outB = typeof p.outboundBytes === 'number' ? p.outboundBytes : 0
        const prev = prevPathSample.get(p.name)
        let inBps = p.inboundBps ?? 0
        let outBps = p.outboundBps ?? 0
        if (prev && now > prev.ts) {
          const dtSec = (now - prev.ts) / 1000
          if (inB >= prev.inBytes) inBps = Math.round(((inB - prev.inBytes) * 8) / dtSec)
          if (outB >= prev.outBytes) outBps = Math.round(((outB - prev.outBytes) * 8) / dtSec)
        }
        prevPathSample.set(p.name, { inBytes: inB, outBytes: outB, ts: now })
        if (p.ready) bitrateTracker.push(p.name, inBps)
        return { ...p, inboundBps: inBps, outboundBps: outBps }
      })
      const liveNames = new Set(allPaths.map((p) => p.name))
      bitrateTracker.prune(liveNames)
      for (const name of Array.from(selectedPaths)) {
        if (!liveNames.has(name)) selectedPaths.delete(name)
      }
      $id(el, 'tab-count-paths').textContent = allPaths.length > 0 ? `(${allPaths.length})` : ''
      applyPathFilters()
    }

    const refreshPaths = async (): Promise<PathInfo[]> => {
      const t0 = performance.now()
      try {
        const value = await call<{ paths?: PathInfo[] }>('mediamtx.paths.list')
        lastApiRttMs = Math.max(1, Math.round(performance.now() - t0))
        renderPaths(value?.paths ?? [])
        return allPaths
      } catch (e) {
        $id(el, 'stream-body').innerHTML = `<tr><td colspan="11">MediaMTX API 不可达: ${escHtml(String(e))}</td></tr>`
        return []
      }
    }

    let allSessions: SessionInfo[] = []
    const renderSessions = (sessions: SessionInfo[]): void => {
      allSessions = Array.isArray(sessions) ? sessions : []
      $id(el, 'tab-count-sessions').textContent = allSessions.length > 0 ? `(${allSessions.length})` : ''
      const body = $id(el, 'sess-body')
      if (allSessions.length === 0) {
        body.innerHTML = '<tr><td colspan="8">没有活跃会话</td></tr>'
        return
      }
      const role = (s: SessionInfo) => {
        const d = String(s.detail ?? '')
        if (/publish/i.test(d)) return { text: '推流', cls: 'done' }
        if (/read/i.test(d)) return { text: '观看', cls: 'run' }
        return { text: '会话', cls: 'pause' }
      }
      body.innerHTML = allSessions.map((s) => {
        const r = role(s)
        return `<tr data-session="${escHtml(s.id)}">
          <td><span class="badge run">${escHtml(s.kind)}</span></td>
          <td><span class="badge ${r.cls}">${r.text}</span></td>
          <td class="path">${escHtml(s.remoteAddr ?? '—')}</td>
          <td class="path">${escHtml(s.path ?? '—')}</td>
          <td>${escHtml((s.created ?? '—').replace('T', ' ').slice(0, 19))}</td>
          <td>${s.bytes == null ? '—' : fmtBytes(s.bytes)}</td>
          <td>${s.duration !== undefined ? fmtDur(s.duration) : '—'}</td>
          <td>${s.kickable ? `<button class="btn" data-kick-kind="${escHtml(s.kind)}" data-kick-id="${escHtml(s.id)}">踢出</button>` : '—'}</td>
        </tr>`
      }).join('')
    }

    const refreshSessions = async (): Promise<SessionInfo[]> => {
      try {
        const value = await call<{ sessions?: SessionInfo[] }>('mediamtx.sessions.list')
        renderSessions(value?.sessions ?? [])
        return value?.sessions ?? []
      } catch (e) {
        $id(el, 'sess-body').innerHTML = `<tr><td colspan="8">MediaMTX API 不可达: ${escHtml(String(e))}</td></tr>`
        return []
      }
    }

    const renderMetricCards = (m: MetricsPayload): void => {
      const wrap = $id(el, 'metric-cards')
      const cards = [
        { label: '就绪路径', value: m.pathsReady ?? 0, unit: '', color: 'var(--xm-ok)' },
        { label: '未就绪', value: m.pathsNotReady ?? 0, unit: '', color: 'var(--xm-warn)' },
        { label: '总观看者', value: m.totalReaders ?? 0, unit: '', color: 'var(--xm-accent)' },
        { label: '总入流', value: fmtBitrate(m.totalInboundBps ?? 0), unit: '', color: 'var(--xm-cyan)' },
        { label: '总出流', value: fmtBitrate(m.totalOutboundBps ?? 0), unit: '', color: 'var(--xm-violet)' },
        { label: '活跃会话', value: m.totalSessions ?? 0, unit: '', color: 'var(--xm-warn)' },
      ]
      wrap.innerHTML = cards.map((c) => `
        <div style="padding:10px 12px;background:var(--xm-panel-soft);border:1px solid var(--xm-border);border-radius:8px;text-align:center">
          <div class="label" style="margin-bottom:3px">${c.label}</div>
          <div style="font-size:18px;font-weight:700;color:${c.color};font-family:var(--xm-mono)">${c.value}<span class="label" style="font-size:11px;font-weight:400">${c.unit}</span></div>
        </div>
      `).join('')
    }

    const initCharts = (): void => {
      const wrap = $id(el, 'charts')
      wrap.innerHTML = `
        <div class="panel" style="padding:10px;margin:0"><div class="label" style="margin-bottom:4px">总入流带宽</div><canvas id="chart-in" style="width:100%;height:64px"></canvas><div class="label" id="chart-in-val">—</div></div>
        <div class="panel" style="padding:10px;margin:0"><div class="label" style="margin-bottom:4px">总出流带宽</div><canvas id="chart-out" style="width:100%;height:64px"></canvas><div class="label" id="chart-out-val">—</div></div>
        <div class="panel" style="padding:10px;margin:0"><div class="label" style="margin-bottom:4px">就绪路径数</div><canvas id="chart-ready" style="width:100%;height:64px"></canvas><div class="label" id="chart-ready-val">—</div></div>
        <div class="panel" style="padding:10px;margin:0"><div class="label" style="margin-bottom:4px">观看者总数</div><canvas id="chart-readers" style="width:100%;height:64px"></canvas><div class="label" id="chart-readers-val">—</div></div>
        <div class="panel" style="padding:10px;margin:0"><div class="label" style="margin-bottom:4px">活跃会话数</div><canvas id="chart-sessions" style="width:100%;height:64px"></canvas><div class="label" id="chart-sessions-val">—</div></div>
        <div class="panel" style="padding:10px;margin:0"><div class="label" style="margin-bottom:4px">控制面响应 (ms)</div><canvas id="chart-latency" style="width:100%;height:64px"></canvas><div class="label" id="chart-latency-val">—</div></div>
      `
      charts = {
        in: new MiniChart($id<HTMLCanvasElement>(el, 'chart-in'), { color: '#06b6d4' }),
        out: new MiniChart($id<HTMLCanvasElement>(el, 'chart-out'), { color: '#a855f7' }),
        ready: new MiniChart($id<HTMLCanvasElement>(el, 'chart-ready'), { color: '#10b981' }),
        readers: new MiniChart($id<HTMLCanvasElement>(el, 'chart-readers'), { color: '#3b82f6' }),
        sessions: new MiniChart($id<HTMLCanvasElement>(el, 'chart-sessions'), { color: '#f59e0b' }),
        latency: new MiniChart($id<HTMLCanvasElement>(el, 'chart-latency'), { color: '#ef4444' }),
      }
    }

    const updateChartsFromMetrics = (m: MetricsPayload | undefined): void => {
      if (!m) return
      if (charts.in) { charts.in.push(m.totalInboundBps ?? 0); $id(el, 'chart-in-val').textContent = fmtBitrate(m.totalInboundBps ?? 0) }
      if (charts.out) { charts.out.push(m.totalOutboundBps ?? 0); $id(el, 'chart-out-val').textContent = fmtBitrate(m.totalOutboundBps ?? 0) }
      if (charts.ready) { charts.ready.push(m.pathsReady ?? 0); $id(el, 'chart-ready-val').textContent = String(m.pathsReady ?? 0) }
      if (charts.readers) { charts.readers.push(m.totalReaders ?? 0); $id(el, 'chart-readers-val').textContent = String(m.totalReaders ?? 0) }
      if (charts.sessions) { charts.sessions.push(m.totalSessions ?? 0); $id(el, 'chart-sessions-val').textContent = String(m.totalSessions ?? 0) }
      if (charts.latency && m.avgLatencyMs !== undefined) { charts.latency.push(m.avgLatencyMs); $id(el, 'chart-latency-val').textContent = `${m.avgLatencyMs} ms` }
    }

    const synthesizeMetrics = (prom?: MetricsPayload): MetricsPayload => {
      const pathsReady = prom?.pathsReady ?? allPaths.filter((p) => p.ready).length
      const pathsNotReady = prom?.pathsNotReady ?? allPaths.filter((p) => !p.ready).length
      const totalReaders = prom?.totalReaders ?? allPaths.reduce((sum, p) => sum + (p.readers ?? 0), 0)
      let totalInboundBps = allPaths.reduce((sum, p) => sum + (p.inboundBps ?? 0), 0)
      let totalOutboundBps = allPaths.reduce((sum, p) => sum + (p.outboundBps ?? 0), 0)
      const now = Date.now()
      let sessInBps = 0
      let sessOutBps = 0
      for (const s of allSessions) {
        const b = typeof s.bytes === 'number' ? s.bytes : 0
        const prev = prevSessSample.get(s.id)
        if (prev && now > prev.ts && b >= prev.bytes) {
          const bps = Math.round(((b - prev.bytes) * 8) / ((now - prev.ts) / 1000))
          if (/publish/i.test(String(s.detail ?? ''))) sessInBps += bps
          else sessOutBps += bps
        }
        prevSessSample.set(s.id, { bytes: b, ts: now })
      }
      if (totalInboundBps === 0 && sessInBps > 0) totalInboundBps = sessInBps
      if (totalOutboundBps === 0 && sessOutBps > 0) totalOutboundBps = sessOutBps
      return {
        pathsReady,
        pathsNotReady,
        totalReaders,
        totalInboundBps,
        totalOutboundBps,
        totalSessions: allSessions.length,
        avgLatencyMs: lastApiRttMs ?? 0,
      }
    }

    const refreshMetrics = async (): Promise<MetricsPayload> => {
      let prom: MetricsPayload | undefined
      try {
        const value = await call<MetricsPayload>('mediamtx.metrics')
        if (value && !value.error) prom = value
      } catch {
        // Prometheus metrics may be disabled; synthesize from paths + sessions
      }
      const payload = synthesizeMetrics(prom)
      renderMetricCards(payload)
      updateChartsFromMetrics(payload)
      return payload
    }

    const renderRecPaths = (recordings: Array<{ name: string }>): void => {
      const sel = $id<HTMLSelectElement>(el, 'rec-path')
      const names = Array.isArray(recordings) ? recordings.map((r) => r.name) : []
      sel.innerHTML = '<option value="">— 选择有录像的路径 —</option>' + names.map((n) => `<option value="${escHtml(n)}">${escHtml(n)}</option>`).join('')
    }

    const renderRecEntries = (entries: Array<PlaybackEntry & { size?: number }>): void => {
      currentEntries = Array.isArray(entries) ? entries : []
      const wrap = $id(el, 'rec-days')
      if (currentEntries.length === 0) {
        wrap.innerHTML = '<p class="hint">该路径没有可回放窗口</p>'
        return
      }
      const groups = new Map<string, Array<{ entry: PlaybackEntry & { size?: number }; idx: number }>>()
      currentEntries.forEach((entry, idx) => {
        const day = fmtDay(entry.startIso)
        const arr = groups.get(day) ?? []
        arr.push({ entry, idx })
        groups.set(day, arr)
      })
      wrap.innerHTML = [...groups.entries()].map(([day, items]) => `
        <div style="margin-bottom:10px">
          <div class="label" style="margin-bottom:4px">${day}</div>
          <div class="xm-table-wrap"><table class="jobs"><tbody>${items.map(({ entry: e, idx }) => `<tr draggable="true" data-rec-idx="${idx}">
            <td class="path">${fmtClock(e.startIso)}</td>
            <td>${fmtDur(e.durationSeconds)}</td>
            <td>${fmtBytes(e.size ?? 0)}</td>
            <td><button class="btn" data-chain="${idx}">从此播放</button><button class="btn" data-sync="${idx}">加入同步</button><button class="btn" data-broadcast="${idx}" title="将该录像分段实时推入 pgm-replay 播出通道">📡 推入播出通道</button></td>
          </tr>`).join('')}</tbody></table></div>
        </div>
      `).join('')
    }

    const refreshRecordings = async (): Promise<unknown> => {
      try {
        const value = await call<{ recordings?: Array<{ name: string }> }>('mediamtx.recordings.list')
        if (value?.error) {
          $id(el, 'rec-path').innerHTML = '<option value="">录制索引不可达</option>'
          return []
        }
        renderRecPaths(value?.recordings ?? [])
        return value?.recordings ?? []
      } catch {
        $id(el, 'rec-path').innerHTML = '<option value="">录制索引不可达</option>'
        return []
      }
    }

    const loadRecEntries = async (name: string): Promise<void> => {
      $id(el, 'rec-days').innerHTML = '<p class="hint">回放窗口读取中…</p>'
      try {
        const value = await call<{ entries?: Array<PlaybackEntry & { size?: number }> }>('mediamtx.playback.list', { name })
        renderRecEntries(value?.entries ?? [])
      } catch (e) {
        $id(el, 'rec-days').innerHTML = `<p class="hint" style="color:var(--xm-danger)">回放窗口读取失败: ${escHtml(String(e))}</p>`
      }
    }

    const refreshRecordingPolicy = async (): Promise<void> => {
      try {
        const [pd, st] = await Promise.all([
          call<{ config?: Record<string, unknown> }>('mediamtx.config.pathDefaults.get').catch(() => null),
          call<{ local?: boolean; files?: number; dirs?: number; bytes?: number }>('mediamtx.recordings.stats').catch(() => null),
        ])
        const delAfter = pd?.config?.recordDeleteAfter
        if (typeof delAfter === 'string' && delAfter !== '') {
          const sel = $id<HTMLSelectElement>(el, 'rec-delete-after')
          if (!Array.from(sel.options).some((o) => o.value === delAfter)) {
            const opt = document.createElement('option')
            opt.value = delAfter
            opt.textContent = delAfter
            sel.appendChild(opt)
          }
          sel.value = delAfter
        }
        const statsEl = $id(el, 'rec-disk-stats')
        if (st && st.local) {
          statsEl.textContent = `磁盘占用：${fmtBytes(st.bytes ?? 0)} · ${st.files ?? 0} 个分段 · ${st.dirs ?? 0} 个目录`
        } else {
          statsEl.textContent = '磁盘占用：远端服务'
        }
      } catch {
        $id(el, 'rec-disk-stats').textContent = '磁盘占用：—'
      }
    }

    const renderIngestGroups = (groups: Array<{ name: string; paths: string[] }>): void => {
      const wrap = $id(el, 'ingest-group-list')
      if (!Array.isArray(groups) || groups.length === 0) {
        wrap.innerHTML = '暂无收录编组。勾选多条路径或手动输入路径后点击「保存编组」即可一键同录。'
        return
      }
      wrap.innerHTML = groups.map((g) => `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 0;border-top:1px solid var(--xm-border)">
          <div><strong>${escHtml(g.name)}</strong> <span class="label" style="font-family:var(--xm-mono)">${escHtml(g.paths.join(', '))}</span></div>
          <div style="display:flex;gap:6px">
            <button class="btn primary" type="button" data-ig-rec="1" data-ig-name="${escHtml(g.name)}" style="font-size:12px">全组开录</button>
            <button class="btn" type="button" data-ig-rec="0" data-ig-name="${escHtml(g.name)}" style="font-size:12px">全组停录</button>
            <button class="btn" type="button" data-ig-del="${escHtml(g.name)}" style="font-size:12px;color:var(--xm-danger)">删除</button>
          </div>
        </div>
      `).join('')
    }

    const refreshIngestGroups = async (): Promise<void> => {
      try {
        const res = await call<{ groups?: Array<{ name: string; paths: string[] }> }>('mediamtx.ingest.groups.list')
        renderIngestGroups(res?.groups ?? [])
      } catch {
        $id(el, 'ingest-group-list').textContent = '编组读取失败'
      }
    }

    let activeDelayCount = 0
    const updateAlertsTabCount = (): void => {
      const enabledRules = alerts.filter((a) => a.enabled).length
      const total = enabledRules + activeDelayCount
      $id(el, 'tab-count-alerts').textContent = total > 0 ? `(${total})` : ''
    }

    const renderDelays = (delays: Array<{ delayId: string; sourcePath: string; targetPath: string; delaySec: number; state: string; bufferProgress?: number; chunksPublished: number; error?: string }>): void => {
      activeDelayCount = Array.isArray(delays) ? delays.filter((d) => d.state !== 'stopped').length : 0
      updateAlertsTabCount()
      const wrap = $id(el, 'delay-list')
      if (!Array.isArray(delays) || delays.length === 0) {
        wrap.innerHTML = '暂无运行中的节目延时任务。填写源路径与延时秒数后点击「启动延时播出」。'
        return
      }
      wrap.innerHTML = delays.map((d) => {
        const badgeCls = d.state === 'live' ? 'done' : d.state === 'buffering' ? 'run' : d.state === 'error' ? 'fail' : 'cancel'
        const stateLabel = d.state === 'live' ? '延时在播' : d.state === 'buffering' ? '缓冲等待中' : d.state === 'error' ? '异常' : '已停止'
        const detailText = d.state === 'live'
          ? '连续直通推流'
          : d.state === 'buffering'
            ? (typeof d.bufferProgress === 'number' && d.bufferProgress > 0 ? `缓冲 ${d.bufferProgress}%` : '等待源流首帧…')
            : '已结束'
        return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 0;border-top:1px solid var(--xm-border)">
          <div>
            <span class="badge ${badgeCls}">${stateLabel}</span>
            <strong style="font-family:var(--xm-mono);margin-left:6px">${escHtml(d.sourcePath)} → ${escHtml(d.targetPath)}</strong>
            <span class="label" style="margin-left:6px">延时 ${d.delaySec}s · ${detailText}</span>${d.error ? `<span style="margin-left:6px;font-size:12px;color:var(--xm-warn,#f59e0b)">· ${escHtml(d.error)}</span>` : ''}
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn" type="button" data-delay-watch="${escHtml(d.targetPath)}" style="font-size:12px">📺 监看</button>
            ${d.state !== 'stopped' ? `<button class="btn" type="button" data-delay-stop="${escHtml(d.delayId)}" style="font-size:12px;color:var(--xm-danger)">停止</button>` : ''}
          </div>
        </div>`
      }).join('')
    }

    const refreshDelays = async (): Promise<void> => {
      try {
        const res = await call<{ delays?: Array<{ delayId: string; sourcePath: string; targetPath: string; delaySec: number; state: string; bufferProgress?: number; chunksPublished: number; error?: string }> }>('xmedia.delay.list')
        renderDelays(res?.delays ?? [])
      } catch {
        $id(el, 'delay-list').textContent = '延时任务读取失败'
      }
    }

    const refreshAll = async (): Promise<{ refreshed: boolean; failed: number }> => {
      await refreshMtx()
      if (!mtxOnline) {
        const results = await Promise.allSettled([refreshIngestGroups(), refreshDelays()])
        return { refreshed: true, failed: results.filter((r) => r.status === 'rejected').length }
      }
      const results = await Promise.allSettled([
        refreshInfo(), refreshEndpoints(),
        refreshPaths(), refreshSessions(), refreshRecordings(),
        refreshRecordingPolicy(), refreshIngestGroups(), refreshDelays(),
      ])
      await refreshMetrics()
      return { refreshed: true, failed: results.filter((r) => r.status === 'rejected').length }
    }

    const openPatchModal = async (name: string): Promise<void> => {
      try {
        const pathRes = await call<{ path?: PathInfo }>('mediamtx.paths.get', { name })
        if (!pathRes || pathRes.error || !pathRes.path) return
        const p = pathRes.path
        const newSource = prompt('修改源地址（留空则清除源，变为发布点）：', p.source ?? '')
        if (newSource === null) return
        const newRecord = confirm('是否启用录制？')
        const res = await call('mediamtx.config.paths.patch', { name: p.name, source: newSource.trim() || undefined, record: newRecord })
        show(res)
        if (!res?.error) await refreshPaths()
      } catch (e) { show({ error: `打开修改失败: ${String(e)}` }) }
    }

    const batchPatchPaths = async (patch: { record: boolean }): Promise<void> => {
      const checked = $id(el, 'stream-body').querySelectorAll<HTMLInputElement>('.path-check:checked')
      const names = Array.from(checked).map((cb) => cb.dataset.path).filter((n): n is string => !!n)
      for (const name of names) {
        try { await call('mediamtx.config.paths.patch', { name, ...patch }) } catch (e) { show({ error: `批量修改 ${name} 失败: ${String(e)}` }) }
      }
      show({ ok: true, message: `已对 ${names.length} 条路径应用 ${patch.record ? '开启' : '关闭'}录制` })
      selectedPaths.clear()
      await refreshPaths()
    }

    const batchDeletePaths = async (): Promise<void> => {
      const checked = $id(el, 'stream-body').querySelectorAll<HTMLInputElement>('.path-check:checked')
      const names = Array.from(checked).map((cb) => cb.dataset.path).filter((n): n is string => !!n)
      if (!confirm(`确定删除 ${names.length} 条路径？此操作不可恢复。`)) return
      for (const name of names) {
        try { await call('mediamtx.config.paths.delete', { name }) } catch (e) { show({ error: `删除 ${name} 失败: ${String(e)}` }) }
        selectedPaths.delete(name)
      }
      show({ ok: true, message: `已删除 ${names.length} 条路径` })
      await refreshPaths()
    }

    const backToSessionList = (): void => {
      $id(el, 'session-list').style.display = ''
      $id(el, 'session-detail').style.display = 'none'
      $id(el, 'session-detail-title').textContent = ''
      if (sessionDetailTimer !== null) { sessionDetailTimer.dispose(); sessionDetailTimer = null }
    }

    const isStreamVisible = (): boolean =>
      document.visibilityState === 'visible' && ctx.activeView?.() === 'stream'

    const selectSession = (id: string): void => {
      const sess = allSessions.find((s) => s.id === id)
      if (!sess) return
      $id(el, 'session-list').style.display = 'none'
      $id(el, 'session-detail').style.display = ''
      $id(el, 'session-detail-title').textContent = ` · ${sess.kind} · ${sess.path ?? '—'} · ${sess.remoteAddr ?? '—'}`
      $id(el, 'sess-info').textContent = JSON.stringify(sess, null, 2)
      if (sessionDetailTimer !== null) sessionDetailTimer.dispose()
      sessionDetailTimer = setVisibleInterval(() => {
        if (!isStreamVisible()) return
        void (async () => {
          try {
            const sessions = await call<{ sessions?: SessionInfo[] }>('mediamtx.sessions.list')
            const updated = (sessions?.sessions ?? []).find((s) => s.id === sess.id)
            if (updated) $id(el, 'sess-info').textContent = JSON.stringify(updated, null, 2)
            else backToSessionList()
          } catch { /* ignore */ }
        })()
      }, 2000)
    }

    let editingAlertIndex: number | null = null

    const closeAlertForm = (): void => {
      editingAlertIndex = null
      $id(el, 'alert-form').style.display = 'none'
    }

    const openAlertModal = (index: number | null = null): void => {
      editingAlertIndex = index
      const a: AlertRule = (index !== null ? alerts[index] : undefined) ?? {
        name: '', metric: 'inboundBps', op: 'drop_pct', threshold: 50, unit: '%', duration: 30, severity: 'warning', webhook: '', enabled: true,
      }
      $id<HTMLInputElement>(el, 'af-name').value = a.name
      $id<HTMLSelectElement>(el, 'af-metric').value = a.metric
      $id<HTMLSelectElement>(el, 'af-op').value = a.op
      $id<HTMLInputElement>(el, 'af-threshold').value = String(a.threshold)
      $id<HTMLInputElement>(el, 'af-unit').value = a.unit
      $id<HTMLInputElement>(el, 'af-duration').value = String(a.duration)
      $id<HTMLSelectElement>(el, 'af-severity').value = a.severity
      $id<HTMLInputElement>(el, 'af-webhook').value = a.webhook
      $id<HTMLInputElement>(el, 'af-enabled').checked = a.enabled
      $id(el, 'af-save').textContent = index !== null ? '更新规则' : '保存规则'
      $id(el, 'alert-form').style.display = ''
      $id<HTMLInputElement>(el, 'af-name').focus()
    }

    const renderAlerts = (): void => {
      updateAlertsTabCount()
      const wrap = $id(el, 'alert-list')
      if (alerts.length === 0) {
        wrap.innerHTML = '<p class="hint">暂无告警规则。点「新建规则」创建。</p>'
        return
      }
      wrap.innerHTML = alerts.map((a, i) => `
        <div style="padding:10px;border:1px solid var(--xm-border);border-radius:8px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <strong>${escHtml(a.name)}</strong> <span class="badge ${a.enabled ? 'done' : 'cancel'}">${a.enabled ? '启用' : '禁用'}</span>
            <br><small style="color:var(--xm-muted)">${escHtml(a.metric)} ${escHtml(a.op)} ${a.threshold} ${escHtml(a.unit)} · 持续 ${a.duration}s · ${escHtml(a.severity)}</small>
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn" data-alert-toggle="${i}" style="font-size:11px">${a.enabled ? '禁用' : '启用'}</button>
            <button class="btn" data-alert-edit="${i}" style="font-size:11px">编辑</button>
            <button class="btn" data-alert-del="${i}" style="font-size:11px;color:var(--xm-danger)">删除</button>
          </div>
        </div>
      `).join('')

      wrap.querySelectorAll<HTMLButtonElement>('[data-alert-toggle]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.alertToggle)
          const rule = alerts[idx]
          if (rule) { rule.enabled = !rule.enabled; saveAlerts(alerts); renderAlerts() }
        })
      })
      wrap.querySelectorAll<HTMLButtonElement>('[data-alert-del]').forEach((btn) => {
        btn.addEventListener('click', () => {
          alerts.splice(Number(btn.dataset.alertDel), 1)
          saveAlerts(alerts)
          renderAlerts()
        })
      })
      wrap.querySelectorAll<HTMLButtonElement>('[data-alert-edit]').forEach((btn) => {
        btn.addEventListener('click', () => openAlertModal(Number(btn.dataset.alertEdit)))
      })
    }

    const downloadFile = (filename: string, content: string, mime: string): void => {
      const blob = new Blob([content], { type: mime })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
    }

    const exportCSV = async (): Promise<void> => {
      try {
        const [paths, sessions, recordings] = await Promise.all([
          call<{ paths?: PathInfo[] }>('mediamtx.paths.list'),
          call<{ sessions?: SessionInfo[] }>('mediamtx.sessions.list'),
          call<{ recordings?: Array<{ name: string }> }>('mediamtx.recordings.list'),
        ])
        const csv = [
          '类型,路径/会话,状态,源,观看者,录制,入流码率,出流码率,分辨率,远端,建立时间,字节,时长',
          ...(paths.paths ?? []).map((p) => `路径,"${p.name}",${p.ready ? '就绪' : '未就绪'},"${p.source ?? ''}",${p.readers ?? 0},${p.record ? '是' : '否'},${p.inboundBps ?? 0},${p.outboundBps ?? 0},${p.width ?? ''}x${p.height ?? ''},,,,`),
          ...(sessions.sessions ?? []).map((s) => `会话,"${s.id}",${s.kind},,,,,,,,"${s.remoteAddr ?? ''}","${(s.created ?? '').replace('T', ' ').slice(0, 19)}",${s.bytes ?? ''},${s.duration ?? ''}`),
          ...(recordings.recordings ?? []).map((r) => `录制汇总,"${r.name}",,,,,,,,,,,`),
        ].join('\n')
        downloadFile('stream-report.csv', csv, 'text/csv')
        show({ ok: true, message: 'CSV 已下载' })
      } catch (e) { show({ error: `导出失败: ${String(e)}` }) }
    }

    const exportJSON = async (): Promise<void> => {
      try {
        const [paths, sessions, recordings, metrics] = await Promise.all([
          call<{ paths?: PathInfo[] }>('mediamtx.paths.list'),
          call<{ sessions?: SessionInfo[] }>('mediamtx.sessions.list'),
          call<{ recordings?: Array<{ name: string }> }>('mediamtx.recordings.list'),
          call<MetricsPayload>('mediamtx.metrics').catch(() => ({})),
        ])
        const json = { timestamp: new Date().toISOString(), paths: paths.paths ?? [], sessions: sessions.sessions ?? [], recordings: recordings.recordings ?? [], metrics }
        downloadFile('stream-report.json', JSON.stringify(json, null, 2), 'application/json')
        show({ ok: true, message: 'JSON 已下载' })
      } catch (e) { show({ error: `导出失败: ${String(e)}` }) }
    }

    $id(el, 'mtx-check').addEventListener('click', async () => { show(await refreshMtx()) })
    $id(el, 'mtx-start').addEventListener('click', async () => {
      $id(el, 'mtx-detail').textContent = '正在启动流服务…'
      try {
        const value = await call<{ status?: MtxStatus }>('mediamtx.start')
        renderMtx(value?.status ?? null)
        show(await refreshAll())
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        $id(el, 'mtx-detail').textContent = msg.slice(0, 160)
      }
    })
    $id(el, 'stream-refresh').addEventListener('click', async () => { show(await refreshAll()) })
    $id(el, 'paths-refresh').addEventListener('click', async () => { show(await refreshPaths()) })
    $id(el, 'sess-back').addEventListener('click', backToSessionList)

    $id(el, 'add-submit').addEventListener('click', async () => {
      const name = $id<HTMLInputElement>(el, 'add-name').value.trim()
      const source = $id<HTMLInputElement>(el, 'add-source').value.trim()
      const record = $id<HTMLInputElement>(el, 'add-record').checked
      if (name === '') { $id(el, 'add-msg').textContent = '路径名必填'; $id(el, 'add-msg').style.color = 'var(--xm-danger)'; return }
      if (source === '') { $id(el, 'add-msg').textContent = '外部流 URL 必填（本地推流请用「实时预览」）'; $id(el, 'add-msg').style.color = 'var(--xm-danger)'; return }
      const params = { name, record, source }
      const res = await call('mediamtx.config.paths.add', params)
      $id(el, 'add-msg').style.color = res?.error ? 'var(--xm-danger)' : ''
      $id(el, 'add-msg').textContent = res?.error ? `接入失败: ${res.error.message ?? JSON.stringify(res.error)}` : `已接入 ${name}（拉流源 ${source}）`
      if (!res?.error) {
        $id<HTMLInputElement>(el, 'add-name').value = ''
        $id<HTMLInputElement>(el, 'add-source').value = ''
        $id<HTMLInputElement>(el, 'add-record').checked = false
        await refreshPaths()
      }
    })

    $id(el, 'stream-table').addEventListener('click', async (event) => {
      const target = event.target as HTMLElement | null
      const watchBtn = target?.closest<HTMLButtonElement>('button[data-watch]')
      if (watchBtn) {
        ctx.activate('live')
        ctx.emit('xmedia:watch', { path: watchBtn.dataset.watch })
        return
      }
      const delBtn = target?.closest<HTMLButtonElement>('button[data-del]')
      if (delBtn) {
        const delName = delBtn.dataset.del ?? ''
        show(await call('mediamtx.config.paths.delete', { name: delName }))
        if (delName) selectedPaths.delete(delName)
        await refreshPaths()
        return
      }
      const patchBtn = target?.closest<HTMLButtonElement>('button[data-patch]')
      if (patchBtn && patchBtn.dataset.patch) { await openPatchModal(patchBtn.dataset.patch); return }
      const row = target?.closest<HTMLElement>('tr[data-path]')
      if (row && row.dataset.path) { selectedPath = row.dataset.path }
    })

    $id(el, 'batch-record-on').addEventListener('click', () => { void batchPatchPaths({ record: true }) })
    $id(el, 'batch-record-off').addEventListener('click', () => { void batchPatchPaths({ record: false }) })
    $id(el, 'batch-delete').addEventListener('click', () => { void batchDeletePaths() })
    $id(el, 'select-all-paths').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked
      el.querySelectorAll<HTMLInputElement>('.path-check').forEach((cb) => {
        cb.checked = checked
        const p = cb.dataset.path
        if (p) {
          if (checked) selectedPaths.add(p)
          else selectedPaths.delete(p)
        }
      })
      updateBatchButtons()
    })
    $id(el, 'path-search').addEventListener('input', (e) => { pathSearch = (e.target as HTMLInputElement).value; applyPathFilters() })
    $id(el, 'path-filter').addEventListener('change', (e) => { pathFilter = (e.target as HTMLSelectElement).value; applyPathFilters() })

    $id(el, 'sess-table').addEventListener('click', async (event) => {
      const target = event.target as HTMLElement | null
      const btn = target?.closest<HTMLButtonElement>('button[data-kick-id]')
      if (btn) {
        show(await call('mediamtx.sessions.kick', { kind: btn.dataset.kickKind, id: btn.dataset.kickId }))
        await refreshSessions()
        return
      }
      const row = target?.closest<HTMLElement>('tr[data-session]')
      if (row && row.dataset.session) { selectSession(row.dataset.session) }
    })

    $id(el, 'rec-path').addEventListener('change', (e) => {
      selectedPath = (e.target as HTMLSelectElement).value || null
      if (selectedPath) void loadRecEntries(selectedPath)
    })
    $id(el, 'rec-refresh').addEventListener('click', async () => {
      await refreshRecordings()
      if (selectedPath) void loadRecEntries(selectedPath)
    })

    $id(el, 'rec-days').addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null
      const chainBtn = target?.closest<HTMLButtonElement>('button[data-chain]')
      if (chainBtn && selectedPath) {
        const idx = Number(chainBtn.dataset.chain)
        ctx.activate('player')
        ctx.emit('xmedia:play-chain', { path: selectedPath, entries: currentEntries, index: idx, label: selectedPath })
        return
      }
      const syncBtn = target?.closest<HTMLButtonElement>('button[data-sync]')
      if (syncBtn && selectedPath) {
        const idx = Number(syncBtn.dataset.sync)
        ctx.activate('sync')
        ctx.emit('xmedia:sync-add', { slot: { path: selectedPath, entries: currentEntries.slice(idx) } })
        return
      }
      const bcBtn = target?.closest<HTMLButtonElement>('button[data-broadcast]')
      if (bcBtn && selectedPath) {
        const idx = Number(bcBtn.dataset.broadcast)
        const entry = currentEntries[idx]
        if (entry && entry.url) {
          void pushPlaybackToLive({
            call,
            sourceUrl: entry.url,
            targetPath: 'pgm-replay',
            activate: ctx.activate,
            emit: ctx.emit,
          }).then((res) => show(res))
        }
      }
    })

    $id(el, 'delay-start').addEventListener('click', async () => {
      const sourcePath = $id<HTMLInputElement>(el, 'delay-source').value.trim()
      const targetPath = $id<HTMLInputElement>(el, 'delay-target').value.trim()
      const delaySec = Number($id<HTMLSelectElement>(el, 'delay-sec').value) || 30
      if (sourcePath === '') {
        show({ error: '请填写需要延时播出的源路径名（如 cam1）' })
        return
      }
      const res = await call('xmedia.delay.start', {
        sourcePath,
        ...(targetPath ? { targetPath } : {}),
        delaySec,
      })
      show(res)
      if (!res?.error) {
        $id<HTMLInputElement>(el, 'delay-source').value = ''
        $id<HTMLInputElement>(el, 'delay-target').value = ''
        await Promise.all([refreshDelays(), refreshPaths()])
      }
    })

    $id(el, 'delay-list').addEventListener('click', async (event) => {
      const target = event.target as HTMLElement | null
      const watchBtn = target?.closest<HTMLButtonElement>('button[data-delay-watch]')
      if (watchBtn && watchBtn.dataset.delayWatch) {
        ctx.activate('live')
        ctx.emit('xmedia:watch', { path: watchBtn.dataset.delayWatch })
        return
      }
      const stopBtn = target?.closest<HTMLButtonElement>('button[data-delay-stop]')
      if (stopBtn && stopBtn.dataset.delayStop) {
        const res = await call('xmedia.delay.stop', { delayId: stopBtn.dataset.delayStop })
        show(res)
        await refreshDelays()
      }
    })
    $id(el, 'rec-days').addEventListener('dragstart', (event) => {
      const row = (event.target as HTMLElement | null)?.closest<HTMLElement>('tr[data-rec-idx]')
      if (!row || !selectedPath || !event.dataTransfer) return
      const idx = Number(row.dataset.recIdx)
      event.dataTransfer.setData('text/plain', encodeSyncPayload({ path: selectedPath, entries: currentEntries.slice(idx) }))
    })

    let clearArmed = false
    let clearTimer = 0
    let clearing = false
    const disarm = (): void => {
      clearArmed = false
      $id(el, 'rec-clear').textContent = '清空全部录像'
      $id(el, 'rec-clear-msg').style.display = 'none'
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = 0 }
    }
    $id(el, 'rec-clear').addEventListener('click', async () => {
      if (clearing) return
      if (!clearArmed) {
        clearArmed = true
        $id(el, 'rec-clear').textContent = '再点一次确认清空'
        $id(el, 'rec-clear-msg').textContent = '⚠ 即将删除所有路径的全部录像段，此操作不可恢复。5 秒内再次点击确认，或等待自动取消。'
        $id(el, 'rec-clear-msg').style.display = ''
        clearTimer = window.setTimeout(disarm, 5000)
        return
      }
      clearing = true
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = 0 }
      const btn = $id<HTMLButtonElement>(el, 'rec-clear')
      btn.disabled = true
      btn.textContent = '正在清空…'
      const res = await call('mediamtx.recordings.deleteAll', { confirm: true })
      show(res)
      btn.disabled = false
      clearing = false
      disarm()
      if (res?.error) return
      selectedPath = null
      $id<HTMLSelectElement>(el, 'rec-path').value = ''
      $id(el, 'rec-days').innerHTML = '<p class="hint">录像已全部清空。</p>'
      ctx.emit('xmedia:recordings-cleared', {})
      await Promise.all([refreshRecordings(), refreshRecordingPolicy()])
    })

    $id(el, 'rec-policy-save').addEventListener('click', async () => {
      const val = $id<HTMLSelectElement>(el, 'rec-delete-after').value
      const res = await call('mediamtx.config.pathDefaults.patch', { values: { recordDeleteAfter: val } })
      show(res)
      if (!res?.error) await refreshRecordingPolicy()
    })

    $id(el, 'ingest-group-save').addEventListener('click', async () => {
      const name = $id<HTMLInputElement>(el, 'ingest-group-name').value.trim()
      const rawPaths = $id<HTMLInputElement>(el, 'ingest-group-paths').value.trim()
      const paths = rawPaths !== ''
        ? rawPaths.split(/[,，\s]+/).map((s) => s.trim()).filter((s) => s !== '')
        : Array.from(selectedPaths)
      if (name === '' || paths.length === 0) {
        show({ error: '请填写编组名，并输入路径或在「路径总览」勾选至少一条路径' })
        return
      }
      const res = await call('mediamtx.ingest.groups.save', { name, paths })
      show(res)
      if (!res?.error) {
        $id<HTMLInputElement>(el, 'ingest-group-name').value = ''
        $id<HTMLInputElement>(el, 'ingest-group-paths').value = ''
        await refreshIngestGroups()
      }
    })

    $id(el, 'ingest-group-list').addEventListener('click', async (event) => {
      const target = event.target as HTMLElement | null
      const recBtn = target?.closest<HTMLButtonElement>('button[data-ig-rec]')
      if (recBtn && recBtn.dataset.igName) {
        const record = recBtn.dataset.igRec === '1'
        const res = await call('mediamtx.ingest.group.toggleRecord', { name: recBtn.dataset.igName, record })
        show(res)
        await Promise.all([refreshPaths(), refreshRecordingPolicy()])
        return
      }
      const delBtn = target?.closest<HTMLButtonElement>('button[data-ig-del]')
      if (delBtn && delBtn.dataset.igDel) {
        const res = await call('mediamtx.ingest.groups.delete', { name: delBtn.dataset.igDel })
        show(res)
        await refreshIngestGroups()
      }
    })

    $id(el, 'alert-add').addEventListener('click', () => openAlertModal(null))
    $id(el, 'af-cancel').addEventListener('click', closeAlertForm)
    $id(el, 'alert-form').addEventListener('submit', (e) => {
      e.preventDefault()
      const name = $id<HTMLInputElement>(el, 'af-name').value.trim()
      if (!name) return
      const newAlert: AlertRule = {
        name,
        metric: $id<HTMLSelectElement>(el, 'af-metric').value,
        op: $id<HTMLSelectElement>(el, 'af-op').value,
        threshold: parseFloat($id<HTMLInputElement>(el, 'af-threshold').value) || 0,
        unit: $id<HTMLInputElement>(el, 'af-unit').value.trim() || '%',
        duration: parseInt($id<HTMLInputElement>(el, 'af-duration').value, 10) || 30,
        severity: $id<HTMLSelectElement>(el, 'af-severity').value,
        webhook: $id<HTMLInputElement>(el, 'af-webhook').value.trim(),
        enabled: $id<HTMLInputElement>(el, 'af-enabled').checked,
      }
      if (editingAlertIndex !== null) alerts[editingAlertIndex] = newAlert
      else alerts.push(newAlert)
      saveAlerts(alerts)
      renderAlerts()
      closeAlertForm()
    })
    renderAlerts()

    $id(el, 'export-csv').addEventListener('click', () => { void exportCSV() })
    $id(el, 'export-json').addEventListener('click', () => { void exportJSON() })

    el.addEventListener('change', (e) => {
      const target = e.target as HTMLInputElement | null
      if (target?.matches('.path-check')) {
        const p = target.dataset.path
        if (p) {
          if (target.checked) selectedPaths.add(p)
          else selectedPaths.delete(p)
        }
        updateBatchButtons()
      }
    })

    const resizeAllCharts = (): void => {
      for (const ch of Object.values(charts)) ch.resize()
    }

    initCharts()
    let pollTick = 0
    let unmounted = false
    let pollHandle: VisibleIntervalHandle | null = null
    void refreshAll().then(() => {
      if (unmounted) return
      pollHandle = setVisibleInterval(() => {
        if (!isStreamVisible()) return
        void (async () => {
          pollTick += 1
          if (!mtxOnline) {
            await refreshMtx()
            if (mtxOnline) await refreshAll()
            return
          }
          if (pollTick % 3 === 0) {
            await refreshAll()
          } else {
            await Promise.allSettled([refreshPaths(), refreshSessions(), refreshDelays()])
            await refreshMetrics()
          }
        })()
      }, 4000, { catchUpOnVisible: false })
    })
    const offViewActivated = ctx.on<{ id?: string }>('xmedia:view-activated', ({ id }) => {
      if (id === 'stream') {
        if (activeTab === 'paths') requestAnimationFrame(resizeAllCharts)
        void refreshAll()
      }
    })
    const onVisibilityChange = (): void => {
      if (isStreamVisible()) void refreshAll()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    ;(el as HTMLElement & { __stCleanup?: () => void }).__stCleanup = () => {
      unmounted = true
      pollHandle?.dispose()
      pollHandle = null
      if (sessionDetailTimer !== null) { sessionDetailTimer.dispose(); sessionDetailTimer = null }
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = 0 }
      offStreamTab()
      offViewActivated()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  },
  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __stCleanup?: () => void }).__stCleanup?.()
  },
}

export default plugin
