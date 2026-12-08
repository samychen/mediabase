// dsh-client.ts — Browser compatibility adapter for DSH `dsh.client` plugins
// (mounts `shell.overlay` and `conversation.input.right` slots into xmedia's web shell
// using lazy-loaded official React 18 + react-dom/client so there is zero首屏 overhead
// when no DSH client plugins are enabled).

import type * as ReactNS from 'react'
import type * as ReactDomClientNS from 'react-dom/client'
import type { XMediaContext } from './types.ts'

interface ClientPluginInfo {
  id: string
  packageName: string
  version: string
  description: string
  url: string
}

interface SlotDef {
  id?: string
  order?: number
  locale?: string
  component?: unknown
  render?: unknown
  element?: unknown
}

interface MountedSlotEntry {
  pluginId: string
  slotName: string
  container: HTMLElement
  dispose: () => void
}

interface ReactRuntimeBundle {
  React: typeof ReactNS
  jsxRuntime: Record<string, unknown>
  ReactDOM: Record<string, unknown>
  ReactDOMClient: typeof ReactDomClientNS
  ErrorBoundary: ReactNS.ComponentClass<{ pluginId: string; slotName: string; children?: ReactNS.ReactNode }>
}

let reactRuntimePromise: Promise<ReactRuntimeBundle> | null = null

function loadReactRuntime(): Promise<ReactRuntimeBundle> {
  if (reactRuntimePromise) return reactRuntimePromise
  reactRuntimePromise = Promise.all([
    import('react'),
    import('react/jsx-runtime'),
    import('react-dom'),
    import('react-dom/client'),
  ]).then(([reactMod, jsxMod, reactDomMod, reactDomClientMod]) => {
    const React = ((reactMod as { default?: typeof ReactNS }).default ?? reactMod) as typeof ReactNS
    const ReactDOM = ((reactDomMod as { default?: Record<string, unknown> }).default ?? reactDomMod) as Record<string, unknown>
    const ReactDOMClient = ((reactDomClientMod as { default?: typeof ReactDomClientNS }).default ?? reactDomClientMod) as typeof ReactDomClientNS
    const jsxRuntime = jsxMod as unknown as Record<string, unknown>

    class SlotErrorBoundary extends React.Component<
      { pluginId: string; slotName: string; children?: ReactNS.ReactNode },
      { hasError: boolean }
    > {
      override state = { hasError: false }
      static getDerivedStateFromError(): { hasError: boolean } {
        return { hasError: true }
      }
      override componentDidCatch(err: unknown): void {
        console.warn(`[xmedia dsh-client] 插槽 ${this.props.slotName} (${this.props.pluginId}) 渲染异常:`, err)
      }
      override render(): ReactNS.ReactNode {
        return this.state.hasError ? null : this.props.children ?? null
      }
    }

    return { React, jsxRuntime, ReactDOM, ReactDOMClient, ErrorBoundary: SlotErrorBoundary }
  })
  return reactRuntimePromise
}

interface SettingsSectionEntry {
  pluginId: string
  id: string
  title: string
  rt: ReactRuntimeBundle
  def: unknown
}

const activePluginCleanups: Array<() => void> = []
const mountedSlots: MountedSlotEntry[] = []
const registeredSettingsSections: SettingsSectionEntry[] = []

function notifySettingsSectionsChanged(): void {
  window.dispatchEvent(new CustomEvent('xmedia:dsh-settings-changed'))
}

function renderDefIntoContainer(rt: ReactRuntimeBundle, pluginId: string, slotName: string, def: unknown, container: HTMLElement): () => void {
  const { React, ReactDOMClient, ErrorBoundary } = rt
  let reactRoot: ReactDomClientNS.Root | null = null
  const spec = (def && typeof def === 'object' && !React.isValidElement(def) && !(def instanceof Node))
    ? (def as SlotDef)
    : null
  const candidate = spec ? (spec.component ?? spec.render ?? spec.element ?? def) : def
  try {
    if (React.isValidElement(candidate)) {
      reactRoot = ReactDOMClient.createRoot(container)
      reactRoot.render(React.createElement(ErrorBoundary, { pluginId, slotName }, candidate))
    } else if (typeof candidate === 'function') {
      reactRoot = ReactDOMClient.createRoot(container)
      reactRoot.render(
        React.createElement(
          ErrorBoundary,
          { pluginId, slotName },
          React.createElement(candidate as ReactNS.ComponentType<Record<string, unknown>>, {}),
        ),
      )
    } else if (candidate instanceof Node) {
      container.appendChild(candidate)
    } else if (typeof candidate === 'string') {
      container.innerHTML = candidate
    }
  } catch (err) {
    console.warn(`[xmedia dsh-client] 挂载插槽 ${slotName} (${pluginId}) 失败:`, err)
  }
  return () => {
    try { reactRoot?.unmount() } catch { /* ignore */ }
    reactRoot = null
    container.remove()
  }
}

function registerSettingsSection(rt: ReactRuntimeBundle, pluginId: string, def: unknown, rawSpec?: Record<string, unknown>): () => void {
  const spec = rawSpec ?? (def && typeof def === 'object' ? (def as Record<string, unknown>) : undefined)
  const id = typeof spec?.id === 'string' && spec.id.trim() ? spec.id.trim() : `section-${registeredSettingsSections.length + 1}`
  const title = typeof spec?.title === 'string' && spec.title.trim()
    ? spec.title.trim()
    : (typeof spec?.label === 'string' && spec.label.trim() ? spec.label.trim() : `${pluginId} 配置`)
  const entry: SettingsSectionEntry = { pluginId, id, title, rt, def }
  registeredSettingsSections.push(entry)
  notifySettingsSectionsChanged()
  return () => {
    const idx = registeredSettingsSections.indexOf(entry)
    if (idx >= 0) registeredSettingsSections.splice(idx, 1)
    notifySettingsSectionsChanged()
  }
}

export interface DshSettingsApi {
  list: (pluginId?: string) => Array<{ pluginId: string; id: string; title: string }>
  mount: (pluginId: string, container: HTMLElement) => () => void
}

function installDshSettingsGlobal(): void {
  const api: DshSettingsApi = {
    list(pluginId?: string) {
      return registeredSettingsSections
        .filter((s) => !pluginId || s.pluginId === pluginId)
        .map(({ pluginId: pid, id, title }) => ({ pluginId: pid, id, title }))
    },
    mount(pluginId: string, container: HTMLElement) {
      container.innerHTML = ''
      const sections = registeredSettingsSections.filter((s) => s.pluginId === pluginId)
      if (sections.length === 0) {
        container.innerHTML = '<div class="hint" style="margin:0">该插件未注册可展示的 settings.section 配置项。</div>'
        return () => {}
      }
      const cleanups: Array<() => void> = []
      for (const sec of sections) {
        const wrap = document.createElement('div')
        wrap.className = 'xm-dsh-settings-section'
        wrap.style.marginBottom = '14px'
        const host = document.createElement('div')
        wrap.appendChild(host)
        container.appendChild(wrap)
        cleanups.push(renderDefIntoContainer(sec.rt, sec.pluginId, 'settings.section', sec.def, host))
      }
      return () => {
        while (cleanups.length > 0) {
          const d = cleanups.pop()
          try { d?.() } catch { /* ignore */ }
        }
        container.innerHTML = ''
      }
    },
  }
  ;(window as unknown as { xmediaDshSettings?: DshSettingsApi }).xmediaDshSettings = api
}

function getOverlayRoot(): HTMLElement {
  let root = document.getElementById('xm-shell-overlay')
  if (!root) {
    root = document.createElement('div')
    root.id = 'xm-shell-overlay'
    document.body.appendChild(root)
  }
  return root
}

function getSlotTarget(slotName: string): HTMLElement | null {
  if (slotName === 'shell.overlay') return getOverlayRoot()
  if (slotName === 'conversation.input.right') return document.getElementById('cp-slot-input-right')
  return null
}

function mountSlotContent(rt: ReactRuntimeBundle, pluginId: string, slotName: string, def: unknown): () => void {
  const target = getSlotTarget(slotName)
  if (!target) return () => {}

  const container = document.createElement('div')
  container.className = 'xm-dsh-slot'
  container.dataset.plugin = pluginId
  container.dataset.slot = slotName
  if (slotName === 'shell.overlay') {
    container.style.pointerEvents = 'none'
  }
  target.appendChild(container)

  const { React, ReactDOMClient, ErrorBoundary } = rt
  let reactRoot: ReactDomClientNS.Root | null = null
  const spec = (def && typeof def === 'object' && !React.isValidElement(def) && !(def instanceof Node))
    ? (def as SlotDef)
    : null

  const candidate = spec
    ? (spec.component ?? spec.render ?? spec.element ?? def)
    : def

  try {
    if (React.isValidElement(candidate)) {
      reactRoot = ReactDOMClient.createRoot(container)
      reactRoot.render(React.createElement(ErrorBoundary, { pluginId, slotName }, candidate))
    } else if (typeof candidate === 'function') {
      reactRoot = ReactDOMClient.createRoot(container)
      reactRoot.render(
        React.createElement(
          ErrorBoundary,
          { pluginId, slotName },
          React.createElement(candidate as ReactNS.ComponentType<Record<string, unknown>>, {}),
        ),
      )
    } else if (candidate instanceof Node) {
      container.appendChild(candidate)
    } else if (typeof candidate === 'string') {
      container.innerHTML = candidate
    }
  } catch (err) {
    console.warn(`[xmedia dsh-client] 挂载插槽 ${slotName} (${pluginId}) 失败:`, err)
  }

  const dispose = () => {
    try { reactRoot?.unmount() } catch { /* ignore */ }
    reactRoot = null
    container.remove()
  }
  mountedSlots.push({ pluginId, slotName, container, dispose })
  return dispose
}

type ModuleFactory = (req: unknown, exp?: Record<string, unknown>, mod?: { exports: Record<string, unknown> }) => unknown

const registeredFactories = new Map<string, ModuleFactory>()
const materializedModules = new Map<string, Record<string, unknown>>()
let activeCaptureList: Array<{ id: string; factory: ModuleFactory }> | null = null

function ensureModuleLoaderGlobal(): void {
  const w = window as unknown as {
    __ModuleLoader__?: {
      load: (entry: { id?: string; filename?: string; factory?: ModuleFactory } | string, maybeFactory?: ModuleFactory) => void
      get?: (id: string) => ModuleFactory | undefined
    }
  }
  if (w.__ModuleLoader__) return
  w.__ModuleLoader__ = {
    load(entry, maybeFactory) {
      const id = typeof entry === 'string' ? entry : String(entry?.id ?? entry?.filename ?? '')
      const factory = typeof entry === 'string' ? maybeFactory : entry?.factory
      if (typeof factory !== 'function') return
      if (id) registeredFactories.set(id, factory)
      if (activeCaptureList) activeCaptureList.push({ id, factory })
    },
    get(id: string) {
      return registeredFactories.get(id)
    },
  }
}

function createRequireShim(rt: ReactRuntimeBundle, pkgName: string) {
  const reqFn = ((specifier: string): unknown => {
    if (specifier === 'react') return rt.React
    if (specifier === 'react/jsx-runtime' || specifier === 'react/jsx-dev-runtime') return rt.jsxRuntime
    if (specifier === 'react-dom') return rt.ReactDOM
    if (specifier === 'react-dom/client') return rt.ReactDOMClient
    if (materializedModules.has(specifier)) return materializedModules.get(specifier)
    const factory = registeredFactories.get(specifier)
    if (factory) {
      const mod = { exports: {} as Record<string, unknown> }
      const ret = factory(reqFn, mod.exports, mod)
      const resolved = (ret && typeof ret === 'object') ? (ret as Record<string, unknown>) : mod.exports
      materializedModules.set(specifier, resolved)
      return resolved
    }
    return {}
  }) as ((specifier: string) => unknown) & { asset?: (p: string) => string }
  reqFn.asset = (relPath: string) => `/api/plugins.assets/${encodeURIComponent(pkgName)}/${relPath.replace(/^\/+/, '')}`
  return reqFn
}

async function loadAndExecuteClientBundle(
  rt: ReactRuntimeBundle,
  info: ClientPluginInfo,
  shellCtx: XMediaContext,
  query: string,
): Promise<() => void> {
  const url = `${info.url}${query}${query ? '&' : '?'}t=${Date.now()}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const code = await res.text()

  const disposers: Array<() => void> = []
  const slotsApi = {
    register(slotNameOrSpec: string | Record<string, unknown>, maybeComponent?: unknown) {
      const rawSpec = typeof slotNameOrSpec === 'object' && slotNameOrSpec !== null ? slotNameOrSpec : undefined
      const slotName = typeof slotNameOrSpec === 'string'
        ? slotNameOrSpec
        : String(rawSpec?.name ?? rawSpec?.slot ?? rawSpec?.target ?? 'shell.overlay')
      const def = maybeComponent !== undefined ? maybeComponent : slotNameOrSpec
      const d = (slotName === 'settings.section' || slotName.startsWith('settings.'))
        ? registerSettingsSection(rt, info.id, def, rawSpec)
        : mountSlotContent(rt, info.id, slotName, def)
      disposers.push(d)
      console.info(`[xmedia dsh-client] 已挂载插槽 ${slotName} (${info.packageName})`)
      return d
    },
    inject(slotNameOrSpec: string | Record<string, unknown>, maybeComponent?: unknown) {
      return slotsApi.register(slotNameOrSpec, maybeComponent)
    },
    has(slotName: string) {
      return slotName === 'shell.overlay' || slotName === 'conversation.input.right' || slotName === 'settings.section'
    },
  }

  const langTag = navigator.language || 'zh-CN'
  const dictMap = new Map<string, string>()
  const flattenDict = (obj: unknown, prefix = ''): void => {
    if (!obj || typeof obj !== 'object') return
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const full = prefix ? `${prefix}.${k}` : k
      if (typeof v === 'string') dictMap.set(full, v)
      else if (v && typeof v === 'object') flattenDict(v, full)
    }
  }
  const translate = (key: string, paramsOrFallback?: unknown): string => {
    const raw = dictMap.get(key)
    if (raw !== undefined) {
      if (paramsOrFallback && typeof paramsOrFallback === 'object') {
        return raw.replace(/\{(\w+)\}/g, (_, k: string) => String((paramsOrFallback as Record<string, unknown>)[k] ?? `{${k}}`))
      }
      return raw
    }
    return typeof paramsOrFallback === 'string' ? paramsOrFallback : key
  }
  const localeFn = Object.assign(
    (key: string, paramsOrFallback?: unknown): string => translate(key, paramsOrFallback),
    {
      current: langTag,
      locale: langTag,
      language: langTag,
      t: translate,
      define: (_lang: string, messages?: unknown) => {
        flattenDict(messages)
        return () => {}
      },
      bind: (thisArgOrLang?: unknown, messages?: unknown) => {
        if (typeof thisArgOrLang === 'string' && messages && typeof messages === 'object') {
          flattenDict(messages)
          return () => {}
        }
        return (key: string, paramsOrFallback?: unknown) => translate(key, paramsOrFallback)
      },
      toString: () => langTag,
    },
  )

  const providedServices = new Map<string, unknown>()
  const provideService = (svcName: string, value?: unknown): void => {
    if (!svcName) return
    providedServices.set(svcName, value)
    if (value !== undefined) clientCtx[svcName] = value
  }
  const getService = (svcName: string): unknown => {
    if (providedServices.has(svcName)) return providedServices.get(svcName)
    if (svcName === 'slots') return slotsApi
    if (svcName === 'locale' || svcName === 'i18n') return localeFn
    if (svcName === 'connection') return { call: shellCtx.call, on: shellCtx.on }
    if (svcName === 'layout' || svcName === '@deepseek-ai/dsh-client-ui-layout') {
      return { slots: slotsApi, registerSlot: slotsApi.register, register: slotsApi.register, overlay: getOverlayRoot() }
    }
    if (svcName === 'conversation' || svcName === '@deepseek-ai/dsh-client-ui-conversation') {
      return { slots: slotsApi, registerSlot: slotsApi.register, register: slotsApi.register }
    }
    return clientCtx[svcName]
  }

  const clientCtx: Record<string, unknown> = {
    slots: slotsApi,
    locale: localeFn,
    i18n: localeFn,
    events: {
      on: shellCtx.on,
      once: (ev: string, fn: (p: unknown) => void) => {
        const off = shellCtx.on(ev, (p) => { off(); fn(p) })
        return off
      },
      off: () => {},
      emit: shellCtx.emit,
    },
    on: shellCtx.on,
    once: (ev: string, fn: (p: unknown) => void) => {
      const off = shellCtx.on(ev, (p) => { off(); fn(p) })
      return off
    },
    off: () => {},
    emit: shellCtx.emit,
    parallel: async (ev: string, ...args: unknown[]) => { shellCtx.emit(ev, args[0]) },
    bail: (ev: string, ...args: unknown[]) => { shellCtx.emit(ev, args[0]); return undefined },
    provide: provideService,
    set: provideService,
    get: getService,
    reflect: {
      get: getService,
      set: provideService,
      provide: provideService,
    },
    plugin(sub: unknown, cfg?: unknown) {
      try {
        if (typeof sub === 'function') {
          const ret = (sub as (c: unknown, k?: unknown) => unknown)(clientCtx, cfg ?? {})
          if (typeof ret === 'function') disposers.push(ret as () => void)
        } else if (sub && typeof sub === 'object' && typeof (sub as { apply?: unknown }).apply === 'function') {
          const ret = ((sub as { apply: (c: unknown, k?: unknown) => unknown }).apply)(clientCtx, cfg ?? {})
          if (typeof ret === 'function') disposers.push(ret as () => void)
        }
      } catch (e) {
        console.warn(`[xmedia dsh-client] 子插件挂载异常 (${info.packageName}):`, e)
      }
      return { dispose: () => {} }
    },
    isolate: () => clientCtx,
    extend: () => clientCtx,
    effect(cb: () => void | (() => void)) {
      try {
        const cleanup = cb()
        if (typeof cleanup === 'function') disposers.push(cleanup)
      } catch { /* ignore */ }
      return () => {}
    },
    inject(_deps: unknown, cb: (c: unknown) => unknown) {
      if (typeof cb === 'function') {
        try { cb(clientCtx) } catch { /* ignore */ }
      }
      return () => {}
    },
    dispose: () => {},
    log: (() => {
      const l: Record<string, unknown> = {
        info: (...a: unknown[]) => console.info(`[dsh:${info.packageName}]`, ...a),
        warn: (...a: unknown[]) => console.warn(`[dsh:${info.packageName}]`, ...a),
        error: (...a: unknown[]) => console.error(`[dsh:${info.packageName}]`, ...a),
        debug: (...a: unknown[]) => console.debug(`[dsh:${info.packageName}]`, ...a),
      }
      l.child = () => l
      return Object.assign((_scope?: string) => l, l)
    })(),
    config: {},
  }
  clientCtx.root = clientCtx
  clientCtx.scope = { dispose: () => {} }
  clientCtx.fiber = { dispose: () => {} }
  clientCtx.logger = clientCtx.log

  ensureModuleLoaderGlobal()
  const requireFn = createRequireShim(rt, info.packageName)
  const captured: Array<{ id: string; factory: ModuleFactory }> = []

  // 1. Classic / CJS / DSH __ModuleLoader__.load({ id, factory }) evaluation
  let modObj: Record<string, unknown> | null = null
  const isPureEsm = /^\s*(?:import|export)\s/m.test(code) && !/\bmodule\.exports\b|\bexports\.|__ModuleLoader__/.test(code)
  if (!isPureEsm) {
    activeCaptureList = captured
    try {
      const module = { exports: {} as Record<string, unknown> }
      const fn = new Function('require', 'module', 'exports', 'React', code) as (
        req: (s: string) => unknown,
        mod: { exports: Record<string, unknown> },
        exp: Record<string, unknown>,
        react: typeof ReactNS,
      ) => unknown
      const ret = fn(requireFn, module, module.exports, rt.React)
      if (captured.length > 0) {
        const mainEntry = captured.find((c) => c.id === info.packageName) ?? captured[captured.length - 1]!
        const fMod = { exports: {} as Record<string, unknown> }
        const fRet = mainEntry.factory(requireFn, fMod.exports, fMod)
        if (typeof fRet === 'function') modObj = { apply: fRet }
        else if (fRet && typeof fRet === 'object') modObj = fRet as Record<string, unknown>
        else if (typeof fMod.exports === 'function') modObj = { apply: fMod.exports }
        else if (fMod.exports && typeof fMod.exports === 'object') modObj = fMod.exports
      } else if (typeof module.exports === 'function') {
        modObj = { apply: module.exports }
      } else if (module.exports && typeof module.exports === 'object' && Object.keys(module.exports).length > 0) {
        modObj = module.exports
      } else if (typeof ret === 'function') {
        modObj = { apply: ret }
      } else if (ret && typeof ret === 'object') {
        modObj = ret as Record<string, unknown>
      }
    } catch (cjsErr) {
      console.warn(`[xmedia dsh-client] 脚本执行 ${info.packageName} 失败，尝试 ESM:`, cjsErr)
    } finally {
      activeCaptureList = null
    }
  }

  // 2. Fallback to ESM Blob import
  if (!modObj) {
    const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
    try {
      modObj = (await import(/* @vite-ignore */ blobUrl)) as Record<string, unknown>
    } finally {
      URL.revokeObjectURL(blobUrl)
    }
  }

  const def = (modObj?.default && typeof modObj.default === 'object') ? (modObj.default as Record<string, unknown>) : null
  const applyFn = typeof modObj?.apply === 'function'
    ? (modObj.apply as (ctx: unknown, cfg?: unknown) => unknown)
    : (typeof modObj?.default === 'function'
        ? (modObj.default as (ctx: unknown, cfg?: unknown) => unknown)
        : (typeof def?.apply === 'function' ? (def.apply as (ctx: unknown, cfg?: unknown) => unknown) : null))

  if (applyFn) {
    const ret = await applyFn(clientCtx, {})
    if (typeof ret === 'function') disposers.push(ret as () => void)
  }

  return () => {
    while (disposers.length > 0) {
      const d = disposers.pop()
      try { d?.() } catch { /* ignore */ }
    }
  }
}

let reloadSeq = 0

export async function reloadDshClients(shellCtx: XMediaContext): Promise<void> {
  const mySeq = ++reloadSeq
  while (activePluginCleanups.length > 0) {
    const d = activePluginCleanups.pop()
    try { d?.() } catch { /* ignore */ }
  }
  while (mountedSlots.length > 0) {
    const s = mountedSlots.pop()
    try { s?.dispose() } catch { /* ignore */ }
  }
  registeredSettingsSections.length = 0
  notifySettingsSectionsChanged()

  const token = new URLSearchParams(location.search).get('token')
  const query = token ? `?token=${encodeURIComponent(token)}` : ''
  const res = await shellCtx.call<{ clients?: ClientPluginInfo[] }>('plugins.market.clients').catch(() => null)
  if (mySeq !== reloadSeq) return
  const clients = Array.isArray(res?.clients) ? res.clients : []
  if (clients.length === 0) return

  // Lazy-load official React 18 only when at least one DSH client plugin is active.
  const rt = await loadReactRuntime()
  if (mySeq !== reloadSeq) return
  getOverlayRoot()
  await Promise.allSettled(clients.map(async (info) => {
    try {
      const cleanup = await loadAndExecuteClientBundle(rt, info, shellCtx, query)
      if (mySeq !== reloadSeq) {
        try { cleanup() } catch { /* ignore */ }
        return
      }
      activePluginCleanups.push(cleanup)
    } catch (e) {
      console.warn(`[xmedia dsh-client] 加载 ${info.packageName} 前端失败:`, e)
    }
  }))
}

export function mountDshClients(shellCtx: XMediaContext): () => Promise<void> {
  installDshSettingsGlobal()
  const reload = () => reloadDshClients(shellCtx)
  ;(window as unknown as { xmediaReloadDshClients?: () => Promise<void> }).xmediaReloadDshClients = reload
  void reload()
  return reload
}
