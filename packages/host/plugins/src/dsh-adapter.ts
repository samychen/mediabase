// dsh-adapter.ts — Thin compatibility bridge that mounts DSH tool plugins (dsh.bundle / Cordis apply / declarative tools)
// into mediabase's ctx.tools registry so xmedia AI Copilot and /mcp can invoke them directly.

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { RegistryService, RegistryTool, ToolArgs } from '@mediabase/protocol'

export interface DshToolSpec {
  name?: string
  id?: string
  description?: string
  mutates?: boolean
  execute?: (args: ToolArgs) => unknown | Promise<unknown>
  handler?: (args: ToolArgs) => unknown | Promise<unknown>
  run?: (args: ToolArgs) => unknown | Promise<unknown>
}

export interface AdaptedPluginHandle {
  id: string
  entryModule: string
  tools: string[]
  dispose: () => void
}

export interface DshAdapterLogger {
  info: (msg: string, data?: Record<string, unknown>) => void
  warn: (msg: string, data?: Record<string, unknown>) => void
  error: (msg: string, data?: Record<string, unknown>) => void
  debug: (msg: string, data?: Record<string, unknown>) => void
}

/** Resolve the best JS/ESM entry file inside an installed plugin package directory. */
export function resolvePluginEntry(pkgDir: string): string | undefined {
  const pkgJsonPath = join(pkgDir, 'package.json')
  let pkgJson: Record<string, unknown> = {}
  if (existsSync(pkgJsonPath)) {
    try {
      pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as Record<string, unknown>
    } catch { /* ignore */ }
  }
  const candidates: string[] = []
  const pushIfStr = (v: unknown): void => {
    if (typeof v === 'string' && v.trim() !== '') candidates.push(v.trim())
  }

  const mediabaseField = (pkgJson.mediabase ?? pkgJson.xmedia ?? {}) as Record<string, unknown>
  pushIfStr(mediabaseField.entry)
  pushIfStr(mediabaseField.main)

  const dshField = (pkgJson.dsh ?? {}) as Record<string, unknown>
  pushIfStr(dshField.entry)
  pushIfStr(dshField.main)
  if (typeof dshField.bundle === 'string' && /\.(?:m?js|cjs|ts)$/i.test(dshField.bundle)) {
    candidates.push(dshField.bundle)
  }

  const exportsField = pkgJson.exports
  if (typeof exportsField === 'string') {
    candidates.push(exportsField)
  } else if (exportsField && typeof exportsField === 'object') {
    const rootExp = (exportsField as Record<string, unknown>)['.'] ?? exportsField
    if (typeof rootExp === 'string') {
      candidates.push(rootExp)
    } else if (rootExp && typeof rootExp === 'object') {
      const r = rootExp as Record<string, unknown>
      pushIfStr(r.import)
      pushIfStr(r.default)
      pushIfStr(r.node)
      pushIfStr(r.require)
    }
  }

  pushIfStr(pkgJson.module)
  pushIfStr(pkgJson.main)
  candidates.push('dist/index.mjs', 'dist/index.js', 'index.mjs', 'index.js')

  for (const rel of candidates) {
    const abs = resolve(pkgDir, rel)
    if (existsSync(abs) && /\.(?:m?js|cjs|ts)$/i.test(abs)) return abs
  }
  return undefined
}

export class DshToolAdapter {
  private readonly registry: RegistryService
  private readonly log: DshAdapterLogger
  private readonly mounted = new Map<string, AdaptedPluginHandle>()

  constructor(registry: RegistryService, log: DshAdapterLogger) {
    this.registry = registry
    this.log = log
  }

  listMounted(): Map<string, string[]> {
    const out = new Map<string, string[]>()
    for (const [id, handle] of this.mounted) out.set(id, [...handle.tools])
    return out
  }

  toolsOf(id: string): string[] {
    return this.mounted.get(id)?.tools ?? []
  }

  isMounted(id: string): boolean {
    return this.mounted.has(id)
  }

  unmount(id: string): boolean {
    const existing = this.mounted.get(id)
    if (!existing) return false
    try {
      existing.dispose()
    } catch { /* ignore */ }
    this.mounted.delete(id)
    this.log.info(`DSH 工具插件已卸载: ${id}`, { tools: existing.tools })
    return true
  }

  unmountAll(): void {
    for (const id of [...this.mounted.keys()]) this.unmount(id)
  }

  async mount(opts: { id: string; pkgDir: string; entryModule?: string }): Promise<AdaptedPluginHandle> {
    if (this.mounted.has(opts.id)) this.unmount(opts.id)
    const entry = opts.entryModule && existsSync(opts.entryModule)
      ? opts.entryModule
      : resolvePluginEntry(opts.pkgDir)
    if (!entry) {
      throw new Error(`未在插件目录中找到可加载的 JS/ESM 入口：${opts.pkgDir}`)
    }

    const disposers: Array<() => void> = []
    const registeredNames: string[] = []
    const safeSlug = opts.id.replace(/[^a-z0-9._-]+/gi, '_').replace(/^_+|_+$/g, '') || 'plugin'

    const registerOne = (raw: DshToolSpec): (() => void) => {
      const baseName = String(raw.name ?? raw.id ?? '').trim()
      const fn = raw.execute ?? raw.handler ?? raw.run
      if (!baseName || typeof fn !== 'function') return () => {}

      // Protect built-in tools from being shadowed by third-party plugins.
      const finalName = this.registry.has(baseName)
        ? `dsh.${safeSlug}.${baseName}`
        : baseName

      const tool: RegistryTool = {
        name: finalName,
        description: String(raw.description ?? `DSH 插件 ${opts.id} 提供的工具`),
        // Default third-party DSH tools to mutates=true unless explicitly read-only
        // so the Copilot write-approval card can gate risky actions.
        mutates: raw.mutates === false ? false : true,
        execute: (args: ToolArgs) => fn(args),
      }
      const dispose = this.registry.register(tool)
      disposers.push(dispose)
      registeredNames.push(finalName)
      return dispose
    }

    const toolApi = {
      register: (spec: DshToolSpec) => registerOne(spec),
      list: () => this.registry.list(),
      has: (n: string) => this.registry.has(n),
    }

    const noopEvents = {
      on: () => () => {},
      once: () => () => {},
      off: () => {},
      emit: () => {},
    }

    const shimCtx: Record<string, unknown> = {
      tools: toolApi,
      tool: toolApi,
      registerTool: (spec: DshToolSpec) => registerOne(spec),
      agent: { registerTool: (spec: DshToolSpec) => registerOne(spec) },
      mcp: { registerTool: (spec: DshToolSpec) => registerOne(spec) },
      log: { ...this.log, child: () => this.log },
      logger: { ...this.log, child: () => this.log },
      events: noopEvents,
      on: noopEvents.on,
      once: noopEvents.once,
      off: noopEvents.off,
      emit: noopEvents.emit,
      effect: (cb: () => void | (() => void)) => {
        try {
          const cleanup = cb()
          if (typeof cleanup === 'function') disposers.push(cleanup)
        } catch { /* ignore */ }
        return () => {}
      },
      get: (serviceName: string) => {
        if (serviceName === 'tools' || serviceName === 'tool') return toolApi
        if (serviceName === 'log' || serviceName === 'logger') return this.log
        return undefined
      },
      provide: () => {},
      config: {},
    }

    // Use /* @vite-ignore */ so Vite/Vitest delegates to Node's native ESM loader.
    const url = pathToFileURL(entry).href
    const mod = (await import(/* @vite-ignore */ url)) as Record<string, unknown>
    const def = (mod.default && typeof mod.default === 'object') ? (mod.default as Record<string, unknown>) : null

    // 1. Declarative tool exports: `export const tools = [...]` or `getTools()`
    const rawTools = Array.isArray(mod.tools)
      ? mod.tools
      : (typeof mod.getTools === 'function' ? await (mod.getTools as () => unknown)() : (Array.isArray(def?.tools) ? def.tools : null))
    if (Array.isArray(rawTools)) {
      for (const item of rawTools) {
        if (item && typeof item === 'object') registerOne(item as DshToolSpec)
      }
    }

    // 2. Cordis / DSH `apply(ctx, config)` entry
    const applyFn = typeof mod.apply === 'function'
      ? (mod.apply as (ctx: unknown, cfg?: unknown) => unknown)
      : (typeof def?.apply === 'function' ? (def.apply as (ctx: unknown, cfg?: unknown) => unknown) : null)
    if (applyFn) {
      await applyFn(shimCtx, {})
    }

    const handle: AdaptedPluginHandle = {
      id: opts.id,
      entryModule: entry,
      tools: registeredNames,
      dispose: () => {
        while (disposers.length > 0) {
          const d = disposers.pop()
          try { d?.() } catch { /* ignore */ }
        }
      },
    }
    this.mounted.set(opts.id, handle)
    this.log.info(`DSH 工具插件已桥接: ${opts.id}`, { entry, tools: registeredNames })
    return handle
  }
}
