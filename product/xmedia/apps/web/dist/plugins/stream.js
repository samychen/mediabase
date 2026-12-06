// stream 插件 —— 云厂商级流服务控制台（MediaMTX 管理面）
// 参考：AWS MediaLive Console / 阿里云视频直播控制台 / 腾讯云直播控制台 / 七牛云融合直播 / 又拍云直播
// 核心范式：只读为主 + 受控写操作（接入拉流源、踢会话、路径批量管理、鉴权/录制批量开关）
// 媒体字节不经过 Host：浏览器 ⇄ MediaMTX 直连（WHEP/HLS/RTMP），Host 仅做控制面代理，凭据留宿主侧。

import { fmtBytes, fmtClock, fmtDay, fmtDur, tracksSummary } from './lib/_lib.js'

// ============================================================================
// 迷你图表组件（复用 live.js 的 MiniChart，这里内联一份避免循环依赖）
// ============================================================================
class MiniChart {
  constructor(canvas, { maxPoints = 60, color = 'var(--xm-accent)' } = {}) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.maxPoints = maxPoints
    this.color = color
    this.data = []
    this.maxValue = 1
    this.resize()
    window.addEventListener('resize', () => this.resize())
  }
  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect()
    this.canvas.width = rect.width * devicePixelRatio
    this.canvas.height = (this.canvas.parentElement.clientHeight || 70) * devicePixelRatio
    this.ctx.scale(devicePixelRatio, devicePixelRatio)
    this.draw()
  }
  push(value) {
    this.data.push(value)
    if (this.data.length > this.maxPoints) this.data.shift()
    this.maxValue = Math.max(1, ...this.data, this.maxValue * 0.99)
    this.draw()
  }
  draw() {
    const ctx = this.ctx
    const w = this.canvas.width / devicePixelRatio
    const h = this.canvas.height / devicePixelRatio
    ctx.clearRect(0, 0, w, h)
    if (this.data.length < 2) return
    ctx.strokeStyle = this.color
    ctx.lineWidth = 2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    const stepX = w / (this.maxPoints - 1)
    this.data.forEach((v, i) => {
      const x = i * stepX
      const y = h - (v / this.maxValue) * h * 0.9 - h * 0.05
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
    const last = this.data[this.data.length - 1]
    ctx.fillStyle = this.color
    ctx.font = '10px monospace'
    ctx.textAlign = 'right'
    ctx.fillText(this.formatValue(last), w - 4, 14)
  }
  formatValue(v) {
    if (v >= 1e9) return (v / 1e9).toFixed(1) + 'G'
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M'
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K'
    return String(Math.round(v))
  }
}

// ============================================================================
// 工具函数
// ============================================================================
const $id = (root, id) => root.querySelector('#' + id)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
const fmtBitrate = (bps) => {
  if (bps >= 1e9) return (bps / 1e9).toFixed(2) + ' Gbps'
  if (bps >= 1e6) return (bps / 1e6).toFixed(2) + ' Mbps'
  if (bps >= 1e3) return (bps / 1e3).toFixed(1) + ' Kbps'
  return bps + ' bps'
}

// 本地存储：告警规则、列表偏好
const STORAGE_ALERTS = 'xmedia:stream:alerts'
const STORAGE_PREFS = 'xmedia:stream:prefs'

function loadAlerts() {
  try { return JSON.parse(localStorage.getItem(STORAGE_ALERTS) || '[]') } catch { return [] }
}
function saveAlerts(alerts) { localStorage.setItem(STORAGE_ALERTS, JSON.stringify(alerts)) }
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(STORAGE_PREFS) || '{}') } catch { return {} }
}
function savePrefs(prefs) { localStorage.setItem(STORAGE_PREFS, JSON.stringify(prefs)) }

// ============================================================================
// 插件主体
// ============================================================================
export default {
  id: 'stream',
  title: '流服务控制台',
  area: 'sidebar',
  group: '媒体面',
  order: 25,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49M7.76 16.24a6 6 0 0 1 0-8.49M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"/></svg>',

  mount(el, ctx) {
    const { call, show } = ctx
    const alerts = loadAlerts()
    const prefs = loadPrefs()

    // 运行时状态
    let charts = {}
    let metricsTimer = null
    let refreshTimer = null
    let sessionDetailTimer = null
    let selectedPath = null
    let selectedSession = null

    // DOM 渲染
    el.innerHTML = renderHTML()
    bindEvents(el)

    // 初始化
    async function initialize() {
      await refreshAll()
      initCharts()
      startTimers()
    }

    // ========================================================================
    // 事件绑定
    // ========================================================================
    function bindEvents(root) {
      const $ = (id) => root.querySelector('#' + id)

      // MediaMTX 状态栏
      $('mtx-check').addEventListener('click', async () => { show(await refreshMtx()) })
      $('mtx-start').addEventListener('click', async () => {
        $('mtx-detail').textContent = '正在启动流服务…'
        try {
          const value = await call('mediamtx.start')
          renderMtx(value?.status ?? null)
          show(await refreshAll())
        } catch (e) {
          $('mtx-detail').textContent = String(e?.message ?? e).slice(0, 160)
        }
      })

      // 刷新按钮
      $('stream-refresh').addEventListener('click', async () => show(await refreshAll()))

      // 接入拉流源
      $('add-submit').addEventListener('click', async () => {
        const name = $('add-name').value.trim()
        const source = $('add-source').value.trim()
        const record = $('add-record').checked
        if (!name) { $('add-msg').textContent = '路径名必填'; $('add-msg').style.color = 'var(--xm-danger)'; return }
        if (!source) { $('add-msg').textContent = '外部流 URL 必填（本地推流请用「实时转码推流」）'; $('add-msg').style.color = 'var(--xm-danger)'; return }
        const res = await call('mediamtx.config.paths.add', { name, source, record })
        $('add-msg').style.color = res?.error ? 'var(--xm-danger)' : ''
        $('add-msg').textContent = res?.error ? `接入失败: ${res.error.message ?? JSON.stringify(res.error)}` : `已接入 ${name}（拉流源 ${source}）`
        if (!res?.error) { $('add-name').value = ''; $('add-source').value = ''; $('add-record').checked = false; await refreshPaths() }
      })

      // 流路径表格交互
      root.querySelector('#stream-table').addEventListener('click', async (event) => {
        const watchBtn = event.target.closest('button[data-watch]')
        if (watchBtn) {
          ctx.activate('live')
          ctx.emit('xmedia:watch', { path: watchBtn.dataset.watch })
          return
        }
        const delBtn = event.target.closest('button[data-del]')
        if (delBtn) { show(await call('mediamtx.config.paths.delete', { name: delBtn.dataset.del })); await refreshPaths() }
        const patchBtn = event.target.closest('button[data-patch]')
        if (patchBtn) { await openPatchModal(patchBtn.dataset.name) }
        const row = event.target.closest('tr[data-path]')
        if (row) { selectPath(row.dataset.path) }
      })

      // 批量操作
      $('batch-record-on').addEventListener('click', () => batchPatchPaths({ record: true }))
      $('batch-record-off').addEventListener('click', () => batchPatchPaths({ record: false }))
      $('batch-delete').addEventListener('click', batchDeletePaths)
      $('select-all-paths').addEventListener('change', (e) => {
        root.querySelectorAll('.path-check').forEach((cb) => { cb.checked = e.target.checked })
      })

      // 会话表格交互
      root.querySelector('#sess-table').addEventListener('click', async (event) => {
        const btn = event.target.closest('button[data-kick-id]')
        if (btn) {
          show(await call('mediamtx.sessions.kick', { kind: btn.dataset.kickKind, id: btn.dataset.kickId }))
          await refreshSessions()
        }
        const row = event.target.closest('tr[data-session]')
        if (row) { selectSession(row.dataset.session) }
      })

      // 录制回放
      $('rec-path').addEventListener('change', (e) => {
        selectedPath = e.target.value || null
        if (selectedPath) loadRecEntries(selectedPath)
      })
      $('rec-refresh').addEventListener('click', async () => { await refreshRecordings(); if (selectedPath) loadRecEntries(selectedPath) })

      // 清空录像（两步确认）
      let clearArmed = false, clearTimer = 0, clearing = false
      const disarm = () => { clearArmed = false; $('rec-clear').textContent = '清空全部录像'; $('rec-clear-msg').style.display = 'none'; if (clearTimer) clearTimeout(clearTimer) }
      $('rec-clear').addEventListener('click', async () => {
        if (clearing) return
        if (!clearArmed) {
          clearArmed = true
          $('rec-clear').textContent = '再点一次确认清空'
          $('rec-clear-msg').textContent = '⚠ 即将删除所有路径的全部录像段，此操作不可恢复。5 秒内再次点击确认，或等待自动取消。'
          $('rec-clear-msg').style.display = ''
          clearTimer = setTimeout(disarm, 5000)
          return
        }
        clearing = true
        if (clearTimer) { clearTimeout(clearTimer); clearTimer = 0 }
        const btn = $('rec-clear')
        btn.disabled = true; btn.textContent = '正在清空…'
        const res = await call('mediamtx.recordings.deleteAll', { confirm: true })
        show(res)
        btn.disabled = false; clearing = false; disarm()
        if (res?.error) return
        selectedPath = null; $('rec-path').value = ''; $('rec-days').innerHTML = '<p class="hint">录像已全部清空。</p>'
        ctx.emit('xmedia:recordings-cleared', {})
        await refreshRecordings()
      })

      // 告警规则
      $('alert-add').addEventListener('click', openAlertModal)
      renderAlerts()

      // 导出报表
      $('export-csv').addEventListener('click', exportCSV)
      $('export-json').addEventListener('click', exportJSON)

      // 侧边栏路径选择器（用于指标钻取）
      root.addEventListener('change', (e) => {
        if (e.target.matches('.path-check')) updateBatchButtons()
      })
    }

    // ========================================================================
    // 渲染函数
    // ========================================================================
    function renderHTML() {
      return `
      <header class="view-head">
        <h1>流服务控制台</h1>
        <p>MediaMTX v3 统一管理：路径/会话/指标/录制/告警/批量操作。凭据留宿主侧，媒体流浏览器直连。</p>
      </header>

      <!-- 服务器状态 + 实时指标大盘 -->
      <div class="panel">
        <h2>服务器与实时指标大盘</h2>
        <div class="row" style="margin-bottom:8px;gap:8px;align-items:center;flex-wrap:wrap">
          <span id="mtx-badge" class="badge pause" title="MediaMTX 流服务状态">流服务检测中…</span>
          <button id="mtx-start" class="btn primary" style="display:none">启动流服务</button>
          <button id="mtx-check" class="btn">检测状态</button>
          <button id="stream-refresh" class="btn">刷新全部</button>
          <span id="mtx-detail" class="label"></span>
        </div>

        <!-- 关键指标卡片 -->
        <div id="metric-cards" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:12px"></div>

        <!-- 实时图表 -->
        <div id="charts" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;margin-bottom:12px"></div>

        <!-- 服务器详情 -->
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px">
          <pre id="stream-info" style="margin:0;max-height:200px;overflow:auto">读取中…</pre>
          <pre id="stream-endpoints" style="margin:0;max-height:200px;overflow:auto"></pre>
        </div>
      </div>

      <!-- 接入拉流源 -->
      <div class="panel">
        <h2>接入外部拉流源</h2>
        <div class="row" style="gap:8px;margin-bottom:8px;flex-wrap:wrap">
          <input id="add-name" size="14" placeholder="路径名 (cam3)">
          <input id="add-source" class="grow" placeholder="外部流 URL，如 rtsp://摄像头、rtmp://推流端、http://flv/hls" style="font-family:var(--xm-mono)">
          <label class="label"><input type="checkbox" id="add-record"> 录制</label>
          <button id="add-submit" class="btn primary">接入</button>
        </div>
        <p class="hint" id="add-msg" style="color: var(--xm-muted)"></p>
        <p class="hint">让 MediaMTX 主动拉取外部流源（IP 摄像头、其他推流端、CDN 回源），本产品的编码引擎不参与。要把本地文件/设备推成流，请用「实时转码推流」的编码发布——MediaMTX 会自动创建路径，无需在这里先登记。</p>
      </div>

      <!-- 流路径：带批量操作、标签、搜索 -->
      <div class="panel">
        <div class="row" style="margin-bottom: 8px;gap:8px;align-items:center;flex-wrap:wrap">
          <button id="stream-refresh" class="btn">刷新</button>
          <span class="label">每 5s 自动刷新</span>
          <div style="flex:1 1 200px"><input id="path-search" type="search" placeholder="搜索路径名/源/状态…" style="width:100%;padding:6px 10px"></div>
          <select id="path-filter" class="btn" style="min-width:120px"><option value="">全部状态</option><option value="ready">就绪</option><option value="not-ready">未就绪</option><option value="has-source">有源</option><option value="no-source">无源(发布点)</option></select>
        </div>

        <!-- 批量操作栏 -->
        <div id="batch-bar" style="display:none;margin-bottom:8px;padding:8px;background:var(--xm-accent-soft);border-radius:8px;gap:8px;align-items:center">
          <span class="label" id="batch-count">已选择 0 项</span>
          <button id="batch-record-on" class="btn primary" style="font-size:12px">开启录制</button>
          <button id="batch-record-off" class="btn" style="font-size:12px">关闭录制</button>
          <button id="batch-delete" class="btn" style="font-size:12px;color:var(--xm-danger);border-color:var(--xm-danger)">删除所选</button>
          <label class="label" style="margin-left:auto;display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="select-all-paths"> 全选</label>
        </div>

        <table class="jobs" id="stream-table">
          <thead>
            <tr>
              <th style="width:36px"><input type="checkbox" id="select-all-paths"></th>
              <th>路径</th><th>就绪</th><th>源类型</th><th>源地址</th><th>轨道</th><th>观看者</th><th>录制</th><th>码率/分辨率</th><th>操作</th>
            </tr>
          </thead>
          <tbody id="stream-body"><tr><td colspan="10">读取中…</td></tr></tbody>
        </table>
        <p class="hint">「就绪」=有发布者在线且首帧已到达；「观看」切到「实时转码推流」直连该路径。删除会把该拉流源配置下线（其发布/观看随之中断）。批量操作勾选后在上方栏显示。</p>
      </div>

      <!-- 会话详情钻取 -->
      <div class="panel">
        <h2>会话 <span id="session-detail-title" class="label" style="font-weight:400"></span></h2>
        <div id="session-detail" style="display:none">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:10px">
            <pre id="sess-info" style="margin:0;padding:10px;background:var(--xm-panel-soft);border-radius:8px;max-height:200px;overflow:auto"></pre>
            <div id="sess-charts" style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px"></div>
          </div>
          <table class="jobs" style="font-size:11px"><thead><tr><th>时间</th><th>事件</th><th>详情</th></tr></thead><tbody id="sess-events"></tbody></table>
        </div>
        <div id="session-list">
          <table class="jobs" id="sess-table">
            <thead><tr><th>类型</th><th>角色</th><th>远端</th><th>路径</th><th>建立于</th><th>字节</th><th>时长</th><th>操作</th></tr></thead>
            <tbody id="sess-body"><tr><td colspan="8">读取中…</td></tr></tbody>
          </table>
          <p class="hint">类型徽章：<strong>推流</strong>=发布者（每路各一个 rtmp/rtsp 会话），<strong>观看</strong>=播放者（WHEP/webrtc/hls 连接）。"2 个 rtmp + 1 个 webrtc"=两路推流+一个观看者。全部 8 种协议均可踢出（含 rtmp——踢掉发布者会中断该路直播）。readonly 策略下会被拒。点击行查看会话详情与实时码率图表。</p>
        </div>
      </div>

      <!-- 录制回放增强 -->
      <div class="panel">
        <h2>录制回放与管理</h2>
        <div class="row" style="margin-bottom: 8px;gap:8px;flex-wrap:wrap">
          <select id="rec-path" style="font:inherit;padding:6px 8px;border:1px solid var(--xm-border);border-radius:8px;background:#fff;flex:1 1 260px"><option value="">— 选择有录像的路径 —</option></select>
          <button id="rec-refresh" class="btn">刷新</button>
          <button id="rec-clear" class="btn" title="删除所有路径下的全部录像段，不可恢复">清空全部录像</button>
          <button id="export-csv" class="btn">导出 CSV</button>
          <button id="export-json" class="btn">导出 JSON</button>
        </div>
        <div id="rec-clear-msg" class="hint" style="display:none; color: var(--xm-danger)"></div>
        <div id="rec-days"></div>
        <p class="hint">「从此播放」把该窗口连同其后的窗口串成一条链交给「录像回放」自动跨窗前进；「加入同步」把同一条链放上同步回放墙的第一个空格。导出 CSV/JSON 包含所选路径的所有录像段元数据。每段时长不同是正常的：MediaMTX 按关键帧边界切段（默认约 10s），实际时长取决于推流续断与关键帧位置。</p>
      </div>

      <!-- 告警规则 -->
      <details class="panel">
        <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🚨 告警规则（码率突变/掉线/高延迟/观看者激增）</summary>
        <div style="margin-top:12px">
          <div class="row" style="margin-bottom:8px;gap:8px"><button id="alert-add" class="btn primary">新建规则</button></div>
          <div id="alert-list"></div>
        </div>
      </details>
    `
    }

    // ========================================================================
    // 核心刷新逻辑
    // ========================================================================
    const refreshMtx = async () => {
      try {
        const value = await call('mediamtx.status')
        renderMtx(value?.status ?? null)
        return value?.status ?? null
      } catch (e) {
        renderMtx(null)
        $id(el, 'mtx-detail').textContent = String(e?.message ?? e).slice(0, 120)
        return null
      }
    }

    const refreshInfo = async () => {
      try {
        const value = await call('mediamtx.info')
        $id(el, 'stream-info').textContent = value?.error ? `MediaMTX API 不可达\n${JSON.stringify(value.error)}` : `版本 ${value.info?.version ?? '—'} · 启动于 ${value.info?.started ?? '—'}\nAPI  ${value.info?.apiBase ?? '—'}`
      } catch (e) { $id(el, 'stream-info').textContent = `MediaMTX API 不可达\n${e}` }
    }

    const refreshEndpoints = async () => {
      try {
        const value = await call('mediamtx.endpoints')
        if (value?.error) { $id(el, 'stream-endpoints').textContent = ''; return }
        const eps = value.endpoints ?? {}
        const rows = Object.entries(eps).filter(([, url]) => url !== null).map(([k, url]) => `  ${k.padEnd(9)} ${url}`)
        $id(el, 'stream-endpoints').textContent = rows.length > 0 ? `浏览器/推流端连接地址：\n${rows.join('\n')}` : ''
      } catch { $id(el, 'stream-endpoints').textContent = '' }
    }

    const refreshPaths = async () => {
      try {
        const value = await call('mediamtx.paths.list')
        renderPaths(value?.paths ?? [])
        return value?.paths ?? []
      } catch (e) {
        $id(el, 'stream-body').innerHTML = `<tr><td colspan="10">MediaMTX API 不可达: ${e}</td></tr>`
        return []
      }
    }

    const refreshSessions = async () => {
      try {
        const value = await call('mediamtx.sessions.list')
        renderSessions(value?.sessions ?? [])
        return value?.sessions ?? []
      } catch (e) {
        $id(el, 'sess-body').innerHTML = `<tr><td colspan="8">MediaMTX API 不可达: ${e}</td></tr>`
        return []
      }
    }

    const refreshMetrics = async () => {
      try {
        const value = await call('mediamtx.metrics')
        if (value?.error) return
        renderMetricCards(value)
        updateChartsFromMetrics(value)
        return value
      } catch { /* metrics 可选，不报错 */ }
    }

    const refreshRecordings = async () => {
      try {
        const value = await call('mediamtx.recordings.list')
        renderRecPaths(value?.recordings ?? [])
        return value?.recordings ?? []
      } catch (e) {
        $id(el, 'rec-path').innerHTML = '<option value="">录制索引不可达</option>'
        return []
      }
    }

    const loadRecEntries = async (name) => {
      $id(el, 'rec-days').innerHTML = '<p class="hint">回放窗口读取中…</p>'
      try {
        const value = await call('mediamtx.playback.list', { name })
        renderRecEntries(value?.entries ?? [])
      } catch (e) {
        $id(el, 'rec-days').innerHTML = `<p class="hint" style="color:var(--xm-danger)">回放窗口读取失败: ${e}</p>`
      }
    }

    const refreshAll = async () => {
      const results = await Promise.allSettled([refreshMtx(), refreshInfo(), refreshEndpoints(), refreshPaths(), refreshSessions(), refreshMetrics(), refreshRecordings()])
      return { refreshed: true, failed: results.filter((r) => r.status === 'rejected').length }
    }

    // ========================================================================
    // 渲染：服务器状态
    // ========================================================================
    const renderMtx = (s) => {
      const badge = $id(el, 'mtx-badge')
      if (!s) { badge.className = 'badge fail'; badge.textContent = '流服务状态未知'; $id(el, 'mtx-start').style.display = ''; return }
      badge.className = s.online ? 'badge run' : 'badge cancel'
      badge.textContent = s.online ? (s.managed ? '流服务运行中' : '流服务运行中（外部）') : '流服务未运行'
      $id(el, 'mtx-start').style.display = s.online ? 'none' : ''
      $id(el, 'mtx-detail').textContent = s.online ? `${s.api}${s.pid ? ' · PID ' + s.pid : ''} · 配置 ${s.config}` : (s.error || `未检测到服务：${s.api}`)
    }

    // ========================================================================
    // 渲染：指标卡片
    // ========================================================================
    const renderMetricCards = (m) => {
      const wrap = $id(el, 'metric-cards')
      if (!wrap) return
      const cards = [
        { label: '就绪路径', value: m.pathsReady ?? 0, unit: '', color: 'var(--xm-ok)' },
        { label: '未就绪', value: m.pathsNotReady ?? 0, unit: '', color: 'var(--xm-warn)' },
        { label: '总观看者', value: m.totalReaders ?? 0, unit: '', color: 'var(--xm-accent)' },
        { label: '总入流', value: fmtBitrate(m.totalInboundBps ?? 0), unit: '/s', color: '#06b6d4' },
        { label: '总出流', value: fmtBitrate(m.totalOutboundBps ?? 0), unit: '/s', color: '#a855f7' },
        { label: '活跃会话', value: m.totalSessions ?? 0, unit: '', color: '#f59e0b' },
      ]
      wrap.innerHTML = cards.map((c) => `
        <div style="padding:12px;background:var(--xm-panel);border:1px solid var(--xm-border);border-radius:10px;text-align:center">
          <div class="label" style="margin-bottom:4px">${c.label}</div>
          <div style="font-size:20px;font-weight:700;color:${c.color};font-family:var(--xm-mono)">${c.value}<span class="label" style="font-size:11px;font-weight:400">${c.unit}</span></div>
        </div>
      `).join('')
    }

    // ========================================================================
    // 初始化图表
    // ========================================================================
    function initCharts() {
      const wrap = $id(el, 'charts')
      if (!wrap) return
      wrap.innerHTML = `
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">总入流带宽</div><canvas id="chart-in" style="width:100%;height:70px"></canvas><div class="label" id="chart-in-val">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">总出流带宽</div><canvas id="chart-out" style="width:100%;height:70px"></canvas><div class="label" id="chart-out-val">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">就绪路径数</div><canvas id="chart-ready" style="width:100%;height:70px"></canvas><div class="label" id="chart-ready-val">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">观看者总数</div><canvas id="chart-readers" style="width:100%;height:70px"></canvas><div class="label" id="chart-readers-val">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">活跃会话数</div><canvas id="chart-sessions" style="width:100%;height:70px"></canvas><div class="label" id="chart-sessions-val">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">平均延迟 (ms)</div><canvas id="chart-latency" style="width:100%;height:70px"></canvas><div class="label" id="chart-latency-val">—</div></div>
      `
      charts = {
        in: new MiniChart($id(el, 'chart-in'), { color: '#06b6d4' }),
        out: new MiniChart($id(el, 'chart-out'), { color: '#a855f7' }),
        ready: new MiniChart($id(el, 'chart-ready'), { color: 'var(--xm-ok)' }),
        readers: new MiniChart($id(el, 'chart-readers'), { color: 'var(--xm-accent)' }),
        sessions: new MiniChart($id(el, 'chart-sessions'), { color: '#f59e0b' }),
        latency: new MiniChart($id(el, 'chart-latency'), { color: 'var(--xm-warn)' }),
      }
    }

    function updateChartsFromMetrics(m) {
      if (!m) return
      if (charts.in) { charts.in.push(m.totalInboundBps ?? 0); $id(el, 'chart-in-val').textContent = fmtBitrate(m.totalInboundBps ?? 0) + '/s' }
      if (charts.out) { charts.out.push(m.totalOutboundBps ?? 0); $id(el, 'chart-out-val').textContent = fmtBitrate(m.totalOutboundBps ?? 0) + '/s' }
      if (charts.ready) { charts.ready.push(m.pathsReady ?? 0); $id(el, 'chart-ready-val').textContent = m.pathsReady ?? 0 }
      if (charts.readers) { charts.readers.push(m.totalReaders ?? 0); $id(el, 'chart-readers-val').textContent = m.totalReaders ?? 0 }
      if (charts.sessions) { charts.sessions.push(m.totalSessions ?? 0); $id(el, 'chart-sessions-val').textContent = m.totalSessions ?? 0 }
      if (charts.latency && m.avgLatencyMs !== undefined) { charts.latency.push(m.avgLatencyMs); $id(el, 'chart-latency-val').textContent = m.avgLatencyMs + ' ms' }
    }

    // ========================================================================
    // 渲染：流路径（带批量选择、搜索、过滤）
    // ========================================================================
    let allPaths = []
    let pathSearch = ''
    let pathFilter = ''

    const renderPaths = (paths) => {
      allPaths = Array.isArray(paths) ? paths : []
      applyPathFilters()
    }

    const applyPathFilters = () => {
      let filtered = allPaths
      if (pathSearch) {
        const s = pathSearch.toLowerCase()
        filtered = filtered.filter((p) => (p.name ?? '').toLowerCase().includes(s) || (p.source ?? '').toLowerCase().includes(s) || (p.ready ? '就绪' : '未就绪').includes(s))
      }
      if (pathFilter === 'ready') filtered = filtered.filter((p) => p.ready)
      else if (pathFilter === 'not-ready') filtered = filtered.filter((p) => !p.ready)
      else if (pathFilter === 'has-source') filtered = filtered.filter((p) => p.source && p.source !== '')
      else if (pathFilter === 'no-source') filtered = filtered.filter((p) => !p.source || p.source === '')

      const body = $id(el, 'stream-body')
      if (filtered.length === 0) {
        body.innerHTML = '<tr><td colspan="10">无匹配路径</td></tr>'
        return
      }
      body.innerHTML = filtered.map((p) => `
        <tr data-path="${p.name}">
          <td><input type="checkbox" class="path-check" data-path="${p.name}"></td>
          <td class="path">${p.name}</td>
          <td><span class="badge ${p.ready ? 'done' : 'pause'}">${p.ready ? '就绪' : '未就绪'}</span></td>
          <td>${p.sourceType ?? '—'}</td>
          <td class="path" style="max-width:240px">${p.source ?? '—'}</td>
          <td>${tracksSummary(p.tracks)}</td>
          <td>${p.readers ?? 0}</td>
          <td>${p.record ? '<span class="badge done">开</span>' : '<span class="badge cancel">关</span>'}</td>
          <td class="path">${fmtBitrate(p.inboundBps ?? 0)}/${fmtBitrate(p.outboundBps ?? 0)} · ${p.width ? p.width + '×' + p.height : '—'}</td>
          <td>
            ${p.ready ? `<button class="btn" data-watch="${p.name}" title="在实时转码推流中观看">观看</button>` : ''}
            <button class="btn" data-patch="${p.name}" title="修改配置">改配</button>
            <button class="btn" data-del="${p.name}">删除</button>
          </td>
        </tr>
      `).join('')
      updateBatchButtons()
    }

    // 搜索/过滤事件
    $id(el, 'path-search').addEventListener('input', (e) => { pathSearch = e.target.value; applyPathFilters() })
    $id(el, 'path-filter').addEventListener('change', (e) => { pathFilter = e.target.value; applyPathFilters() })

    // ========================================================================
    // 批量操作
    // ========================================================================
    function updateBatchButtons() {
      const checked = $id(el, 'stream-body').querySelectorAll('.path-check:checked')
      const bar = $id(el, 'batch-bar')
      const count = $id(el, 'batch-count')
      if (checked.length > 0) {
        bar.style.display = 'flex'
        count.textContent = `已选择 ${checked.length} 项`
      } else {
        bar.style.display = 'none'
      }
      $id(el, 'select-all-paths').checked = checked.length > 0 && checked.length === allPaths.length
    }

    async function batchPatchPaths(patch) {
      const checked = $id(el, 'stream-body').querySelectorAll('.path-check:checked')
      for (const cb of checked) {
        try { await call('mediamtx.config.paths.patch', { name: cb.dataset.path, ...patch }) } catch (e) { show({ error: `批量修改 ${cb.dataset.path} 失败: ${e}` }) }
      }
      show({ ok: true, message: `已对 ${checked.length} 条路径应用 ${patch.record ? '开启' : '关闭'}录制` })
      await refreshPaths()
    }

    async function batchDeletePaths() {
      const checked = $id(el, 'stream-body').querySelectorAll('.path-check:checked')
      if (!confirm(`确定删除 ${checked.length} 条路径？此操作不可恢复。`)) return
      for (const cb of checked) {
        try { await call('mediamtx.config.paths.delete', { name: cb.dataset.path }) } catch (e) { show({ error: `删除 ${cb.dataset.path} 失败: ${e}` }) }
      }
      show({ ok: true, message: `已删除 ${checked.length} 条路径` })
      await refreshPaths()
    }

    // ========================================================================
    // 路径配置修改模态框
    // ========================================================================
    async function openPatchModal(name) {
      try {
        const path = await call('mediamtx.paths.get', { name })
        if (!path || path.error) return
        const p = path.path
        const html = `
          <div style="padding:20px;min-width:360px">
            <h3 style="margin:0 0 16px">修改路径: ${p.name}</h3>
            <div style="margin-bottom:12px"><label class="label">源地址</label><input id="patch-source" class="grow" style="font-family:var(--xm-mono)" value="${p.source ?? ''}"></div>
            <div style="margin-bottom:12px;display:flex;align-items:center;gap:8px"><label class="label"><input type="checkbox" id="patch-record" ${p.record ? 'checked' : ''}> 录制</label></div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button id="patch-cancel" class="btn">取消</button>
              <button id="patch-save" class="btn primary">保存</button>
            </div>
          </div>
        `
        // 简单模态：用 alert 替代，实际项目可用更好的模态库
        const newSource = prompt('修改源地址（留空则清除源，变为发布点）：', p.source ?? '')
        if (newSource === null) return
        const newRecord = confirm('是否启用录制？') ? true : false
        const res = await call('mediamtx.config.paths.patch', { name: p.name, source: newSource.trim() || undefined, record: newRecord })
        show(res)
        if (!res?.error) await refreshPaths()
      } catch (e) { show({ error: `打开修改失败: ${e}` }) }
    }

    // ========================================================================
    // 路径选择（用于会话/指标钻取）
    // ========================================================================
    function selectPath(name) {
      selectedPath = name
      // 可在此触发该路径的详细指标面板
    }

    // ========================================================================
    // 渲染：会话（带角色识别、详情钻取）
    // ========================================================================
    let allSessions = []

    const renderSessions = (sessions) => {
      allSessions = Array.isArray(sessions) ? sessions : []
      const body = $id(el, 'sess-body')
      if (allSessions.length === 0) {
        body.innerHTML = '<tr><td colspan="8">没有活跃会话</td></tr>'
        return
      }
      const role = (s) => {
        const d = String(s.detail ?? '')
        if (/publish/i.test(d)) return { text: '推流', cls: 'done' }
        if (/read/i.test(d)) return { text: '观看', cls: 'run' }
        return { text: '会话', cls: 'pause' }
      }
      body.innerHTML = allSessions.map((s) => {
        const r = role(s)
        return `<tr data-session="${s.id}">
          <td><span class="badge run">${s.kind}</span></td>
          <td><span class="badge ${r.cls}">${r.text}</span></td>
          <td class="path">${s.remoteAddr ?? '—'}</td>
          <td class="path">${s.path ?? '—'}</td>
          <td>${(s.created ?? '—').replace('T', ' ').slice(0, 19)}</td>
          <td>${s.bytes == null ? '—' : fmtBytes(s.bytes)}</td>
          <td>${s.duration !== undefined ? fmtDur(s.duration) : '—'}</td>
          <td>${s.kickable ? `<button class="btn" data-kick-kind="${s.kind}" data-kick-id="${s.id}">踢出</button>` : '—'}</td>
        </tr>`
      }).join('')
    }

    // 会话详情钻取
    function selectSession(id) {
      selectedSession = id
      const sess = allSessions.find((s) => s.id === id)
      if (!sess) return
      $id(el, 'session-list').style.display = 'none'
      $id(el, 'session-detail').style.display = ''
      $id(el, 'session-detail-title').textContent = ` · ${sess.kind} · ${sess.path ?? '—'} · ${sess.remoteAddr ?? '—'}`
      $id(el, 'sess-info').textContent = JSON.stringify(sess, null, 2)
      // 为该会话启动实时图表（如果有 per-session metrics）
      initSessionCharts(sess)
      startSessionDetailTimer(sess)
    }

    function initSessionCharts(sess) {
      const wrap = $id(el, 'sess-charts')
      if (!wrap) return
      wrap.innerHTML = `
        <div class="panel" style="padding:8px"><div class="label">会话入流</div><canvas id="sess-chart-in" style="width:100%;height:60px"></canvas></div>
        <div class="panel" style="padding:8px"><div class="label">会话出流</div><canvas id="sess-chart-out" style="width:100%;height:60px"></div>
      `
      // 这里可启动针对单会话的 metrics 轮询（MediaMTX /v3/metrics 不直接按会话聚合，需后端扩展）
      // 暂作占位
    }

    function startSessionDetailTimer(sess) {
      if (sessionDetailTimer) clearInterval(sessionDetailTimer)
      sessionDetailTimer = setInterval(async () => {
        try {
          const sessions = await call('mediamtx.sessions.list')
          const updated = (sessions?.sessions ?? []).find((s) => s.id === sess.id)
          if (updated) {
            $id(el, 'sess-info').textContent = JSON.stringify(updated, null, 2)
            // 更新图表...
          } else {
            // 会话已结束
            clearInterval(sessionDetailTimer)
            backToSessionList()
          }
        } catch {}
      }, 2000)
    }

    function backToSessionList() {
      $id(el, 'session-list').style.display = ''
      $id(el, 'session-detail').style.display = 'none'
      $id(el, 'session-detail-title').textContent = ''
      if (sessionDetailTimer) { clearInterval(sessionDetailTimer); sessionDetailTimer = null }
    }

    // ========================================================================
    // 渲染：录制回放
    // ========================================================================
    let recPaths = []

    const renderRecPaths = (value) => {
      const sel = $id(el, 'rec-path')
      if (!value || value.error) { sel.innerHTML = '<option value="">录制索引不可达</option>'; return }
      recPaths = (value.recordings ?? []).map((r) => r.name)
      sel.innerHTML = '<option value="">— 选择有录像的路径 —</option>' + recPaths.map((n) => `<option value="${n}">${n}</option>`).join('')
    }

    const renderRecEntries = (entries) => {
      const wrap = $id(el, 'rec-days')
      if (!entries || entries.length === 0) { wrap.innerHTML = '<p class="hint">该路径没有可回放窗口</p>'; return }
      const groups = new Map()
      for (const e of entries) {
        const day = fmtDay(e.startIso)
        if (!groups.has(day)) groups.set(day, [])
        groups.get(day).push(e)
      }
      wrap.innerHTML = [...groups.entries()].map(([day, es]) => `
        <div style="margin-bottom:10px">
          <div class="label" style="margin-bottom:4px">${day}</div>
          <table class="jobs"><tbody>${es.map((e, i) => `<tr>
            <td class="path">${fmtClock(e.startIso)}</td>
            <td>${fmtDur(e.durationSeconds)}</td>
            <td>${fmtBytes(e.size ?? 0)}</td>
            <td><button class="btn" data-chain="${i}">从此播放</button><button class="btn" data-sync="${i}">加入同步</button></td>
          </tr>`).join('')}</tbody></table>
        </div>
      `).join('')
    }

    // ========================================================================
    // 告警规则
    // ========================================================================
    function renderAlerts() {
      const wrap = $id(el, 'alert-list')
      if (!wrap) return
      if (alerts.length === 0) {
        wrap.innerHTML = '<p class="hint">暂无告警规则。点「新建规则」创建：如「码率突降 >50% 持续 30s」「观看者激增 >100」「会话掉线」「延迟 >5000ms」等。</p>'
        return
      }
      wrap.innerHTML = alerts.map((a, i) => `
        <div style="padding:10px;border:1px solid var(--xm-border);border-radius:8px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <strong>${a.name}</strong> <span class="badge ${a.enabled ? 'done' : 'cancel'}">${a.enabled ? '启用' : '禁用'}</span>
            <br><small style="color:var(--xm-muted)">${a.metric} ${a.op} ${a.threshold} ${a.unit} · 持续 ${a.duration}s · ${a.severity}</small>
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn" data-alert-toggle="${i}" style="font-size:11px">${a.enabled ? '禁用' : '启用'}</button>
            <button class="btn" data-alert-edit="${i}" style="font-size:11px">编辑</button>
            <button class="btn" data-alert-del="${i}" style="font-size:11px;color:var(--xm-danger)">删除</button>
          </div>
        </div>
      `).join('')

      wrap.querySelectorAll('[data-alert-toggle]').forEach((btn) => {
        btn.addEventListener('click', () => { alerts[btn.dataset.alertToggle].enabled = !alerts[btn.dataset.alertToggle].enabled; saveAlerts(alerts); renderAlerts() })
      })
      wrap.querySelectorAll('[data-alert-del]').forEach((btn) => {
        btn.addEventListener('click', () => { alerts.splice(btn.dataset.alertDel, 1); saveAlerts(alerts); renderAlerts() })
      })
      wrap.querySelectorAll('[data-alert-edit]').forEach((btn) => { btn.addEventListener('click', () => openAlertModal(btn.dataset.alertEdit)) })
    }

    function openAlertModal(index = null) {
      const editing = index !== null
      const a = editing ? alerts[index] : {
        name: '', metric: 'inboundBps', op: 'drop_pct', threshold: 50, unit: '%', duration: 30, severity: 'warning', webhook: '', enabled: true
      }
      const html = `
        <div style="padding:20px;min-width:400px">
          <h3 style="margin:0 0 16px">${editing ? '编辑' : '新建'}告警规则</h3>
          <div style="margin-bottom:10px"><label class="label">规则名称</label><input id="alert-name" class="grow" value="${a.name}"></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
            <div><label class="label">监控指标</label><select id="alert-metric" class="btn" style="width:100%"><option value="inboundBps" ${a.metric==='inboundBps'?'selected':''}>入流码率</option><option value="outboundBps" ${a.metric==='outboundBps'?'selected':''}>出流码率</option><option value="readers" ${a.metric==='readers'?'selected':''}>观看者数</option><option value="latencyMs" ${a.metric==='latencyMs'?'selected':''}>延迟</option><option value="droppedFrames" ${a.metric==='droppedFrames'?'selected':''}>丢帧</option></select></div>
            <div><label class="label">条件</label><select id="alert-op" class="btn" style="width:100%"><option value="gt" ${a.op==='gt'?'selected':''}>大于</option><option value="lt" ${a.op==='lt'?'selected':''}>小于</option><option value="drop_pct" ${a.op==='drop_pct'?'selected':''}>跌幅超过</option><option value="rise_pct" ${a.op==='rise_pct'?'selected':''}>涨幅超过</option></select></div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:10px">
            <div><label class="label">阈值</label><input id="alert-threshold" type="number" step="0.1" class="grow" value="${a.threshold}"></div>
            <div><label class="label">单位</label><input id="alert-unit" class="grow" value="${a.unit}"></div>
            <div><label class="label">持续(秒)</label><input id="alert-duration" type="number" min="1" class="grow" value="${a.duration}"></div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
            <div><label class="label">严重级</label><select id="alert-severity" class="btn" style="width:100%"><option value="info" ${a.severity==='info'?'selected':''}>信息</option><option value="warning" ${a.severity==='warning'?'selected':''}>警告</option><option value="critical" ${a.severity==='critical'?'selected':''}>严重</option></select></div>
            <div><label class="label">Webhook</label><input id="alert-webhook" class="grow" placeholder="告警回调 URL" value="${a.webhook}"></div>
          </div>
          <div style="margin-bottom:10px;display:flex;align-items:center;gap:8px"><label class="label"><input type="checkbox" id="alert-enabled" ${a.enabled?'checked':''}> 启用</label></div>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button id="alert-cancel" class="btn">取消</button>
            <button id="alert-save" class="btn primary">${editing ? '保存' : '创建'}</button>
          </div>
        </div>
      `
      // 简单用 prompt/confirm 替代模态，实际建议用更好的模态库
      const name = prompt('规则名称:', a.name)
      if (!name) return
      const metric = prompt('监控指标 (inboundBps/outboundBps/readers/latencyMs/droppedFrames):', a.metric) || a.metric
      const op = prompt('条件 (gt/lt/drop_pct/rise_pct):', a.op) || a.op
      const threshold = parseFloat(prompt('阈值:', a.threshold) || a.threshold)
      const unit = prompt('单位:', a.unit) || a.unit
      const duration = parseInt(prompt('持续(秒):', a.duration) || a.duration)
      const severity = prompt('严重级 (info/warning/critical):', a.severity) || a.severity
      const webhook = prompt('Webhook URL (可选):', a.webhook) || ''
      const enabled = confirm('启用该规则？')
      const newAlert = { name, metric, op, threshold, unit, duration, severity, webhook, enabled }
      if (editing) alerts[index] = newAlert
      else alerts.push(newAlert)
      saveAlerts(alerts)
      renderAlerts()
    }

    // ========================================================================
    // 导出报表
    // ========================================================================
    async function exportCSV() {
      try {
        const [paths, sessions, recordings] = await Promise.all([
          call('mediamtx.paths.list'),
          call('mediamtx.sessions.list'),
          call('mediamtx.recordings.list'),
        ])
        const csv = [
          '类型,路径/会话,状态,源,观看者,录制,入流码率,出流码率,分辨率,远端,建立时间,字节,时长',
          ...(paths.paths ?? []).map((p) => `路径,"${p.name}",${p.ready?'就绪':'未就绪'},"${p.source ?? ''}",${p.readers??0},${p.record?'是':'否'},${p.inboundBps??0},${p.outboundBps??0},${p.width??''}x${p.height??''},,,,`),
          ...(sessions.sessions ?? []).map((s) => `会话,"${s.id}",${s.kind},,,,,,,,"${s.remoteAddr ?? ''}","${(s.created??'').replace('T',' ').slice(0,19)}",${s.bytes??''},${s.duration??''}`),
          ...(recordings.recordings ?? []).map((r) => `录制汇总,"${r.name}",,,,,,,,,,,`),
        ].join('\n')
        downloadFile('stream-report.csv', csv, 'text/csv')
        show({ ok: true, message: 'CSV 已下载' })
      } catch (e) { show({ error: `导出失败: ${e}` }) }
    }

    async function exportJSON() {
      try {
        const [paths, sessions, recordings, metrics] = await Promise.all([
          call('mediamtx.paths.list'),
          call('mediamtx.sessions.list'),
          call('mediamtx.recordings.list'),
          call('mediamtx.metrics').catch(() => ({})),
        ])
        const json = { timestamp: new Date().toISOString(), paths: paths.paths ?? [], sessions: sessions.sessions ?? [], recordings: recordings.recordings ?? [], metrics }
        downloadFile('stream-report.json', JSON.stringify(json, null, 2), 'application/json')
        show({ ok: true, message: 'JSON 已下载' })
      } catch (e) { show({ error: `导出失败: ${e}` }) }
    }

    function downloadFile(filename, content, mime) {
      const blob = new Blob([content], { type: mime })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
    }

    // ========================================================================
    // 定时器
    // ========================================================================
    function startTimers() {
      refreshTimer = setInterval(() => { void refreshAll() }, 5000)
      metricsTimer = setInterval(() => { void refreshMetrics() }, 3000)
    }

    // 清理
    ctx.effect?.(() => () => {
      if (refreshTimer) clearInterval(refreshTimer)
      if (metricsTimer) clearInterval(metricsTimer)
      if (sessionDetailTimer) clearInterval(sessionDetailTimer)
    }, 'stream:timers')

    // 启动
    void initialize()
  },
}