import { getBgConfig, getCurrentTheme } from '../themes.ts'
import type { UiPanelDef } from '../types.ts'

interface StudioState {
  running?: boolean
  url?: string
  [key: string]: unknown
}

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
    el.innerHTML = `
      <header class="view-head">
        <h1>Xmedia Studio 编辑器</h1>
        <p>视频创作工作台：独立 Python 进程（stdlib HTTP 服务器，仅绑 127.0.0.1）。
          浏览器直连 Studio，<strong>宿主不代理其字节</strong>；打开时自动同步当前全局皮肤。</p>
      </header>

      <div class="panel">
        <div class="row">
          <a id="studio-open" class="btn primary" href="${buildStudioUrl(baseUrl, rawToken)}" target="_blank" rel="noopener" style="display:inline-block;text-decoration:none">打开 Studio（新标签）</a>
          <a id="studio-link" class="label" href="#" target="_blank" rel="noopener" style="display:none"></a>
        </div>
        <pre id="studio-state" style="margin-top: 10px">状态读取中…</pre>
      </div>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    const syncHref = (running?: boolean): void => {
      const targetUrl = buildStudioUrl(baseUrl, rawToken)
      $id<HTMLAnchorElement>('studio-open').href = targetUrl
      const link = $id<HTMLAnchorElement>('studio-link')
      if (running || link.style.display !== 'none') {
        link.href = targetUrl
        link.textContent = baseUrl
        if (running) link.style.display = 'inline'
      }
    }

    const onThemeChanged = (): void => { syncHref() }
    window.addEventListener('xmedia:theme-changed', onThemeChanged)

    const refreshStudio = async (): Promise<unknown> => {
      const value = await call<StudioState>('xmedia.studio.state')
      if (value && !value.error) {
        $id('studio-state').textContent = JSON.stringify(value, null, 2)
        if (value.url) {
          baseUrl = value.url
          syncHref(Boolean(value.running))
        }
      } else {
        $id('studio-state').textContent = 'Studio 状态读取失败'
      }
      return value
    }

    void refreshStudio()
    ;(el as HTMLElement & { __studioCleanup?: () => void }).__studioCleanup = () => {
      window.removeEventListener('xmedia:theme-changed', onThemeChanged)
    }
  },
  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __studioCleanup?: () => void }).__studioCleanup?.()
  },
}

export default plugin
