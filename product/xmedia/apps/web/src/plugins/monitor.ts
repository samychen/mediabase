import { shortPath } from './lib/_lib.js'
import { deriveOutputPath } from './lib/live-diagnose.js'
import {
  BAKE_PRESETS,
  TRANSCODE_PRESETS,
  filterPublishJobs,
  formatDurationSec,
  getJobPhase,
  summarizePublishJobs,
  type JobFilter,
  type PublishJobLike,
} from './lib/monitor-helpers.js'
import { setVisibleInterval, type VisibleIntervalHandle } from './lib/visible-interval.js'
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

const JOB_BADGES: Record<string, string> = {
  run: '运行中',
  pause: '已暂停',
  done: '已完成',
  cancel: '已取消',
  fail: '失败',
}

const escAttr = (s: string): string => s.replace(/"/g, '&quot;')

const plugin: UiPanelDef = {
  id: 'monitor',
  title: '转码与烘焙',
  area: 'sidebar',
  group: '媒体面',
  order: 20,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 14l4-4 3 3 5-6"/></svg>',

  mount(el, ctx) {
    const { call, show } = ctx
    const rawToken = new URLSearchParams(location.search).get('token')
    const query = rawToken !== null ? `?token=${encodeURIComponent(rawToken)}` : ''

    const transcodePresetChips = TRANSCODE_PRESETS.map((p) =>
      `<button type="button" class="xm-chip" data-tpreset="${p.id}" title="${escAttr(p.hint)}">${p.label}</button>`).join('')
    const bakePresetChips = BAKE_PRESETS.map((p) =>
      `<button type="button" class="xm-chip" data-bpreset="${p.id}">${p.label}</button>`).join('')

    el.innerHTML = `
      <header class="view-head">
        <h1>转码与烘焙工作台</h1>
        <p>统一管理离线转码并发任务池与 CEF 声明式 HTML 离屏烘焙，成片均可一键送入直播台推流。</p>
      </header>

      <div class="xm-subtabs" role="tablist">
        <button type="button" class="xm-subtab active" data-subtab="transcode" role="tab" aria-selected="true">🎞 离线转码与任务池</button>
        <button type="button" class="xm-subtab" data-subtab="bake" role="tab" aria-selected="false">🎬 HTML 离屏烘焙</button>
      </div>

      <div class="xm-subpane active" data-subpane="transcode">
        <div class="panel">
          <div class="panel-head">
            <h2>新建离线转码</h2>
            <div class="row" id="job-presets">${transcodePresetChips}</div>
          </div>
          <div class="row">
            <span class="label">输入</span>
            <input id="job-input" class="grow" size="36" placeholder="/path/to/source.mp4">
            <button id="job-pick" class="btn" type="button" title="选择本地音视频文件">📁 选择文件</button>
            <span class="label">输出</span>
            <input id="job-output" class="grow" size="36" placeholder="/path/to/out.mp4（留空自动推导）">
          </div>
          <div class="row" style="margin-top: 8px">
            <span class="label">视频编码</span>
            <input id="job-vcodec" size="22" placeholder="留空 = copy；或 libx264 / h264_nvenc / h264_videotoolbox / h264_vaapi…">
            <span class="label">音频编码</span>
            <input id="job-acodec" size="22" placeholder="留空 = copy；或 aac">
            <button id="job-submit" class="btn primary" type="button">新建转码</button>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h2>任务池快照</h2>
            <div class="xm-stat-pills" id="jobs-summary">
              <button type="button" class="xm-stat-pill active" data-filter="all">全部 <b id="js-all">0</b></button>
              <button type="button" class="xm-stat-pill" data-filter="active">运行/暂停 <b id="js-active">0</b></button>
              <button type="button" class="xm-stat-pill" data-filter="done">已完成 <b id="js-done">0</b></button>
              <button type="button" class="xm-stat-pill" data-filter="fail">失败/取消 <b id="js-fail">0</b></button>
            </div>
          </div>
          <div class="xm-table-wrap">
            <table class="jobs" id="jobs-table">
              <thead>
                <tr><th>任务</th><th>输入 → 输出</th><th>进度</th><th>状态</th><th>耗时</th><th>操作</th></tr>
              </thead>
              <tbody id="jobs-body"><tr><td colspan="6">任务池快照读取中…</td></tr></tbody>
            </table>
          </div>
          <p class="hint">
            「暂停/继续」是协作式的：worker 在下一个包边界挂起/恢复，暂停期间耗时不再累计；
            「停止」为协作式取消，文件输出仍会收尾出可播放容器。每 1s 自动刷新全池快照。
          </p>
        </div>
      </div>

      <div class="xm-subpane" data-subpane="bake">
        <div class="panel">
          <div class="panel-head">
            <h2>HTML 声明式离屏烘焙</h2>
            <div class="row" id="bake-presets">${bakePresetChips}</div>
          </div>
          <div class="row">
            <span class="label">页面</span>
            <input id="bake-html" class="grow" size="40" placeholder="/path/to/page.html 或 file:///…（file:// 页面需内联脚本）">
            <button id="bake-pick" class="btn" type="button" title="选择本地 HTML 页面">📁 选择页面</button>
          </div>
          <div class="row" style="margin-top: 8px">
            <span class="label">输出</span>
            <input id="bake-out" class="grow" size="44" placeholder="/path/to/out.mp4（留空自动推导）">
            <button id="bake-start" class="btn primary" type="button">开始烘焙</button>
            <button id="bake-cancel" class="btn" type="button">取消</button>
            <button id="bake-send-live" class="btn primary" type="button" style="display:none" title="自动填充成片路径并跳转到实时转码推流台">📺 一键送到直播台推流</button>
          </div>
          <div class="row" style="margin-top: 8px">
            <span class="label">时长(s)</span><input id="bake-seconds" size="6" value="5">
            <span class="label">fps</span><input id="bake-fps" size="4" value="24">
            <span class="label">宽</span><input id="bake-width" size="6" value="1280">
            <span class="label">高</span><input id="bake-height" size="6" value="720">
            <label class="label"><input type="checkbox" id="bake-audio" checked> 音频</label>
            <label class="label"><input type="checkbox" id="bake-seconds-unit"> 秒制时序（秒为单位）</label>
          </div>
          <video id="bake-video" controls style="display:none; margin-top:12px"></video>
          <pre id="bake-state" style="margin-top: 12px">尚未启动烘焙任务</pre>
          <p class="hint">
            页面经 CEF 离屏渲染 + GL 元素合成为 MP4（确定性 VirtualTime 时钟逐帧烘焙），需构建 <strong>xmedia-bake</strong>（<code>XMEDIA_BUILD_CEF=1</code>）。
            成片经 <code>/api/xmedia.bake.&lt;jobId&gt;</code> 拉取路由回放。
          </p>
        </div>
      </div>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    // ---- 子标签切换（离线转码 / HTML 烘焙） ----
    let activeSubTab: 'transcode' | 'bake' = 'transcode'
    const switchSubTab = (tab: 'transcode' | 'bake'): void => {
      activeSubTab = tab
      el.querySelectorAll<HTMLButtonElement>('.xm-subtab').forEach((btn) => {
        const on = btn.dataset.subtab === tab
        btn.classList.toggle('active', on)
        btn.setAttribute('aria-selected', on ? 'true' : 'false')
      })
      el.querySelectorAll<HTMLElement>('.xm-subpane').forEach((pane) => {
        pane.classList.toggle('active', pane.dataset.subpane === tab)
      })
      if (tab === 'transcode') void refreshJobs()
    }
    el.querySelectorAll<HTMLButtonElement>('.xm-subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.subtab === 'bake' ? 'bake' : 'transcode'
        switchSubTab(next)
      })
    })
    const offMonitorTab = ctx.on<{ tab?: string }>('xmedia:monitor-tab', (payload) => {
      if (payload?.tab === 'bake') switchSubTab('bake')
      else if (payload?.tab === 'transcode') switchSubTab('transcode')
    })

    // ---- Tab 1: 离线转码与任务池 ----
    let currentFilter: JobFilter = 'all'
    let cachedJobs: PublishJobLike[] = []

    const fmtJob = (job: PublishJobLike): string => {
      const phase = getJobPhase(job)
      const badge = JOB_BADGES[phase] ?? '未知'
      const action = phase === 'pause' ? '继续' : '暂停'
      const stopBtn = (phase === 'run' || phase === 'pause')
        ? `<button class="btn" data-act="stop" data-id="${job.jobId}">停止</button>` : ''
      const diagBtn = phase === 'fail'
        ? `<button class="btn cp-diag-btn" data-act="diag" data-id="${job.jobId}" data-in="${escAttr(job.input || '')}" data-out="${escAttr(job.output || '')}" data-err="${escAttr(String(job.error || '转码失败'))}">✨ 诊断</button>` : ''
      const pushBtn = (phase === 'done' && job.output && !/^(rtmp|rtsp|http)/i.test(job.output))
        ? `<button class="btn" data-act="push" data-out="${escAttr(job.output)}" title="将转码成片送到直播台推流">📺 去推流</button>` : ''
      return `<tr>
        <td title="${job.jobId}">${job.jobId.slice(0, 8)}</td>
        <td class="path">${shortPath(job.input || '—')} → ${shortPath(job.output || '—')}</td>
        <td><div class="bar ${phase === 'pause' ? 'paused' : ''}"><i style="width:${job.progress}%"></i></div> ${job.progress}%</td>
        <td><span class="badge ${phase}">${badge}</span></td>
        <td>${formatDurationSec(job.elapsedMs)}</td>
        <td>${stopBtn}${phase === 'run' || phase === 'pause' ? `<button class="btn" data-act="pause" data-id="${job.jobId}">${action}</button>` : ''}${pushBtn}${diagBtn}</td>
      </tr>`
    }

    const renderJobsList = (jobs: PublishJobLike[]): void => {
      const summary = summarizePublishJobs(jobs)
      $id('js-all').textContent = String(summary.total)
      $id('js-active').textContent = String(summary.running + summary.paused)
      $id('js-done').textContent = String(summary.done)
      $id('js-fail').textContent = String(summary.failed + summary.cancelled)

      const body = $id('jobs-body')
      const visible = filterPublishJobs(jobs, currentFilter)
      if (jobs.length === 0) {
        body.innerHTML = '<tr><td colspan="6">任务池为空 —— 填上方表单新建离线转码，或经 agent 工具/API 创建</td></tr>'
        return
      }
      if (visible.length === 0) {
        body.innerHTML = '<tr><td colspan="6">当前筛选条件下暂无匹配任务</td></tr>'
        return
      }
      body.innerHTML = visible.map(fmtJob).join('')
    }

    const renderJobs = (jobs: PublishJobLike[] | { error?: unknown }): void => {
      if (!Array.isArray(jobs)) {
        $id('jobs-body').innerHTML = `<tr><td colspan="6">任务池快照读取失败: ${JSON.stringify(jobs?.error ?? jobs)}</td></tr>`
        return
      }
      cachedJobs = jobs
      renderJobsList(jobs)
    }

    const refreshJobs = async (): Promise<void> => {
      const res = await call<PublishJobLike[] & { error?: unknown }>('xmedia.publish.jobs')
      renderJobs(res as unknown as PublishJobLike[] | { error?: unknown })
    }

    $id('jobs-summary').addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-filter]')
      if (!btn) return
      currentFilter = (btn.dataset.filter as JobFilter) || 'all'
      $id('jobs-summary').querySelectorAll<HTMLButtonElement>('button[data-filter]').forEach((b) => {
        b.classList.toggle('active', b === btn)
      })
      renderJobsList(cachedJobs)
    })

    $id('job-presets').addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-tpreset]')
      if (!btn) return
      const preset = TRANSCODE_PRESETS.find((p) => p.id === btn.dataset.tpreset)
      if (!preset) return
      $id<HTMLInputElement>('job-vcodec').value = preset.videoCodec
      $id<HTMLInputElement>('job-acodec').value = preset.audioCodec
      $id('job-presets').querySelectorAll<HTMLButtonElement>('button[data-tpreset]').forEach((b) => {
        b.classList.toggle('active', b === btn)
      })
    })

    $id('jobs-table').addEventListener('click', async (event) => {
      const target = event.target as HTMLElement | null
      const btn = target?.closest<HTMLButtonElement>('button[data-act]')
      if (!btn) return
      const jobId = btn.dataset.id
      const act = btn.dataset.act
      if (act === 'push') {
        const outPath = btn.dataset.out || ''
        if (outPath) {
          ctx.activate('live')
          setTimeout(() => ctx.emit('xmedia:use-input', { input: outPath }), 50)
        }
        return
      }
      if (act === 'diag') {
        ctx.askCopilot?.(`离线转码任务失败，请帮我排查原因：
- 任务 ID：${jobId ?? '—'}
- 输入：${btn.dataset.in || '—'}
- 输出：${btn.dataset.out || '—'}
- 错误信息：${btn.dataset.err || '未知错误'}`, true)
        return
      }
      const verb = act === 'stop' ? 'xmedia.publish.stop'
        : (btn.textContent === '继续' ? 'xmedia.publish.resume' : 'xmedia.publish.pause')
      show(await call(verb, { jobId }))
      void refreshJobs()
    })

    $id('job-pick').addEventListener('click', async () => {
      const res = await call<{ path?: string; error?: { message?: string } }>('xmedia.files.pick')
      if (res?.error) { show(res); return }
      if (res?.path) {
        $id<HTMLInputElement>('job-input').value = res.path
        const outEl = $id<HTMLInputElement>('job-output')
        if (!outEl.value.trim()) outEl.value = deriveOutputPath(res.path, '.transcoded.mp4')
      }
    })

    $id('job-submit').addEventListener('click', async () => {
      const input = $id<HTMLInputElement>('job-input').value.trim()
      const outEl = $id<HTMLInputElement>('job-output')
      const output = outEl.value.trim() || deriveOutputPath(input, '.transcoded.mp4')
      if (output && !outEl.value.trim()) outEl.value = output
      if (!input || !output) { show({ error: '离线转码需要输入与输出绝对路径' }); return }
      const params: Record<string, unknown> = { input, output, realtime: false }
      const vc = $id<HTMLInputElement>('job-vcodec').value.trim()
      const ac = $id<HTMLInputElement>('job-acodec').value.trim()
      if (vc) params.videoCodec = vc
      if (ac) params.audioCodec = ac
      const result = await call('xmedia.publish.start', params)
      show(result)
      if (result && !result.error) void refreshJobs()
    })

    // ---- Tab 2: HTML 离屏烘焙 ----
    let bakeJobId: string | null = null
    let bakeTimer: VisibleIntervalHandle | null = null
    let lastBakeOutputPath = ''

    $id('bake-presets').addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-bpreset]')
      if (!btn) return
      const preset = BAKE_PRESETS.find((p) => p.id === btn.dataset.bpreset)
      if (!preset) return
      $id<HTMLInputElement>('bake-width').value = String(preset.width)
      $id<HTMLInputElement>('bake-height').value = String(preset.height)
      $id<HTMLInputElement>('bake-fps').value = String(preset.fps)
      $id<HTMLInputElement>('bake-seconds').value = String(preset.seconds)
      $id('bake-presets').querySelectorAll<HTMLButtonElement>('button[data-bpreset]').forEach((b) => {
        b.classList.toggle('active', b === btn)
      })
    })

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
        `${phase} · 进度 ${value.progress ?? 0}% · 耗时 ${formatDurationSec(value.elapsedMs)}\n` +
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
        lastBakeOutputPath = (typeof value.output === 'string' && value.output.trim()) || $id<HTMLInputElement>('bake-out').value.trim()
        $id('bake-send-live').style.display = lastBakeOutputPath ? '' : 'none'
        if (bakeTimer !== null) { bakeTimer.dispose(); bakeTimer = null }
      } else if (value && !value.error && value.done && bakeTimer !== null) {
        bakeTimer.dispose(); bakeTimer = null
      }
      return value
    }

    $id('bake-pick').addEventListener('click', async () => {
      const res = await call<{ path?: string; error?: { message?: string } }>('xmedia.files.pick')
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
        lastBakeOutputPath = ''
        $id('bake-send-live').style.display = 'none'
        $id('bake-video').style.display = 'none'
        renderBakeState({ ...result, url: '' })
        if (bakeTimer === null) bakeTimer = setVisibleInterval(() => { void refreshBake() }, 1000)
      }
    })

    $id('bake-cancel').addEventListener('click', async () => {
      if (!bakeJobId) { show({ error: '没有进行中的烘焙任务' }); return }
      const result = await call('xmedia.bake.cancel', { jobId: bakeJobId })
      show(result)
      void refreshBake()
    })

    $id('bake-send-live').addEventListener('click', () => {
      const target = lastBakeOutputPath || $id<HTMLInputElement>('bake-out').value.trim()
      if (!target) { show({ error: '暂无可推流的成片路径' }); return }
      ctx.activate('live')
      setTimeout(() => ctx.emit('xmedia:use-input', { input: target }), 50)
    })

    const isTranscodeVisible = (): boolean =>
      document.visibilityState === 'visible' && ctx.activeView?.() === 'monitor' && activeSubTab === 'transcode'

    void refreshJobs()
    const jobsPoll = setVisibleInterval(() => {
      if (isTranscodeVisible()) void refreshJobs()
    }, 1000, { catchUpOnVisible: false })
    const offViewActivated = ctx.on<{ id?: string }>('xmedia:view-activated', ({ id }) => {
      if (id === 'monitor' && activeSubTab === 'transcode') void refreshJobs()
    })
    const onVisibilityChange = (): void => {
      if (isTranscodeVisible()) void refreshJobs()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    ;(el as HTMLElement & { __monCleanup?: () => void }).__monCleanup = () => {
      jobsPoll.dispose()
      if (bakeTimer !== null) { bakeTimer.dispose(); bakeTimer = null }
      offMonitorTab()
      offViewActivated()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  },
  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __monCleanup?: () => void }).__monCleanup?.()
  },
}

export default plugin
