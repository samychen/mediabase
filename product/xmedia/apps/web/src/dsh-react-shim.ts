// dsh-react-shim.ts — Minimal self-contained React-compatible runtime & DOM reconciler
// for DSH dsh.client plugins (e.g., dsh-pet-plugin) inside xmedia's web shell.

export const Fragment = Symbol.for('react.fragment')
const ELEMENT_TYPE = Symbol.for('react.element')
const SVG_NS = 'http://www.w3.org/2000/svg'

export interface VNode {
  $$typeof: symbol
  type: unknown
  key: string | number | null
  props: Record<string, unknown>
}

export type Child = VNode | string | number | boolean | null | undefined | Child[]

export function createElement(type: unknown, props: Record<string, unknown> | null, ...children: Child[]): VNode {
  const nextProps: Record<string, unknown> = props ? { ...props } : {}
  const flat: Child[] = []
  const push = (c: Child): void => {
    if (Array.isArray(c)) for (const item of c) push(item)
    else if (c !== null && c !== undefined && typeof c !== 'boolean') flat.push(c)
  }
  for (const c of children) push(c)
  if (flat.length === 1) nextProps.children = flat[0]
  else if (flat.length > 1) nextProps.children = flat
  const key = nextProps.key !== undefined && nextProps.key !== null ? (nextProps.key as string | number) : null
  delete nextProps.key
  return { $$typeof: ELEMENT_TYPE, type, key, props: nextProps }
}

export function jsx(type: unknown, props: Record<string, unknown>, key?: string | number): VNode {
  const nextProps = { ...props }
  delete nextProps.key
  return { $$typeof: ELEMENT_TYPE, type, key: key ?? null, props: nextProps }
}
export const jsxs = jsx
export const jsxDEV = jsx

export function isValidElement(x: unknown): x is VNode {
  return Boolean(x && typeof x === 'object' && (x as VNode).$$typeof === ELEMENT_TYPE)
}

export const Children = {
  toArray(children: Child): Child[] {
    const out: Child[] = []
    const walk = (c: Child): void => {
      if (Array.isArray(c)) c.forEach(walk)
      else if (c !== null && c !== undefined && typeof c !== 'boolean') out.push(c)
    }
    walk(children)
    return out
  },
  map<T>(children: Child, fn: (c: Child, idx: number) => T): T[] {
    return Children.toArray(children).map(fn)
  },
  count(children: Child): number {
    return Children.toArray(children).length
  },
}

interface HookEntry {
  memoizedState: unknown
  deps?: unknown[] | undefined
  cleanup?: (() => void) | void
}

interface CompInstance {
  hooks: HookEntry[]
}

interface RenderRoot {
  container: HTMLElement
  vnode: Child
  instances: Map<string, CompInstance>
  pendingEffects: Array<() => void>
  scheduled: boolean
  disposed: boolean
}

let activeRoot: RenderRoot | null = null
let activeInstance: CompInstance | null = null
let activeHookIndex = 0
const contextValues = new Map<symbol, unknown>()

export function createContext<T>(defaultValue: T) {
  const sym = Symbol('react.context')
  const Provider = (props: { value: T; children?: Child }) => {
    const prev = contextValues.has(sym) ? contextValues.get(sym) : defaultValue
    contextValues.set(sym, props.value)
    try {
      return props.children ?? null
    } finally {
      contextValues.set(sym, prev)
    }
  }
  return { _sym: sym, _default: defaultValue, Provider, Consumer: () => null }
}

export function useContext<T>(ctxObj: { _sym: symbol; _default: T }): T {
  return contextValues.has(ctxObj._sym) ? (contextValues.get(ctxObj._sym) as T) : ctxObj._default
}

function getHook(): HookEntry {
  if (!activeInstance) throw new Error('Hooks must be called inside a component')
  const idx = activeHookIndex++
  let entry = activeInstance.hooks[idx]
  if (!entry) {
    entry = { memoizedState: undefined }
    activeInstance.hooks[idx] = entry
  }
  return entry
}

function scheduleRender(root: RenderRoot): void {
  if (root.disposed || root.scheduled) return
  root.scheduled = true
  queueMicrotask(() => {
    root.scheduled = false
    if (!root.disposed) flushRender(root)
  })
}

export function useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
  const root = activeRoot!
  const hook = getHook()
  if (hook.memoizedState === undefined && !('initialized' in hook)) {
    (hook as HookEntry & { initialized?: boolean }).initialized = true
    hook.memoizedState = typeof initial === 'function' ? (initial as () => T)() : initial
  }
  const setState = (next: T | ((prev: T) => T)): void => {
    const val = typeof next === 'function' ? (next as (prev: T) => T)(hook.memoizedState as T) : next
    if (!Object.is(val, hook.memoizedState)) {
      hook.memoizedState = val
      scheduleRender(root)
    }
  }
  return [hook.memoizedState as T, setState]
}

export function useReducer<S, A>(reducer: (s: S, a: A) => S, initialArg: S, init?: (a: S) => S): [S, (a: A) => void] {
  const [state, setState] = useState<S>(() => (init ? init(initialArg) : initialArg))
  const dispatch = (action: A): void => setState((prev) => reducer(prev, action))
  return [state, dispatch]
}

export function useRef<T>(initial: T): { current: T } {
  const hook = getHook()
  if (!hook.memoizedState) hook.memoizedState = { current: initial }
  return hook.memoizedState as { current: T }
}

function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (!prev || !next) return true
  if (prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true
  }
  return false
}

export function useMemo<T>(factory: () => T, deps?: unknown[]): T {
  const hook = getHook()
  if (depsChanged(hook.deps, deps)) {
    hook.memoizedState = factory()
    hook.deps = deps
  }
  return hook.memoizedState as T
}

export function useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: unknown[]): T {
  return useMemo(() => fn, deps)
}

export function useEffect(effect: () => void | (() => void), deps?: unknown[]): void {
  const root = activeRoot!
  const hook = getHook()
  if (depsChanged(hook.deps, deps)) {
    hook.deps = deps
    root.pendingEffects.push(() => {
      if (typeof hook.cleanup === 'function') {
        try { hook.cleanup() } catch { /* ignore */ }
      }
      hook.cleanup = effect()
    })
  }
}

export const useLayoutEffect = useEffect

export function memo<P>(comp: (props: P) => Child) { return comp }
export function forwardRef<T, P>(render: (props: P, ref: unknown) => Child) {
  return (props: P & { ref?: unknown }) => render(props, props?.ref ?? null)
}

function applyRef(ref: unknown, val: unknown): void {
  if (!ref) return
  if (typeof ref === 'function') (ref as (v: unknown) => void)(val)
  else if (typeof ref === 'object' && 'current' in ref) (ref as { current: unknown }).current = val
}

function setDomProp(el: HTMLElement | SVGElement, key: string, val: unknown): void {
  if (key === 'children' || key === 'key' || key === 'ref') return
  if (key === 'dangerouslySetInnerHTML' && val && typeof val === 'object' && '__html' in val) {
    el.innerHTML = String((val as { __html: unknown }).__html ?? '')
    return
  }
  if (key === 'style' && val && typeof val === 'object') {
    const s = el.style
    for (const [sk, sv] of Object.entries(val as Record<string, unknown>)) {
      if (sv === null || sv === undefined) continue
      if (sk.startsWith('--')) s.setProperty(sk, String(sv))
      else (s as unknown as Record<string, unknown>)[sk] = typeof sv === 'number' && !/^(opacity|zIndex|fontWeight|lineHeight|flex|flexGrow|flexShrink|order|zoom|scale)$/i.test(sk) ? `${sv}px` : String(sv)
    }
    return
  }
  if (key.startsWith('on') && typeof val === 'function') {
    const ev = key.slice(2).toLowerCase()
    const mapped = ev === 'doubleclick' ? 'dblclick' : ev === 'change' && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') ? 'input' : ev
    el.addEventListener(mapped, val as EventListener)
    return
  }
  if (key === 'className') {
    if (el instanceof SVGElement) el.setAttribute('class', String(val ?? ''))
    else el.className = String(val ?? '')
    return
  }
  if (key === 'htmlFor') {
    el.setAttribute('for', String(val ?? ''))
    return
  }
  if (typeof val === 'boolean') {
    if (key in el && !(el instanceof SVGElement)) (el as unknown as Record<string, unknown>)[key] = val
    if (val) el.setAttribute(key, '')
    else el.removeAttribute(key)
    return
  }
  if (val !== null && val !== undefined) {
    if ((key === 'value' || key === 'checked' || key === 'muted' || key === 'src') && key in el && !(el instanceof SVGElement)) {
      (el as unknown as Record<string, unknown>)[key] = val
    }
    el.setAttribute(key, String(val))
  }
}

function buildDom(root: RenderRoot, node: Child, path: string, inSvg: boolean, seenKeys: Set<string>): Node | null {
  if (node === null || node === undefined || typeof node === 'boolean') return null
  if (typeof node === 'string' || typeof node === 'number') {
    return document.createTextNode(String(node))
  }
  if (Array.isArray(node)) {
    const frag = document.createDocumentFragment()
    node.forEach((child, idx) => {
      const n = buildDom(root, child, `${path}.${idx}`, inSvg, seenKeys)
      if (n) frag.appendChild(n)
    })
    return frag
  }
  if (!isValidElement(node)) return null

  const keyPart = node.key !== null ? `k:${String(node.key)}` : ''
  const fullPath = `${path}/${typeof node.type === 'function' ? (node.type as { name?: string }).name || 'Fn' : String(node.type)}${keyPart}`

  if (node.type === Fragment) {
    return buildDom(root, node.props.children as Child, fullPath, inSvg, seenKeys)
  }

  if (typeof node.type === 'function') {
    seenKeys.add(fullPath)
    let inst = root.instances.get(fullPath)
    if (!inst) {
      inst = { hooks: [] }
      root.instances.set(fullPath, inst)
    }
    const prevInst = activeInstance
    const prevIdx = activeHookIndex
    activeInstance = inst
    activeHookIndex = 0
    let rendered: Child = null
    try {
      rendered = (node.type as (p: Record<string, unknown>) => Child)(node.props)
    } finally {
      activeInstance = prevInst
      activeHookIndex = prevIdx
    }
    return buildDom(root, rendered, fullPath, inSvg, seenKeys)
  }

  if (typeof node.type === 'string') {
    const nextSvg = inSvg || node.type === 'svg'
    const el = nextSvg ? document.createElementNS(SVG_NS, node.type) : document.createElement(node.type)
    for (const [k, v] of Object.entries(node.props)) {
      setDomProp(el, k, v)
    }
    const children = node.props.children as Child
    if (children !== undefined) {
      const childDom = buildDom(root, children, fullPath, nextSvg, seenKeys)
      if (childDom) el.appendChild(childDom)
    }
    if (node.props.ref) applyRef(node.props.ref, el)
    return el
  }

  return null
}

function flushRender(root: RenderRoot): void {
  if (root.disposed) return
  activeRoot = root
  root.pendingEffects = []
  const seenKeys = new Set<string>()
  try {
    const dom = buildDom(root, root.vnode, 'root', false, seenKeys)
    root.container.innerHTML = ''
    if (dom) root.container.appendChild(dom)
    // Cleanup unmounted component instances
    for (const [k, inst] of root.instances) {
      if (!seenKeys.has(k)) {
        for (const h of inst.hooks) {
          if (typeof h.cleanup === 'function') {
            try { h.cleanup() } catch { /* ignore */ }
          }
        }
        root.instances.delete(k)
      }
    }
  } finally {
    activeRoot = null
  }
  const effects = root.pendingEffects.splice(0)
  for (const fx of effects) {
    try { fx() } catch { /* ignore */ }
  }
}

export function renderToContainer(vnode: Child, container: HTMLElement): () => void {
  const root: RenderRoot = {
    container,
    vnode,
    instances: new Map(),
    pendingEffects: [],
    scheduled: false,
    disposed: false,
  }
  flushRender(root)
  return () => {
    root.disposed = true
    for (const inst of root.instances.values()) {
      for (const h of inst.hooks) {
        if (typeof h.cleanup === 'function') {
          try { h.cleanup() } catch { /* ignore */ }
        }
      }
    }
    root.instances.clear()
    container.innerHTML = ''
  }
}

export function cloneElement(el: VNode, props?: Record<string, unknown> | null, ...children: Child[]): VNode {
  const nextProps = { ...el.props, ...(props ?? {}) }
  if (children.length === 1) nextProps.children = children[0]
  else if (children.length > 1) nextProps.children = children
  return { ...el, props: nextProps }
}

export const ReactShim = {
  Fragment,
  Children,
  createElement,
  cloneElement,
  isValidElement,
  createContext,
  useContext,
  useState,
  useReducer,
  useRef,
  useMemo,
  useCallback,
  useEffect,
  useLayoutEffect,
  memo,
  forwardRef,
  jsx,
  jsxs,
  jsxDEV,
  version: '18.3.1-xmedia-shim',
}

export default ReactShim
