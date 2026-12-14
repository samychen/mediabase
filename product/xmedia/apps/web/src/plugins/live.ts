import { startWhep, nativeHlsSupported } from '../whep.js'
import { escHtml } from './lib/agent-md.js'
import { isHlsSupported, startHls, type HlsHandle } from './lib/hls.js'
import {
  ABR_LADDERS,
  BUILTIN_PRESETS,
  alignHeight,
  alignWidth,
  applyPreset,
  buildFilterComplex,
  buildPublishParams,
  clamp,
  fmtBitrate,
  genJobId,
  genPath,
  hasActiveWatermark,
  isLiveOutput,
  loadConfig,
  poolPathOf,
  resolveWatermarkImage,
  saveConfig,
  wait,
  type LiveConfig,
  type MtxStatus,
  type PublishStatus,
  type TranscodePreset,
  type ViewersInfo,
} from './lib/live-config.js'
import { diagnoseLiveError } from './lib/live-diagnose.js'
import { createLiveMonitor } from './lib/live-monitor.js'
import { createOverlayController } from './lib/live-overlay.js'
import { createRestreamController } from './lib/live-restream.js'
import {
  renderABRDetail,
  renderAuthPanel,
  renderPresetDetail,
  renderRecordPanel,
  renderRetryPanel,
  renderTranscodePanel,
  renderWatermarkPanel,
} from './lib/live-settings.js'
import { ensureLiveStudioStyles, fmtClock, type StudioEvent, type StudioEventKind } from './lib/live-studio.js'
import { adjustOverlayScore, buildOverlayDataPayload, resolveOverlayUrl } from './lib/overlay-state.js'
import { setVisibleInterval, type VisibleIntervalHandle } from './lib/visible-interval.js'
import type { UiPanelDef } from '../types.ts'

const plugin: UiPanelDef = {
  id: 'live',
  title: '实时转码推流',
  area: 'sidebar',
  group: '媒体面',
  order: 10,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8M12 18v3"/></svg>',

  mount(el, ctx) {
    ensureLiveStudioStyles()
    const { call, show } = ctx
    let cfg = loadConfig()

    let viewers: ViewersInfo | null = null
    let whep: { pc?: RTCPeerConnection; close: () => Promise<void> | void } | null = null
    let hlsHandle: HlsHandle | null = null
    let statusTimer: VisibleIntervalHandle | null = null
    let playbackError = ''
    let watchSeq = 0
    let currentJobId: string | null = null
    let currentJobKind: 'publish' | 'compose' | 'external' = 'publish'
    let currentMultiJobIds: string[] = []
    let loopIntent = false
    let wantPlaying = false
    let watchingBusy = false
    let autoRepublishBusy = false
    let consecutiveAutoRepublishFailures = 0
    let engineStale = false

    let studioEvents: StudioEvent[] = []
    let systemEvents: StudioEvent[] = []
    let lastMtxOnline: boolean | null = null
    let rightTab: 'overlay' | 'channels' | 'pool' | 'events' = 'overlay'
    let tlWindowMin: 10 | 30 = 10
    let lastPoolRows: PublishStatus[] = []
    let lastMtxPaths = new Set<string>()

    const $ = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    const renderHTML = (c: LiveConfig): string => `
      <div class="xm-studio">
        <div class="xm-st-topbar">
          <div class="xm-st-toprow">
            <div class="xm-st-input-group">
              <input id="input" list="live-presets" placeholder="本地文件、https://… 或 FFmpeg 设备 URI (v4l2/x11grab/avfoundation/gdigrab)" value="${escHtml(c.input)}">
              <button id="pick-file" class="btn" title="选择本地文件" style="white-space:nowrap">📁 选文件</button>
              <button id="srv-files-btn" class="btn" title="列出服务器媒体目录（XMEDIA_MEDIA_DIR）下的文件" style="white-space:nowrap">🗂 服务器文件</button>
              <datalist id="live-presets">
                <option value="/path/to/video.mp4">
                <option value="https://example.com/live.m3u8">
                <option value="rtsp://camera.local:554/stream">
                <option value="v4l2:/dev/video0">
                <option value="x11grab::0:0">
                <option value="avfoundation:0:0">
              </datalist>
            </div>
            <div class="xm-st-actions">
              <label class="label" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;cursor:pointer">
                <input id="loop" type="checkbox" ${c.loop ? 'checked' : ''}>循环推流
              </label>
              <label class="label" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;cursor:pointer" title="自动伴随推送 360p 代理流到 <path>_proxy，供导播台低带宽多画面监看">
                <input id="live-auto-proxy" type="checkbox" ${c.autoProxy ? 'checked' : ''}>代理流 (_proxy)
              </label>
              <button id="go" class="btn primary" style="padding:7px 18px;font-size:13.5px">▶ 开播</button>
              <button id="stop" class="btn danger" style="display:none;padding:7px 16px">■ 停播</button>
              <button id="hls" class="btn">HLS 回退</button>
              <button id="studio-settings-btn" type="button" class="btn">⚙ 高级设置</button>
            </div>
          </div>

          <div class="xm-st-subrow">
            <span class="label">快捷预设</span>
            <button type="button" class="xm-chip ${c.transcodeMode === 'preset' && c.selectedPreset === '720p' && !c.loop ? 'active' : ''}" data-quick-preset="smooth">🚀 直播流畅 (720p)</button>
            <button type="button" class="xm-chip ${c.transcodeMode === 'preset' && c.selectedPreset === '1080p' && c.record.enabled ? 'active' : ''}" data-quick-preset="hd-rec">🎬 高清录制 (1080p)</button>
            <button type="button" class="xm-chip ${c.transcodeMode === 'preset' && c.selectedPreset === '4k-hevc' ? 'active' : ''}" data-quick-preset="uhd-4k">✨ 4K 超清 (2160p HEVC)</button>
            <button type="button" class="xm-chip ${c.transcodeMode === 'preset' && c.selectedPreset === '480p' && c.loop ? 'active' : ''}" data-quick-preset="loop-test">🔁 循环压测 (480p)</button>
            <span class="xm-st-mtx">
              <span id="mtx-badge" class="badge pause" title="MediaMTX 流服务状态">流服务检测中…</span>
              <button id="mtx-start" class="btn" style="display:none;padding:3px 10px;font-size:12px">启动流服务</button>
              <button id="mtx-check" class="btn" style="padding:3px 10px;font-size:12px">检测</button>
              <span id="mtx-detail" class="label" style="font-size:11.5px"></span>
            </span>
          </div>
        </div>

        <div class="xm-st-grid">
          <div class="xm-st-col-left">
            <div class="xm-st-stage">
              <div class="xm-st-hud-top">
                <div class="xm-st-hud-left">
                  <span id="live-badge" class="badge cancel">未开播</span>
                  <span id="live-codec" class="badge pause" style="display:none"></span>
                  <span id="live-metric" class="xm-st-pill-dark"></span>
                </div>
                <div class="xm-st-hud-right">
                  <button id="live-vision-diag" class="cp-diag-btn" type="button" title="让 AI Copilot 截屏查看当前画面并排查黑屏/卡顿/异常">🔍 AI 看图诊断</button>
                  <button id="live-ai-diag" class="cp-diag-btn" type="button" style="display:none" title="让 AI Copilot 自动检查流服务与推流日志">✨ 问 AI 诊断</button>
                </div>
              </div>
              <video id="video" controls autoplay playsinline muted></video>
              <div class="xm-st-stage-foot">
                <div class="bar"><i id="live-progress"></i></div>
                <div class="xm-st-stage-meta">
                  <div id="player-state" class="hint" style="margin:0;flex:1 1 240px">点「开播」后将自动等待首帧并接通画面</div>
                </div>
                <div id="live-fix-bar" class="xm-fix-bar"></div>
              </div>
            </div>

            <div class="xm-st-modebar">
              <button type="button" id="studio-ov-quick-toggle" class="xm-st-icon-toggle ${c.overlay.enabled && c.overlay.visible ? 'active' : ''}" title="快捷切换透明包装图层显隐">🎭</button>
              <div class="xm-st-segmented">
                <button type="button" class="xm-st-seg-btn active" data-studio-mode="live">📺 直播画面</button>
                <button type="button" class="xm-st-seg-btn" data-studio-mode="monitor">📊 监控大盘</button>
                <button type="button" class="xm-st-seg-btn" data-studio-mode="urls">🔗 推流地址</button>
                <button type="button" class="xm-st-seg-btn" data-studio-mode="tips">💡 排查</button>
              </div>
              <button type="button" class="btn" data-studio-jump="stream" title="查看各路径录制文件与回放窗口" style="margin-left:auto;white-space:nowrap">📹 录制管理</button>
            </div>

            <div id="studio-pane-monitor" class="xm-st-subpane" style="display:none">
              <div class="row" style="gap:12px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
                <label class="row" style="gap:6px;align-items:center"><input id="mon-enabled" type="checkbox" ${c.monitor.enabled ? 'checked' : ''}> 启用实时监控</label>
                <label class="row" style="gap:6px;align-items:center"><span class="label">采样间隔</span><input id="mon-interval" type="number" min="500" max="10000" step="500" value="${c.monitor.interval}" style="width:100px"> 毫秒</label>
              </div>
              <div id="charts" style="display:${c.monitor.enabled ? 'grid' : 'none'};grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px"></div>
            </div>

            <div id="studio-pane-urls" class="xm-st-subpane" style="display:none">
              <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px;flex-wrap:wrap;gap:6px">
                <strong style="font-size:13px">推流与播放地址（含 SRT 远程回传）</strong>
                <div class="row" style="gap:6px;flex-wrap:wrap">
                  <button id="copy" class="btn">复制 WHEP</button>
                  <button id="copy-srt-pub" class="btn">复制 SRT 推流</button>
                  <button id="copy-srt-read" class="btn">复制 SRT 拉流</button>
                </div>
              </div>
              <div id="urls" style="font-family:var(--xm-mono);font-size:11.5px;color:var(--st-muted);word-break:break-all;white-space:pre-wrap">观看地址读取中…</div>
            </div>

            <div id="studio-pane-tips" class="xm-st-subpane" style="display:none">
              <p class="hint" style="margin:0">
                实时推流<strong>默认重新编码（libx264）</strong>，保证规律关键帧。
                有限片源按实时配速推完会断开推流；<strong>默认不循环</strong>，勾选「循环推流」后才会自动重新发布并重连。
                HLS 回退已接入 <code>hls.js</code>，Chrome / Firefox / Safari 均可播放。
              </p>
            </div>

            <div class="xm-st-sources">
              <div id="studio-stream-pills" class="xm-st-source-list">
                <span class="xm-st-src-pill active"><span class="xm-st-dot"></span>主画面（未开播）</span>
              </div>
              <button type="button" id="studio-refresh-pool" class="btn" title="刷新多流池" style="padding:4px 10px">↻</button>
            </div>
          </div>

          <div class="xm-st-card">
            <div class="xm-st-card-head">
              <span class="xm-st-card-title">Timeline</span>
              <div class="row" style="gap:4px">
                <button type="button" id="studio-tl-10m" class="btn primary" style="padding:3px 9px;font-size:11px">10m</button>
                <button type="button" id="studio-tl-30m" class="btn" style="padding:3px 9px;font-size:11px">30m</button>
                <button type="button" id="studio-tl-clear" class="btn" style="padding:3px 9px;font-size:11px" title="清空时间线">清空</button>
              </div>
            </div>
            <div class="xm-tl-body">
              <div class="xm-tl-canvas">
                <div class="xm-tl-now-row">
                  <span class="xm-tl-now-orb"></span>
                  <span id="studio-tl-clock" class="xm-tl-time-pill">--:--:--</span>
                  <span class="xm-tl-live-pill">LIVE</span>
                </div>
                <div id="studio-tl-axis" class="xm-tl-axis"></div>
              </div>
              <div class="xm-tl-tags">
                <button type="button" class="xm-tl-tag-btn" data-tl-action="blue+1">🔵 蓝方 +1</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="red+1">🔴 红方 +1</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="toggle-vis">👁 显隐包装</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="push-data">⚡ 热更新</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="play-anim">▶ 进场</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="stop-anim">⏹ 退场</button>
                <button type="button" class="xm-tl-tag-btn" data-tl-action="bookmark">⭐ 打点</button>
                <button type="button" id="studio-rec-pill" class="xm-tl-tag-btn ${c.record.enabled ? 'active' : ''}" data-tl-action="toggle-rec">● Rec</button>
              </div>
            </div>
          </div>

          <div class="xm-st-card xm-st-col-right">
            <div class="xm-st-card-head">
              <div class="xm-st-segmented">
                <button type="button" class="xm-st-seg-btn active" data-right-tab="overlay">🎭 包装</button>
                <button type="button" class="xm-st-seg-btn" data-right-tab="channels">🚀 推流渠道</button>
                <button type="button" class="xm-st-seg-btn" data-right-tab="pool">📡 多流池</button>
                <button type="button" class="xm-st-seg-btn" data-right-tab="events">🕒 事件</button>
              </div>
              <span id="studio-right-count" class="xm-st-count">0</span>
            </div>
            <div class="xm-st-right-body">
              <div id="studio-tab-overlay">
                <div id="overlay-panel"></div>
              </div>
              <div id="studio-tab-channels" style="display:none">
                <div id="channels-panel"></div>
              </div>
              <div id="studio-tab-pool" style="display:none">
                <div id="pool-body"><div class="hint" style="padding:12px">读取中…</div></div>
              </div>
              <div id="studio-tab-events" style="display:none">
                <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
                  <span class="hint" style="margin:0;font-size:11.5px">引擎任务、流服务与传输异常日志</span>
                  <button type="button" id="studio-events-clear" class="btn" style="padding:3px 9px;font-size:11px">清空</button>
                </div>
                <div id="studio-events-list"></div>
              </div>
            </div>
          </div>
        </div>

        <div id="studio-settings-drawer" class="xm-st-drawer-backdrop">
          <div class="xm-st-drawer">
            <div class="xm-st-drawer-head">
              <strong style="font-size:15px">⚙ 高级设置 · 转码 / 水印 / 鉴权 / 录制 / 重试</strong>
              <button type="button" id="studio-settings-close" class="btn">✕</button>
            </div>
            <div class="xm-st-drawer-body">
              <div class="panel">
                <div class="row" style="gap:8px;align-items:center;margin-bottom:10px">
                  <label class="label" for="path">自定义流路径</label>
                  <input id="path" style="min-width:220px;flex:1" size="24" placeholder="留空自动生成（多路必填不同）" value="${escHtml(c.path)}">
                </div>
                <div id="transcode-panel"></div>
              </div>
              <details class="panel" open>
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🖼 水印/Logo 叠加</summary>
                <div id="watermark-panel" style="margin-top:12px"></div>
              </details>
              <details class="panel">
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🔐 推流鉴权/防盗链</summary>
                <div id="auth-panel" style="margin-top:12px"></div>
              </details>
              <details class="panel">
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">💾 录制配置</summary>
                <div id="record-panel" style="margin-top:12px"></div>
              </details>
              <details class="panel">
                <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🔁 失败重试与告警</summary>
                <div id="retry-panel" style="margin-top:12px"></div>
              </details>
            </div>
          </div>
        </div>
      </div>
    `

    const renderTimeline = (): void => {
      const axis = el.querySelector('#studio-tl-axis')
      if (!axis) return
      const cutoff = Date.now() - tlWindowMin * 60_000
      const visible = studioEvents.filter((ev) => ev.ts >= cutoff).slice(0, 30)
      if (visible.length === 0) {
        axis.innerHTML = '<div class="hint" style="font-size:11.5px;padding:6px 4px">暂无时间线事件 —— 开播、加分、热更新或点击下方快捷标签即可打点</div>'
        return
      }
      axis.innerHTML = visible.map((ev) => `
        <div class="xm-tl-node ${ev.kind}" data-tl-id="${ev.id}">
          <div class="xm-tl-node-head">
            <span>${escHtml(ev.title)}</span>
            <span class="xm-tl-node-time">${fmtClock(ev.ts)}</span>
          </div>
          ${ev.detail ? `<div class="xm-tl-node-sub">${escHtml(ev.detail)}</div>` : ''}
        </div>
      `).join('')
    }

    const renderEventsList = (): void => {
      const list = el.querySelector('#studio-events-list')
      if (!list) return
      if (systemEvents.length === 0) {
        list.innerHTML = '<div class="hint" style="padding:12px">暂无系统事件记录</div>'
        return
      }
      list.innerHTML = systemEvents.slice(0, 60).map((ev) => `
        <div class="xm-clip-card">
          <div class="xm-clip-main">
            <div class="xm-clip-badges">
              <span class="xm-clip-tag kind-${ev.kind}">${escHtml(ev.tag)}</span>
              <span class="xm-clip-meta">${fmtClock(ev.ts)}</span>
            </div>
            <div class="xm-clip-title">${escHtml(ev.title)}</div>
            ${ev.detail ? `<div class="xm-clip-meta">${escHtml(ev.detail)}</div>` : ''}
          </div>
        </div>
      `).join('')
    }

    const pushStudioEvent = (kind: StudioEventKind, tag: string, title: string, detail = ''): void => {
      studioEvents.unshift({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
        kind,
        tag,
        title,
        detail,
      })
      if (studioEvents.length > 100) studioEvents = studioEvents.slice(0, 100)
      renderTimeline()
    }

    const pushSystemEvent = (kind: StudioEventKind, tag: string, title: string, detail = ''): void => {
      systemEvents.unshift({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
        kind,
        tag,
        title,
        detail,
      })
      if (systemEvents.length > 100) systemEvents = systemEvents.slice(0, 100)
      renderEventsList()
      updateRightCount()
    }

    const renderFixBar = (text: string, isError: boolean): void => {
      const bar = el.querySelector<HTMLElement>('#live-fix-bar')
      if (!bar) return
      if (!isError) {
        bar.classList.remove('show')
        bar.innerHTML = ''
        return
      }
      const diag = diagnoseLiveError(text, { loopEnabled: loopIntent })
      if (!diag) {
        bar.classList.remove('show')
        bar.innerHTML = ''
        return
      }
      bar.innerHTML = `<span>${diag.summary}</span>` +
        diag.actions.map((a) => `<button type="button" class="btn" data-live-fix="${a.id}">${a.label}</button>`).join('')
      bar.classList.add('show')
    }

    const note = (text: string, isError: boolean): void => {
      playbackError = isError ? text : ''
      const elState = el.querySelector<HTMLElement>('#player-state')
      if (elState) { elState.textContent = text; elState.style.color = isError ? 'var(--xm-danger)' : '' }
      const diagBtn = el.querySelector<HTMLElement>('#live-ai-diag')
      if (diagBtn) diagBtn.style.display = isError ? '' : 'none'
      renderFixBar(text, isError)
      if (isError && text) pushSystemEvent('error', 'ERROR', text, viewers?.path || '')
    }

    const renderUrls = (): void => {
      if (!viewers) { $('urls').textContent = '观看地址读取中…'; return }
      const lines = [
        `RTMP 推流  ${viewers.publish ?? ''}`,
        `WHEP 观看  ${viewers.whep ?? ''}`,
        `HLS  观看  ${viewers.hls ?? ''}`,
      ]
      if (viewers.srtPublish) lines.push(`SRT  推流  ${viewers.srtPublish}`)
      if (viewers.srtRead) lines.push(`SRT  拉流  ${viewers.srtRead}`)
      $('urls').textContent = lines.join('\n')
    }

    const refreshViewers = async (): Promise<unknown> => {
      const value = await call<ViewersInfo>('xmedia.publish.viewers', viewers?.path ? { path: viewers.path } : {})
      if (value && !value.error) { viewers = value; renderUrls() }
      return value
    }

    const overlayCtrl = createOverlayController({
      el,
      call,
      getConfig: () => cfg,
      setConfig: (next) => { cfg = next },
      saveConfig,
      getJobInfo: () => ({ jobId: currentJobId, kind: currentJobKind }),
      pushStudioEvent,
      note,
    })

    const monitor = createLiveMonitor({
      el,
      call,
      getConfig: () => cfg,
      getWhep: () => whep,
      getHlsHandle: () => hlsHandle,
      activeView: ctx.activeView,
    })

    let restreamCtrl!: ReturnType<typeof createRestreamController>

    const updateRightCount = (): void => {
      const cnt = el.querySelector('#studio-right-count')
      if (!cnt) return
      if (rightTab === 'channels') cnt.textContent = `${restreamCtrl.getActiveCount()}/${restreamCtrl.getTotalCount()}`
      else if (rightTab === 'pool') cnt.textContent = String(lastPoolRows.length)
      else if (rightTab === 'events') cnt.textContent = String(systemEvents.length)
      else cnt.textContent = cfg.overlay.enabled ? (cfg.overlay.visible ? 'ON' : 'HIDE') : 'OFF'
    }

    const renderStreamPills = (): void => {
      const host = el.querySelector('#studio-stream-pills')
      if (!host) return
      const byPath = new Map<string, { r: PublishStatus; p: string }>()
      for (const r of lastPoolRows) {
        const p = poolPathOf(r)
        if (p === '—') continue
        if (!r.running && !lastMtxPaths.has(p)) continue
        const existing = byPath.get(p)
        if (!existing || (r.running && !existing.r.running)) {
          byPath.set(p, { r, p })
        }
      }
      const pillRows = Array.from(byPath.values()).sort((a, b) => Number(b.r.running === true) - Number(a.r.running === true))
      if (pillRows.length === 0) {
        host.innerHTML = '<span class="xm-st-src-pill active"><span class="xm-st-dot"></span>主画面（未开播）</span>'
        return
      }
      host.innerHTML = pillRows.map(({ r, p }) => {
        const jid = String(r.jobId ?? '')
        const jobKind = r.kind === 'compose' ? 'compose' : r.kind === 'external' ? 'external' : 'publish'
        const active = (currentJobId ? jid === currentJobId : false) || viewers?.path === p
        const dotCls = r.running ? 'live' : ''
        const title = r.running ? '直播中' : (r.done && !r.ok ? '已失败' : '未就绪')
        return `<button type="button" class="xm-st-src-pill ${active ? 'active' : ''}" data-stream-path="${escHtml(p)}" data-stream-job="${escHtml(jid)}" data-stream-kind="${jobKind}" data-stream-running="${r.running ? '1' : '0'}" title="${title}"><span class="xm-st-dot ${dotCls}"></span>${escHtml(p)}</button>`
      }).join('')
    }

    const renderPool = (rows: PublishStatus[] | { error?: unknown }): void => {
      const body = $('pool-body')
      if (!Array.isArray(rows)) {
        lastPoolRows = []
        renderStreamPills()
        body.innerHTML = `<div class="hint" style="padding:12px;color:var(--st-red)">任务池读取失败：${escHtml(JSON.stringify(rows?.error ?? rows))}</div>`
        return
      }
      lastPoolRows = rows
      restreamCtrl.syncPoolRows(rows)
      renderStreamPills()
      updateRightCount()
      if (rows.length === 0) { body.innerHTML = '<div class="hint" style="padding:12px;text-align:center">暂无任务 —— 点「开播」推一路</div>'; return }
      body.innerHTML = rows.map((r) => {
        const path = poolPathOf(r)
        const jobKind = r.kind === 'compose' ? 'compose' : r.kind === 'external' ? 'external' : 'publish'
        const state = r.running ? (r.paused ? '已暂停' : '直播中') : jobKind === 'external' ? '未就绪' : r.done ? (r.ok ? '已完成' : '失败') : '空闲'
        const kind = r.running ? (r.paused ? 'pause' : 'done') : r.done ? (r.ok ? 'done' : 'fail') : 'cancel'
        const job = String(r.jobId ?? '')
        const short = job.length > 12 ? job.slice(0, 12) + '…' : job
        const inputName = (r.input ?? '').split('/').pop() ?? ''
        let modeLabel = jobKind === 'compose' ? '包装合成' : jobKind === 'external' ? (r.running ? '在线接管' : '流配置') : '单路'
        if (r._abrIndex !== undefined) modeLabel = `ABR-${r._abrIndex + 1}`
        else if (r._isAbrChild) modeLabel = 'ABR子任务'
        const progressText = r.running
          ? (jobKind === 'compose' && typeof r.framesEncoded === 'number' ? `${r.framesEncoded} 帧` : jobKind === 'external' ? `观看 ${r._mtxReaders ?? 0}` : `${r.progress ?? 0}%`)
          : (r.done ? (r.ok ? '已完成' : '失败') : '')
        const specParts = [
          r.videoBitrate ? fmtBitrate(r.videoBitrate) : '',
          r.width && r.height ? `${r.width}×${r.height}` : '',
          r.fps ? `${r.fps}fps` : '',
        ].filter(Boolean)
        const specText = specParts.length ? specParts.join(' · ') : (jobKind === 'external' ? 'MediaMTX 在线流' : '默认参数')
        const isCurrent = currentJobId === job || (jobKind === 'external' && viewers?.path === path)
        return `
          <div class="xm-clip-card" style="flex-direction:column;align-items:stretch;gap:6px">
            <div class="row" style="justify-content:space-between;align-items:center;gap:6px;flex-wrap:nowrap">
              <div class="xm-clip-badges" style="margin:0;flex-wrap:nowrap">
                <span class="badge ${kind}" style="white-space:nowrap">${state}</span>
                <span class="badge pause" style="white-space:nowrap">${modeLabel}</span>
                ${isCurrent ? '<span class="xm-clip-tag" style="white-space:nowrap">当前</span>' : ''}
              </div>
              ${progressText ? `<span class="xm-clip-meta" style="margin:0;white-space:nowrap">${escHtml(progressText)}</span>` : ''}
            </div>
            <div class="xm-clip-title" style="font-family:var(--xm-mono);font-size:12px;word-break:break-all">${escHtml(path)}</div>
            <div class="xm-clip-meta" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml((inputName ? inputName + ' · ' : '') + job)}">${escHtml(inputName || short)} · ${escHtml(specText)}</div>
            ${r.error ? `<div style="font-size:11px;color:var(--st-red);word-break:break-word">⚠ ${escHtml(String(r.error))}</div>` : ''}
            <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
              <button type="button" class="btn ${isCurrent ? 'primary' : ''}" style="white-space:nowrap" data-pool-watch="${escHtml(path)}" data-pool-job="${escHtml(job)}" data-pool-kind="${jobKind}" title="把这一路接到上方画面">▶ 观看</button>
              ${r.running ? `<button type="button" class="btn danger" style="white-space:nowrap" data-pool-stop="${escHtml(job)}" data-pool-kind="${jobKind}" data-pool-path="${escHtml(path)}">■ 停播</button>` : ''}
              ${(!r.running && ((r.done && !r.ok) || r.error)) ? `<button type="button" class="btn cp-diag-btn" style="white-space:nowrap" data-pool-diag="${escHtml(job)}" data-pool-path="${escHtml(path)}" data-pool-err="${escHtml(String(r.error ?? '任务失败'))}">✨ 诊断</button>` : ''}
              <span class="xm-clip-meta" style="margin:0 0 0 auto;font-size:10.5px;white-space:nowrap" title="${escHtml(job)}">${escHtml(short)}</span>
            </div>
          </div>
        `
      }).join('')
    }

    const refreshPool = async (): Promise<void> => {
      try {
        const [pubRes, compRes, evRes, mtxRes] = await Promise.allSettled([
          call<PublishStatus[]>('xmedia.publish.jobs'),
          call<PublishStatus[]>('xmedia.compose.jobs'),
          call<Array<{ type?: string; jobId?: string; ok?: boolean; error?: string }>>('xmedia.events'),
          lastMtxOnline === true
            ? call<{ paths?: Array<{ name: string; ready?: boolean; source?: string | null; readers?: number; record?: boolean }> }>('mediamtx.paths.list')
            : Promise.resolve({ paths: [] }),
        ])
        if (evRes.status === 'fulfilled' && Array.isArray(evRes.value)) {
          for (const ev of evRes.value) {
            if (ev.type === 'PublishDone' || ev.type === 'ComposeDone') {
              const ok = ev.ok === true
              const label = ev.type === 'ComposeDone' ? '合成任务结束' : '推流任务结束'
              pushSystemEvent(ok ? 'live' : 'error', ev.type === 'ComposeDone' ? 'COMPOSE' : 'PUBLISH', label, ev.error || (ev.jobId ?? ''))
            } else if (ev.type === 'PublishPaused') {
              pushSystemEvent('live', 'PUBLISH', '推流任务已暂停', ev.jobId ?? '')
            } else if (ev.type === 'PublishResumed') {
              pushSystemEvent('live', 'PUBLISH', '推流任务已恢复', ev.jobId ?? '')
            }
          }
        }
        if (pubRes.status === 'rejected' && compRes.status === 'rejected' && mtxRes.status === 'rejected') {
          const msg = pubRes.reason instanceof Error ? pubRes.reason.message : String(pubRes.reason)
          renderPool({ error: msg })
          return
        }
        const pubRows = pubRes.status === 'fulfilled' && Array.isArray(pubRes.value)
          ? pubRes.value
              .filter((r) => isLiveOutput(r.output))
              .map((r) => ({ ...r, kind: 'publish' as const }))
          : []
        const compRows = compRes.status === 'fulfilled' && Array.isArray(compRes.value)
          ? compRes.value.map((r) => ({ ...r, kind: 'compose' as const }))
          : []
        const engineKnownPaths = new Set(
          [...pubRows, ...compRows]
            .map((r) => poolPathOf(r))
            .filter((p) => p !== '—'),
        )
        const mtxPaths = mtxRes.status === 'fulfilled' && Array.isArray(mtxRes.value?.paths) ? mtxRes.value.paths : []
        lastMtxPaths = new Set(mtxPaths.map((p) => p.name).filter((n): n is string => Boolean(n)))
        const extRows: PublishStatus[] = mtxPaths
          .filter((p) => p.name && !engineKnownPaths.has(p.name))
          .map((p) => ({
            kind: 'external' as const,
            jobId: `mtx:${p.name}`,
            running: p.ready === true,
            done: false,
            ok: p.ready === true,
            input: p.source || (p.ready === true ? 'MediaMTX 在线流' : '未就绪路径'),
            output: `rtmp://127.0.0.1:1935/${p.name}`,
            viewers: { path: p.name },
            _mtxReaders: p.readers ?? 0,
            _mtxRecord: p.record === true,
          }))
        renderPool([...pubRows, ...compRows, ...extRows])
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        renderPool({ error: msg })
      }
    }

    restreamCtrl = createRestreamController({
      el,
      call,
      getViewers: () => viewers,
      refreshViewers,
      pushSystemEvent,
      refreshPool,
      updateRightCount,
      note,
    })

    el.innerHTML = renderHTML(cfg)
    renderTranscodePanel(el, cfg)
    overlayCtrl.renderOverlayPanel(cfg)
    restreamCtrl.renderChannelsPanel()
    renderWatermarkPanel(el, cfg)
    renderAuthPanel(el, cfg)
    renderRecordPanel(el, cfg)
    renderRetryPanel(el, cfg)

    const askVisionDiagnose = (): void => {
      const curPath = el.querySelector<HTMLInputElement>('#path')?.value?.trim() || viewers?.path || '未指定'
      const curInput = el.querySelector<HTMLInputElement>('#input')?.value?.trim() || '未指定'
      ctx.askCopilot?.(`请先用 Cua 截图查看当前直播台视频画面，帮我视觉排查是否存在黑屏、绿屏、花屏、卡顿或报错提示，并结合流服务与推流状态给出修复建议：
- 当前状态：${playbackError || el.querySelector('#player-state')?.textContent || '未知'}
- 流路径：${curPath}
- 输入源：${curInput}`, true)
    }

    el.querySelector<HTMLButtonElement>('#live-ai-diag')?.addEventListener('click', () => {
      if (!playbackError) return
      const curPath = el.querySelector<HTMLInputElement>('#path')?.value?.trim() || viewers?.path || '未指定'
      const curInput = el.querySelector<HTMLInputElement>('#input')?.value?.trim() || '未指定'
      ctx.askCopilot?.(`实时推流/播放出现异常，请帮我排查原因并给出修复方案：
- 报错信息：${playbackError}
- 流路径：${curPath}
- 输入源：${curInput}`, true)
    })
    el.querySelector<HTMLButtonElement>('#live-vision-diag')?.addEventListener('click', askVisionDiagnose)
    el.querySelector<HTMLElement>('#live-fix-bar')?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-live-fix]')
      const action = btn?.dataset.liveFix
      if (!action) return
      if (action === 'restart-mtx') {
        void (async () => {
          await call('mediamtx.start')
          await goLive()
        })()
      } else if (action === 'enable-loop-go') {
        const loopEl = $<HTMLInputElement>('loop')
        loopEl.checked = true
        cfg.loop = true
        loopIntent = true
        saveConfig(cfg)
        void goLive()
      } else if (action === 'retry-go') {
        void goLive()
      } else if (action === 'switch-hls') {
        watchHls()
      } else if (action === 'ai-vision') {
        askVisionDiagnose()
      }
    })

    const freshVideo = (): HTMLVideoElement => {
      const old = el.querySelector('#video')!
      const video = document.createElement('video')
      video.id = 'video'
      video.controls = true
      video.autoplay = true
      video.playsInline = true
      video.muted = true
      video.style.cssText = 'width:100%;aspect-ratio:16/9;background:#000'
      old.replaceWith(video)
      return video
    }

    const stopViewer = (): void => {
      if (whep) { void whep.close(); whep = null }
      if (hlsHandle) { hlsHandle.dispose(); hlsHandle = null }
      monitor.resetStats()
      const v = el.querySelector<HTMLVideoElement>('#video')
      if (v) { v.srcObject = null; v.removeAttribute('src'); v.load() }
      note('已停止观看', false)
    }

    const hasDecodableVideo = (video: HTMLVideoElement | null): boolean =>
      !!video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0

    const waitForFrames = async (
      video: HTMLVideoElement | null,
      timeoutMs: number,
      stillActive: () => boolean,
    ): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline && stillActive()) {
        if (hasDecodableVideo(video)) return true
        await wait(250)
      }
      return hasDecodableVideo(video)
    }

    const jobParam = (): Record<string, unknown> => (currentJobId ? { jobId: currentJobId } : {})

    const syncLoopIntent = (): void => {
      loopIntent = el.querySelector<HTMLInputElement>('#loop')?.checked ?? false
    }

    const checkEngineStale = async (): Promise<void> => {
      try {
        const state = await call<{ binaryStale?: boolean }>('xmedia.engine.state')
        engineStale = state?.binaryStale === true
      } catch {
        engineStale = false
      }
    }

    const renderMtx = (s: MtxStatus | null): void => {
      const badge = $('mtx-badge')
      if (!s) { lastMtxOnline = false; badge.className = 'badge fail'; badge.textContent = '流服务状态未知'; $('mtx-start').style.display = ''; return }
      const nextOnline = s.online === true
      if (lastMtxOnline !== null ? nextOnline !== lastMtxOnline : !nextOnline) {
        pushSystemEvent(nextOnline ? 'live' : 'error', 'MTX', nextOnline ? 'MediaMTX 流服务已就绪' : 'MediaMTX 流服务未运行', s.api ?? '')
      }
      lastMtxOnline = nextOnline
      badge.className = s.online ? 'badge run' : 'badge cancel'
      badge.textContent = s.online ? (s.managed ? '流服务运行中' : '流服务运行中（外部）') : '流服务未运行'
      $('mtx-start').style.display = s.online ? 'none' : ''
      const detail = s.online ? `${s.api ?? ''}${s.pid ? ' · PID ' + s.pid : ''}` : (s.error || `未检测到服务：${s.api ?? ''}`)
      $('mtx-detail').textContent = engineStale ? `${detail} · ⚠ bridge 已重建，请重启宿主服务后再开播` : detail
      $('mtx-detail').style.color = engineStale ? 'var(--xm-danger)' : ''
    }

    const checkMtx = async (): Promise<MtxStatus | null> => {
      await checkEngineStale()
      try {
        const value = await call<{ status?: MtxStatus }>('mediamtx.status')
        renderMtx(value?.status ?? null)
        return value?.status ?? null
      } catch (e) {
        renderMtx(null)
        const msg = e instanceof Error ? e.message : String(e)
        $('mtx-detail').textContent = msg.slice(0, 120)
        return null
      }
    }

    async function startPublish(isAbrChild = false, abrPreset: TranscodePreset | null = null): Promise<PublishStatus & { error?: unknown }> {
      await checkEngineStale()
      if (engineStale) {
        const error = '引擎程序已重建但宿主仍在运行旧 bridge，请重启宿主服务后再开播'
        note(error, true)
        show({ error })
        return { error }
      }
      const input = $<HTMLInputElement>('input').value.trim()
      if (!input) { show({ error: '请输入输入源' }); return { error: '请输入输入源' } }

      const jobId = genJobId()
      const basePath = $<HTMLInputElement>('path').value.trim() || genPath()
      const path = isAbrChild && abrPreset ? `${basePath}_${abrPreset.id}` : basePath
      const params = buildPublishParams(cfg, { input, jobId, path })

      if (isAbrChild && abrPreset) {
        params.videoCodec = abrPreset.videoCodec
        params.audioCodec = abrPreset.audioCodec
        params.videoBitrate = abrPreset.videoBitrate || undefined
        params.width = alignWidth(abrPreset.width) || undefined
        params.height = alignHeight(abrPreset.height) || undefined
        params.fps = abrPreset.fps || undefined
        params.gop = abrPreset.gop || undefined
        params.profile = abrPreset.profile || undefined
        params.filterComplex = buildFilterComplex(cfg, abrPreset.width, abrPreset.height, abrPreset.fps)
        if (params.filterComplex && hasActiveWatermark(cfg.watermark)) {
          const wmImg = resolveWatermarkImage(cfg.watermark)
          if (wmImg) params.watermarkImage = wmImg
        }
      }

      let result: PublishStatus
      if (!isAbrChild && cfg.overlay.enabled) {
        const overlayUrl = resolveOverlayUrl(cfg.overlay, window.location.origin)
        if (!overlayUrl) {
          const error = '已启用外部包装模式，但未填写包装页面 URL'
          note(error, true)
          show({ error })
          return { error }
        }
        currentJobKind = 'compose'
        result = await call<PublishStatus>('xmedia.compose.start', {
          input,
          overlayUrl,
          jobId,
          path,
          width: params.width ?? 1280,
          height: params.height ?? 720,
          fps: params.fps ?? 30,
          gop: params.gop ?? 60,
          bitrateKbps: Number(params.videoBitrate) || 2500,
          videoCodec: typeof params.videoCodec === 'string' ? params.videoCodec : undefined,
          overlayVisible: cfg.overlay.visible,
          data: buildOverlayDataPayload(cfg.overlay),
          ...(cfg.record.enabled ? {
            record: true,
            recordFormat: cfg.record.format,
            recordSegmentDuration: cfg.record.segmentDuration,
            recordMaxDuration: cfg.record.maxDuration || undefined,
          } : {}),
          ...(cfg.record.backupEnabled && cfg.record.backupOut?.trim() ? {
            backupOut: cfg.record.backupOut.trim(),
          } : {}),
        })
      } else {
        if (!isAbrChild) currentJobKind = 'publish'
        result = await call<PublishStatus>('xmedia.publish.start', params)
      }
      if (result && !result.error && result.jobId) {
        if (!isAbrChild) {
          currentJobId = result.jobId
          if (result.viewers) {
            viewers = result.viewers
            renderUrls()
          }
        } else {
          currentMultiJobIds.push(result.jobId)
        }
      }
      show(result)
      return result as PublishStatus & { error?: unknown }
    }

    function playHls(text: string, isError: boolean, _keepLoop = false): void {
      watchSeq += 1
      if (whep) { void whep.close(); whep = null }
      if (hlsHandle) { hlsHandle.dispose(); hlsHandle = null }
      note(text, isError)
      pushSystemEvent('live', 'HLS', '切换至 HLS 播放', viewers?.path || '')
      const video = freshVideo()
      if (!viewers?.hls) { note('HLS 地址尚未就绪', true); return }
      hlsHandle = startHls(viewers.hls, video, (err) => {
        note(`HLS 加载失败: ${err}`, true)
      })
    }

    function watchHls(): void {
      if (!viewers) { note('观看地址尚未就绪', true); return }
      wantPlaying = true
      stopViewer()
      if (!isHlsSupported()) { note('此浏览器不支持 HLS 播放', true); return }
      playHls(`HLS 播放（hls.js / 原生，延迟高于 WHEP）· ${viewers.hls ?? ''} · 若提示无流，请先重新「开播」`, false)
    }

    async function ensurePublishing(): Promise<{ running: boolean; reason?: string; auto?: boolean }> {
      const statusVerb = currentJobKind === 'compose' ? 'xmedia.compose.status' : 'xmedia.publish.status'
      const status = await call<PublishStatus>(statusVerb, jobParam())
      if (status && !status.error && status.running) return { running: true }
      if (!$<HTMLInputElement>('input').value.trim()) {
        return { running: false, reason: '请先填输入源再点「开播」。' }
      }
      note('当前无活跃流，正在自动重新发布输入源…', false)
      const result = await startPublish()
      if (!result || result.error) {
        return { running: false, reason: `自动发布失败: ${JSON.stringify(result?.error ?? result)}` }
      }
      pushStudioEvent('live', 'LIVE', '自动重推已启动', result.viewers?.path || '')
      return { running: true, auto: true }
    }

    async function watch(path?: string, isAutoRepublish = false): Promise<boolean> {
      const seq = ++watchSeq
      const live = (): boolean => seq === watchSeq
      wantPlaying = true
      watchingBusy = true
      try {
        const external = typeof path === 'string' && path !== ''
        if (external) {
          const v = await call<ViewersInfo>('xmedia.publish.viewers', { path })
          if (!v || v.error) { note(`观看地址获取失败: ${JSON.stringify(v?.error ?? v)}`, true); return false }
          viewers = v
          renderUrls()
        }
        if (!viewers) { note('观看地址尚未就绪', true); return false }
        stopViewer()

        let ready: { running: boolean; reason?: string; auto?: boolean } = { running: true }
        if (!external) {
          ready = await ensurePublishing()
          if (!ready.running) { note(ready.reason ?? '未开播', true); return false }
        }
        note(`等待首帧并连接 WHEP… ${viewers.whep ?? ''}`, false)

        const deadline = Date.now() + 12000
        const startGrace = ready.auto ? Date.now() + 3000 : 0
        let detail = ''
        while (Date.now() < deadline && live()) {
          try {
            const handle = await startWhep(viewers.whep ?? '', $<HTMLVideoElement>('video'), { audio: false })
            if (!live()) { void handle.close(); return false }
            whep = handle
            consecutiveAutoRepublishFailures = 0
            note(`直播中（低延迟，媒体直连 MediaMTX）· ${viewers.path ?? path ?? ''}${ready.auto ? ' · 已自动重启发布' : ''}`, false)
            pushSystemEvent('live', 'WHEP', 'WHEP 已连接', viewers.path ?? path ?? '')
            const observed = handle
            void waitForFrames($<HTMLVideoElement>('video'), 12000, () => live() && whep === observed).then((ok) => {
              if (ok || !live() || whep !== observed) return
              note('已连接但迟迟未出现画面（>12s）：请确认浏览器允许本地 WebRTC/UDP。', true)
            })
            return true
          } catch (e) {
            whep = null
            detail = e instanceof Error ? e.message : String(e)
            if (!/no stream/i.test(detail)) break
            if (external) break
            const statusVerb = currentJobKind === 'compose' ? 'xmedia.compose.status' : 'xmedia.publish.status'
            const status = await call<PublishStatus>(statusVerb, jobParam())
            if (!live()) return false
            if ((!status || status.error || !status.running) && Date.now() >= startGrace) {
              detail = '推流已结束（片源播完）'
              break
            }
            note(`等待首帧到达 MediaMTX… ${detail}`, false)
            await wait(400)
          }
        }
        if (!live()) return false
        const streamEnded = /推流已结束|播完/.test(detail)
        if ((isHlsSupported() || nativeHlsSupported()) && !streamEnded) {
          consecutiveAutoRepublishFailures = 0
          playHls(`${external ? 'WHEP 失败' : 'WHEP 无可用流'}：${detail} · 自动回退 HLS（hls.js / 原生）· ${viewers.hls ?? ''}`, false, true)
          return true
        }
        if (streamEnded && loopIntent && !external) {
          consecutiveAutoRepublishFailures += 1
          if (isAutoRepublish || consecutiveAutoRepublishFailures >= 2) {
            if (statusTimer !== null) { statusTimer.dispose(); statusTimer = null }
            note('片源过短或推流在首帧接通前已结束，已停止自动重推。请更换较长片源或检查输入源后重新「开播」。', true)
            return false
          }
        }
        const hint = external ? '该路径可能已断开。' : '片源播完后 MediaMTX 会移除该 path，请重新点「开播」。'
        note(`WHEP 无可用流/失败：${detail}。${hint}`, true)
        return false
      } finally {
        watchingBusy = false
      }
    }

    const setBadge = (text: string, kind: string): void => {
      const badge = el.querySelector('#live-badge')
      if (badge) { badge.className = 'badge ' + kind; badge.textContent = text }
    }

    const renderPublishState = (value: PublishStatus | null): void => {
      if (!value) { setBadge('状态未知', 'fail'); $('live-metric').textContent = ''; return }
      if (value.input && !$<HTMLInputElement>('input').value.trim()) $<HTMLInputElement>('input').value = value.input
      if (value.error) {
        const errMsg = typeof value.error === 'string' ? value.error : JSON.stringify(value.error)
        const cancelled = /cancel/i.test(errMsg)
        setBadge(cancelled ? '已取消' : (value.done ? '失败' : '异常'), cancelled ? 'cancel' : 'fail')
        $('live-progress').style.width = `${value.progress ?? 0}%`
        $('live-metric').textContent = cancelled
          ? `${((value.elapsedMs ?? 0) / 1000).toFixed(1)}s · 已取消`
          : `${((value.elapsedMs ?? 0) / 1000).toFixed(1)}s · ${errMsg}`
        $('stop').style.display = value.running ? '' : 'none'
        $('live-codec').style.display = 'none'
        monitor.updateCharts(null)
        return
      }
      const phase = value.running ? '直播中' : value.done ? (value.ok ? '已完成' : '失败') : '未开播'
      if (value.running && playbackError) setBadge('画面未接通', 'fail')
      else setBadge(phase, value.running ? 'done' : value.done ? (value.ok ? 'done' : 'fail') : 'cancel')
      $('live-progress').style.width = `${value.progress ?? 0}%`
      $('live-metric').textContent = value.running
        ? `进度 ${value.progress ?? 0}% · ${((value.elapsedMs ?? 0) / 1000).toFixed(1)}s · ${value.videoCodec || '—'}`
        : value.done ? `${((value.elapsedMs ?? 0) / 1000).toFixed(1)}s · ${value.videoCodec || ''}` : ''
      $('stop').style.display = value.running ? '' : 'none'
      const codecBadge = $('live-codec')
      if (value.videoCodec) {
        codecBadge.style.display = ''
        codecBadge.textContent = `${value.videoCodec} ${value.width ? `· ${value.width}×${value.height ?? ''}` : ''} ${value.fps ? `· ${value.fps}fps` : ''}`
        codecBadge.className = 'badge ' + (value.running ? 'run' : 'done')
      }
      monitor.updateCharts(value)
    }

    const refreshPublish = async (): Promise<PublishStatus | null> => {
      if (currentJobKind === 'external') {
        const activePath = viewers?.path || ''
        if (!activePath) {
          renderPublishState({ running: false, done: false })
          if (statusTimer !== null) { statusTimer.dispose(); statusTimer = null }
          return null
        }
        const stats = await call<{ online?: boolean; inboundBytes?: number; outboundBytes?: number; readerCount?: number }>('xmedia.media.stats', { path: activePath })
        if (stats?.online) {
          setBadge(playbackError ? '画面未接通' : '直播中（在线接管）', playbackError ? 'fail' : 'done')
          $('live-progress').style.width = '100%'
          $('live-metric').textContent = `在线接管 · ${activePath} · 观看 ${stats.readerCount ?? 0}`
          $('stop').style.display = ''
          $('live-codec').style.display = 'none'
          const synthetic: PublishStatus = {
            kind: 'external',
            jobId: currentJobId ?? `mtx:${activePath}`,
            running: true,
            done: false,
            ok: true,
            viewers: viewers ?? { path: activePath },
          }
          monitor.updateCharts(synthetic)
          return synthetic
        }
        setBadge('已下线', 'cancel')
        $('live-progress').style.width = '0%'
        $('live-metric').textContent = `${activePath} · 已下线`
        $('stop').style.display = 'none'
        if (statusTimer !== null) { statusTimer.dispose(); statusTimer = null }
        monitor.updateCharts(null)
        return { kind: 'external', running: false, done: true, ok: true }
      }
      const statusVerb = currentJobKind === 'compose' ? 'xmedia.compose.status' : 'xmedia.publish.status'
      const value = await call<PublishStatus>(statusVerb, jobParam())
      if (!value) {
        renderPublishState(value)
        return value
      }
      if (currentJobKind === 'publish' && value.output && !isLiveOutput(value.output)) {
        if (currentJobId && value.jobId === currentJobId) currentJobId = null
        return null
      }
      const jobPath = value.viewers?.path || poolPathOf(value)
      const watchingOtherLivePath = Boolean(
        viewers?.path && jobPath && jobPath !== '—' && viewers.path !== jobPath && (whep || hlsHandle || lastMtxPaths.has(viewers.path)),
      )
      if (watchingOtherLivePath) {
        if (lastMtxPaths.has(viewers!.path!)) {
          currentJobKind = 'external'
          currentJobId = `mtx:${viewers!.path!}`
        }
        return null
      }
      if (!value.error && value.jobId && (currentJobId !== null || value.running)) {
        currentJobId = value.jobId
      }
      renderPublishState(value)
      if (value.done && !value.ok && !value.running) {
        if (statusTimer !== null) { statusTimer.dispose(); statusTimer = null }
        note(`推流已中断：${value.error || '编码/写包失败'}。请重新开播。`, true)
        return value
      }
      if (!value.error) {
        if (value.viewers && (value.running || !viewers?.path)) {
          viewers = value.viewers
          renderUrls()
        }
        if (!value.running && value.done && value.ok) {
          if (!loopIntent || currentJobKind !== 'publish') {
            if (statusTimer !== null) { statusTimer.dispose(); statusTimer = null }
            wantPlaying = false
            stopViewer()
            note(currentJobKind === 'compose' ? '包装合成推流已结束。' : '片源已播完（未开启循环推流）。如需反复播放，请勾选「循环推流」后重新开播。', false)
            return value
          }
          if (watchingBusy || autoRepublishBusy) return value
          autoRepublishBusy = true
          note('片源已播完，自动重新发布并重连画面…', false)
          if (whep) { void whep.close(); whep = null }
          void (async () => { try { await watch(undefined, true) } finally { autoRepublishBusy = false } })()
          return value
        }
        if (!value.running && !value.done && statusTimer !== null) {
          statusTimer.dispose(); statusTimer = null
        }
      }
      return value
    }

    const restartStatusTimer = (): void => {
      if (statusTimer !== null) { statusTimer.dispose(); statusTimer = null }
      if (cfg.monitor.enabled) statusTimer = setVisibleInterval(() => { void refreshPublish() }, cfg.monitor.interval)
    }

    const ensureMtxReady = async (): Promise<boolean> => {
      const cur = await checkMtx()
      if (cur?.online) return true
      note('步骤 1/3：检测到 MediaMTX 流服务未启动，正在自动拉起…', false)
      $('mtx-detail').textContent = '正在自动拉起流服务…'
      try {
        const res = await call<{ status?: MtxStatus }>('mediamtx.start')
        const st = res?.status ?? null
        renderMtx(st)
        if (st?.online) {
          await refreshViewers()
          note('步骤 2/3：流服务已就绪，正在启动编码推流…', false)
          return true
        }
        const errText = res?.error?.message ?? st?.error ?? 'MediaMTX 启动后未响应'
        note(`自动启动流服务失败：${errText}`, true)
        return false
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        note(`自动启动流服务异常：${msg}`, true)
        return false
      }
    }

    const goLive = async (): Promise<void> => {
      syncLoopIntent()
      consecutiveAutoRepublishFailures = 0
      const input = $<HTMLInputElement>('input').value.trim()
      if (!input) {
        note('请先选择本地视频文件或填写输入流地址', true)
        show({ error: '请输入输入源' })
        return
      }
      if (!(await ensureMtxReady())) return
      const mode = cfg.transcodeMode
      if (mode === 'abr') {
        const ladder = ABR_LADDERS[cfg.abrLadder] ?? ABR_LADDERS['live-standard']!
        const presets = ladder.presets.length ? ladder.presets : cfg.customPresets
        if (presets.length === 0) { show({ error: '请至少选择一个 ABR 预设' }); return }
        currentMultiJobIds = []
        note(`正在启动 ABR ${presets.length} 路编码任务…`, false)
        const results = await Promise.all(presets.map((pid) => {
          const preset = BUILTIN_PRESETS.find((p) => p.id === pid) ?? null
          return startPublish(true, preset)
        }))
        const failed = results.filter((r) => r.error)
        if (failed.length) {
          note(`ABR 启动部分失败: ${failed.map((f) => String(f.error)).join('; ')}`, true)
        } else {
          note(`ABR ${results.length} 路任务已启动，正在接通画面…`, false)
        }
        if (statusTimer === null) statusTimer = setVisibleInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        await watch()
        void refreshPool()
        void restreamCtrl.startEnabledRestreams()
      } else {
        const started = await startPublish()
        if (started && !started.error) {
          pushStudioEvent('live', 'LIVE', '开始推流', input)
          if (statusTimer === null) statusTimer = setVisibleInterval(() => { void refreshPublish() }, cfg.monitor.interval)
          await watch()
          void restreamCtrl.startEnabledRestreams()
        }
      }
    }

    const kickMtxPublisher = async (path: string): Promise<void> => {
      if (!path || path === '—') return
      try {
        const res = await call<{ sessions?: Array<{ kind?: string; id?: string; path?: string | null; detail?: string | null }> }>('mediamtx.sessions.list')
        const pubs = (res?.sessions ?? []).filter((s) => s.path === path && /\bpublish\b/i.test(String(s.detail ?? '')))
        for (const s of pubs) {
          if (s.kind && s.id) {
            try { await call('mediamtx.sessions.kick', { kind: s.kind, id: s.id }) } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
    }

    const stopAll = async (): Promise<void> => {
      watchSeq += 1
      wantPlaying = false
      consecutiveAutoRepublishFailures = 0
      $<HTMLInputElement>('loop').checked = false
      syncLoopIntent()
      stopViewer()
      await restreamCtrl.stopAllRestreams()
      if (currentJobKind === 'external') {
        if (viewers?.path) await kickMtxPublisher(viewers.path)
      } else {
        const jobsToStop = [currentJobId, ...currentMultiJobIds].filter((j): j is string => typeof j === 'string' && j !== '')
        for (const jid of jobsToStop) {
          const stopVerb = jid === currentJobId && currentJobKind === 'compose' ? 'xmedia.compose.stop' : 'xmedia.publish.stop'
          try { await call(stopVerb, { jobId: jid }) } catch { /* ignore */ }
        }
      }
      currentJobId = null
      currentJobKind = 'publish'
      currentMultiJobIds = []
      pushStudioEvent('live', 'STOP', '已停止推流', viewers?.path || '')
      void refreshPublish()
      void refreshPool()
    }

    const copyUrlToClipboard = async (url: string | undefined, btnId: string, label: string): Promise<void> => {
      if (!url) { note(`${label}尚未就绪`, true); return }
      try {
        await navigator.clipboard.writeText(url)
        const btn = $(btnId)
        btn.textContent = '✓ 已复制'
        setTimeout(() => { btn.textContent = label }, 1500)
      } catch {
        note('复制失败：浏览器未授权剪贴板，请展开地址手动复制', true)
      }
    }

    $('pool-body').addEventListener('click', async (event) => {
      const target = event.target as HTMLElement | null
      const stopBtn = target?.closest<HTMLButtonElement>('button[data-pool-stop]')
      if (stopBtn) {
        const job = stopBtn.dataset.poolStop ?? ''
        if (stopBtn.dataset.poolKind === 'external') {
          const p = stopBtn.dataset.poolPath ?? ''
          await kickMtxPublisher(p)
          show({ ok: true, kicked: p })
        } else {
          const stopVerb = stopBtn.dataset.poolKind === 'compose' ? 'xmedia.compose.stop' : 'xmedia.publish.stop'
          show(await call(stopVerb, { jobId: job }))
        }
        if (currentJobId === job || (stopBtn.dataset.poolKind === 'external' && viewers?.path === stopBtn.dataset.poolPath)) {
          wantPlaying = false; stopViewer(); currentJobId = null; currentJobKind = 'publish'; void refreshPublish()
        }
        currentMultiJobIds = currentMultiJobIds.filter((j) => j !== job)
        void refreshPool()
        return
      }
      const diagBtn = target?.closest<HTMLButtonElement>('button[data-pool-diag]')
      if (diagBtn) {
        const jid = diagBtn.dataset.poolDiag ?? ''
        const p = diagBtn.dataset.poolPath ?? '—'
        const err = diagBtn.dataset.poolErr ?? '推流任务失败'
        ctx.askCopilot?.(`推流任务失败，请帮我排查：
- 任务 ID：${jid}
- 流路径：${p}
- 错误信息：${err}`, true)
        return
      }
      const watchBtn = target?.closest<HTMLButtonElement>('button[data-pool-watch]')
      if (watchBtn) {
        currentJobId = watchBtn.dataset.poolJob || null
        currentJobKind = watchBtn.dataset.poolKind === 'compose' ? 'compose' : watchBtn.dataset.poolKind === 'external' ? 'external' : 'publish'
        const watchPath = watchBtn.dataset.poolWatch ?? ''
        const v = await call<ViewersInfo>('xmedia.publish.viewers', { path: watchPath })
        if (v && !v.error) { viewers = v; renderUrls() }
        if (statusTimer === null && cfg.monitor.enabled) {
          statusTimer = setVisibleInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        }
        void watch(watchPath)
        void refreshPublish()
      }
    })

    const syncCustomInputs = (): void => {
      const c = cfg.custom
      const map: Record<string, string | number> = {
        vcodec: c.videoCodec, acodec: c.audioCodec, vbitrate: c.videoBitrate, abitrate: c.audioBitrate,
        width: c.width, height: c.height, fps: c.fps, gop: c.gop, profile: c.profile,
        'ffmpeg-preset': c.preset, 'ffmpeg-tune': c.tune,
      }
      for (const [id, val] of Object.entries(map)) {
        const node = el.querySelector<HTMLInputElement | HTMLSelectElement>('#' + id)
        if (node) node.value = String(val)
      }
    }

    const syncCustomToConfig = (): void => {
      cfg.custom = {
        videoCodec: $<HTMLSelectElement>('vcodec').value,
        audioCodec: $<HTMLSelectElement>('acodec').value,
        videoBitrate: parseInt($<HTMLInputElement>('vbitrate').value, 10) || 0,
        audioBitrate: parseInt($<HTMLInputElement>('abitrate').value, 10) || 0,
        width: parseInt($<HTMLInputElement>('width').value, 10) || 0,
        height: parseInt($<HTMLInputElement>('height').value, 10) || 0,
        fps: parseInt($<HTMLInputElement>('fps').value, 10) || 0,
        gop: parseInt($<HTMLInputElement>('gop').value, 10) || 0,
        profile: $<HTMLSelectElement>('profile').value,
        preset: $<HTMLSelectElement>('ffmpeg-preset').value,
        tune: $<HTMLSelectElement>('ffmpeg-tune').value,
      }
      saveConfig(cfg)
    }

    const toggleWatermarkPanel = (): void => {
      $('wm-panel').style.display = cfg.watermark.enabled ? '' : 'none'
      if (cfg.watermark.enabled) {
        $('wm-image-row').style.display = cfg.watermark.type === 'image' ? '' : 'none'
        $('wm-text-row').style.display = cfg.watermark.type === 'text' ? '' : 'none'
      }
    }

    $('pick-file').addEventListener('click', async () => {
      const result = await call<{ path?: string; error?: { message?: string } }>('xmedia.files.pick')
      if (result?.error) { show(result); return }
      if (result?.path) {
        $<HTMLInputElement>('input').value = result.path
        $('input').dispatchEvent(new Event('input'))
      } else if (!result || Object.keys(result).length === 0) {
        show({ error: '文件选择没有返回结果，宿主可能未运行或版本过旧，请刷新页面重试' })
      }
    })

    // 服务器文件浏览：面板挂 body + fixed 定位（逃出 topbar 的 overflow 裁切），
    // 列出容器内 XMEDIA_MEDIA_DIR 目录文件，点选即填充输入框。
    const srvBtn = $('srv-files-btn')
    let srvPanel: HTMLElement | null = null
    let srvOpen = false
    const srvReposition = (): void => {
      if (!srvOpen || !srvPanel) return
      const r = srvBtn.getBoundingClientRect()
      srvPanel.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 556)) + 'px'
      srvPanel.style.top = Math.min(r.bottom + 6, window.innerHeight - 120) + 'px'
    }
    const srvClose = (): void => {
      if (!srvOpen || !srvPanel) return
      srvPanel.remove()
      srvPanel = null
      srvOpen = false
      window.removeEventListener('scroll', srvReposition, true)
      window.removeEventListener('resize', srvReposition)
      document.removeEventListener('click', srvDocClick, true)
      document.removeEventListener('keydown', srvKeyClose)
    }
    const srvDocClick = (e: MouseEvent): void => {
      const t = e.target as HTMLElement | null
      if (srvOpen && t && !t.closest('.xm-srv-files') && !t.closest('#srv-files-btn')) srvClose()
    }
    const srvKeyClose = (e: KeyboardEvent): void => { if (e.key === 'Escape') srvClose() }
    const humanSize = (n: number): string => {
      if (!Number.isFinite(n) || n <= 0) return ''
      if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(1) + ' GB'
      if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(0) + ' MB'
      if (n >= 1024) return (n / 1024).toFixed(0) + ' KB'
      return n + ' B'
    }
    srvBtn.addEventListener('click', async (e) => {
      e.stopPropagation()
      if (srvOpen) { srvClose(); return }
      srvOpen = true
      const rect = srvBtn.getBoundingClientRect()
      const panel = document.createElement('div')
      panel.className = 'xm-srv-files'
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 556)) + 'px'
      panel.style.top = Math.min(rect.bottom + 6, window.innerHeight - 120) + 'px'
      panel.innerHTML = '<div class="xm-srv-files-head"><span>读取服务器目录中…</span><button class="xm-srv-files-close" type="button" title="关闭">✕</button></div>'
      srvPanel = panel
      document.body.appendChild(panel)
      panel.querySelector('.xm-srv-files-close')?.addEventListener('click', srvClose)
      window.addEventListener('scroll', srvReposition, true)
      window.addEventListener('resize', srvReposition)
      document.addEventListener('click', srvDocClick, true)
      document.addEventListener('keydown', srvKeyClose)
      const res = await call<{ root?: string; entries?: { name: string; size: number; mtimeMs: number }[]; note?: string; error?: { message?: string } }>('xmedia.files.list')
      if (!srvOpen || !srvPanel) return
      if (res?.error) { show(res); srvClose(); return }
      const entries = res?.entries ?? []
      const root = (res?.root ?? '').replace(/\/$/, '')
      const head = panel.querySelector('.xm-srv-files-head span')
      if (head) head.innerHTML = `服务器目录：<span class="xm-srv-root">${escHtml(root)}</span>${res?.note ? ' · ' + escHtml(res.note) : ''}`
      if (!entries.length) {
        const empty = document.createElement('div')
        empty.className = 'xm-srv-files-empty'
        empty.textContent = res?.note
          ? `目录不可读：${res.note}`
          : '目录为空。把文件放到宿主机 media/ 目录即可出现在这里。'
        panel.appendChild(empty)
        return
      }
      for (const it of entries) {
        const item = document.createElement('div')
        item.className = 'xm-srv-file-item'
        const ext = it.name.slice(it.name.lastIndexOf('.')).toLowerCase()
        const icon = ['.mp4', '.mkv', '.mov', '.avi', '.ts', '.flv', '.webm'].includes(ext) ? '🎬'
          : ['.mp3', '.aac', '.wav', '.m4a', '.flac'].includes(ext) ? '🎵'
            : ['.m3u8', '.mpd'].includes(ext) ? '📡' : '📄'
        item.innerHTML = `<span class="xm-srv-icon">${icon}</span><span class="xm-srv-name" title="${escHtml(it.name)}">${escHtml(it.name)}</span><span class="xm-srv-size">${humanSize(it.size)}</span>`
        item.addEventListener('click', () => {
          $<HTMLInputElement>('input').value = root + '/' + it.name
          $('input').dispatchEvent(new Event('input'))
          srvClose()
        })
        panel.appendChild(item)
      }
    })
    $('path').addEventListener('input', (e) => { cfg.path = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    const syncAutoProxyCheckboxes = (checked: boolean): void => {
      const top = el.querySelector<HTMLInputElement>('#live-auto-proxy')
      if (top) top.checked = checked
      const drawerChk = el.querySelector<HTMLInputElement>('#auto-proxy')
      if (drawerChk) drawerChk.checked = checked
    }
    $('loop').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked
      cfg.loop = checked
      loopIntent = checked
      saveConfig(cfg)
    })
    $('live-auto-proxy').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked
      cfg.autoProxy = checked
      syncAutoProxyCheckboxes(checked)
      saveConfig(cfg)
    })

    const CUSTOM_INPUT_IDS = ['vcodec', 'acodec', 'vbitrate', 'abitrate', 'width', 'height', 'fps', 'gop', 'profile', 'ffmpeg-preset', 'ffmpeg-tune']
    el.addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement | HTMLSelectElement
      const id = t.id
      if (id === 'auto-proxy') {
        cfg.autoProxy = (t as HTMLInputElement).checked
        syncAutoProxyCheckboxes(cfg.autoProxy)
        saveConfig(cfg)
      } else if (id === 'transcode-mode') {
        cfg.transcodeMode = t.value as LiveConfig['transcodeMode']
        saveConfig(cfg)
        renderTranscodePanel(el, cfg)
        toggleWatermarkPanel()
        $('abr-detail').innerHTML = renderABRDetail(cfg)
        syncCustomInputs()
        $('preset-detail').innerHTML = renderPresetDetail(cfg)
      } else if (id === 'preset-select') {
        cfg.selectedPreset = t.value
        cfg = applyPreset(cfg, t.value)
        saveConfig(cfg)
        $('preset-detail').innerHTML = renderPresetDetail(cfg)
        syncCustomInputs()
      } else if (id === 'abr-ladder') {
        cfg.abrLadder = t.value
        $('abr-custom-row').style.display = t.value === 'custom' ? '' : 'none'
        saveConfig(cfg)
        $('abr-detail').innerHTML = renderABRDetail(cfg)
      } else if (CUSTOM_INPUT_IDS.includes(id)) {
        syncCustomToConfig()
      } else if (t.matches('.abr-preset-check')) {
        const presetId = t.dataset.preset ?? ''
        if ((t as HTMLInputElement).checked) {
          if (!cfg.customPresets.includes(presetId)) cfg.customPresets.push(presetId)
        } else {
          cfg.customPresets = cfg.customPresets.filter((p) => p !== presetId)
        }
        saveConfig(cfg)
        $('abr-detail').innerHTML = renderABRDetail(cfg)
      }
    })

    $('wm-enabled').addEventListener('change', (e) => { cfg.watermark.enabled = (e.target as HTMLInputElement).checked; saveConfig(cfg); toggleWatermarkPanel() })
    $('wm-type').addEventListener('change', (e) => { cfg.watermark.type = (e.target as HTMLSelectElement).value as 'image' | 'text'; saveConfig(cfg); toggleWatermarkPanel() })
    $('wm-image').addEventListener('input', (e) => { cfg.watermark.imageUrl = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('wm-text').addEventListener('input', (e) => { cfg.watermark.text = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('wm-fontsize').addEventListener('input', (e) => { cfg.watermark.fontSize = parseInt((e.target as HTMLInputElement).value, 10) || 24; saveConfig(cfg) })
    $('wm-color').addEventListener('input', (e) => { cfg.watermark.fontColor = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('wm-opacity').addEventListener('input', (e) => { cfg.watermark.opacity = parseFloat((e.target as HTMLInputElement).value) || 0.8; saveConfig(cfg) })
    $('wm-position').addEventListener('change', (e) => { cfg.watermark.position = (e.target as HTMLSelectElement).value; saveConfig(cfg) })
    $('wm-margin').addEventListener('input', (e) => { cfg.watermark.margin = parseInt((e.target as HTMLInputElement).value, 10) || 0; saveConfig(cfg) })

    $('auth-enabled').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked
      cfg.auth.enabled = checked
      saveConfig(cfg)
      const inner = el.querySelector<HTMLElement>('#auth-panel-inner')
      if (inner) inner.style.display = checked ? '' : 'none'
    })
    $('auth-token').addEventListener('input', (e) => { cfg.auth.token = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('auth-expire').addEventListener('input', (e) => { cfg.auth.tokenExpire = parseInt((e.target as HTMLInputElement).value, 10) || 3600; saveConfig(cfg) })
    $('auth-referer').addEventListener('input', (e) => { cfg.auth.refererWhitelist = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('auth-ip-white').addEventListener('input', (e) => { cfg.auth.ipWhitelist = (e.target as HTMLInputElement).value; saveConfig(cfg) })
    $('auth-ip-black').addEventListener('input', (e) => { cfg.auth.ipBlacklist = (e.target as HTMLInputElement).value; saveConfig(cfg) })

    const syncLiveRecording = async (enabled: boolean): Promise<void> => {
      const recChk = el.querySelector<HTMLInputElement>('#rec-enabled')
      if (recChk) recChk.checked = enabled
      el.querySelector('#studio-rec-pill')?.classList.toggle('active', enabled)
      const activePath = viewers?.path || ''
      if (!activePath) return
      try {
        const patchRes = await call<{ error?: unknown }>('mediamtx.config.paths.patch', { name: activePath, record: enabled })
        if (patchRes?.error) {
          await call('mediamtx.config.paths.add', { name: activePath, record: enabled })
        }
      } catch {
        await call('mediamtx.config.paths.add', { name: activePath, record: enabled }).catch(() => undefined)
      }
    }
    $('rec-enabled').addEventListener('change', (e) => {
      cfg.record.enabled = (e.target as HTMLInputElement).checked
      saveConfig(cfg)
      void syncLiveRecording(cfg.record.enabled)
      pushStudioEvent('record', 'REC', cfg.record.enabled ? '已开启录制' : '已关闭录制', cfg.record.format)
    })
    $('rec-format').addEventListener('change', (e) => { cfg.record.format = (e.target as HTMLSelectElement).value; saveConfig(cfg) })
    $('rec-seg').addEventListener('input', (e) => { cfg.record.segmentDuration = parseInt((e.target as HTMLInputElement).value, 10) || 10; saveConfig(cfg) })
    $('rec-max').addEventListener('input', (e) => { cfg.record.maxDuration = parseInt((e.target as HTMLInputElement).value, 10) || 0; saveConfig(cfg) })
    $('rec-backup-enabled').addEventListener('change', (e) => { cfg.record.backupEnabled = (e.target as HTMLInputElement).checked; saveConfig(cfg) })
    $('rec-backup-out').addEventListener('input', (e) => { cfg.record.backupOut = (e.target as HTMLInputElement).value; saveConfig(cfg) })

    $('retry-enabled').addEventListener('change', (e) => { cfg.retry.enabled = (e.target as HTMLInputElement).checked; saveConfig(cfg) })
    $('retry-max').addEventListener('input', (e) => { cfg.retry.maxRetries = parseInt((e.target as HTMLInputElement).value, 10) || 3; saveConfig(cfg) })
    $('retry-interval').addEventListener('input', (e) => { cfg.retry.retryInterval = parseInt((e.target as HTMLInputElement).value, 10) || 5; saveConfig(cfg) })
    $('retry-webhook').addEventListener('input', (e) => { cfg.retry.alertWebhook = (e.target as HTMLInputElement).value; saveConfig(cfg) })

    $('mon-enabled').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked
      cfg.monitor.enabled = checked
      saveConfig(cfg)
      $('charts').style.display = checked ? 'grid' : 'none'
    })
    $('mon-interval').addEventListener('input', (e) => {
      cfg.monitor.interval = clamp(parseInt((e.target as HTMLInputElement).value, 10) || 2000, 500, 10000)
      saveConfig(cfg)
      restartStatusTimer()
    })

    $('go').addEventListener('click', () => { void goLive() })
    $('stop').addEventListener('click', () => { void stopAll() })
    $('hls').addEventListener('click', watchHls)
    $('copy').addEventListener('click', () => { void copyUrlToClipboard(viewers?.whep, 'copy', '复制 WHEP') })
    $('copy-srt-pub').addEventListener('click', () => { void copyUrlToClipboard(viewers?.srtPublish, 'copy-srt-pub', '复制 SRT 推流') })
    $('copy-srt-read').addEventListener('click', () => { void copyUrlToClipboard(viewers?.srtRead, 'copy-srt-read', '复制 SRT 拉流') })
    $('mtx-check').addEventListener('click', async () => { show(await checkMtx()) })
    $('mtx-start').addEventListener('click', async () => {
      $('mtx-detail').textContent = '正在启动流服务…'
      try {
        const value = await call<{ status?: MtxStatus }>('mediamtx.start')
        renderMtx(value?.status ?? null)
        note('流服务已就绪，点「开播」即可推流', false)
        await refreshViewers()
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        $('mtx-detail').textContent = msg.slice(0, 160)
        note('流服务启动失败', true)
      }
    })

    const syncQuickPresetChips = (activeKey: string): void => {
      el.querySelectorAll<HTMLButtonElement>('button[data-quick-preset]').forEach((b) => {
        b.classList.toggle('active', b.dataset.quickPreset === activeKey)
      })
    }
    el.querySelectorAll<HTMLButtonElement>('button[data-quick-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.quickPreset ?? ''
        cfg.transcodeMode = 'preset'
        if (key === 'smooth') {
          cfg.selectedPreset = '720p'
          cfg = applyPreset(cfg, '720p')
          cfg.loop = false
          cfg.record.enabled = false
        } else if (key === 'hd-rec') {
          cfg.selectedPreset = '1080p'
          cfg = applyPreset(cfg, '1080p')
          cfg.loop = false
          cfg.record.enabled = true
        } else if (key === 'uhd-4k') {
          cfg.selectedPreset = '4k-hevc'
          cfg = applyPreset(cfg, '4k-hevc')
          cfg.loop = false
          cfg.autoProxy = true
        } else if (key === 'loop-test') {
          cfg.selectedPreset = '480p'
          cfg = applyPreset(cfg, '480p')
          cfg.loop = true
          cfg.record.enabled = false
        }
        loopIntent = cfg.loop
        $<HTMLInputElement>('loop').checked = cfg.loop
        syncAutoProxyCheckboxes(cfg.autoProxy)
        const recChk = el.querySelector<HTMLInputElement>('#rec-enabled')
        if (recChk) recChk.checked = cfg.record.enabled
        el.querySelector('#studio-rec-pill')?.classList.toggle('active', cfg.record.enabled)
        saveConfig(cfg)
        renderTranscodePanel(el, cfg)
        syncCustomInputs()
        syncQuickPresetChips(key)
        note(`已应用快捷预设：${btn.textContent?.trim() ?? key}`, false)
      })
    })

    const offWatch = ctx.on<{ path?: string }>('xmedia:watch', ({ path }) => {
      if (!path) return
      const matched = lastPoolRows.find((r) => poolPathOf(r) === path || r.viewers?.path === path)
      if (matched) {
        currentJobId = matched.jobId ?? null
        currentJobKind = matched.kind === 'compose' ? 'compose' : matched.kind === 'external' ? 'external' : 'publish'
      } else {
        currentJobId = null
        currentJobKind = 'external'
      }
      renderStreamPills()
      if (statusTimer === null && cfg.monitor.enabled) {
        statusTimer = setVisibleInterval(() => { void refreshPublish() }, cfg.monitor.interval)
      }
      void (async () => {
        await watch(path)
        await refreshPublish()
      })()
    })

    const offUseInput = ctx.on<{ input?: string; path?: string; autoStart?: boolean }>('xmedia:use-input', ({ input, path, autoStart }) => {
      if (typeof input === 'string' && input.trim() !== '') {
        cfg.input = input.trim()
        $<HTMLInputElement>('input').value = cfg.input
      }
      if (typeof path === 'string' && path.trim() !== '') {
        cfg.path = path.trim()
        $<HTMLInputElement>('path').value = cfg.path
      }
      saveConfig(cfg)
      note(`已载入输入源：${cfg.input}，点「▶ 开播」即可推流`, false)
      if (autoStart) void goLive()
    })

    const drawer = el.querySelector<HTMLElement>('#studio-settings-drawer')
    $('studio-settings-btn').addEventListener('click', () => { drawer?.classList.add('open') })
    $('studio-settings-close').addEventListener('click', () => { drawer?.classList.remove('open') })
    drawer?.addEventListener('click', (e) => {
      if (e.target === drawer) drawer.classList.remove('open')
    })

    const ovQuickToggle = $('studio-ov-quick-toggle')
    ovQuickToggle.addEventListener('click', () => {
      if (!cfg.overlay.enabled) {
        cfg.overlay.enabled = true
        cfg.overlay.visible = true
      } else {
        cfg.overlay.visible = !cfg.overlay.visible
      }
      saveConfig(cfg)
      ovQuickToggle.classList.toggle('active', cfg.overlay.enabled && cfg.overlay.visible)
      overlayCtrl.renderOverlayPanel(cfg)
      updateRightCount()
      void overlayCtrl.pushOverlayCommand('visible', { visible: cfg.overlay.visible })
    })

    el.querySelectorAll<HTMLButtonElement>('button[data-studio-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn.dataset.studioMode ?? 'live') as 'live' | 'monitor' | 'urls' | 'tips'
        el.querySelectorAll<HTMLButtonElement>('button[data-studio-mode]').forEach((b) => {
          b.classList.toggle('active', b.dataset.studioMode === mode)
        })
        $('studio-pane-monitor').style.display = mode === 'monitor' ? '' : 'none'
        $('studio-pane-urls').style.display = mode === 'urls' ? '' : 'none'
        $('studio-pane-tips').style.display = mode === 'tips' ? '' : 'none'
        if (mode === 'monitor') requestAnimationFrame(monitor.resizeAllCharts)
      })
    })

    el.querySelectorAll<HTMLButtonElement>('button[data-studio-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const viewId = btn.dataset.studioJump
        if (viewId) ctx.activate(viewId)
      })
    })

    el.querySelectorAll<HTMLButtonElement>('button[data-right-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = (btn.dataset.rightTab ?? 'overlay') as 'overlay' | 'channels' | 'pool' | 'events'
        rightTab = tab
        el.querySelectorAll<HTMLButtonElement>('button[data-right-tab]').forEach((b) => {
          b.classList.toggle('active', b.dataset.rightTab === tab)
        })
        $('studio-tab-overlay').style.display = tab === 'overlay' ? '' : 'none'
        $('studio-tab-channels').style.display = tab === 'channels' ? '' : 'none'
        $('studio-tab-pool').style.display = tab === 'pool' ? '' : 'none'
        $('studio-tab-events').style.display = tab === 'events' ? '' : 'none'
        updateRightCount()
      })
    })

    $('studio-tl-10m').addEventListener('click', () => {
      tlWindowMin = 10
      $('studio-tl-10m').classList.add('primary')
      $('studio-tl-30m').classList.remove('primary')
      renderTimeline()
    })
    $('studio-tl-30m').addEventListener('click', () => {
      tlWindowMin = 30
      $('studio-tl-30m').classList.add('primary')
      $('studio-tl-10m').classList.remove('primary')
      renderTimeline()
    })
    $('studio-tl-clear').addEventListener('click', () => {
      studioEvents = []
      renderTimeline()
    })
    $('studio-events-clear').addEventListener('click', () => {
      systemEvents = []
      renderEventsList()
      updateRightCount()
    })

    el.querySelectorAll<HTMLButtonElement>('button[data-tl-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.tlAction ?? ''
        if (act === 'blue+1') {
          cfg.overlay = adjustOverlayScore(cfg.overlay, 'blue', 1)
          saveConfig(cfg)
          overlayCtrl.renderOverlayPanel(cfg)
          pushStudioEvent('score', 'SCORE', `${cfg.overlay.blueTeam} +1 (${cfg.overlay.blueScore}:${cfg.overlay.redScore})`, cfg.overlay.matchTitle)
          void overlayCtrl.pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
        } else if (act === 'red+1') {
          cfg.overlay = adjustOverlayScore(cfg.overlay, 'red', 1)
          saveConfig(cfg)
          overlayCtrl.renderOverlayPanel(cfg)
          pushStudioEvent('score', 'SCORE', `${cfg.overlay.redTeam} +1 (${cfg.overlay.blueScore}:${cfg.overlay.redScore})`, cfg.overlay.matchTitle)
          void overlayCtrl.pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
        } else if (act === 'toggle-vis') {
          cfg.overlay.visible = !cfg.overlay.visible
          saveConfig(cfg)
          ovQuickToggle.classList.toggle('active', cfg.overlay.enabled && cfg.overlay.visible)
          overlayCtrl.renderOverlayPanel(cfg)
          updateRightCount()
          void overlayCtrl.pushOverlayCommand('visible', { visible: cfg.overlay.visible })
        } else if (act === 'push-data') {
          void overlayCtrl.pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
        } else if (act === 'play-anim') {
          cfg.overlay.visible = true
          saveConfig(cfg)
          ovQuickToggle.classList.toggle('active', cfg.overlay.enabled && cfg.overlay.visible)
          void overlayCtrl.pushOverlayCommand('action', { action: 'play' })
        } else if (act === 'stop-anim') {
          cfg.overlay.visible = false
          saveConfig(cfg)
          ovQuickToggle.classList.toggle('active', cfg.overlay.enabled && cfg.overlay.visible)
          void overlayCtrl.pushOverlayCommand('action', { action: 'stop' })
        } else if (act === 'bookmark') {
          pushStudioEvent('bookmark', 'MARK', '人工打点标记', `${viewers?.path || '主画面'} · ${cfg.overlay.blueScore}:${cfg.overlay.redScore}`)
        } else if (act === 'toggle-rec') {
          cfg.record.enabled = !cfg.record.enabled
          saveConfig(cfg)
          void syncLiveRecording(cfg.record.enabled)
          pushStudioEvent('record', 'REC', cfg.record.enabled ? '已开启录制' : '已关闭录制', cfg.record.format)
        }
      })
    })

    $('studio-refresh-pool').addEventListener('click', () => { void refreshPool() })
    $('studio-stream-pills').addEventListener('click', (e) => {
      const pill = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-stream-path]')
      if (!pill) return
      const watchPath = pill.dataset.streamPath ?? ''
      const jobId = pill.dataset.streamJob ?? ''
      const isRunning = pill.dataset.streamRunning === '1'
      if (!watchPath || watchPath === '—') return
      currentJobId = jobId || null
      currentJobKind = pill.dataset.streamKind === 'compose' ? 'compose' : pill.dataset.streamKind === 'external' ? 'external' : 'publish'
      renderStreamPills()
      void (async () => {
        const v = await call<ViewersInfo>('xmedia.publish.viewers', { path: watchPath })
        if (v && !v.error) { viewers = v; renderUrls() }
        if (!isRunning) {
          wantPlaying = false
          if (statusTimer !== null) { statusTimer.dispose(); statusTimer = null }
          stopViewer()
          setBadge('未就绪', 'cancel')
          $('live-progress').style.width = '0%'
          $('live-metric').textContent = `${watchPath} · 未就绪`
          $('stop').style.display = 'none'
          note(`${watchPath} 当前未就绪或已结束，无可用画面。`, false)
          return
        }
        if (statusTimer === null && cfg.monitor.enabled) {
          statusTimer = setVisibleInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        }
        await watch(watchPath)
        await refreshPublish()
      })()
    })

    const updateTlClock = (): void => {
      const clk = el.querySelector('#studio-tl-clock')
      if (clk) clk.textContent = fmtClock(Date.now())
    }
    updateTlClock()
    const clockTimer = setVisibleInterval(updateTlClock, 1000)

    toggleWatermarkPanel()
    syncCustomInputs()
    monitor.initCharts()
    renderTimeline()
    renderEventsList()
    renderStreamPills()
    updateRightCount()

    const isLiveVisible = (): boolean =>
      document.visibilityState === 'visible' && ctx.activeView?.() === 'live'

    const ensureActivePlayback = (): void => {
      if (watchingBusy || !wantPlaying || !viewers?.path) return
      const video = el.querySelector<HTMLVideoElement>('#video')
      if (whep) {
        const st = whep.pc?.connectionState
        const ice = whep.pc?.iceConnectionState
        if (st === 'failed' || st === 'closed' || st === 'disconnected' || ice === 'failed' || ice === 'closed' || ice === 'disconnected') {
          void watch(viewers.path)
          return
        }
        if (video && video.paused && video.srcObject) {
          void video.play().catch(() => {
            if (viewers?.path) void watch(viewers.path)
          })
        }
        return
      }
      if (hlsHandle) {
        if (video && video.paused) {
          void video.play().catch(() => undefined)
        }
        return
      }
      if (lastMtxPaths.has(viewers.path)) {
        void watch(viewers.path)
      }
    }

    const initialize = async (): Promise<void> => {
      await checkMtx()
      await refreshViewers()
      await refreshPool()
      syncLoopIntent()
      const status = await refreshPublish()
      if (status && !status.error && status.running) {
        if (statusTimer === null) statusTimer = setVisibleInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        await watch()
      } else {
        const firstLive = lastPoolRows.find((r) => r.running)
        if (firstLive) {
          currentJobId = firstLive.jobId ?? null
          currentJobKind = firstLive.kind === 'compose' ? 'compose' : firstLive.kind === 'external' ? 'external' : 'publish'
          const watchPath = poolPathOf(firstLive)
          if (statusTimer === null && cfg.monitor.enabled) {
            statusTimer = setVisibleInterval(() => { void refreshPublish() }, cfg.monitor.interval)
          }
          renderStreamPills()
          if (watchPath && watchPath !== '—') {
            const v = await call<ViewersInfo>('xmedia.publish.viewers', { path: watchPath })
            if (v && !v.error) { viewers = v; renderUrls() }
            await watch(watchPath)
            await refreshPublish()
          }
        }
      }
      if (unmounted) return
      mtxPollTimer = setVisibleInterval(() => {
        if (isLiveVisible()) void checkMtx()
      }, 5000, { catchUpOnVisible: false })
      poolPollTimer = setVisibleInterval(() => {
        if (isLiveVisible()) void refreshPool()
      }, 2500, { catchUpOnVisible: false })
      offViewActivated = ctx.on<{ id?: string }>('xmedia:view-activated', ({ id }) => {
        if (id === 'live') {
          void checkMtx()
          void refreshPool()
          requestAnimationFrame(() => {
            monitor.resizeAllCharts()
            ensureActivePlayback()
          })
        }
      })
      document.addEventListener('visibilitychange', onVisibilityChange)
    }

    let unmounted = false
    let mtxPollTimer: VisibleIntervalHandle | null = null
    let poolPollTimer: VisibleIntervalHandle | null = null
    let offViewActivated: (() => void) | null = null
    const onVisibilityChange = (): void => {
      if (isLiveVisible()) {
        void checkMtx()
        void refreshPool()
        ensureActivePlayback()
      }
    }

    void initialize()
    ;(el as HTMLElement & { __liveCleanup?: () => void }).__liveCleanup = () => {
      unmounted = true
      watchSeq += 1
      wantPlaying = false
      stopViewer()
      clockTimer.dispose()
      mtxPollTimer?.dispose()
      mtxPollTimer = null
      poolPollTimer?.dispose()
      poolPollTimer = null
      if (statusTimer !== null) { statusTimer.dispose(); statusTimer = null }
      offWatch()
      offUseInput()
      offViewActivated?.()
      offViewActivated = null
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  },
  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __liveCleanup?: () => void }).__liveCleanup?.()
  },
}

export default plugin
