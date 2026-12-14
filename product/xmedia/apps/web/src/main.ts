import { mountCopilot, type CopilotController } from './copilot.ts'
import { mountDshClients } from './dsh-client.ts'
import type { RpcResult, UiPanelDef, UiRegistry, XMediaContext } from './types.ts'

// ============================================================================
// xmedia 壳（shell）：4 个任务型工作台 + 顶部子标签 + 插件 loader + 响应式 registry + AI Copilot。
// 页面本身不含任何业务视图 —— 所有视图都是插件。
// ============================================================================

const $ = (id: string): HTMLElement => document.getElementById(id)!
const STORAGE_DEV_MODE = 'xmedia:shell:devMode:v1'
const STORAGE_SIDEBAR_COLLAPSED = 'xmedia:shell:sidebarCollapsed:v1'
const NARROW_VIEWPORT_MQ = '(max-width: 960px)'

interface WorkbenchDef {
  id: string
  title: string
  icon: string
  panelIds: string[]
}

const WORKBENCHES: WorkbenchDef[] = [
  {
    id: 'wb-live',
    title: '直播与推流台',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
    panelIds: ['live', 'mixer', 'monitor', 'stream'],
  },
  {
    id: 'wb-replay',
    title: '慢动作回放台',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="10 8 16 12 10 16 10 8"/><path d="M5 3L2 6M19 3l3 3"/></svg>',
    panelIds: ['replay', 'asr'],
  },
  {
    id: 'wb-playback',
    title: '录像检索与剪辑',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
    panelIds: ['player', 'mam'],
  },
  {
    id: 'wb-create',
    title: '创作工坊',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/></svg>',
    panelIds: ['studio', 'livecg'],
  },
  {
    id: 'wb-system',
    title: '系统与扩展',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    panelIds: ['ops', 'market', 'mtxconfig'],
  },
]

// ---- WS 控制面（媒体字节从不走这里）：CONNECTING 时排队，绝不静默丢弃 ------
const wsProtocol = location.protocol === 'https:' ? 'wss' : 'ws'
const token = new URLSearchParams(location.search).get('token')
const query = token ? `?token=${encodeURIComponent(token)}` : ''
let ws: WebSocket
let wsReconnectDelay = 1000
let nextId = 1
const pending = new Map<number, (val: RpcResult<Record<string, unknown>>) => void>()
const queued: Array<{ id: number; method: string; params: Record<string, unknown> }> = []

const onWsMessage = (event: MessageEvent<string>) => {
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
}

const connectWs = (): void => {
  ws = new WebSocket(`${wsProtocol}://${location.host}/rpc${query}`)
  ws.addEventListener('message', onWsMessage)
  ws.addEventListener('open', () => {
    // 重连成功：恢复退避间隔，冲掉排队中的调用（pending 的 Promise 在
    // 响应到达时照常 resolve，跨重启挂起的 UI 操作自动续上）。
    wsReconnectDelay = 1000
    while (queued.length > 0) {
      const item = queued.shift()
      if (!item) continue
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: item.id, method: item.method, params: item.params }))
    }
  })
  // 宿主重启/网络抖动会静默断开长连 WS；不重连的话，页面里所有 RPC
  // （包括「服务器文件」「开播」）会永远挂在 pending 上——必须自动重连。
  ws.addEventListener('close', () => {
    setTimeout(connectWs, wsReconnectDelay)
    wsReconnectDelay = Math.min(wsReconnectDelay * 2, 10000)
  })
}

connectWs()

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

import { applyGlobalTheme, mountThemePicker } from './themes.ts'

let lastConsoleError = ''
let devMode = localStorage.getItem(STORAGE_DEV_MODE) === '1'
let errToastTimer: ReturnType<typeof setTimeout> | null = null

const isNarrowViewport = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia(NARROW_VIEWPORT_MQ).matches

const loadSidebarCollapsed = (): boolean => {
  const saved = localStorage.getItem(STORAGE_SIDEBAR_COLLAPSED)
  if (saved === '1') return true
  if (saved === '0') return false
  return isNarrowViewport()
}

let sidebarCollapsed = loadSidebarCollapsed()

const applySidebarState = (persist = true): void => {
  document.body.classList.toggle('sidebar-collapsed', sidebarCollapsed)
  const expanded = !sidebarCollapsed
  const label = expanded ? '收起左侧栏' : '展开左侧栏'
  const tip = `${label} (⌘B)`
  for (const id of ['sidebar-toggle', 'side-edge-toggle']) {
    const btn = document.getElementById(id)
    if (!btn) continue
    btn.setAttribute('aria-expanded', String(expanded))
    btn.setAttribute('aria-label', label)
    btn.title = tip
  }
  if (persist) {
    try { localStorage.setItem(STORAGE_SIDEBAR_COLLAPSED, sidebarCollapsed ? '1' : '0') } catch { /* ignore */ }
  }
}

const toggleSidebar = (): void => {
  sidebarCollapsed = !sidebarCollapsed
  applySidebarState(true)
}

document.getElementById('sidebar-toggle')?.addEventListener('click', toggleSidebar)
document.getElementById('side-edge-toggle')?.addEventListener('click', toggleSidebar)
document.getElementById('side-backdrop')?.addEventListener('click', () => {
  if (!sidebarCollapsed) {
    sidebarCollapsed = true
    applySidebarState(false)
  }
})
document.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key === 'Escape' && isNarrowViewport() && !sidebarCollapsed) {
    sidebarCollapsed = true
    applySidebarState(false)
    return
  }
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
    const target = e.target as HTMLElement | null
    const tag = target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return
    e.preventDefault()
    toggleSidebar()
  }
})
applySidebarState(false)

const applyDevMode = (): void => {
  document.body.classList.toggle('dev-mode', devMode)
  const toggle = document.getElementById('dev-mode-toggle') as HTMLInputElement | null
  if (toggle) toggle.checked = devMode
  localStorage.setItem(STORAGE_DEV_MODE, devMode ? '1' : '0')
}

document.getElementById('dev-mode-toggle')?.addEventListener('change', (e) => {
  devMode = (e.target as HTMLInputElement).checked
  applyDevMode()
})
applyDevMode()
mountThemePicker(document.getElementById('theme-toggle'))
void applyGlobalTheme

const hideErrToast = (): void => {
  document.getElementById('xm-err-toast')?.classList.remove('show')
  if (errToastTimer !== null) { clearTimeout(errToastTimer); errToastTimer = null }
}

const showErrToast = (msg: string): void => {
  if (devMode) return
  const toast = document.getElementById('xm-err-toast')
  const textEl = document.getElementById('xm-err-toast-text')
  if (!toast || !textEl) return
  textEl.textContent = `调用异常：${msg.slice(0, 96)}`
  toast.classList.add('show')
  if (errToastTimer !== null) clearTimeout(errToastTimer)
  errToastTimer = setTimeout(hideErrToast, 8000)
}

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
    showErrToast(msg)
  } else {
    lastConsoleError = ''
    chip.textContent = '✓ ' + JSON.stringify(value).slice(0, 80)
    chip.style.color = 'var(--xm-faint)'
    if (diagBtn) diagBtn.style.display = 'none'
    hideErrToast()
  }
}

$('console-toggle').addEventListener('click', () => {
  $('console').classList.toggle('open')
})

const triggerAiDiagnose = (e: Event): void => {
  e.stopPropagation()
  if (!lastConsoleError) return
  hideErrToast()
  copilot?.ask(`请帮我排查这个调用报错并给出解决步骤：\n\`\`\`\n${lastConsoleError}\n\`\`\``, true)
}

document.getElementById('console-ai-btn')?.addEventListener('click', triggerAiDiagnose)
document.getElementById('xm-err-ai-btn')?.addEventListener('click', triggerAiDiagnose)
document.getElementById('xm-err-close-btn')?.addEventListener('click', hideErrToast)

// ---- 响应式面板 registry（对齐基座 ctx.ui：注册即可渲染，subscribe 可订阅）----
interface PanelEntry {
  def: UiPanelDef
  el: HTMLElement
  mounted: boolean
}

const panels: PanelEntry[] = []
const listeners = new Set<() => void>()
const lastPanelByWorkbench = new Map<string, string>()
let activeId: string | null = null
let copilot: CopilotController | null = null

const notify = (): void => listeners.forEach((l) => l())
const sortedPanels = (): PanelEntry[] =>
  [...panels].sort((a, b) => (a.def.order ?? a.def.seq ?? 0) - (b.def.order ?? b.def.seq ?? 0))

const workbenchForPanel = (panelId: string | null): WorkbenchDef | undefined =>
  panelId ? WORKBENCHES.find((wb) => wb.panelIds.includes(panelId)) : undefined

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

function renderWorkbenchTabs(): void {
  const bar = $('wb-tabs')
  const wb = workbenchForPanel(activeId)
  if (!wb) {
    bar.style.display = 'none'
    bar.innerHTML = ''
    return
  }
  const members = wb.panelIds
    .map((pid) => panels.find((p) => p.def.id === pid))
    .filter((p): p is PanelEntry => Boolean(p))
  if (members.length <= 1) {
    bar.style.display = 'none'
    bar.innerHTML = ''
    return
  }
  bar.style.display = ''
  bar.innerHTML = ''
  for (const m of members) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'wb-tab' + (m.def.id === activeId ? ' active' : '')
    btn.dataset.view = m.def.id
    btn.innerHTML = `${m.def.icon ?? ''}<span>${m.def.title}</span>`
    btn.addEventListener('click', () => activate(m.def.id))
    bar.appendChild(btn)
  }
}

function renderNav(): void {
  const nav = $('nav')
  nav.innerHTML = ''
  const activeWb = workbenchForPanel(activeId)

  const gMain = document.createElement('div')
  gMain.className = 'nav-group'
  gMain.textContent = '工作台'
  nav.appendChild(gMain)

  const claimed = new Set<string>()
  for (const wb of WORKBENCHES) {
    const available = wb.panelIds.filter((pid) => panels.some((p) => p.def.id === pid))
    if (available.length === 0) continue
    available.forEach((pid) => claimed.add(pid))
    const btn = document.createElement('button')
    btn.className = 'nav-item' + (activeWb?.id === wb.id ? ' active' : '')
    btn.dataset.workbench = wb.id
    btn.title = wb.title
    btn.innerHTML = `${wb.icon}<span>${wb.title}</span>`
    btn.addEventListener('click', () => {
      const remembered = lastPanelByWorkbench.get(wb.id)
      const target = (remembered && available.includes(remembered)) ? remembered : available[0]!
      activate(target)
      if (isNarrowViewport() && !sidebarCollapsed) {
        sidebarCollapsed = true
        applySidebarState(false)
      }
    })
    nav.appendChild(btn)
  }

  // Render any dynamically registered third-party panels outside the 4 core workbenches
  const extras = sortedPanels().filter((p) => !claimed.has(p.def.id))
  if (extras.length > 0) {
    const gExtra = document.createElement('div')
    gExtra.className = 'nav-group'
    gExtra.textContent = '自定义面板'
    nav.appendChild(gExtra)
    for (const p of extras) {
      const btn = document.createElement('button')
      btn.className = 'nav-item' + (p.def.id === activeId ? ' active' : '')
      btn.dataset.view = p.def.id
      btn.title = p.def.title
      btn.innerHTML = `${p.def.icon ?? ''}<span>${p.def.title}</span>`
      btn.addEventListener('click', () => activate(p.def.id))
      nav.appendChild(btn)
    }
  }
  renderWorkbenchTabs()
}

const PANEL_ALIASES: Record<string, { target: string; event?: string; payload?: unknown }> = {
  bake: { target: 'monitor', event: 'xmedia:monitor-tab', payload: { tab: 'bake' } },
  sync: { target: 'player', event: 'xmedia:player-layout', payload: { layout: 4 } },
  engine: { target: 'mtxconfig' },
}

function activate(id: string): void {
  const alias = PANEL_ALIASES[id]
  if (alias) {
    activate(alias.target)
    if (alias.event) setTimeout(() => shellCtx.emit(alias.event!, alias.payload), 20)
    return
  }
  const entry = panels.find((p) => p.def.id === id)
  if (!entry) return
  activeId = id
  const wb = workbenchForPanel(id)
  if (wb) lastPanelByWorkbench.set(wb.id, id)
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
  renderNav()
  if (location.hash.slice(1) !== id) history.replaceState(null, '', '#' + id)
  shellCtx.emit('xmedia:view-activated', { id })
  copilot?.refreshContext()
}

interface MtxStatusInfo {
  online?: boolean
  managed?: boolean
  api?: string
  pid?: number
  error?: string
}

let mtxBannerDismissed = false

const applyMtxStatusUi = (status: MtxStatusInfo | null, fallbackErr?: string, forceShow = false): void => {
  const dot = document.getElementById('side-mtx-dot')
  const label = document.getElementById('side-mtx')
  const row = document.getElementById('side-mtx-row')
  const banner = document.getElementById('xm-mtx-banner')
  const msgEl = document.getElementById('xm-mtx-banner-msg')
  const online = Boolean(status?.online)
  if (online) {
    mtxBannerDismissed = false
    const text = status?.pid ? `流服务在线 · pid ${status.pid}` : '流服务在线'
    if (dot) dot.className = 'dot ok'
    if (label) label.textContent = text
    if (row) row.title = text
    banner?.classList.remove('show')
  } else {
    if (forceShow) mtxBannerDismissed = false
    if (dot) dot.className = 'dot bad'
    if (label) label.textContent = '流服务离线'
    if (row) row.title = '流服务离线'
    if (msgEl) {
      const detail = status?.error || fallbackErr
      msgEl.textContent = detail
        ? `实时推流、拉流、录像与慢动作回放暂不可用（${detail}）。`
        : '实时推流、WHEP/HLS 拉流、录像与慢动作回放功能暂不可用，点击右侧一键启动即可恢复。'
    }
    if (!mtxBannerDismissed) banner?.classList.add('show')
  }
  shellCtx.emit('xmedia:mtx-status', { online, ...(status ?? {}) })
}

const refreshMtxHealth = async (forceShow = false): Promise<void> => {
  try {
    const res = await call<{ status?: MtxStatusInfo }>('mediamtx.status')
    if (res?.error) {
      const errMsg = typeof res.error === 'object' && 'message' in res.error ? String(res.error.message ?? '') : String(res.error)
      applyMtxStatusUi(null, errMsg, forceShow)
      return
    }
    applyMtxStatusUi(res?.status ?? { online: false }, undefined, forceShow)
  } catch (e) {
    applyMtxStatusUi(null, e instanceof Error ? e.message : String(e), forceShow)
  }
}

const refreshSideHealth = async (): Promise<void> => {
  const row = document.getElementById('side-engine-row')
  try {
    const res = await fetch(`/api/health${query}`)
    const health = (await res.json()) as { xmedia?: { running?: boolean; pid?: number } }
    const engine = health.xmedia
    const dot = $('side-dot')
    const label = $('side-engine')
    if (engine?.running) {
      const text = `引擎运行中 · pid ${engine.pid ?? ''}`
      dot.className = 'dot ok'
      label.textContent = text
      if (row) row.title = text
    } else {
      dot.className = 'dot bad'
      label.textContent = '引擎未运行'
      if (row) row.title = '引擎未运行'
    }
  } catch {
    $('side-dot').className = 'dot bad'
    $('side-engine').textContent = '宿主不可达'
    if (row) row.title = '宿主不可达'
  }
  void refreshMtxHealth()
}

document.getElementById('xm-mtx-start-btn')?.addEventListener('click', async () => {
  const btn = document.getElementById('xm-mtx-start-btn') as HTMLButtonElement | null
  if (!btn || btn.disabled) return
  const prevText = btn.textContent || '⚡ 一键启动流服务'
  btn.disabled = true
  btn.textContent = '启动中…'
  try {
    const res = await call<{ status?: MtxStatusInfo }>('mediamtx.start')
    show(res)
    if (res && !res.error && res.status) {
      applyMtxStatusUi(res.status)
    } else {
      await refreshMtxHealth(true)
    }
  } finally {
    btn.disabled = false
    btn.textContent = prevText
  }
})

document.getElementById('xm-mtx-recheck-btn')?.addEventListener('click', () => {
  void refreshMtxHealth(true)
})

document.getElementById('xm-mtx-dismiss-btn')?.addEventListener('click', () => {
  mtxBannerDismissed = true
  document.getElementById('xm-mtx-banner')?.classList.remove('show')
})

async function loadPlugins(): Promise<void> {
  const seqBase = 10
  const cacheBust = Date.now().toString(36)
  let manifest: { plugins?: string[] }
  try {
    manifest = (await (await fetch(`./plugins/manifest.json?v=${cacheBust}`, { cache: 'no-store' })).json()) as { plugins?: string[] }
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
      const pluginUrl = new URL(`./plugins/${file}?v=${cacheBust}`, document.baseURI).href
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
setInterval(() => {
  if (document.visibilityState === 'visible') void refreshSideHealth()
}, 10_000)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void refreshSideHealth()
})

const canActivate = (id: string): boolean =>
  Boolean(PANEL_ALIASES[id]) || panels.some((p) => p.def.id === id)

const boot = (): void => {
  const wanted = location.hash.slice(1)
  const target = canActivate(wanted) ? wanted : sortedPanels()[0]?.def.id
  if (target) activate(target)
}

void loadPlugins()
window.addEventListener('hashchange', () => {
  const wanted = location.hash.slice(1)
  if (canActivate(wanted)) activate(wanted)
})
