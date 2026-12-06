// live 插件 —— 云厂商级实时转码推流控制台
// 参考：AWS MediaLive / 阿里云视频直播 / 腾讯云直播 / 七牛云 / 又拍云 标配能力
// 核心范式：单一主行动（开播）+ 渐进披露（预设/高级/鉴权/水印）+ 实时可视化监控
// 媒体字节不经过 Host：xmedia-kit 直接推 MediaMTX，浏览器经 WHEP/HLS 直连播放。

import { startWhep, nativeHlsSupported } from '../whep.js'

// ============================================================================
// 内置转码预设（云厂商标配：阶梯码率表）
// ============================================================================
const BUILTIN_PRESETS = [
  { id: 'passthrough', name: '直通 (无转码)', videoCodec: 'copy', audioCodec: 'copy', videoBitrate: 0, audioBitrate: 0, width: 0, height: 0, fps: 0, gop: 0, profile: '', desc: '原封不动转发，适合已是标准编码的源' },
  { id: '1080p', name: '1080p 高清', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 5000, audioBitrate: 128, width: 1920, height: 1080, fps: 30, gop: 60, profile: 'high', desc: '主流高清，5 Mbps，适合 PC/TV' },
  { id: '720p', name: '720p 标清', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 2500, audioBitrate: 128, width: 1280, height: 720, fps: 30, gop: 60, profile: 'high', desc: '移动端首选，2.5 Mbps' },
  { id: '480p', name: '480p 流畅', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 1000, audioBitrate: 96, width: 854, height: 480, fps: 30, gop: 60, profile: 'main', desc: '弱网兜底，1 Mbps' },
  { id: '360p', name: '360p 极速', videoCodec: 'libx264', audioCodec: 'aac', videoBitrate: 500, audioBitrate: 64, width: 640, height: 360, fps: 25, gop: 50, profile: 'baseline', desc: '最低带宽，500 Kbps' },
  { id: 'audio-only', name: '纯音频', videoCodec: 'none', audioCodec: 'aac', videoBitrate: 0, audioBitrate: 128, width: 0, height: 0, fps: 0, gop: 0, profile: '', desc: '仅转码音频，适合电台/播客' },
]

// ABR 阶梯预设（云厂商标配：一键生成多码率）
const ABR_LADDERS = {
  'live-standard': {
    name: '标准直播阶梯 (3档)',
    presets: ['1080p', '720p', '480p'],
    desc: '覆盖 PC/移动/弱网，最常用配置',
  },
  'live-full': {
    name: '全阶梯 (5档)',
    presets: ['1080p', '720p', '480p', '360p', 'audio-only'],
    desc: '最大兼容性，含纯音频兜底',
  },
  'mobile-first': {
    name: '移动优先 (3档)',
    presets: ['720p', '480p', '360p'],
    desc: '移动端为主，省带宽',
  },
  'custom': { name: '自定义阶梯', presets: [], desc: '手动勾选预设组合' },
}

// 水印预设位置（云厂商标配九宫格）
const WATERMARK_POSITIONS = [
  { value: 'top-left', label: '左上', x: '10', y: '10' },
  { value: 'top-center', label: '顶中', x: '(main_w-overlay_w)/2', y: '10' },
  { value: 'top-right', label: '右上', x: 'main_w-overlay_w-10', y: '10' },
  { value: 'middle-left', label: '左中', x: '10', y: '(main_h-overlay_h)/2' },
  { value: 'center', label: '正中', x: '(main_w-overlay_w)/2', y: '(main_h-overlay_h)/2' },
  { value: 'middle-right', label: '右中', x: 'main_w-overlay_w-10', y: '(main_h-overlay_h)/2' },
  { value: 'bottom-left', label: '左下', x: '10', y: 'main_h-overlay_h-10' },
  { value: 'bottom-center', label: '底中', x: '(main_w-overlay_w)/2', y: 'main_h-overlay_h-10' },
  { value: 'bottom-right', label: '右下', x: 'main_w-overlay_w-10', y: 'main_h-overlay_h-10' },
]

// 默认配置（可持久化到 localStorage）
const DEFAULT_CONFIG = {
  // 基础
  input: '',
  path: '',
  loop: false,
  // 转码模式
  transcodeMode: 'preset', // 'preset' | 'abr' | 'custom'
  selectedPreset: '720p',
  abrLadder: 'live-standard',
  customPresets: ['720p', '480p'],
  // 自定义参数（custom 模式）
  custom: {
    videoCodec: 'libx264',
    audioCodec: 'aac',
    videoBitrate: 2500,
    audioBitrate: 128,
    width: 1280,
    height: 720,
    fps: 30,
    gop: 60,
    profile: 'high',
    preset: 'veryfast',
    tune: 'zerolatency',
  },
  // 水印
  watermark: {
    enabled: false,
    type: 'image', // 'image' | 'text'
    imageUrl: '',
    text: 'xmedia',
    fontSize: 24,
    fontColor: '#FFFFFF',
    opacity: 0.8,
    position: 'top-right',
    margin: 10,
  },
  // 鉴权
  auth: {
    enabled: false,
    token: '',
    tokenExpire: 3600,
    refererWhitelist: '',
    ipWhitelist: '',
    ipBlacklist: '',
  },
  // 录制
  record: {
    enabled: true,
    format: 'fmp4', // 'fmp4' | 'mp4' | 'flv' | 'hls'
    segmentDuration: 10,
    maxDuration: 0,
  },
  // 重试/告警
  retry: {
    enabled: true,
    maxRetries: 3,
    retryInterval: 5,
    alertWebhook: '',
  },
  // 监控
  monitor: {
    enabled: true,
    interval: 2000,
    showCharts: true,
  },
}

// ============================================================================
// 工具函数
// ============================================================================
const $id = (root, id) => root.querySelector('#' + id)
const fmtBitrate = (kbps) => kbps >= 1000 ? (kbps / 1000).toFixed(1) + ' Mbps' : kbps + ' Kbps'
const fmtResolution = (w, h) => w && h ? `${w}×${h}` : '—'
const genJobId = () => globalThis.crypto?.randomUUID?.() ?? `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const genPath = () => `live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const clamp = (v, min, max) => Math.max(min, Math.min(max, v))

// 本地存储键
const STORAGE_KEY = 'xmedia:live:config'

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return { ...DEFAULT_CONFIG, ...JSON.parse(raw) }
  } catch {}
  return { ...DEFAULT_CONFIG }
}

function saveConfig(cfg) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)) } catch {}
}

// 合并预设到自定义参数
function applyPreset(cfg, presetId) {
  const preset = BUILTIN_PRESETS.find((p) => p.id === presetId)
  if (!preset) return cfg
  if (preset.id === 'passthrough') {
    return { ...cfg, custom: { ...cfg.custom, videoCodec: 'copy', audioCodec: 'copy' } }
  }
  if (preset.id === 'audio-only') {
    return { ...cfg, custom: { ...cfg.custom, videoCodec: 'none', audioCodec: preset.audioCodec, videoBitrate: 0, width: 0, height: 0, fps: 0, gop: 0 } }
  }
  return { ...cfg, custom: { ...cfg.custom, ...preset } }
}

// 构建 FFmpeg filter_complex（水印叠加）
// 注意：引擎内置 FFmpeg 未编译 drawtext 滤镜（文字水印 100% 初始化失败，
// 实测 0.1s 即死），因此这里永不生成 drawtext；文字水印在 startPublish
// 处被跳过并向用户给出明确提示。
function buildFilterComplex(cfg, outputWidth, outputHeight) {
  const wm = cfg.watermark
  if (!wm.enabled) return ''
  if (wm.type === 'image' && wm.imageUrl) {
    const pos = WATERMARK_POSITIONS.find((p) => p.value === wm.position) || WATERMARK_POSITIONS[3]
    // overlay 滤镜的 x/y 表达式原生支持 main_w/main_h/overlay_w/overlay_h（由
    // avfilter 在运行时求值），绝不能替换成 iw/ih——overlay 表达式里不存在这
    // 两个变量，替换后 filtergraph init 必失败（实测 2026-12-06：右上位置
    // 「main_w-overlay_w-10」被旧代码替换成「1280-iw-10」直接 init failed）。
    // 模板中的字面量 10 是默认边距，按用户设置替换。
    const m = String(Math.max(0, Number(wm.margin ?? 10) || 0))
    const x = pos.x.replaceAll('10', m)
    const y = pos.y.replaceAll('10', m)
    const head = `[1:v]format=rgba,colorchannelmixer=aa=${wm.opacity}[wm]`
    // 引擎侧 filtergraph 输出尺寸优先于 video_codec.width/height：挂水印时必须
    // 把 scale 显式串进图里，否则「720p 预设」会退回源分辨率（实测）。
    if (outputWidth > 0 && outputHeight > 0) {
      return `${head};[0:v]scale=${outputWidth}:${outputHeight}[base];[base][wm]overlay=${x}:${y}`
    }
    return `${head};[0:v][wm]overlay=${x}:${y}`
  }
  return ''
}

// ============================================================================
// 图表组件（零依赖 Canvas 迷你图表）
// ============================================================================
class MiniChart {
  constructor(canvas, { maxPoints = 60, color = 'var(--xm-accent)', background = 'transparent' } = {}) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.maxPoints = maxPoints
    this.color = color
    this.background = background
    this.data = []
    this.maxValue = 1
    this.resize()
    window.addEventListener('resize', () => this.resize())
  }
  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect()
    this.canvas.width = rect.width * devicePixelRatio
    this.canvas.height = (this.canvas.parentElement.clientHeight || 80) * devicePixelRatio
    this.ctx.scale(devicePixelRatio, devicePixelRatio)
    this.draw()
  }
  push(value) {
    this.data.push(value)
    if (this.data.length > this.maxPoints) this.data.shift()
    this.maxValue = Math.max(1, ...this.data, this.maxValue * 0.99) // 缓慢衰减
    this.draw()
  }
  draw() {
    const ctx = this.ctx
    const w = this.canvas.width / devicePixelRatio
    const h = this.canvas.height / devicePixelRatio
    ctx.clearRect(0, 0, w, h)
    if (this.background !== 'transparent') {
      ctx.fillStyle = this.background
      ctx.fillRect(0, 0, w, h)
    }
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
    // 当前值标注
    const last = this.data[this.data.length - 1]
    ctx.fillStyle = this.color
    ctx.font = '10px monospace'
    ctx.textAlign = 'right'
    ctx.fillText(this.formatValue(last), w - 4, 14)
  }
  formatValue(v) {
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M'
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K'
    return String(Math.round(v))
  }
}

// ============================================================================
// 插件主体
// ============================================================================
export default {
  id: 'live',
  title: '实时转码推流',
  area: 'sidebar',
  group: '媒体面',
  order: 10,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8M12 18v3"/></svg>',

  mount(el, ctx) {
    const { call, show, ui } = ctx
    const cfg = loadConfig()

    // 运行时状态
    let viewers = null
    let whep = null
    let statusTimer = null
    let poolTimer = null
    let mtxTimer = null
    let playbackError = ''
    let watchSeq = 0
    let currentJobId = null
    let currentMultiJobIds = [] // ABR 多任务 IDs
    let loopIntent = false
    let autoRepublishBusy = false // 播完自动重发进行中，防止状态轮询重复触发 watch()/startPublish()
    let engineStale = false
    let charts = {} // MiniChart 实例
    // 监控采样状态（全部用真实数据源，不做任何估算/编造）：
    // - monLast/monTs: MediaMTX path 累计字节计数与上次采样时刻（差分得码率）
    // - fpsFrames: <video> requestVideoFrameCallback 累计帧数（差分得实测帧率）
    let monLast = null
    let monTs = 0
    let fpsFrames = 0

    // DOM 渲染
    el.innerHTML = renderHTML(cfg)
    // 动态面板必须在 bindEvents 之前渲染：transcode-mode / wm-* / auth-* /
    // rec-* / retry-* 这些控件都住在空占位 div 里，先渲染才能绑定到。
    renderTranscodePanel(cfg)
    renderWatermarkPanel(cfg)
    renderAuthPanel(cfg)
    renderRecordPanel(cfg)
    renderRetryPanel(cfg)
    bindEvents(el, cfg)

    // 初始化
    async function initialize() {
      await checkMtx()
      await refreshViewers()
      await refreshPool()
      syncLoopIntent()
      const status = await refreshPublish()
      if (status && !status.error && status.running) {
        if (statusTimer === null) statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        await watch()
      }
      // 启动定时器
      mtxTimer = setInterval(() => { void checkMtx() }, 5000)
      poolTimer = setInterval(() => { void refreshPool() }, 2500)
    }

    // ========================================================================
    // 事件绑定
    // ========================================================================
    function bindEvents(root, cfg) {
      const $ = (id) => root.querySelector('#' + id)

      // ---- 基础输入 ----
      $('pick-file').addEventListener('click', async () => {
        const result = await call('xmedia.files.pick')
        if (result?.path) { $('input').value = result.path; $('input').dispatchEvent(new Event('input')) }
      })
      $('input').addEventListener('input', (e) => { cfg.input = e.target.value; saveConfig(cfg) })
      $('path').addEventListener('input', (e) => { cfg.path = e.target.value; saveConfig(cfg) })
      $('loop').addEventListener('change', (e) => { cfg.loop = e.target.checked; loopIntent = e.target.checked; saveConfig(cfg) })

      // ---- 转码面板：事件委托，避免 re-render 后监听丢失 ----
      // renderTranscodePanel 会重建 #transcode-mode / #preset-select /
      // #abr-ladder 与自定义输入，直接绑定会在每次切换模式后失效；统一委托到
      // root（root 不会被替换）。
      const CUSTOM_INPUT_IDS = ['vcodec', 'acodec', 'vbitrate', 'abitrate', 'width', 'height', 'fps', 'gop', 'profile', 'ffmpeg-preset', 'ffmpeg-tune']
      root.addEventListener('change', (e) => {
        const t = e.target
        const id = t.id
        if (id === 'transcode-mode') {
          cfg.transcodeMode = t.value
          saveConfig(cfg)
          renderTranscodePanel(cfg)
          // 重建后同步各子面板显示
          toggleWatermarkPanel()
          renderABRDetail(cfg)
          syncCustomInputs()
          renderPresetDetail(cfg)
        } else if (id === 'preset-select') {
          cfg.selectedPreset = t.value
          cfg = applyPreset(cfg, t.value)
          saveConfig(cfg)
          renderPresetDetail(cfg)
          syncCustomInputs()
        } else if (id === 'abr-ladder') {
          cfg.abrLadder = t.value
          const row = $('abr-custom-row')
          if (row) row.style.display = t.value === 'custom' ? '' : 'none'
          saveConfig(cfg)
          renderABRDetail(cfg)
        } else if (CUSTOM_INPUT_IDS.includes(id)) {
          syncCustomToConfig(cfg)
        }
      })
      function syncCustomInputs() {
        const c = cfg.custom
        const map = { vcodec: c.videoCodec, acodec: c.audioCodec, vbitrate: c.videoBitrate, abitrate: c.audioBitrate, width: c.width, height: c.height, fps: c.fps, gop: c.gop, profile: c.profile, 'ffmpeg-preset': c.preset, 'ffmpeg-tune': c.tune }
        Object.entries(map).forEach(([id, val]) => { const el = $(id); if (el) el.value = val })
      }
      function syncCustomToConfig(cfg) {
        cfg.custom = {
          videoCodec: $('vcodec').value,
          audioCodec: $('acodec').value,
          videoBitrate: parseInt($('vbitrate').value) || 0,
          audioBitrate: parseInt($('abitrate').value) || 0,
          width: parseInt($('width').value) || 0,
          height: parseInt($('height').value) || 0,
          fps: parseInt($('fps').value) || 0,
          gop: parseInt($('gop').value) || 0,
          profile: $('profile').value,
          preset: $('ffmpeg-preset').value,
          tune: $('ffmpeg-tune').value,
        }
        saveConfig(cfg)
      }

      // ---- 水印 ----
      $('wm-enabled').addEventListener('change', (e) => { cfg.watermark.enabled = e.target.checked; saveConfig(cfg); toggleWatermarkPanel() })
      $('wm-type').addEventListener('change', (e) => { cfg.watermark.type = e.target.value; saveConfig(cfg); toggleWatermarkPanel() })
      $('wm-image').addEventListener('input', (e) => { cfg.watermark.imageUrl = e.target.value; saveConfig(cfg) })
      $('wm-text').addEventListener('input', (e) => { cfg.watermark.text = e.target.value; saveConfig(cfg) })
      $('wm-fontsize').addEventListener('input', (e) => { cfg.watermark.fontSize = parseInt(e.target.value); saveConfig(cfg) })
      $('wm-color').addEventListener('input', (e) => { cfg.watermark.fontColor = e.target.value; saveConfig(cfg) })
      $('wm-opacity').addEventListener('input', (e) => { cfg.watermark.opacity = parseFloat(e.target.value); saveConfig(cfg) })
      $('wm-position').addEventListener('change', (e) => { cfg.watermark.position = e.target.value; saveConfig(cfg) })
      function toggleWatermarkPanel() {
        $('wm-panel').style.display = cfg.watermark.enabled ? '' : 'none'
        if (cfg.watermark.enabled) {
          $('wm-image-row').style.display = cfg.watermark.type === 'image' ? '' : 'none'
          $('wm-text-row').style.display = cfg.watermark.type === 'text' ? '' : 'none'
        }
      }

      // ---- 鉴权 ----
      $('auth-enabled').addEventListener('change', (e) => { cfg.auth.enabled = e.target.checked; saveConfig(cfg); $('auth-panel').style.display = e.target.checked ? '' : 'none' })
      $('auth-token').addEventListener('input', (e) => { cfg.auth.token = e.target.value; saveConfig(cfg) })
      $('auth-expire').addEventListener('input', (e) => { cfg.auth.tokenExpire = parseInt(e.target.value) || 3600; saveConfig(cfg) })
      $('auth-referer').addEventListener('input', (e) => { cfg.auth.refererWhitelist = e.target.value; saveConfig(cfg) })
      $('auth-ip-white').addEventListener('input', (e) => { cfg.auth.ipWhitelist = e.target.value; saveConfig(cfg) })
      $('auth-ip-black').addEventListener('input', (e) => { cfg.auth.ipBlacklist = e.target.value; saveConfig(cfg) })

      // ---- 录制 ----
      $('rec-enabled').addEventListener('change', (e) => { cfg.record.enabled = e.target.checked; saveConfig(cfg) })
      $('rec-format').addEventListener('change', (e) => { cfg.record.format = e.target.value; saveConfig(cfg) })
      $('rec-seg').addEventListener('input', (e) => { cfg.record.segmentDuration = parseInt(e.target.value) || 10; saveConfig(cfg) })
      $('rec-max').addEventListener('input', (e) => { cfg.record.maxDuration = parseInt(e.target.value) || 0; saveConfig(cfg) })

      // ---- 重试/告警 ----
      $('retry-enabled').addEventListener('change', (e) => { cfg.retry.enabled = e.target.checked; saveConfig(cfg) })
      $('retry-max').addEventListener('input', (e) => { cfg.retry.maxRetries = parseInt(e.target.value) || 3; saveConfig(cfg) })
      $('retry-interval').addEventListener('input', (e) => { cfg.retry.retryInterval = parseInt(e.target.value) || 5; saveConfig(cfg) })
      $('retry-webhook').addEventListener('input', (e) => { cfg.retry.alertWebhook = e.target.value; saveConfig(cfg) })

      // ---- 监控 ----
      $('mon-enabled').addEventListener('change', (e) => { cfg.monitor.enabled = e.target.checked; saveConfig(cfg); $('charts').style.display = e.target.checked ? 'grid' : 'none' })
      $('mon-interval').addEventListener('input', (e) => { cfg.monitor.interval = clamp(parseInt(e.target.value) || 2000, 500, 10000); saveConfig(cfg); restartStatusTimer() })

      // ---- 主操作按钮 ----
      $('go').addEventListener('click', () => { void goLive() })
      $('stop').addEventListener('click', async () => { await stopAll() })
      $('hls').addEventListener('click', watchHls)
      $('copy').addEventListener('click', copyWhep)

      // ---- MediaMTX 控制 ----
      $('mtx-check').addEventListener('click', async () => { show(await checkMtx()) })
      $('mtx-start').addEventListener('click', async () => {
        $('mtx-detail').textContent = '正在启动流服务…'
        try {
          const value = await call('mediamtx.start')
          renderMtx(value?.status ?? null)
          note('流服务已就绪，点「开播」即可推流', false)
          await refreshViewers()
        } catch (e) {
          $('mtx-detail').textContent = String(e?.message ?? e).slice(0, 160)
          note('流服务启动失败', true)
        }
      })

      // ---- ABR 自定义预设勾选 ----
      root.addEventListener('change', (e) => {
        if (e.target.matches('.abr-preset-check')) {
          const presetId = e.target.dataset.preset
          if (e.target.checked) {
            if (!cfg.customPresets.includes(presetId)) cfg.customPresets.push(presetId)
          } else {
            cfg.customPresets = cfg.customPresets.filter((p) => p !== presetId)
          }
          saveConfig(cfg)
          renderABRDetail(cfg)
        }
      })

      // 动态面板已在 bindEvents 之前渲染；这里只做初始显示同步（不重建 DOM，
      // 否则会破坏上面刚绑定的监听）。
      toggleWatermarkPanel()
      renderABRDetail(cfg)
      syncCustomInputs()
      renderPresetDetail(cfg)
    }

    function bindTranscodeEvents() {
      const $ = (id) => el.querySelector('#' + id)
      $('preset-select')?.addEventListener('change', (e) => {
        cfg.selectedPreset = e.target.value
        cfg = applyPreset(cfg, e.target.value)
        saveConfig(cfg)
        renderPresetDetail(cfg)
        syncCustomInputs()
      })
      // 自定义输入
      const inputs = ['vcodec', 'acodec', 'vbitrate', 'abitrate', 'width', 'height', 'fps', 'gop', 'profile', 'ffmpeg-preset', 'ffmpeg-tune']
      inputs.forEach((id) => {
        const element = $(id)
        if (element) element.addEventListener('change', () => {
          cfg.custom = {
            videoCodec: $('vcodec').value,
            audioCodec: $('acodec').value,
            videoBitrate: parseInt($('vbitrate').value) || 0,
            audioBitrate: parseInt($('abitrate').value) || 0,
            width: parseInt($('width').value) || 0,
            height: parseInt($('height').value) || 0,
            fps: parseInt($('fps').value) || 0,
            gop: parseInt($('gop').value) || 0,
            profile: $('profile').value,
            preset: $('ffmpeg-preset').value,
            tune: $('ffmpeg-tune').value,
          }
          saveConfig(cfg)
        })
      })
    }

    // ========================================================================
    // 渲染函数
    // ========================================================================
    function renderHTML(cfg) {
      return `
      <header class="view-head">
        <h1>实时转码推流</h1>
        <p>云厂商级一键开播：预设/ABR/水印/鉴权/监控全内置。媒体字节不经过 Host，xmedia-kit 直推 MediaMTX，浏览器 WHEP/HLS 直连。</p>
      </header>

      <!-- MediaMTX 状态栏 -->
      <div class="panel" style="margin-bottom:12px">
        <div class="row" style="align-items:center;gap:8px">
          <span id="mtx-badge" class="badge pause" title="MediaMTX 流服务状态">流服务检测中…</span>
          <button id="mtx-start" class="btn primary" style="display:none">启动流服务</button>
          <button id="mtx-check" class="btn">检测状态</button>
          <span id="mtx-detail" class="label"></span>
        </div>
      </div>

      <!-- 主操作区：开播/停播/观看 -->
      <div class="panel">
        <div class="row" style="gap:12px;align-items:flex-end;flex-wrap:wrap">
          <div style="flex:1 1 320px;min-width:280px">
            <label class="label">输入源</label>
            <!-- min-width:0 + nowrap：size=46 输入框固有宽度 ~450px，flex 项默认
                 min-width:auto 不可收缩，加上 .row 全局 flex-wrap:wrap 会把
                 「选择文件」按钮挤到下一行（实测 2026-12-06）。 -->
            <div class="row" style="gap:6px;flex-wrap:nowrap">
              <input id="input" class="grow" style="min-width:0" size="46" list="live-presets" placeholder="本地文件、https://… 或 FFmpeg 设备 URI (avfoundation/x11grab/gdigrab)" value="${cfg.input}">
              <button id="pick-file" class="btn" title="选择本地文件" style="white-space:nowrap">📁 选择文件</button>
              <datalist id="live-presets">
                <option value="/path/to/video.mp4">
                <option value="https://example.com/live.m3u8">
                <option value="rtsp://camera.local:554/stream">
                <option value="avfoundation:0:0">
                <option value="x11grab::0:0">
              </datalist>
            </div>
          </div>
          <div style="flex:0 0 160px;min-width:140px">
            <label class="label">流路径</label>
            <input id="path" style="min-width:0;width:100%" size="18" placeholder="留空自动生成" value="${cfg.path}">
          </div>
          <div style="flex:0 0 auto;display:flex;align-items:center;gap:6px">
            <label class="label" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap">
              <input id="loop" type="checkbox" ${cfg.loop ? 'checked' : ''}> 循环推流
            </label>
            <button id="go" class="btn primary" style="padding:7px 20px;font-size:14px">▶ 开播</button>
            <button id="stop" class="btn" style="display:none;padding:7px 20px">■ 停播</button>
            <button id="hls" class="btn">HLS 回退</button>
          </div>
        </div>

        <!-- 状态徽章 + 进度 + 关键指标 -->
        <div class="row" style="margin-top:12px;align-items:center;gap:10px;flex-wrap:wrap">
          <span id="live-badge" class="badge cancel">未开播</span>
          <div class="bar" style="width:180px;flex:1 1 180px"><i id="live-progress"></i></div>
          <span id="live-metric" class="label"></span>
          <span id="live-codec" class="badge pause" style="display:none"></span>
        </div>
        <div id="player-state" class="hint">点「开播」后将自动等待首帧并接通画面</div>
      </div>

      <!-- 转码配置：三层渐进披露 -->
      <details class="panel" open>
        <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">⚙ 转码配置（预设 / ABR阶梯 / 自定义）</summary>
        <div id="transcode-panel" style="margin-top:12px"></div>
      </details>

      <!-- 水印配置 -->
      <details class="panel">
        <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🖼 水印/Logo 叠加</summary>
        <div id="watermark-panel" style="margin-top:12px"></div>
      </details>

      <!-- 推流鉴权 -->
      <details class="panel">
        <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🔐 推流鉴权/防盗链</summary>
        <div id="auth-panel" style="margin-top:12px;display:${cfg.auth.enabled ? '' : 'none'}"></div>
      </details>

      <!-- 录制配置 -->
      <details class="panel">
        <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">💾 录制配置</summary>
        <div id="record-panel" style="margin-top:12px"></div>
      </details>

      <!-- 重试/告警 -->
      <details class="panel">
        <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">🔁 失败重试与告警</summary>
        <div id="retry-panel" style="margin-top:12px"></div>
      </details>

      <!-- 实时监控图表 -->
      <details class="panel" id="charts-wrap" open>
        <summary class="label" style="cursor:pointer;font-size:13px;font-weight:600">📊 实时监控大盘</summary>
        <div class="row" style="gap:12px;align-items:center;margin-top:12px;flex-wrap:wrap">
          <label class="row" style="gap:6px;align-items:center"><input id="mon-enabled" type="checkbox" ${cfg.monitor.enabled ? 'checked' : ''}> 启用实时监控</label>
          <label class="row" style="gap:6px;align-items:center"><span class="label">采样间隔</span><input id="mon-interval" type="number" min="500" max="10000" step="500" value="${cfg.monitor.interval}" style="width:100px"> 毫秒</label>
        </div>
        <div id="charts" style="margin-top:12px;display:${cfg.monitor.enabled ? 'grid' : 'none'};grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px"></div>
      </details>

      <!-- 多流任务池 -->
      <div class="panel">
        <h2>多流任务池</h2>
        <table class="jobs" id="pool-table">
          <thead><tr><th>任务 ID</th><th>路径</th><th>模式</th><th>状态</th><th>进度</th><th>码率/分辨率</th><th>操作</th></tr></thead>
          <tbody id="pool-body"><tr><td colspan="7">读取中…</td></tr></tbody>
        </table>
        <p class="hint">每次「开播」可生成单路或 ABR 多码率任务。每路按路径自动录制为 fMP4；录好的段在「推流状态 → 录制回放」里「加入同步」即可多画面时间线对齐播放。</p>
      </div>

      <!-- 实时画面 -->
      <div class="panel">
        <h2>实时画面</h2>
        <video id="video" controls autoplay playsinline muted style="width:100%;aspect-ratio:16/9;background:#000;border-radius:10px"></video>
        <details style="margin-top:10px">
          <summary class="label" style="cursor:pointer">观看地址（展开可复制）</summary>
          <div id="urls" style="margin-top:8px;font-family:var(--xm-mono);font-size:11.5px;color:var(--xm-muted);word-break:break-all">观看地址读取中…</div>
          <button id="copy" class="btn" style="margin-top:8px">复制 WHEP 地址</button>
        </details>
      </div>

      <!-- 原理与排查 -->
      <details class="panel">
        <summary class="label" style="cursor:pointer">原理与排查</summary>
        <p class="hint">
          实时推流<strong>默认重新编码（libx264）</strong>，保证规律关键帧——直接 stream copy 长 GOP 片源时 WebRTC 等不到 IDR，画面会一直黑；同时只保留视频，MediaMTX 的 WHEP 不支持 AAC 音轨。
          <br>ABR 模式下，单次开播会并发启动多个编码任务，分别推向 <code>path_1080p</code> / <code>path_720p</code> 等子路径，播放端可自适应切换（需前端播放器支持）。
          <br>有限片源按实时配速推完会断开推流；<strong>默认不循环</strong>，勾选「循环推流」后才会自动重新发布并重连，直到取消勾选、点「停播」或关闭页面。
          每次循环起点有约 2–4 秒黑屏（重新发布到首帧到达）。若需完全无间断画面，请用屏幕采集等无限输入源（FFmpeg 设备 URI：macOS avfoundation / Linux x11grab / Windows gdigrab）。
          <br>水印通过 FFmpeg filter_complex 叠加，图片水印支持透明度；文字水印支持字体/颜色/大小。鉴权建议配合 MediaMTX <code>rtmpAuth</code> / <code>hlsAuth</code> / <code>webrtcAuth</code> 使用。
        </p>
      </details>
    `
    }

    // 渲染转码配置面板（核心：三层模式）
    function renderTranscodePanel(cfg) {
      const panel = el.querySelector('#transcode-panel')
      const mode = cfg.transcodeMode
      panel.innerHTML = `
        <div class="row" style="margin-bottom:12px;gap:16px;align-items:center;flex-wrap:wrap">
          <span class="label">转码模式</span>
          <select id="transcode-mode" class="btn" style="padding:6px 12px;min-width:160px">
            <option value="preset" ${mode === 'preset' ? 'selected' : ''}>单预设</option>
            <option value="abr" ${mode === 'abr' ? 'selected' : ''}>ABR 多码率阶梯</option>
            <option value="custom" ${mode === 'custom' ? 'selected' : ''}>完全自定义</option>
          </select>
        </div>

        <div id="mode-preset" style="display:${mode === 'preset' ? '' : 'none'}">
          ${renderPresetMode(cfg)}
        </div>
        <div id="mode-abr" style="display:${mode === 'abr' ? '' : 'none'}">
          ${renderABRMode(cfg)}
        </div>
        <div id="mode-custom" style="display:${mode === 'custom' ? '' : 'none'}">
          ${renderCustomMode(cfg)}
        </div>
      `
    }

    function renderPresetMode(cfg) {
      const preset = BUILTIN_PRESETS.find((p) => p.id === cfg.selectedPreset) || BUILTIN_PRESETS[2]
      return `
        <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
          <span class="label">选择预设</span>
          <select id="preset-select" class="btn" style="min-width:200px;padding:6px 12px">
            ${BUILTIN_PRESETS.map((p) => `<option value="${p.id}" ${p.id === cfg.selectedPreset ? 'selected' : ''}>${p.name} ${p.id !== 'passthrough' && p.id !== 'audio-only' ? `(${fmtBitrate(p.videoBitrate)} / ${fmtResolution(p.width, p.height)} @ ${p.fps}fps)` : ''}</option>`).join('')}
          </select>
        </div>
        <div id="preset-detail" style="margin-top:8px;padding:10px;background:var(--xm-panel-soft);border-radius:8px;font-size:12px;font-family:var(--xm-mono)">
          ${renderPresetDetail(cfg)}
        </div>
        <p class="hint">「直通」不转码直接转发；「纯音频」仅转码音频轨。其余预设均为重新编码，保证规律关键帧。如需调整参数，请切换到「完全自定义」模式。</p>
      `
    }

    function renderPresetDetail(cfg) {
      const preset = BUILTIN_PRESETS.find((p) => p.id === cfg.selectedPreset) || BUILTIN_PRESETS[2]
      if (preset.id === 'passthrough') return '<span style="color:var(--xm-accent)">直通模式：不转码，原封不动转发。要求源已为标准编码（H.264 + AAC，关键帧间隔规律）。</span>'
      if (preset.id === 'audio-only') return '<span style="color:var(--xm-accent)">纯音频模式：仅转码音频为 AAC，视频轨丢弃。适合电台/播客直播。</span>'
      return `
        <strong>${preset.name}</strong> · ${preset.desc}
        <br>编码器: <code>${preset.videoCodec}</code> / <code>${preset.audioCodec}</code> · 码率: <code>${fmtBitrate(preset.videoBitrate)}</code> / <code>${fmtBitrate(preset.audioBitrate)}</code>
        <br>分辨率: <code>${fmtResolution(preset.width, preset.height)}</code> · 帧率: <code>${preset.fps}fps</code> · GOP: <code>${preset.gop}</code> · Profile: <code>${preset.profile}</code>
        <br>FFmpeg preset: <code>veryfast</code> · tune: <code>zerolatency</code>
      `
    }

    function renderABRMode(cfg) {
      const ladder = ABR_LADDERS[cfg.abrLadder] || ABR_LADDERS['live-standard']
      const presets = ladder.presets.length ? ladder.presets : cfg.customPresets
      return `
        <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
          <span class="label">阶梯预设</span>
          <select id="abr-ladder" class="btn" style="min-width:200px;padding:6px 12px">
            ${Object.entries(ABR_LADDERS).map(([k, v]) => `<option value="${k}" ${k === cfg.abrLadder ? 'selected' : ''}>${v.name}</option>`).join('')}
          </select>
        </div>
        <div id="abr-custom-row" style="display:${cfg.abrLadder === 'custom' ? '' : 'none'};margin-bottom:8px">
          <span class="label">自定义勾选预设：</span>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-left:60px">
            ${BUILTIN_PRESETS.filter((p) => !['passthrough', 'audio-only'].includes(p.id)).map((p) => `
              <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer">
                <input type="checkbox" class="abr-preset-check" data-preset="${p.id}" ${presets.includes(p.id) ? 'checked' : ''}>
                ${p.name} (${fmtBitrate(p.videoBitrate)}/${fmtResolution(p.width,p.height)})
              </label>
            `).join('')}
          </div>
        </div>
        <div id="abr-detail" style="padding:10px;background:var(--xm-panel-soft);border-radius:8px;font-size:12px;font-family:var(--xm-mono)">
          ${renderABRDetail(cfg)}
        </div>
        <p class="hint">ABR 模式下，「开播」会并发启动 ${presets.length} 个编码任务，分别推向 <code>${cfg.path || 'live-xxx'}_1080p</code> / <code>_720p</code> 等子路径。播放端需支持自适应码率切换（如 hls.js / dash.js）。录制会为每个子路径分别生成 fMP4 段。</p>
      `
    }

    function renderABRDetail(cfg) {
      const ladder = ABR_LADDERS[cfg.abrLadder] || ABR_LADDERS['live-standard']
      const presets = ladder.presets.length ? ladder.presets : cfg.customPresets
      if (presets.length === 0) return '<span style="color:var(--xm-danger)">未选择任何预设，请至少勾选一个</span>'
      const rows = presets.map((pid) => {
        const p = BUILTIN_PRESETS.find((x) => x.id === pid)
        return p ? `<tr><td>${p.name}</td><td>${fmtBitrate(p.videoBitrate)}</td><td>${fmtResolution(p.width, p.height)}</td><td>${p.fps}fps</td><td>${p.gop}</td><td>${p.profile}</td></tr>` : ''
      }).join('')
      return `
        <strong>${ladder.name}</strong> · 共 ${presets.length} 档 · ${ladder.desc}
        <table class="jobs" style="margin-top:8px;font-size:11px">
          <thead><tr><th>预设</th><th>视频码率</th><th>分辨率</th><th>帧率</th><th>GOP</th><th>Profile</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        总估算出流带宽: <strong>${fmtBitrate(presets.reduce((sum, pid) => sum + (BUILTIN_PRESETS.find(p => p.id === pid)?.videoBitrate || 0), 0))}</strong> (不含音频/开销)
      `
    }

    function renderCustomMode(cfg) {
      const c = cfg.custom
      return `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-bottom:8px">
          <div><label class="label">视频编码器</label><select id="vcodec" class="btn" style="width:100%"><option value="libx264" ${c.videoCodec==='libx264'?'selected':''}>libx264 (CPU)</option><option value="h264_videotoolbox" ${c.videoCodec==='h264_videotoolbox'?'selected':''}>h264_videotoolbox (macOS 硬编)</option><option value="h264_nvenc" ${c.videoCodec==='h264_nvenc'?'selected':''}>h264_nvenc (NVIDIA)</option><option value="h264_qsv" ${c.videoCodec==='h264_qsv'?'selected':''}>h264_qsv (Intel)</option><option value="h264_amf" ${c.videoCodec==='h264_amf'?'selected':''}>h264_amf (AMD)</option><option value="libx265" ${c.videoCodec==='libx265'?'selected':''}>libx265 (HEVC)</option><option value="copy" ${c.videoCodec==='copy'?'selected':''}>copy (直通)</option></select></div>
          <div><label class="label">音频编码器</label><select id="acodec" class="btn" style="width:100%"><option value="aac" ${c.audioCodec==='aac'?'selected':''}>aac</option><option value="libmp3lame" ${c.audioCodec==='libmp3lame'?'selected':''}>mp3</option><option value="copy" ${c.audioCodec==='copy'?'selected':''}>copy</option><option value="none" ${c.audioCodec==='none'?'selected':''}>无音频</option></select></div>
          <div><label class="label">视频码率</label><input id="vbitrate" type="number" class="grow" min="0" max="50000" step="100" value="${c.videoBitrate}" placeholder="Kbps, 0=VBR"></div>
          <div><label class="label">音频码率</label><input id="abitrate" type="number" class="grow" min="0" max="512" step="8" value="${c.audioBitrate}" placeholder="Kbps"></div>
          <div><label class="label">宽度</label><input id="width" type="number" class="grow" min="0" max="7680" step="2" value="${c.width}"></div>
          <div><label class="label">高度</label><input id="height" type="number" class="grow" min="0" max="4320" step="2" value="${c.height}"></div>
          <div><label class="label">帧率</label><input id="fps" type="number" class="grow" min="1" max="120" step="1" value="${c.fps}"></div>
          <div><label class="label">GOP 大小</label><input id="gop" type="number" class="grow" min="0" max="500" step="1" value="${c.gop}" placeholder="0=自动(2*fps)"></div>
          <div><label class="label">H.264 Profile</label><select id="profile" class="btn" style="width:100%"><option value="baseline" ${c.profile==='baseline'?'selected':''}>baseline（实时推流固定值）</option><option value="main" ${c.profile==='main'?'selected':''}>main（仅离线转码生效）</option><option value="high" ${c.profile==='high'?'selected':''}>high（仅离线转码生效）</option></select></div>
          <div><label class="label">FFmpeg preset</label><select id="ffmpeg-preset" class="btn" style="width:100%"><option value="ultrafast" ${c.preset==='ultrafast'?'selected':''}>ultrafast</option><option value="superfast" ${c.preset==='superfast'?'selected':''}>superfast</option><option value="veryfast" ${c.preset==='veryfast'?'selected':''}>veryfast</option><option value="faster" ${c.preset==='faster'?'selected':''}>faster</option><option value="fast" ${c.preset==='fast'?'selected':''}>fast</option><option value="medium" ${c.preset==='medium'?'selected':''}>medium</option></select></div>
          <div><label class="label">FFmpeg tune</label><select id="ffmpeg-tune" class="btn" style="width:100%"><option value="zerolatency" ${c.tune==='zerolatency'?'selected':''}>zerolatency</option><option value="fastdecode" ${c.tune==='fastdecode'?'selected':''}>fastdecode</option><option value="film" ${c.tune==='film'?'selected':''}>film</option><option value="animation" ${c.tune==='animation'?'selected':''}>animation</option><option value="" ${c.tune===''?'selected':''}>无</option></select></div>
        </div>
        <p class="hint">完全自定义模式：所有参数直接透传给 FFmpeg。建议保持 <code>zerolatency</code> tune 以获得最低延迟。GOP=0 时引擎按 2×fps 自动计算。宽/高=0 时保持源分辨率。<strong>注意：实时推流（RTMP→MediaMTX）为保证 WebRTC/WHEP 兼容会固定 baseline profile 并禁用 B 帧</strong>，main/high 仅对离线文件转码生效。</p>
      `
    }

    // 水印面板
    function renderWatermarkPanel(cfg) {
      const wm = cfg.watermark
      el.querySelector('#watermark-panel').innerHTML = `
        <div class="row" style="gap:12px;align-items:center;margin-bottom:8px">
          <span class="label">启用水印</span>
          <input id="wm-enabled" type="checkbox" ${wm.enabled ? 'checked' : ''}>
          <span class="label">类型</span>
          <select id="wm-type" class="btn" style="min-width:140px"><option value="image" ${wm.type==='image'?'selected':''}>图片水印</option><option value="text" ${wm.type==='text'?'selected':''}>文字水印（当前引擎不可用）</option></select>
        </div>
        <div id="wm-panel" style="display:${wm.enabled ? '' : 'none'}">
          <div id="wm-image-row" style="display:${wm.type==='image' ? '' : 'none'}">
            <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">图片 URL</span><input id="wm-image" class="grow" placeholder="https://example.com/logo.png (支持 PNG/WebP/SVG，建议透明背景)" value="${wm.imageUrl}"></div>
          </div>
          <div id="wm-text-row" style="display:${wm.type==='text' ? '' : 'none'}">
            <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">文字内容</span><input id="wm-text" class="grow" value="${wm.text}"></div>
            <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">字号</span><input id="wm-fontsize" type="number" min="8" max="200" value="${wm.fontSize}" style="width:80px"><span class="label">颜色</span><input id="wm-color" type="color" value="${wm.fontColor}" style="width:40px;height:32px;border-radius:6px"></div>
          </div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">透明度</span><input id="wm-opacity" type="range" min="0" max="1" step="0.05" value="${wm.opacity}" style="flex:1 1 200px"><span id="wm-opacity-val" class="label">${(wm.opacity*100).toFixed(0)}%</span></div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">位置</span><select id="wm-position" class="btn" style="min-width:140px">${WATERMARK_POSITIONS.map(p => `<option value="${p.value}" ${p.value===wm.position?'selected':''}>${p.label}</option>`).join('')}</select><span class="label">边距</span><input id="wm-margin" type="number" min="0" max="100" value="${wm.margin}" style="width:80px">px</div>
        </div>
        <p class="hint">图片水印：推荐 PNG/WebP 透明背景，FFmpeg 通过 <code>overlay</code> 滤镜叠加。文字水印：依赖 FFmpeg 的 <code>drawtext</code> 滤镜，<strong>当前引擎内置的 FFmpeg 构建未编译 drawtext，选择文字水印开播会失败</strong>——请改用图片水印（可先用任意工具把文字渲染成 PNG）。位置采用九宫格，坐标表达式会自动适配输出分辨率。</p>
      `
      // 透明度显示联动
      const opacityEl = el.querySelector('#wm-opacity')
      const opacityVal = el.querySelector('#wm-opacity-val')
      if (opacityEl && opacityVal) opacityEl.addEventListener('input', () => { opacityVal.textContent = (parseFloat(opacityEl.value)*100).toFixed(0)+'%' })
    }

    // 鉴权面板
    function renderAuthPanel(cfg) {
      const auth = cfg.auth
      el.querySelector('#auth-panel').innerHTML = `
        <div class="row" style="gap:12px;align-items:center;margin-bottom:8px">
          <span class="label">启用鉴权</span>
          <input id="auth-enabled" type="checkbox" ${auth.enabled ? 'checked' : ''}>
        </div>
        <div id="auth-panel-inner" style="display:${auth.enabled ? '' : 'none'}">
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">Token</span><input id="auth-token" class="grow" placeholder="留空则不校验 Token" value="${auth.token}"><span class="label">过期(秒)</span><input id="auth-expire" type="number" min="60" max="86400" value="${auth.tokenExpire}" style="width:100px"></div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">Referer 白名单</span><input id="auth-referer" class="grow" placeholder="每行一个域名，如 example.com&#10;*.partner.com" value="${auth.refererWhitelist}"></div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">IP 白名单</span><input id="auth-ip-white" class="grow" placeholder="每行一个 CIDR，如 192.168.1.0/24&#10;10.0.0.1" value="${auth.ipWhitelist}"></div>
          <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">IP 黑名单</span><input id="auth-ip-black" class="grow" placeholder="每行一个 CIDR" value="${auth.ipBlacklist}"></div>
        </div>
        <p class="hint">鉴权配置需配合 MediaMTX 侧 <code>rtmpAuth</code> / <code>hlsAuth</code> / <code>webrtcAuth</code> 使用（指向 Host 的 <code>/api/rtmp-auth</code> 等端点）。Host 会在收到推流/播放请求时校验 Token/Referer/IP。Token 采用 HMAC-SHA256 签名，过期时间建议 1-2 小时。</p>
      `
    }

    // 录制面板
    function renderRecordPanel(cfg) {
      const rec = cfg.record
      el.querySelector('#record-panel').innerHTML = `
        <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
          <span class="label">启用录制</span>
          <input id="rec-enabled" type="checkbox" ${rec.enabled ? 'checked' : ''}>
          <span class="label">格式</span>
          <select id="rec-format" class="btn" style="min-width:120px"><option value="fmp4" ${rec.format==='fmp4'?'selected':''}>fMP4 (推荐，可Seek)</option><option value="mp4" ${rec.format==='mp4'?'selected':''}>MP4</option><option value="flv" ${rec.format==='flv'?'selected':''}>FLV</option><option value="hls" ${rec.format==='hls'?'selected':''}>HLS (m3u8+ts)</option></select>
          <span class="label">分段时长</span><input id="rec-seg" type="number" min="2" max="600" value="${rec.segmentDuration}" style="width:80px">秒
          <span class="label">最大时长</span><input id="rec-max" type="number" min="0" max="86400" value="${rec.maxDuration}" style="width:80px">秒 (0=不限)
        </div>
        <p class="hint">fMP4 格式支持精准 Seek 和同步回放；MP4/FLV 为传统容器；HLS 产出 m3u8+ts 段。分段按关键帧边界切分，实际时长约为设定值±关键帧间隔。最大时长超限后自动分片或停止（视引擎策略）。</p>
      `
    }

    // 重试/告警面板
    function renderRetryPanel(cfg) {
      const retry = cfg.retry
      el.querySelector('#retry-panel').innerHTML = `
        <div class="row" style="gap:12px;align-items:center;margin-bottom:8px">
          <span class="label">启用自动重试</span>
          <input id="retry-enabled" type="checkbox" ${retry.enabled ? 'checked' : ''}>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-bottom:8px">
          <div><label class="label">最大重试次数</label><input id="retry-max" type="number" min="0" max="10" value="${retry.maxRetries}" style="width:100%"></div>
          <div><label class="label">重试间隔</label><input id="retry-interval" type="number" min="1" max="300" value="${retry.retryInterval}" style="width:100%">秒</div>
          <div><label class="label">告警 Webhook</label><input id="retry-webhook" class="grow" placeholder="https://hooks.slack.com/... 或 钉钉/飞书 Webhook URL" value="${retry.alertWebhook}"></div>
        </div>
        <p class="hint">推流/编码失败时自动重试（最多 N 次，间隔 M 秒）。重试耗尽后触发 Webhook 告警（POST JSON：{jobId, path, error, timestamp, retries}）。配合云厂商监控（Prometheus/云监控）可实现秒级感知。</p>
      `
    }

    // 监控图表初始化
    function initCharts() {
      const wrap = el.querySelector('#charts')
      if (!wrap) return
      wrap.innerHTML = `
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">推流码率</div><canvas id="chart-vbitrate" style="width:100%;height:80px"></canvas><div class="label" id="chart-vbitrate-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">出向码率</div><canvas id="chart-abitrate" style="width:100%;height:80px"></canvas><div class="label" id="chart-abitrate-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">播放帧率（实测）</div><canvas id="chart-fps" style="width:100%;height:80px"></canvas><div class="label" id="chart-fps-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">解码丢帧</div><canvas id="chart-drop" style="width:100%;height:80px"></canvas><div class="label" id="chart-drop-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">端到端延迟</div><canvas id="chart-latency" style="width:100%;height:80px"></canvas><div class="label" id="chart-latency-val" style="margin-top:4px">—</div></div>
        <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">观看者数</div><canvas id="chart-viewers" style="width:100%;height:80px"></canvas><div class="label" id="chart-viewers-val" style="margin-top:4px">—</div></div>
      `
      charts = {
        vbitrate: new MiniChart(el.querySelector('#chart-vbitrate'), { color: 'var(--xm-accent)' }),
        abitrate: new MiniChart(el.querySelector('#chart-abitrate'), { color: '#06b6d4' }),
        fps: new MiniChart(el.querySelector('#chart-fps'), { color: 'var(--xm-ok)' }),
        drop: new MiniChart(el.querySelector('#chart-drop'), { color: 'var(--xm-danger)' }),
        latency: new MiniChart(el.querySelector('#chart-latency'), { color: 'var(--xm-warn)' }),
        viewers: new MiniChart(el.querySelector('#chart-viewers'), { color: '#a855f7' }),
      }
    }

    // 帧率计量：在视频元素上挂 requestVideoFrameCallback，累计解码输出帧数。
    // 视频元素会被 freshVideo() 重建，dataset 守卫防同一元素重复挂载。
    function ensureFpsMeter(video) {
      if (!video || video.dataset.fpsMeter === '1') return
      if (!video.requestVideoFrameCallback) return
      video.dataset.fpsMeter = '1'
      const tick = () => { fpsFrames++; video.requestVideoFrameCallback(tick) }
      video.requestVideoFrameCallback(tick)
    }

    function updateCharts(status) {
      if (!cfg.monitor.enabled || !status) return
      // 真实数据源（不编数据）：
      // - 推流码率/出向码率: MediaMTX path 累计字节差分（宿主 xmedia.media.stats 代理；
      //   浏览器直连 9997 会被 CORS 拦）。MediaMTX 不按轨道拆字节，故不再假装
      //   分「视频/音频」两张卡。
      // - 播放帧率: requestVideoFrameCallback 实测解码输出帧率。
      // - 解码丢帧: getVideoPlaybackQuality().droppedVideoFrames（浏览器解码侧）。
      // - 观看者数: MediaMTX readerCount。
      // - 端到端延迟: WHEP/原生 HLS 均无实测真源，如实显示不可用而不是编个值。
      const path = status && status.viewers && status.viewers.path
      if (!path) return
      void (async () => {
        try {
          const stats = await call('xmedia.media.stats', { path })
          const val = (id, text) => { const n = el.querySelector('#' + id); if (n) n.textContent = text }
          const now = Date.now()
          const dt = monTs > 0 ? (now - monTs) / 1000 : 0
          monTs = now
          if (!stats || !stats.online) {
            monLast = null
            val('chart-vbitrate-val', '流未在线')
            val('chart-abitrate-val', '—')
            return
          }
          if (monLast && dt > 0.2) {
            const kbpsIn = Math.max(0, Math.round((stats.inboundBytes - monLast.in) * 8 / dt / 1000))
            const kbpsOut = Math.max(0, Math.round((stats.outboundBytes - monLast.out) * 8 / dt / 1000))
            charts.vbitrate.push(kbpsIn)
            val('chart-vbitrate-val', fmtBitrate(kbpsIn) + '/s（视频+音频）')
            charts.abitrate.push(kbpsOut)
            val('chart-abitrate-val', fmtBitrate(kbpsOut) + '/s')
            charts.viewers.push(stats.readerCount)
            val('chart-viewers-val', String(stats.readerCount))
          }
          monLast = { in: stats.inboundBytes, out: stats.outboundBytes }
          // 播放帧率 + 解码丢帧（浏览器侧实测；未在观看时显示未播放）
          const video = el.querySelector('#video')
          if (video) {
            ensureFpsMeter(video)
            if (dt > 0.2 && !video.paused && !video.ended && video.readyState >= 2) {
              // 差分后必须清零：否则变成「累计帧数/间隔」，数值随播放时长
              // 线性爬升（实测出现过 496 fps 的假数据）。
              const fps = fpsFrames / dt
              fpsFrames = 0
              charts.fps.push(fps)
              val('chart-fps-val', fps.toFixed(1) + ' fps')
            } else {
              fpsFrames = 0 // 暂停/未就绪期间不累计旧帧，避免恢复时出现尖峰
            }
            if (typeof video.getVideoPlaybackQuality === 'function') {
              const q = video.getVideoPlaybackQuality()
              charts.drop.push(q.droppedVideoFrames)
              val('chart-drop-val', `累计 ${q.droppedVideoFrames} / 总帧 ${q.totalVideoFrames}`)
            }
          } else {
            val('chart-fps-val', '未观看')
          }
          val('chart-latency-val', '不可用（WHEP/原生 HLS 无实测真源）')
        } catch { /* 采样失败保留上次值，下轮重试 */ }
      })()
    }

    // ========================================================================
    // 核心业务逻辑
    // ========================================================================
    const note = (text, isError) => {
      playbackError = isError ? text : ''
      const elState = el.querySelector('#player-state')
      if (elState) { elState.textContent = text; elState.style.color = isError ? 'var(--xm-danger)' : '' }
    }

    function freshVideo() {
      const old = el.querySelector('#video')
      const video = document.createElement('video')
      video.id = 'video'
      video.controls = true
      video.autoplay = true
      video.playsInline = true
      video.muted = true
      video.style.cssText = 'width:100%;aspect-ratio:16/9;background:#000;border-radius:10px'
      old.replaceWith(video)
      return video
    }

    function stopViewer() {
      if (whep) { whep.close(); whep = null }
      const v = el.querySelector('#video')
      if (v) { v.srcObject = null; v.removeAttribute('src'); v.load() }
      note('已停止观看', false)
    }

    const hasDecodableVideo = (video) => !!video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
    async function waitForFrames(video, timeoutMs, stillActive) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline && stillActive()) {
        if (hasDecodableVideo(video)) return true
        await wait(250)
      }
      return hasDecodableVideo(video)
    }

    // 构建发布参数（根据转码模式）
    function buildPublishParams(baseParams) {
      const params = { ...baseParams }
      if (cfg.transcodeMode === 'preset') {
        const preset = BUILTIN_PRESETS.find((p) => p.id === cfg.selectedPreset)
        if (preset && preset.id !== 'passthrough' && preset.id !== 'audio-only') {
          params.videoCodec = preset.videoCodec
          params.audioCodec = preset.audioCodec
          params.format = 'flv'
          // 预设的分辨率/帧率/GOP 必须显式下发：引擎侧没有这些字段时按源
          // 分辨率与源帧率编码，「720p 标清」实际会推出源的 1080p（实测）。
          // 实时推流 profile 由引擎固定 baseline（WHEP 兼容），无需下发。
          params.width = preset.width || undefined
          params.height = preset.height || undefined
          params.fps = preset.fps || undefined
          params.gop = preset.gop || undefined
          params.filterComplex = buildFilterComplex(cfg, preset.width, preset.height)
        } else if (preset.id === 'passthrough') {
          params.videoCodec = 'copy'
          params.audioCodec = 'copy'
          params.format = 'flv'
        } else if (preset.id === 'audio-only') {
          params.videoCodec = 'none'
          params.audioCodec = preset.audioCodec
          params.format = 'flv'
        }
      } else if (cfg.transcodeMode === 'abr') {
        // ABR 模式：返回数组，由上层并发启动多任务
        // 这里只返回主任务参数，子任务在 startPublish 内展开
        const ladder = ABR_LADDERS[cfg.abrLadder] || ABR_LADDERS['live-standard']
        const presets = ladder.presets.length ? ladder.presets : cfg.customPresets
        params._abrPresets = presets.map((pid) => BUILTIN_PRESETS.find((p) => p.id === pid)).filter(Boolean)
        params._abrBasePath = baseParams.path
        // 主任务用第一个预设
        const first = params._abrPresets[0]
        if (first) {
          params.videoCodec = first.videoCodec
          params.audioCodec = first.audioCodec
          params.format = 'flv'
          params.filterComplex = buildFilterComplex(cfg, first.width, first.height)
        }
      } else if (cfg.transcodeMode === 'custom') {
        const c = cfg.custom
        params.videoCodec = c.videoCodec
        params.audioCodec = c.audioCodec
        params.format = 'flv'
        // 自定义分辨率/帧率/GOP 等需引擎侧支持扩展字段
        params.width = c.width || undefined
        params.height = c.height || undefined
        params.fps = c.fps || undefined
        params.gop = c.gop || undefined
        params.profile = c.profile || undefined
        params.ffmpegPreset = c.preset || undefined
        params.ffmpegTune = c.tune || undefined
        params.filterComplex = c.width && c.height ? buildFilterComplex(cfg, c.width, c.height) : ''
      }
      // 图片水印：filter_complex 的 [1:v] 需要一张图片作为第 2 输入。Host 会把
      // URL 下载成本地临时文件再交给引擎（引擎侧无网络抓取能力）。
      if (params.filterComplex && cfg.watermark.enabled && cfg.watermark.type === 'image' && cfg.watermark.imageUrl) {
        params.watermarkImage = cfg.watermark.imageUrl
      }
      // 鉴权参数（透传给引擎，由引擎在推流 URL 中携带或配合 MediaMTX auth 使用）
      if (cfg.auth.enabled) {
        params.authToken = cfg.auth.token || undefined
        params.authExpire = cfg.auth.tokenExpire
        params.refererWhitelist = cfg.auth.refererWhitelist || undefined
        params.ipWhitelist = cfg.auth.ipWhitelist || undefined
        params.ipBlacklist = cfg.auth.ipBlacklist || undefined
      }
      // 录制参数
      if (cfg.record.enabled) {
        params.record = true
        params.recordFormat = cfg.record.format
        params.recordSegmentDuration = cfg.record.segmentDuration
        params.recordMaxDuration = cfg.record.maxDuration || undefined
      }
      // 重试参数
      if (cfg.retry.enabled) {
        params.maxRetries = cfg.retry.maxRetries
        params.retryInterval = cfg.retry.retryInterval
        params.alertWebhook = cfg.retry.alertWebhook || undefined
      }
      return params
    }

    async function startPublish(isAbrChild = false, abrPreset = null, abrIndex = 0) {
      await checkEngineStale()
      if (engineStale) {
        const error = '引擎程序已重建但宿主仍在运行旧 bridge，请重启宿主服务后再开播'
        note(error, true)
        show({ error })
        return { error }
      }
      const input = el.querySelector('#input').value.trim()
      if (!input) { show({ error: '请输入输入源' }); return { error: '请输入输入源' } }

      const jobId = genJobId()
      const basePath = el.querySelector('#path').value.trim() || genPath()
      let path = basePath

      if (isAbrChild && abrPreset) {
        path = `${basePath}_${abrPreset.id}`
      }

      const baseParams = { input, jobId, path }
      const params = buildPublishParams(baseParams)

      // 文字水印：引擎内置 FFmpeg 未编译 drawtext 滤镜，发送必导致开播 0.1s
      // 即失败（filter_complex init failed）。已不再生成 drawtext；此处给出
      // 明确提示而不是让开播神秘死亡。
      if (cfg.watermark?.enabled && cfg.watermark.type === 'text' && cfg.watermark.text) {
        note('文字水印当前引擎不可用（缺少 drawtext 滤镜），本次开播已跳过水印。可在「水印」设置改用图片水印。', true)
      }

      // ABR 子任务覆盖编码参数
      if (isAbrChild && abrPreset) {
        params.videoCodec = abrPreset.videoCodec
        params.audioCodec = abrPreset.audioCodec
        params.width = abrPreset.width || undefined
        params.height = abrPreset.height || undefined
        params.fps = abrPreset.fps || undefined
        params.gop = abrPreset.gop || undefined
        params.profile = abrPreset.profile || undefined
        params.filterComplex = buildFilterComplex(cfg, abrPreset.width, abrPreset.height)
        if (params.filterComplex && cfg.watermark.enabled && cfg.watermark.type === 'image' && cfg.watermark.imageUrl) {
          params.watermarkImage = cfg.watermark.imageUrl
        }
      }

      const result = await call('xmedia.publish.start', params)
      if (result && !result.error && result.jobId) {
        if (!isAbrChild) currentJobId = result.jobId
        else currentMultiJobIds.push(result.jobId)
      }
      show(result)
      return result
    }

    // 一键开播 = 根据模式启动单任务或 ABR 多任务
    const goLive = async () => {
      syncLoopIntent()
      const mode = cfg.transcodeMode

      if (mode === 'abr') {
        // ABR 模式：并发启动多个子任务
        const ladder = ABR_LADDERS[cfg.abrLadder] || ABR_LADDERS['live-standard']
        const presets = ladder.presets.length ? ladder.presets : cfg.customPresets
        if (presets.length === 0) { show({ error: '请至少选择一个 ABR 预设' }); return }
        currentMultiJobIds = []
        note(`正在启动 ABR ${presets.length} 路编码任务…`, false)
        const results = await Promise.all(presets.map((pid, i) => {
          const preset = BUILTIN_PRESETS.find((p) => p.id === pid)
          return startPublish(true, preset, i)
        }))
        const failed = results.filter((r) => r.error)
        if (failed.length) {
          note(`ABR 启动部分失败: ${failed.map(f => f.error).join('; ')}`, true)
        } else {
          note(`ABR ${results.length} 路任务已启动，正在接通画面…`, false)
        }
        if (statusTimer === null) statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
        await watch()
        void refreshPool()
      } else {
        // 单任务模式
        const started = await startPublish()
        if (started && !started.error) {
          // 状态轮询必须在单任务模式也启动：徽章/进度/循环重发全部依赖
          // refreshPublish。此前只在 ABR 分支启动，单任务开播后页面完全不
          // 轮询，片源播完不会自动重发（循环推流形同虚设）。
          if (statusTimer === null) statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
          await watch()
        }
      }
    }

    // 停播所有
    const stopAll = async () => {
      watchSeq += 1
      el.querySelector('#loop').checked = false
      syncLoopIntent()
      stopViewer()

      const jobsToStop = [currentJobId, ...currentMultiJobIds].filter(Boolean)
      for (const jid of jobsToStop) {
        try { await call('xmedia.publish.stop', { jobId: jid }) } catch {}
      }
      currentJobId = null
      currentMultiJobIds = []
      void refreshPublish()
      void refreshPool()
    }

    // 观看逻辑（复用原有，支持外部 path）
    async function watch(path) {
      const seq = ++watchSeq
      const live = () => seq === watchSeq
      const external = typeof path === 'string' && path !== ''
      if (external) {
        const v = await call('xmedia.publish.viewers', { path })
        if (!v || v.error) { note(`观看地址获取失败: ${JSON.stringify(v?.error ?? v)}`, true); return }
        viewers = v
        renderUrls()
      }
      if (!viewers) { note('观看地址尚未就绪', true); return }
      stopViewer()

      let ready = { running: true }
      if (!external) {
        ready = await ensurePublishing()
        if (!ready.running) { note(ready.reason, true); return }
      }
      note(`等待首帧并连接 WHEP… ${viewers.whep}`, false)

      const deadline = Date.now() + 12000
      const startGrace = ready.auto ? Date.now() + 3000 : 0
      let detail = ''
      while (Date.now() < deadline && live()) {
        try {
          const handle = await startWhep(viewers.whep, el.querySelector('#video'), { audio: false })
          if (!live()) { handle.close(); return }
          whep = handle
          note(`直播中（低延迟，媒体直连 MediaMTX）· ${viewers.path ?? path}${ready.auto ? ' · 已自动重启发布' : ''}`, false)
          const observed = handle
          void waitForFrames(el.querySelector('#video'), 12000, () => live() && whep === observed).then((ok) => {
            if (ok || !live() || whep !== observed) return
            note('已连接但迟迟未出现画面（>12s）：请确认浏览器允许本地 WebRTC/UDP；若持续黑屏可换用支持原生 HLS 的浏览器。', true)
          })
          return
        } catch (e) {
          whep = null
          detail = e.message || String(e)
          if (!/no stream/i.test(detail)) break
          if (external) break
          const status = await call('xmedia.publish.status', jobParam())
          if (!live()) return
          if ((!status || status.error || !status.running) && Date.now() >= startGrace) {
            detail = '推流已结束（片源播完）'
            break
          }
          note(`等待首帧到达 MediaMTX… ${detail}`, false)
          await wait(400)
        }
      }
      if (!live()) return
      const streamEnded = /推流已结束|播完/.test(detail)
      if (nativeHlsSupported() && !streamEnded) {
        playHls(`${external ? 'WHEP 失败' : 'WHEP 无可用流'}：${detail} · 自动回退原生 HLS（流带 AAC 时 WHEP 会被拒，HLS 延迟更高）· ${viewers.hls}`, false, true)
      } else {
        const hint = external ? '该路径可能已断开。' : '片源播完后 MediaMTX 会移除该 path，请重新点「开播」；若需持续画面请用屏幕采集等无限输入源。'
        const hlsNote = (streamEnded || nativeHlsSupported()) ? '' : '（此浏览器不支持原生 HLS 回退）'
        note(`WHEP 无可用流/失败：${detail}。${hint} ${hlsNote}`, true)
      }
    }

    function playHls(text, isError, keepLoop = false) {
      watchSeq += 1
      // 循环推流是发布侧意图，观看方式（WHEP/HLS）不应改变它。
      // 之前这里静默取消勾选，导致用户勾了循环、点了 HLS 回退后
      // 片源播完不再自动重发。
      if (whep) { whep.close(); whep = null }
      note(text, isError)
      const video = freshVideo()
      video.src = viewers.hls
      const onReady = () => { video.play().catch((e) => note(`HLS 播放失败: ${e.message ?? String(e)}`, true)) }
      video.addEventListener('loadedmetadata', onReady, { once: true })
      video.addEventListener('error', () => {
        // stopViewer 会清空 src 并 load()，同样触发 error——只有确实存在
        // 播放地址时才报「流断了」，避免主动停播被误报成故障。
        if (!video.getAttribute('src')) return
        note(`HLS 加载失败: 流可能已断开，请重新「开播」或检查 MediaMTX`, true)
      }, { once: true })
    }

    function watchHls() {
      if (!viewers) { note('观看地址尚未就绪', true); return }
      stopViewer()
      if (!nativeHlsSupported()) { note('此浏览器不支持原生 HLS（Chrome/Firefox 请用 WHEP；本项目不引入 hls.js）', true); return }
      playHls(`HLS 原生播放（延迟高于 WHEP）· ${viewers.hls} · 若提示无流，请先重新「开播」`, false)
    }

    function jobParam() { return currentJobId ? { jobId: currentJobId } : {} }

    async function ensurePublishing() {
      const status = await call('xmedia.publish.status', jobParam())
      if (status && !status.error && status.running) return { running: true }
      if (!el.querySelector('#input').value.trim()) {
        return { running: false, reason: '请先填输入源再点「开播」。' }
      }
      note('当前无活跃流，正在自动重新发布输入源…', false)
      const result = await startPublish()
      if (!result || result.error) {
        return { running: false, reason: `自动发布失败: ${JSON.stringify(result?.error ?? result)}` }
      }
      return { running: true, auto: true }
    }

    function renderUrls() {
      if (!viewers) { el.querySelector('#urls').textContent = '观看地址读取中…'; return }
      el.querySelector('#urls').textContent = `推流  ${viewers.publish}\nWHEP  ${viewers.whep}\nHLS   ${viewers.hls}`
    }

    async function copyWhep() {
      if (!viewers) { note('观看地址尚未就绪', true); return }
      try {
        await navigator.clipboard.writeText(viewers.whep)
        const btn = el.querySelector('#copy')
        btn.textContent = '✓ 已复制'
        setTimeout(() => { btn.textContent = '复制 WHEP 地址' }, 1500)
      } catch {
        note('复制失败：浏览器未授权剪贴板，请展开地址手动复制', true)
      }
    }

    const setBadge = (text, kind) => {
      const badge = el.querySelector('#live-badge')
      if (badge) { badge.className = 'badge ' + kind; badge.textContent = text }
    }

    const renderPublishState = (value) => {
      if (!value) { setBadge('状态未知', 'fail'); el.querySelector('#live-metric').textContent = ''; return }
      if (value.input && !el.querySelector('#input').value.trim()) el.querySelector('#input').value = value.input
      if (value.error) {
        const cancelled = /cancel/i.test(value.error)
        setBadge(cancelled ? '已取消' : (value.done ? '失败' : '异常'), cancelled ? 'cancel' : 'fail')
        el.querySelector('#live-progress').style.width = `${value.progress ?? 0}%`
        el.querySelector('#live-metric').textContent = cancelled
          ? `${(value.elapsedMs / 1000).toFixed(1)}s · 已取消`
          : `${(value.elapsedMs / 1000).toFixed(1)}s · ${value.error}`
        el.querySelector('#stop').style.display = value.running ? '' : 'none'
        el.querySelector('#live-codec').style.display = 'none'
        updateCharts(null)
        return
      }
      const phase = value.running ? '直播中' : value.done ? (value.ok ? '已完成' : '失败') : '未开播'
      if (value.running && playbackError) setBadge('画面未接通', 'fail')
      else setBadge(phase, value.running ? 'done' : value.done ? (value.ok ? 'done' : 'fail') : 'cancel')
      el.querySelector('#live-progress').style.width = `${value.progress ?? 0}%`
      el.querySelector('#live-metric').textContent = value.running
        ? `进度 ${value.progress}% · ${(value.elapsedMs / 1000).toFixed(1)}s · ${value.videoCodec || '—'}`
        : value.done ? `${(value.elapsedMs / 1000).toFixed(1)}s · ${value.videoCodec || ''}` : ''
      el.querySelector('#stop').style.display = value.running ? '' : 'none'
      // 编码器徽章
      const codecBadge = el.querySelector('#live-codec')
      if (codecBadge && value.videoCodec) {
        codecBadge.style.display = ''
        codecBadge.textContent = `${value.videoCodec} ${value.width ? `· ${value.width}×${value.height}` : ''} ${value.fps ? `· ${value.fps}fps` : ''}`
        codecBadge.className = 'badge ' + (value.running ? 'run' : 'done')
      }
      updateCharts(value)

      // 播完/循环处理集中在唯一调用方 refreshPublish：这里只负责渲染。
      // 若在此处再写一份自动重发，同一轮轮询会触发两次 watch() → 两次
      // startPublish（不同 jobId、同一路径）→ MediaMTX 互踢 → 「muxer
      // rejected」式神秘死亡。
    }

    const refreshPublish = async () => {
      const value = await call('xmedia.publish.status', jobParam())
      if (value && !value.error && value.jobId) currentJobId = value.jobId
      renderPublishState(value)
      if (!value) return value
      if (value.done && !value.ok && !value.running) {
        if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
        note(`推流已中断：${value.error || '编码/写包失败'}。请重新开播（实时推流默认用 libx264）。`, true)
        return value
      }
      if (!value.error) {
        viewers = value.viewers ?? viewers
        renderUrls()
        if (!value.running && value.done && value.ok) {
          if (!loopIntent) {
            if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
            stopViewer()
            note('片源已播完（未开启循环推流）。如需反复播放，请勾选「循环推流」后重新开播。', false)
            return value
          }
          if (autoRepublishBusy) return value
          autoRepublishBusy = true
          note('片源已播完，自动重新发布并重连画面…', false)
          if (whep) { whep.close(); whep = null }
          void (async () => { try { await watch() } finally { autoRepublishBusy = false } })()
          return value
        }
        if (!value.running && !value.done && statusTimer !== null) {
          clearInterval(statusTimer); statusTimer = null
        }
      }
      return value
    }

    function restartStatusTimer() {
      if (statusTimer !== null) { clearInterval(statusTimer); statusTimer = null }
      if (cfg.monitor.enabled) statusTimer = setInterval(() => { void refreshPublish() }, cfg.monitor.interval)
    }

    function syncLoopIntent() { loopIntent = el.querySelector('#loop')?.checked ?? false }

    // ---- 多流任务池 ----
    const poolPathOf = (row) => {
      try { return new URL(row.output).pathname.replace(/^\//, '') || '—' }
      catch { return '—' }
    }
    const renderPool = (rows) => {
      const body = el.querySelector('#pool-body')
      if (!Array.isArray(rows)) { body.innerHTML = `<tr><td colspan="7">任务池读取失败：${JSON.stringify(rows?.error ?? rows)}</td></tr>`; return }
      if (rows.length === 0) { body.innerHTML = '<tr><td colspan="7">暂无任务 —— 点「开播」推一路</td></tr>'; return }
      body.innerHTML = rows.map((r) => {
        const path = poolPathOf(r)
        const state = r.running ? (r.paused ? '已暂停' : '直播中') : r.done ? (r.ok ? '已完成' : '失败') : '空闲'
        const kind = r.running ? (r.paused ? 'pause' : 'done') : r.done ? (r.ok ? 'done' : 'fail') : 'cancel'
        const job = String(r.jobId ?? '')
        const short = job.length > 10 ? job.slice(0, 10) + '…' : job
        const inputName = (r.input ?? '').split('/').pop() ?? ''
        // 模式判断
        let modeLabel = '单路'
        if (r._abrIndex !== undefined) modeLabel = `ABR-${r._abrIndex + 1}`
        else if (r._isAbrChild) modeLabel = 'ABR子任务'
        return `<tr>
          <td class="path" title="${job}">${short}</td>
          <td class="path">${path}</td>
          <td><span class="badge pause">${modeLabel}</span></td>
          <td><span class="badge ${kind}">${state}</span></td>
          <td>${r.running ? `${r.progress ?? 0}%` : ''}${r.error ? ' · ' + String(r.error).slice(0, 24) : ''}</td>
          <td>${r.videoBitrate ? fmtBitrate(r.videoBitrate) : '—'} / ${r.width && r.height ? `${r.width}×${r.height}` : '—'} ${r.fps ? `· ${r.fps}fps` : ''}</td>
          <td>
            <button class="btn" data-pool-watch="${path}" data-pool-job="${job}" title="把这一路接到上方画面">观看</button>
            ${r.running ? `<button class="btn" data-pool-stop="${job}">停播</button>` : ''}
          </td>
        </tr>
        <tr><td colspan="7" class="hint" style="padding-top:0">${inputName}${inputName ? ' · ' : ''}${job}</td></tr>`
      }).join('')
    }
    const refreshPool = async () => {
      try { renderPool(await call('xmedia.publish.jobs')) }
      catch (e) { renderPool({ error: e.message ?? String(e) }) }
    }
    el.querySelector('#pool-body').addEventListener('click', async (event) => {
      const stopBtn = event.target.closest('button[data-pool-stop]')
      if (stopBtn !== null) {
        const job = stopBtn.dataset.poolStop
        show(await call('xmedia.publish.stop', { jobId: job }))
        if (currentJobId === job) { stopViewer(); currentJobId = null; void refreshPublish() }
        currentMultiJobIds = currentMultiJobIds.filter((j) => j !== job)
        void refreshPool()
        return
      }
      const watchBtn = event.target.closest('button[data-pool-watch]')
      if (watchBtn !== null) {
        currentJobId = watchBtn.dataset.poolJob || null
        const v = await call('xmedia.publish.viewers', { path: watchBtn.dataset.poolWatch })
        if (v && !v.error) { viewers = v; renderUrls() }
        void watch(watchBtn.dataset.poolWatch)
        void refreshPublish()
      }
    })

    // ---- MediaMTX 状态 ----
    const renderMtx = (s) => {
      const badge = el.querySelector('#mtx-badge')
      if (!s) { badge.className = 'badge fail'; badge.textContent = '流服务状态未知'; el.querySelector('#mtx-start').style.display = ''; return }
      badge.className = s.online ? 'badge run' : 'badge cancel'
      badge.textContent = s.online ? (s.managed ? '流服务运行中' : '流服务运行中（外部）') : '流服务未运行'
      el.querySelector('#mtx-start').style.display = s.online ? 'none' : ''
      const detail = s.online ? `${s.api}${s.pid ? ' · PID ' + s.pid : ''}` : (s.error || `未检测到服务：${s.api}`)
      el.querySelector('#mtx-detail').textContent = engineStale ? `${detail} · ⚠ bridge 已重建，请重启宿主服务后再开播` : detail
      el.querySelector('#mtx-detail').style.color = engineStale ? 'var(--xm-danger)' : ''
    }
    const checkMtx = async () => {
      await checkEngineStale()
      try {
        const value = await call('mediamtx.status')
        renderMtx(value?.status ?? null)
        return value?.status ?? null
      } catch (e) { renderMtx(null); el.querySelector('#mtx-detail').textContent = String(e?.message ?? e).slice(0, 120); return null }
    }

    async function checkEngineStale() {
      try {
        const state = await call('xmedia.engine.state')
        engineStale = state?.binaryStale === true
      } catch { engineStale = false }
    }

    const refreshViewers = async () => {
      const value = await call('xmedia.publish.viewers', viewers?.path ? { path: viewers.path } : {})
      if (value && !value.error) { viewers = value; renderUrls() }
      return value
    }

    // 初始化图表
    initCharts()

    // 启动
    void initialize()
  },
}