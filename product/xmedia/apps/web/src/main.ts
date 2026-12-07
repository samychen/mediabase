import { mountCopilot, type CopilotController } from './copilot.ts'
import { mountDshClients } from './dsh-client.ts'
import type { RpcResult, UiPanelDef, UiRegistry, XMediaContext } from './types.ts'

// ============================================================================
// xmedia 壳（shell）：布局 + 插件 loader + 响应式面板 registry + 路由 + 调用抽屉 + AI Copilot。
// 页面本身不含任何业务视图 —— 所有视图都是插件。
// ============================================================================

const $ = (id: string): HTMLElement => document.getElementById(id)!

// ---- WS 控制面（媒体字节从不走这里）：CONNECTING 时排队，绝不静默丢弃 ------
const wsProtocol = location.protocol === 'https:' ? 'wss' : 'ws'
const token = new URLSearchParams(location.search).get('token')
const query = token ? `?token=${encodeURIComponent(token)}` : ''
const ws = new WebSocket(`${wsProtocol}://${location.host}/rpc${query}`)
let nextId = 1
const pending = new Map<number, (val: RpcResult<Record<string, unknown>>) => void>()
const queued: Array<{ id: number; method: string; params: Record<string, unknown> }> = []

ws.addEventListener('message', (event: MessageEvent<string>) => {
  const res = JSON.parse(event.data) as {
    id?: number
    method?: string
    params?: unknown
    error?: { code?: number; message?: string; data?: unknown }
    result?: Record<string, unknown>
  }
  if (typeof res.method === 'string' && res.id === undefined) {
    shellCtx.emit(res.method, res.params)
    return
  }
  if (res.id === undefined) return
  const slot = pending.get(res.id)
  if (!slot) return
  pending.delete(res.id)
  slot(res.error ? { error: res.error } : (res.result ?? {}))
})

ws.addEventListener('open', () => {
  while (queued.length > 0) {
    const item = queued.shift()
    if (!item) continue
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: item.id, method: item.method, params: item.params }))
  }
})

const call = <T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<RpcResult<T>> => new Promise((resolve) => {
  const id = nextId++
  const send = () => ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
  pending.set(id, resolve as (val: RpcResult<Record<string, unknown>>) => void)
  if (ws.readyState === WebSocket.OPEN) send()
  else queued.push({ id, method, params })
})

let lastConsoleError = ''

const show = (value: unknown): void => {
  $('out').textContent = JSON.stringify(value, null, 2)
  const detail = document.getElementById('out-detail')
  if (detail) detail.textContent = JSON.stringify(value, null, 2)
  const chip = $('console-chip')
  const diagBtn = document.getElementById('console-ai-btn')
  if (value !== null && typeof value === 'object' && 'error' in value && value.error) {
    const errObj = value.error as { message?: string }
    const msg = errObj.message ?? JSON.stringify(errObj)
    lastConsoleError = msg.slice(0, 400)
    chip.textContent = '✗ ' + msg.slice(0, 80)
    chip.style.color = 'var(--xm-danger)'
    if (diagBtn) diagBtn.style.display = ''
  } else {
    lastConsoleError = ''
    chip.textContent = '✓ ' + JSON.stringify(value).slice(0, 80)
    chip.style.color = 'var(--xm-faint)'
    if (diagBtn) diagBtn.style.display = 'none'
  }
}

$('console-toggle').addEventListener('click', () => {
  $('console').classList.toggle('open')
})

document.getElementById('console-ai-btn')?.addEventListener('click', (e) => {
  e.stopPropagation()
  if (!lastConsoleError) return
  copilot?.ask(`请帮我排查这个调用报错并给出解决步骤：\n\`\`\`\n${lastConsoleError}\n\`\`\``, true)
})

// ---- 响应式面板 registry（对齐基座 ctx.ui：注册即可渲染，subscribe 可订阅）----
interface PanelEntry {
  def: UiPanelDef
  el: HTMLElement
  mounted: boolean
}

const panels: PanelEntry[] = []
const listeners = new Set<() => void>()
let activeId: string | null = null
let copilot: CopilotController | null = null

const notify = (): void => listeners.forEach((l) => l())
const sortedPanels = (): PanelEntry[] =>
  [...panels].sort((a, b) => (a.def.order ?? a.def.seq ?? 0) - (b.def.order ?? b.def.seq ?? 0))

const ui: UiRegistry = {
  register(def: UiPanelDef) {
    if (typeof def?.id !== 'string' || typeof def?.mount !== 'function') {
      throw new Error('panel 契约不完整：需要 id 与 mount(el, ctx)')
    }
    if (panels.some((p) => p.def.id === def.id)) {
      throw new Error(`duplicate panel id: ${def.id}`)
    }
    const section = document.createElement('section')
    section.className = 'view'
    section.id = 'view-' + def.id
    $('main').appendChild(section)
    panels.push({ def, el: section, mounted: false })
    notify()
    return () => ui.unregister(def.id)
  },
  unregister(id: string) {
    const i = panels.findIndex((p) => p.def.id === id)
    if (i < 0) return false
    panels[i]?.el.remove()
    panels.splice(i, 1)
    if (activeId === id) activeId = null
    notify()
    return true
  },
  list: () => panels.map((p) => ({ ...p.def })),
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}

function renderNav(): void {
  const nav = $('nav')
  nav.innerHTML = ''
  const groupsSeen = new Map<string, boolean>()
  for (const p of sortedPanels()) {
    const group = p.def.group ?? '面板'
    if (!groupsSeen.has(group)) {
      groupsSeen.set(group, true)
      const g = document.createElement('div')
      g.className = 'nav-group'
      g.textContent = group
      nav.appendChild(g)
    }
    const btn = document.createElement('button')
    btn.className = 'nav-item' + (p.def.id === activeId ? ' active' : '')
    btn.dataset.view = p.def.id
    btn.title = p.def.title
    btn.innerHTML = `${p.def.icon ?? ''}<span>${p.def.title}</span>`
    btn.addEventListener('click', () => activate(p.def.id))
    nav.appendChild(btn)
  }
}

function activate(id: string): void {
  const entry = panels.find((p) => p.def.id === id)
  if (!entry) return
  activeId = id
  for (const p of panels) {
    p.el.classList.toggle('active', p.def.id === id)
  }
  if (!entry.mounted) {
    entry.mounted = true
    try {
      entry.def.mount(entry.el, shellCtx)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      entry.el.innerHTML = `<div class="panel"><h2>${entry.def.title}</h2><pre>插件挂载失败: ${msg}</pre></div>`
    }
  }
  for (const btn of $('nav').querySelectorAll<HTMLElement>('.nav-item')) {
    btn.classList.toggle('active', btn.dataset.view === id)
  }
  if (location.hash.slice(1) !== id) history.replaceState(null, '', '#' + id)
  copilot?.refreshContext()
}

const refreshSideHealth = async (): Promise<void> => {
  try {
    const res = await fetch(`/api/health${query}`)
    const health = (await res.json()) as { xmedia?: { running?: boolean; pid?: number } }
    const engine = health.xmedia
    const dot = $('side-dot')
    const label = $('side-engine')
    if (engine?.running) {
      dot.className = 'dot ok'
      label.textContent = `引擎运行中 · pid ${engine.pid ?? ''}`
    } else {
      dot.className = 'dot bad'
      label.textContent = '引擎未运行'
    }
  } catch {
    $('side-dot').className = 'dot bad'
    $('side-engine').textContent = '宿主不可达'
  }
}

async function loadPlugins(): Promise<void> {
  const seqBase = 10
  let manifest: { plugins?: string[] }
  try {
    manifest = (await (await fetch('./plugins/manifest.json')).json()) as { plugins?: string[] }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    ui.register({
      id: 'loader-error',
      title: '加载失败',
      area: 'sidebar',
      icon: '⚠',
      mount(el) {
        el.innerHTML = `<div class="panel"><h2>插件清单加载失败</h2><pre>${msg}</pre></div>`
      },
    })
    boot()
    return
  }
  const files = Array.isArray(manifest?.plugins) ? manifest.plugins : []
  await Promise.allSettled(files.map(async (file, i) => {
    const id = file.replace(/\.js$/, '')
    const seq = seqBase * (i + 1)
    try {
      const pluginUrl = new URL(`./plugins/${file}`, document.baseURI).href
      const mod = (await import(/* @vite-ignore */ pluginUrl)) as { default: UiPanelDef }
      ui.register({ seq, group: mod.default?.group ?? '面板', ...mod.default })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      ui.register({
        id,
        seq,
        title: id,
        group: '面板',
        icon: '⚠',
        mount(el) {
          el.innerHTML = `<div class="panel"><h2>插件 ${file} 加载失败</h2><pre>${msg}</pre></div>`
        },
      })
    }
  }))
  boot()
}

const busListeners = new Map<string, Set<(payload: unknown) => void>>()
const shellCtx: XMediaContext = {
  call,
  show,
  ui,
  on<T = unknown>(event: string, fn: (payload: T) => void) {
    let set = busListeners.get(event)
    if (!set) {
      set = new Set()
      busListeners.set(event, set)
    }
    const wrapped = fn as (payload: unknown) => void
    set.add(wrapped)
    return () => { busListeners.get(event)?.delete(wrapped) }
  },
  emit<T = unknown>(event: string, payload?: T) {
    for (const fn of busListeners.get(event) ?? []) {
      try { fn(payload) } catch { /* 一个监听者失败不连坐 */ }
    }
  },
  activate,
  activeView: () => activeId,
  askCopilot: (prompt: string, autoSend = true) => copilot?.ask(prompt, autoSend),
}
window.xmediaCtx = shellCtx
copilot = mountCopilot(shellCtx)
mountDshClients(shellCtx)

ui.subscribe(renderNav)
void refreshSideHealth()
setInterval(() => { void refreshSideHealth() }, 10_000)

const boot = (): void => {
  const wanted = location.hash.slice(1)
  const target = panels.some((p) => p.def.id === wanted) ? wanted : sortedPanels()[0]?.def.id
  if (target) activate(target)
}

void loadPlugins()
window.addEventListener('hashchange', () => {
  const wanted = location.hash.slice(1)
  if (panels.some((p) => p.def.id === wanted)) activate(wanted)
})
