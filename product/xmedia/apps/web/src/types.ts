export interface RpcError {
  code?: number
  message?: string
  data?: unknown
}

export type RpcResult<T = Record<string, unknown>> = T & { error?: RpcError }

export interface UiPanelDef {
  id: string
  title: string
  area?: string
  group?: string
  order?: number
  seq?: number
  icon?: string
  mount: (el: HTMLElement, ctx: XMediaContext) => void
  unmount?: (el: HTMLElement) => void
}

export interface UiRegistry {
  register: (def: UiPanelDef) => () => boolean
  unregister: (id: string) => boolean
  list: () => UiPanelDef[]
  subscribe: (listener: () => void) => () => void
}

export interface XMediaContext {
  call: <T = Record<string, unknown>>(method: string, params?: Record<string, unknown>) => Promise<RpcResult<T>>
  show: (value: unknown) => void
  ui: UiRegistry
  on: <T = unknown>(event: string, fn: (payload: T) => void) => () => void
  emit: <T = unknown>(event: string, payload?: T) => void
  activate: (id: string) => void
  activeView?: () => string | null
  askCopilot?: (prompt: string, autoSend?: boolean) => void
}

export interface RecordingWindow {
  start: string
  duration: number
  url: string
}

export interface RecordingEntry {
  startMs: number
  endMs: number
  durationS: number
  url: string
}

declare global {
  interface Window {
    xmediaCtx?: XMediaContext
  }
}
