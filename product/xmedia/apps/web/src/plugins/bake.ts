import { deriveOutputPath } from './lib/live-diagnose.js'
import type { UiPanelDef } from '../types.ts'

interface BakeStatus {
  jobId?: string
  running?: boolean
  done?: boolean
  ok?: boolean
  cancelled?: boolean
  stage?: string
  progress?: number
  elapsedMs?: number
  html?: string
  output?: string
  errorMsg?: string
  url?: string
  [key: string]: unknown
}

const plugin: UiPanelDef = {
  id: 'bake',
  title: 'HTML 烘焙',
  area: 'sidebar',
  group: '媒体面',
  order: 30,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M8 5v5"/></svg>',

  mount(el, ctx) {
    const { call, show } = ctx
    const rawToken = new URLSearchParams(location.search).get('token')
    const query = rawToken !== null ? `?token=${encodeURIComponent(rawToken)}` : ''
    el.innerHTML = `
      <header class="view-head">
        <h1>HTML 烘焙</h1>
        <p>离线出片 · 声明式 HTML 合成。页面经 CEF 离屏渲染 + GL 元素合成为 MP4，确定性 VirtualTime 时钟逐帧烘焙，输出可复现。
          需要 <strong>xmedia-bake</strong> 工具链（XMEDIA_BUILD_CEF=1 构建）；未构建时本区调用会得到明确的拒绝说明。
          成片经 <code>/api/xmedia.bake.&lt;jobId&gt;</code> 拉取路由回放。</p>
      </header>

      <div class="panel">
        <h2>烘焙任务</h2>
        <div class="row">
          <span class="label">页面</span>
          <input id="bake-html" class="grow" size="40" placeholder="/path/to/page.html 或 file:///…（file:// 页面需内联脚本）">
          <button id="bake-pick" class="btn" type="button" title="选择本地 HTML 页面">📁 选择页面</button>
        </div>
        <div class="row" style="margin-top: 8px">
          <span class="label">输出</span>
          <input id="bake-out" class="grow" size="44" placeholder="/path/to/out.mp4（绝对路径）">
          <button id="bake-start" class="btn primary">开始烘焙</button>
          <button id="bake-cancel" class="btn">取消</button>
          <button id="bake-send-live" class="btn primary" type="button" style="display:none" title="自动填充成片路径并跳转到实时转码推流台">📺 一键送到直播台推流</button>
        </div>
        <div class="row" style="margin-top: 8px">
          <span class="label">时长(s)</span><input id="bake-seconds" size="6" value="2">
          <span class="label">fps</span><input id="bake-fps" size="4" value="24">
          <span class="label">宽</span><input id="bake-width" size="6" value="1280">
          <span class="label">高</span><input id="bake-height" size="6" value="720">
          <label class="label"><input type="checkbox" id="bake-audio" checked> 音频</label>
          <label class="label"><input type="checkbox" id="bake-seconds-unit"> 秒制时序（秒为单位）</label>
        </div>
        <video id="bake-video" controls style="display:none; margin-top:12px"></video>
        <pre id="bake-state" style="margin-top: 12px">尚未启动烘焙任务</pre>
      </div>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!
    let bakeJobId: string | null = null
    let bakeTimer: ReturnType<typeof setInterval> | null = null
    let lastOutputPath = ''

    const renderBakeState = (value: BakeStatus | null | undefined): void => {
      const node = $id('bake-state')
      if (!value || value.error) {
        node.textContent = value?.error ? `烘焙状态读取失败: ${JSON.stringify(value.error)}` : '尚未启动烘焙任务'
        return
      }
      const phase = value.running ? `运行中(${value.stage ?? ''})`
        : (value.done ? (value.ok ? '已完成' : (value.cancelled ? '已取消' : '失败')) : '空闲')
      const errText = typeof value.error === 'string' ? value.error : ''
      node.textContent =
        `${phase} · 进度 ${value.progress ?? 0}% · 耗时 ${((value.elapsedMs ?? 0) / 1000).toFixed(1)}s\n` +
        `页面  ${value.html || '—'}\n输出  ${value.output || '—'}\n` +
        (errText ? `错误  ${errText}\n` : '') +
        (value.ok && bakeJobId ? `回放  /api/xmedia.bake.${bakeJobId}` : '')
    }

    const attachBakeVideo = (url: string): void => {
      const v = $id<HTMLVideoElement>('bake-video')
      v.src = `${url}${query}`
      v.style.display = 'block'
      v.play().catch(() => undefined)
    }

    const refreshBake = async (): Promise<unknown> => {
      if (!bakeJobId) return undefined
      const value = await call<BakeStatus>('xmedia.bake.status', { jobId: bakeJobId })
      renderBakeState(value)
      if (value && !value.error && value.done && value.ok && value.url) {
        attachBakeVideo(value.url)
        lastOutputPath = (typeof value.output === 'string' && value.output.trim()) || $id<HTMLInputElement>('bake-out').value.trim()
        $id('bake-send-live').style.display = lastOutputPath ? '' : 'none'
        if (bakeTimer !== null) { clearInterval(bakeTimer); bakeTimer = null }
      } else if (value && !value.error && value.done && bakeTimer !== null) {
        clearInterval(bakeTimer); bakeTimer = null
      }
      return value
    }

    $id('bake-pick').addEventListener('click', async () => {
      const res = await call<{ path?: string; error?: { message?: string } }>('xmedia.files.pick')
      // RPC 失败（如宿主无图形会话、缺少文件选择器）必须提示，否则按钮像失灵
      if (res?.error) { show(res); return }
      if (res?.path) {
        $id<HTMLInputElement>('bake-html').value = res.path
        const outEl = $id<HTMLInputElement>('bake-out')
        if (!outEl.value.trim()) outEl.value = deriveOutputPath(res.path, '.mp4')
      }
    })

    $id('bake-start').addEventListener('click', async () => {
      const htmlPath = $id<HTMLInputElement>('bake-html').value.trim()
      const outEl = $id<HTMLInputElement>('bake-out')
      const output = outEl.value.trim() || deriveOutputPath(htmlPath, '.mp4')
      if (output && !outEl.value.trim()) outEl.value = output
      if (!htmlPath || !output) { show({ error: '烘焙需要页面路径与输出绝对路径' }); return }
      const params: Record<string, unknown> = { htmlPath, output }
      const num = (id: string): number | undefined => {
        const v = parseFloat($id<HTMLInputElement>(id).value)
        return Number.isFinite(v) ? v : undefined
      }
      const sec = num('bake-seconds')
      const fps = num('bake-fps')
      const width = num('bake-width')
      const height = num('bake-height')
      if (sec !== undefined) params.seconds = sec
      if (fps !== undefined) params.fps = fps
      if (width !== undefined) params.width = width
      if (height !== undefined) params.height = height
      if (!$id<HTMLInputElement>('bake-audio').checked) params.audio = false
      if ($id<HTMLInputElement>('bake-seconds-unit').checked) params.secondsUnit = true
      const result = await call<BakeStatus>('xmedia.bake.start', params)
      show(result)
      if (result && !result.error && result.jobId) {
        bakeJobId = result.jobId
        lastOutputPath = ''
        $id('bake-send-live').style.display = 'none'
        $id('bake-video').style.display = 'none'
        renderBakeState({ ...result, url: '' })
        if (bakeTimer === null) bakeTimer = setInterval(() => { void refreshBake() }, 1000)
      }
    })

    $id('bake-cancel').addEventListener('click', async () => {
      if (!bakeJobId) { show({ error: '没有进行中的烘焙任务' }); return }
      const result = await call('xmedia.bake.cancel', { jobId: bakeJobId })
      show(result)
      void refreshBake()
    })

    $id('bake-send-live').addEventListener('click', () => {
      const target = lastOutputPath || $id<HTMLInputElement>('bake-out').value.trim()
      if (!target) { show({ error: '暂无可推流的成片路径' }); return }
      ctx.activate('live')
      setTimeout(() => ctx.emit('xmedia:use-input', { input: target }), 50)
    })
  },
}

export default plugin
