import { getBgConfig, getCurrentTheme } from '../themes.ts'
import type { UiPanelDef } from '../types.ts'

interface StudioState {
  running?: boolean
  pid?: number | null
  url?: string
  port?: number
  restarts?: number
  uptimeMs?: number | null
  manualStopped?: boolean
  bakeBinary?: string
  bakeAvailable?: boolean
  llmModel?: string
  llmConfigured?: boolean
  llmSynced?: boolean
  error?: unknown
  [key: string]: unknown
}

interface StudioLogEntry {
  ts: number
  line: string
}

interface StudioProjectSummary {
  name: string
  title: string
  scenes: number
  duration: number
  updatedAt: number
  hasHtml: boolean
  url: string
}

interface StudioProjectsResult {
  root?: string
  total?: number
  projects?: StudioProjectSummary[]
  error?: unknown
}

const esc = (s: string): string => s
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')

const buildStudioUrl = (baseUrl: string, rawToken: string | null): string => {
  const params = new URLSearchParams()
  if (rawToken !== null) params.set('token', rawToken)
  const bg = getBgConfig()
  params.set('theme', getCurrentTheme())
  params.set('scrim', String(bg.scrim))
  params.set('blur', String(bg.blur))
  const sep = baseUrl.includes('?') ? '&' : '?'
  return `${baseUrl}${sep}${params.toString()}`
}

const formatUptime = (ms: number | null | undefined): string => {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—'
  const sec = Math.floor(ms / 1000)
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

const formatRelativeTime = (ts: number): string => {
  const diff = Math.max(0, Date.now() - ts)
  const min = Math.floor(diff / 60_000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} 小时前`
  const day = Math.floor(hr / 24)
  return `${day} 天前`
}

const plugin: UiPanelDef = {
  id: 'studio',
  title: 'Xmedia Studio',
  area: 'sidebar',
  group: '工具',
  order: 40,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/></svg>',

  mount(el, ctx) {
    const { call } = ctx
    const rawToken = new URLSearchParams(location.search).get('token')
    let baseUrl = 'http://127.0.0.1:8120/'
    let embedOpen = false
    let lastRunning = false
    let disposed = false

    el.innerHTML = `
      <header class="view-head">
        <h1>Xmedia Studio 工作台</h1>
        <p>视频创作工作台（单一真源）：独立 Python 进程运行在 loopback，浏览器直连编辑器，<strong>宿主仅做进程监督、项目索引与皮肤/模型同步</strong>。</p>
      </header>

      <div class="panel" style="display:flex;flex-direction:column;gap:14px">
        <div id="studio-kpis" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px">
          <div class="kpi-card" style="padding:10px 12px;border:1px solid var(--border,rgba(255,255,255,.1));border-radius:8px;background:var(--surface-2,rgba(255,255,255,.03))">
            <div class="label" style="font-size:12px;opacity:.72">服务状态</div>
            <div id="studio-kpi-status" style="margin-top:4px;font-weight:600">读取中…</div>
          </div>
          <div class="kpi-card" style="padding:10px 12px;border:1px solid var(--border,rgba(255,255,255,.1));border-radius:8px;background:var(--surface-2,rgba(255,255,255,.03))">
            <div class="label" style="font-size:12px;opacity:.72">进程 / 运行时长</div>
            <div id="studio-kpi-proc" style="margin-top:4px;font-weight:600">—</div>
          </div>
          <div class="kpi-card" style="padding:10px 12px;border:1px solid var(--border,rgba(255,255,255,.1));border-radius:8px;background:var(--surface-2,rgba(255,255,255,.03))">
            <div class="label" style="font-size:12px;opacity:.72">烘焙引擎</div>
            <div id="studio-kpi-bake" style="margin-top:4px;font-weight:600">—</div>
          </div>
          <div class="kpi-card" style="padding:10px 12px;border:1px solid var(--border,rgba(255,255,255,.1));border-radius:8px;background:var(--surface-2,rgba(255,255,255,.03))">
            <div class="label" style="font-size:12px;opacity:.72">共享模型</div>
            <div id="studio-kpi-llm" style="margin-top:4px;font-weight:600">—</div>
          </div>
        </div>

        <div id="studio-llm-drift" style="display:none;padding:8px 12px;border-radius:8px;border:1px solid rgba(245,158,11,.45);background:rgba(245,158,11,.12);font-size:13px;align-items:center;justify-content:space-between;gap:10px">
          <span>宿主模型配置已更新，需重启 Studio 使新模型生效。</span>
          <button id="studio-apply-llm" class="btn" type="button">立即重启应用</button>
        </div>

        <div id="studio-action-err" style="display:none;padding:8px 12px;border-radius:8px;border:1px solid rgba(239,68,68,.45);background:rgba(239,68,68,.12);color:#fecaca;font-size:13px"></div>

        <div class="row" style="flex-wrap:wrap;gap:8px;align-items:center">
          <a id="studio-open" class="btn primary" href="${buildStudioUrl(baseUrl, rawToken)}" target="_blank" rel="noopener" style="display:inline-block;text-decoration:none">打开 Studio（新标签）</a>
          <button id="studio-embed-toggle" class="btn" type="button">内嵌工作台</button>
          <button id="studio-start" class="btn" type="button">启动</button>
          <button id="studio-stop" class="btn" type="button">停止</button>
          <button id="studio-restart" class="btn" type="button">重启</button>
          <button id="studio-refresh" class="btn" type="button">刷新</button>
          <a id="studio-link" class="label" href="#" target="_blank" rel="noopener" style="display:none;margin-left:auto"></a>
        </div>
      </div>

      <div id="studio-embed-wrap" class="panel" style="display:none;padding:0;overflow:hidden;margin-top:12px">
        <iframe id="studio-embed-frame" title="Xmedia Studio" style="width:100%;height:72vh;min-height:540px;border:0;display:block;background:transparent"></iframe>
      </div>

      <div class="panel" style="margin-top:12px">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:10px">
          <strong>最近项目</strong>
          <span id="studio-projects-meta" class="label" style="font-size:12px;opacity:.72">读取中…</span>
        </div>
        <div id="studio-projects-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px"></div>
      </div>

      <div class="panel" style="margin-top:12px">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
          <strong>进程诊断日志</strong>
          <div class="row" style="gap:6px">
            <span id="studio-logs-count" class="label" style="font-size:12px;opacity:.72">0 行</span>
            <button id="studio-logs-refresh" class="btn" type="button" style="padding:4px 8px;font-size:12px">刷新日志</button>
          </div>
        </div>
        <pre id="studio-logs" style="max-height:200px;overflow:auto;font-size:12px;line-height:1.45;margin:0;white-space:pre-wrap">暂无日志</pre>
      </div>

      <details class="panel" style="margin-top:12px">
        <summary style="cursor:pointer;font-size:13px;opacity:.8">原始状态 JSON</summary>
        <pre id="studio-state" style="margin-top:10px;font-size:12px">状态读取中…</pre>
      </details>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    const showActionError = (msg: string): void => {
      const box = $id('studio-action-err')
      if (!msg) {
        box.style.display = 'none'
        box.textContent = ''
        return
      }
      box.textContent = msg
      box.style.display = 'block'
    }

    const closeEmbed = (): void => {
      embedOpen = false
      $id('studio-embed-wrap').style.display = 'none'
      $id<HTMLButtonElement>('studio-embed-toggle').textContent = '内嵌工作台'
      $id<HTMLIFrameElement>('studio-embed-frame').src = 'about:blank'
    }

    const syncHref = (running = lastRunning): void => {
      const targetUrl = buildStudioUrl(baseUrl, rawToken)
      const openBtn = $id<HTMLAnchorElement>('studio-open')
      openBtn.href = targetUrl
      openBtn.style.pointerEvents = running ? '' : 'none'
      openBtn.style.opacity = running ? '' : '0.45'
      openBtn.tabIndex = running ? 0 : -1
      if (running) openBtn.removeAttribute('aria-disabled')
      else openBtn.setAttribute('aria-disabled', 'true')

      const link = $id<HTMLAnchorElement>('studio-link')
      if (running) {
        link.href = targetUrl
        link.textContent = baseUrl
        link.style.display = 'inline'
      } else {
        link.style.display = 'none'
      }
      if (embedOpen && running) {
        const frame = $id<HTMLIFrameElement>('studio-embed-frame')
        if (frame.src !== targetUrl) frame.src = targetUrl
      }
    }

    const renderProjects = (res: StudioProjectsResult | null): void => {
      const meta = $id('studio-projects-meta')
      const list = $id('studio-projects-list')
      if (!res || res.error) {
        meta.textContent = '项目目录不可读'
        list.innerHTML = ''
        return
      }
      const items = Array.isArray(res.projects) ? res.projects : []
      meta.textContent = `共 ${res.total ?? items.length} 个项目${res.root ? ` · ${res.root}` : ''}`
      if (items.length === 0) {
        list.innerHTML = `<div class="label" style="font-size:13px;opacity:.72">暂无本地项目，点击「打开 Studio」即可新建。</div>`
        return
      }
      list.innerHTML = items.map((p) => {
        const href = buildStudioUrl(p.url, rawToken)
        return `
          <div style="padding:10px 12px;border:1px solid var(--border,rgba(255,255,255,.1));border-radius:8px;display:flex;flex-direction:column;gap:6px;background:var(--surface-2,rgba(255,255,255,.03))">
            <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(p.title)}">${esc(p.title)}</div>
            <div class="label" style="font-size:12px;opacity:.75">${p.scenes} 场景 · ${p.duration}s · ${formatRelativeTime(p.updatedAt)}</div>
            <div class="row" style="gap:6px;margin-top:2px">
              <a class="btn" href="${esc(href)}" target="_blank" rel="noopener" style="padding:4px 10px;font-size:12px;text-decoration:none">打开编辑</a>
            </div>
          </div>`
      }).join('')
    }

    const renderLogs = (res: { entries?: StudioLogEntry[]; error?: unknown } | null): void => {
      const pre = $id('studio-logs')
      const count = $id('studio-logs-count')
      if (!res || res.error || !Array.isArray(res.entries)) {
        pre.textContent = '日志读取失败'
        count.textContent = '—'
        return
      }
      count.textContent = `${res.entries.length} 行`
      if (res.entries.length === 0) {
        pre.textContent = '暂无日志'
        return
      }
      pre.textContent = res.entries.map((entry) => {
        const t = new Date(entry.ts).toLocaleTimeString('zh-CN', { hour12: false })
        return `[${t}] ${entry.line}`
      }).join('\n')
      pre.scrollTop = pre.scrollHeight
    }

    const renderState = (value: StudioState | null): void => {
      if (!value || value.error) {
        $id('studio-kpi-status').textContent = '读取失败'
        $id('studio-state').textContent = 'Studio 状态读取失败'
        return
      }
      const running = Boolean(value.running)
      $id('studio-kpi-status').textContent = running
        ? `● 运行中 (:${value.port ?? 8120})`
        : (value.manualStopped ? '○ 已手动停止' : '○ 未运行')
      $id('studio-kpi-proc').textContent = running
        ? `PID ${value.pid ?? '—'} · ${formatUptime(value.uptimeMs)} (重启 ${value.restarts ?? 0})`
        : `未启动 (重启 ${value.restarts ?? 0})`
      $id('studio-kpi-bake').textContent = value.bakeAvailable
        ? 'xmedia-bake 就绪'
        : 'Playwright 回退'
      $id('studio-kpi-llm').textContent = value.llmConfigured
        ? `${value.llmModel || '已配置'}${value.llmSynced === false ? ' ⚠' : ''}`
        : '未配置模型'

      const drift = $id('studio-llm-drift')
      drift.style.display = running && value.llmSynced === false ? 'flex' : 'none'

      lastRunning = running
      $id<HTMLButtonElement>('studio-start').disabled = running
      $id<HTMLButtonElement>('studio-stop').disabled = !running
      $id<HTMLButtonElement>('studio-embed-toggle').disabled = !running
      if (!running && embedOpen) closeEmbed()
      $id('studio-state').textContent = JSON.stringify(value, null, 2)
      if (value.url) baseUrl = value.url
      syncHref(running)
    }

    const refreshAll = async (): Promise<void> => {
      if (disposed) return
      const [st, proj, logs] = await Promise.all([
        call<StudioState>('xmedia.studio.state').catch(() => null),
        call<StudioProjectsResult>('xmedia.studio.projects', { limit: 12 }).catch(() => null),
        call<{ entries?: StudioLogEntry[] }>('xmedia.studio.logs', { limit: 60 }).catch(() => null),
      ])
      if (disposed) return
      renderState(st)
      renderProjects(proj)
      renderLogs(logs)
    }

    const runAction = async (method: 'xmedia.studio.start' | 'xmedia.studio.stop' | 'xmedia.studio.restart'): Promise<void> => {
      const btnIds = ['studio-start', 'studio-stop', 'studio-restart', 'studio-apply-llm']
      for (const id of btnIds) $id<HTMLButtonElement>(id).disabled = true
      showActionError('')
      try {
        await call<StudioState>(method)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const hint = /METHOD_NOT_FOUND|not found|unknown method/i.test(msg)
          ? '当前运行的 Xmedia Host 是旧进程，请重启宿主（pnpm run host:xmedia）后再试。'
          : ''
        showActionError(`操作 ${method} 失败：${msg}${hint ? ` — ${hint}` : ''}`)
      } finally {
        $id<HTMLButtonElement>('studio-restart').disabled = false
        $id<HTMLButtonElement>('studio-apply-llm').disabled = false
        await refreshAll()
      }
    }

    const onThemeChanged = (): void => { syncHref(lastRunning) }
    window.addEventListener('xmedia:theme-changed', onThemeChanged)

    $id('studio-start').addEventListener('click', () => { void runAction('xmedia.studio.start') })
    $id('studio-stop').addEventListener('click', () => { void runAction('xmedia.studio.stop') })
    $id('studio-restart').addEventListener('click', () => { void runAction('xmedia.studio.restart') })
    $id('studio-apply-llm').addEventListener('click', () => { void runAction('xmedia.studio.restart') })
    $id('studio-refresh').addEventListener('click', () => { void refreshAll() })
    $id('studio-logs-refresh').addEventListener('click', () => {
      void call<{ entries?: StudioLogEntry[] }>('xmedia.studio.logs', { limit: 60 })
        .then((res) => { if (!disposed) renderLogs(res) })
        .catch(() => { if (!disposed) renderLogs(null) })
    })
    $id('studio-embed-toggle').addEventListener('click', () => {
      if (!lastRunning && !embedOpen) return
      if (embedOpen) {
        closeEmbed()
        return
      }
      embedOpen = true
      $id('studio-embed-wrap').style.display = 'block'
      $id<HTMLButtonElement>('studio-embed-toggle').textContent = '收起内嵌'
      $id<HTMLIFrameElement>('studio-embed-frame').src = buildStudioUrl(baseUrl, rawToken)
    })

    const pollTimer = setInterval(() => { void refreshAll() }, 10_000)
    void refreshAll()

    ;(el as HTMLElement & { __studioCleanup?: () => void }).__studioCleanup = () => {
      disposed = true
      clearInterval(pollTimer)
      window.removeEventListener('xmedia:theme-changed', onThemeChanged)
      const frame = el.querySelector<HTMLIFrameElement>('#studio-embed-frame')
      if (frame) frame.src = 'about:blank'
    }
  },
  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __studioCleanup?: () => void }).__studioCleanup?.()
  },
}

export default plugin
