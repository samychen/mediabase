import type { UiPanelDef } from '../types.ts'

interface EngineHealth {
  running?: boolean
  pid?: number
  uptimeMs?: number
  [key: string]: unknown
}

const plugin: UiPanelDef = {
  id: 'engine',
  title: '引擎与指标',
  area: 'sidebar',
  group: '系统',
  order: 50,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/></svg>',

  mount(el, ctx) {
    el.innerHTML = `
      <header class="view-head">
        <h1>引擎与指标</h1>
        <p>子进程监督状态、任务指标与最近一次调用结果。引擎与宿主之间只有控制面命令，媒体字节从不经过本页。</p>
      </header>

      <div class="panel">
        <div class="panel-head">
          <h2>引擎监督状态</h2>
          <div class="row" style="gap:8px">
            <span id="eng-badge" class="badge pause">检测中…</span>
            <span id="eng-meta" class="label"></span>
            <button id="eng-refresh" class="btn" type="button">🔄 刷新</button>
          </div>
        </div>
        <details>
          <summary class="label" style="cursor:pointer">原始健康详情 JSON</summary>
          <pre id="state" style="margin-top:8px">连接中…</pre>
        </details>
      </div>

      <div class="panel">
        <h2>最近一次调用结果</h2>
        <pre id="out-detail">—</pre>
      </div>`

    const refresh = async (): Promise<void> => {
      const stateEl = el.querySelector('#state')
      const badge = el.querySelector('#eng-badge')
      const meta = el.querySelector('#eng-meta')
      if (!stateEl || !badge || !meta) return
      try {
        const res = await fetch('/api/health')
        const health = (await res.json()) as { xmedia?: EngineHealth }
        const xm = health.xmedia
        const ok = xm?.running === true
        badge.className = `badge ${ok ? 'done' : 'fail'}`
        badge.textContent = ok ? '运行中' : '未运行'
        meta.textContent = ok && xm?.pid ? `PID ${xm.pid}` : '宿主已响应，引擎离线'
        stateEl.textContent = JSON.stringify(xm ?? { offline: true }, null, 2)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        badge.className = 'badge fail'
        badge.textContent = '不可达'
        meta.textContent = msg.slice(0, 80)
        stateEl.textContent = `health 不可用: ${msg}`
      }
    }
    const isVisible = (): boolean =>
      document.visibilityState === 'visible' && ctx.activeView?.() === 'engine'

    el.querySelector('#eng-refresh')?.addEventListener('click', () => { void refresh() })
    void refresh()
    setInterval(() => {
      if (isVisible()) void refresh()
    }, 10_000)
    ctx.on<{ id?: string }>('xmedia:view-activated', ({ id }) => {
      if (id === 'engine') void refresh()
    })
    document.addEventListener('visibilitychange', () => {
      if (isVisible()) void refresh()
    })
  },
}

export default plugin
