import { shortPath } from './lib/_lib.js'
import { deriveOutputPath } from './lib/live-diagnose.js'
import type { UiPanelDef } from '../types.ts'

interface PublishJob {
  jobId: string
  input?: string
  output?: string
  running?: boolean
  paused?: boolean
  done?: boolean
  ok?: boolean
  error?: string
  progress: number
  elapsedMs: number
}

const plugin: UiPanelDef = {
  id: 'monitor',
  title: '转码监控',
  area: 'sidebar',
  group: '媒体面',
  order: 20,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 14l4-4 3 3 5-6"/></svg>',

  mount(el, ctx) {
    const { call, show } = ctx
    el.innerHTML = `
      <header class="view-head">
        <h1>转码任务监控</h1>
        <p>离线转码 · 并发任务池。多个任务在引擎进程内并发执行，每 1s 刷新一次全池快照。</p>
      </header>

      <div class="panel">
        <h2>新建离线转码</h2>
        <div class="row">
          <span class="label">输入</span>
          <input id="job-input" class="grow" size="36" placeholder="/path/to/source.mp4">
          <button id="job-pick" class="btn" type="button" title="选择本地音视频文件">📁 选择文件</button>
          <span class="label">输出</span>
          <input id="job-output" class="grow" size="36" placeholder="/path/to/out.mp4（留空自动推导）">
        </div>
        <div class="row" style="margin-top: 8px">
          <span class="label">视频编码</span>
          <input id="job-vcodec" size="22" placeholder="留空 = copy；或 libx264 / h264_videotoolbox…">
          <span class="label">音频编码</span>
          <input id="job-acodec" size="22" placeholder="留空 = copy；显式空串 = 丢轨">
          <button id="job-submit" class="btn primary">新建转码</button>
        </div>
      </div>

      <div class="panel">
        <h2>任务池快照</h2>
        <div class="xm-table-wrap">
          <table class="jobs" id="jobs-table">
            <thead>
              <tr><th>任务</th><th>输入 → 输出</th><th>进度</th><th>状态</th><th>耗时</th><th>操作</th></tr>
            </thead>
            <tbody id="jobs-body"><tr><td colspan="6">任务池快照读取中…</td></tr></tbody>
          </table>
        </div>
        <p class="hint">
          「暂停/继续」是协作式的：worker 在下一个包边界挂起/恢复（阻塞中的网络读会先读完当前包），
          暂停期间耗时不再累计；「停止」为协作式取消，文件输出仍会收尾出可播放容器。
          已完成的任务保留在列表里，直到下一次新建转码触发清理。
        </p>
      </div>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    const jobPhase = (job: PublishJob): 'run' | 'pause' | 'done' | 'cancel' | 'fail' => job.running
      ? (job.paused ? 'pause' : 'run')
      : (job.done
        ? (job.ok ? 'done' : (/cancel/i.test(job.error ?? '') ? 'cancel' : 'fail'))
        : 'run')
    const JOB_BADGES: Record<string, string> = { run: '运行中', pause: '已暂停', done: '已完成', cancel: '已取消', fail: '失败' }

    const fmtJob = (job: PublishJob): string => {
      const phase = jobPhase(job)
      const badge = JOB_BADGES[phase] ?? '未知'
      const action = phase === 'pause' ? '继续' : '暂停'
      const stopBtn = (phase === 'run' || phase === 'pause')
        ? `<button class="btn" data-act="stop" data-id="${job.jobId}">停止</button>` : ''
      const diagBtn = phase === 'fail'
        ? `<button class="btn cp-diag-btn" data-act="diag" data-id="${job.jobId}" data-in="${(job.input || '').replace(/"/g, '&quot;')}" data-out="${(job.output || '').replace(/"/g, '&quot;')}" data-err="${String(job.error || '转码失败').replace(/"/g, '&quot;')}">✨ 诊断</button>` : ''
      const pushBtn = (phase === 'done' && job.output && !/^(rtmp|rtsp|http)/i.test(job.output))
        ? `<button class="btn" data-act="push" data-out="${job.output.replace(/"/g, '&quot;')}" title="将转码成片送到直播台推流">📺 去推流</button>` : ''
      return `<tr>
        <td title="${job.jobId}">${job.jobId.slice(0, 8)}</td>
        <td class="path">${shortPath(job.input || '—')} → ${shortPath(job.output || '—')}</td>
        <td><div class="bar ${phase === 'pause' ? 'paused' : ''}"><i style="width:${job.progress}%"></i></div> ${job.progress}%</td>
        <td><span class="badge ${phase}">${badge}</span></td>
        <td>${(job.elapsedMs / 1000).toFixed(1)}s</td>
        <td>${stopBtn}${phase === 'run' || phase === 'pause' ? `<button class="btn" data-act="pause" data-id="${job.jobId}">${action}</button>` : ''}${pushBtn}${diagBtn}</td>
      </tr>`
    }

    const renderJobs = (jobs: PublishJob[] | { error?: unknown }): void => {
      const body = $id('jobs-body')
      if (!Array.isArray(jobs)) {
        body.innerHTML = `<tr><td colspan="6">任务池快照读取失败: ${JSON.stringify(jobs?.error ?? jobs)}</td></tr>`
        return
      }
      if (jobs.length === 0) {
        body.innerHTML = '<tr><td colspan="6">任务池为空 —— 填上方表单新建离线转码，或经 agent 工具/API 创建</td></tr>'
        return
      }
      body.innerHTML = jobs.map(fmtJob).join('')
    }

    const refreshJobs = async (): Promise<void> => {
      const res = await call<PublishJob[] & { error?: unknown }>('xmedia.publish.jobs')
      renderJobs(res as unknown as PublishJob[] | { error?: unknown })
    }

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
      // RPC 失败（如宿主无图形会话、缺少文件选择器）必须提示，否则按钮像失灵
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

    const isVisible = (): boolean =>
      document.visibilityState === 'visible' && ctx.activeView?.() === 'monitor'

    void refreshJobs()
    setInterval(() => {
      if (isVisible()) void refreshJobs()
    }, 1000)
    ctx.on<{ id?: string }>('xmedia:view-activated', ({ id }) => {
      if (id === 'monitor') void refreshJobs()
    })
    document.addEventListener('visibilitychange', () => {
      if (isVisible()) void refreshJobs()
    })
  },
}

export default plugin
