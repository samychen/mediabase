import type { UiPanelDef } from '../types.ts'

interface StudioState {
  running?: boolean
  url?: string
  [key: string]: unknown
}

const plugin: UiPanelDef = {
  id: 'studio',
  title: 'HF Studio',
  area: 'sidebar',
  group: '工具',
  order: 40,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/></svg>',

  mount(el, ctx) {
    const { call } = ctx
    const rawToken = new URLSearchParams(location.search).get('token')
    const query = rawToken !== null ? `?token=${encodeURIComponent(rawToken)}` : ''
    el.innerHTML = `
      <header class="view-head">
        <h1>HF Studio 编辑器</h1>
        <p>HyperFrames 对齐创作工作台：独立 Python 进程（stdlib HTTP 服务器，仅绑 127.0.0.1）。
          浏览器直连 Studio，<strong>宿主不代理其字节</strong>；导出经本产品的烘焙管线（xmedia-bake）。</p>
      </header>

      <div class="panel">
        <div class="row">
          <a id="studio-open" class="btn primary" href="http://127.0.0.1:8120/" target="_blank" rel="noopener" style="display:inline-block;text-decoration:none">打开 Studio（新标签）</a>
          <a id="studio-link" class="label" href="#" target="_blank" rel="noopener" style="display:none"></a>
        </div>
        <pre id="studio-state" style="margin-top: 10px">状态读取中…</pre>
      </div>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    const refreshStudio = async (): Promise<unknown> => {
      const value = await call<StudioState>('xmedia.studio.state')
      if (value && !value.error) {
        $id('studio-state').textContent = JSON.stringify(value, null, 2)
        if (value.url) {
          const open = $id<HTMLAnchorElement>('studio-open')
          open.href = value.url + query
        }
        if (value.running && value.url) {
          const link = $id<HTMLAnchorElement>('studio-link')
          link.href = value.url + query
          link.textContent = value.url
          link.style.display = 'inline'
        }
      } else {
        $id('studio-state').textContent = 'Studio 状态读取失败'
      }
      return value
    }

    void refreshStudio()
  },
}

export default plugin
