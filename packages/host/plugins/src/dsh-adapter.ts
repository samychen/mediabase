// dsh-adapter.ts — Thin compatibility bridge that mounts DSH tool plugins (dsh.bundle / Cordis apply / declarative tools)
// into mediabase's ctx.tools registry so xmedia AI Copilot and /mcp can invoke them directly.

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ApiHttpRequest, ApiHttpResponse, ApiService } from '@mediabase/api'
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

export interface DshWebRouteSpec {
  path?: string
  prefix?: string
  kind?: 'exact' | 'prefix'
  handler?: (req: unknown, res: unknown, peer?: unknown) => unknown | Promise<unknown>
  resource?: (request: Request, peer?: unknown) => Response | Promise<Response>
}

export interface AdaptedPluginHandle {
  id: string
  entryModule: string
  tools: string[]
  routes: string[]
  dispose: () => void
}

export interface DshAdapterLogger {
  info: (msg: string, data?: Record<string, unknown>) => void
  warn: (msg: string, data?: Record<string, unknown>) => void
  error: (msg: string, data?: Record<string, unknown>) => void
  debug: (msg: string, data?: Record<string, unknown>) => void
}

/** Resolve the browser client bundle (`exports['./client']` or `dsh.client`) inside an installed plugin package directory. */
export function resolvePluginClientEntry(pkgDir: string): string | undefined {
  const pkgJsonPath = join(pkgDir, 'package.json')
  if (!existsSync(pkgJsonPath)) return undefined
  let pkgJson: Record<string, unknown> = {}
  try {
    pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as Record<string, unknown>
  } catch {
    return undefined
  }
  const candidates: string[] = []
  const pushIfStr = (v: unknown): void => {
    if (typeof v === 'string' && v.trim() !== '') candidates.push(v.trim())
  }

  // 1. Official DSH client-modules contract: package.json exports['./client']
  const exportsField = pkgJson.exports
  if (exportsField && typeof exportsField === 'object') {
    const clientExp = (exportsField as Record<string, unknown>)['./client']
    if (typeof clientExp === 'string') {
      pushIfStr(clientExp)
    } else if (clientExp && typeof clientExp === 'object') {
      const c = clientExp as Record<string, unknown>
      pushIfStr(c.browser)
      pushIfStr(c.import)
      pushIfStr(c.default)
      pushIfStr(c.require)
    }
  }

  // 2. dsh.client field (string or object)
  const dshField = (pkgJson.dsh ?? {}) as Record<string, unknown>
  const clientField = dshField.client
  if (typeof clientField === 'string') {
    pushIfStr(clientField)
  } else if (clientField && typeof clientField === 'object') {
    const obj = clientField as Record<string, unknown>
    for (const k of ['entry', 'main', 'file', 'path', 'module']) pushIfStr(obj[k])
  }

  // 3. Fallback filenames when dsh.client is declared (e.g. dsh.client = { inject: [...] })
  if (clientField) {
    candidates.push('client.mjs', 'client.js', 'dist/client.mjs', 'dist/client.js', 'lib/client.js')
  }

  for (const rel of candidates) {
    const abs = resolve(pkgDir, rel)
    if (existsSync(abs) && /\.(?:m?js|cjs)$/i.test(abs)) return abs
  }
  return undefined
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
  } else if (dshField.bundle && typeof dshField.bundle === 'object') {
    const b = dshField.bundle as Record<string, unknown>
    pushIfStr(b.entry)
    pushIfStr(b.main)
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

async function bridgeWebRoute(spec: DshWebRouteSpec, req: ApiHttpRequest): Promise<ApiHttpResponse> {
  const queryStr = req.query.toString()
  const reqPath = `${req.path}${queryStr ? `?${queryStr}` : ''}`
  if (typeof spec.resource === 'function') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return { status: 405, headers: { 'content-type': 'application/json', allow: 'GET, HEAD' }, body: JSON.stringify({ error: 'method not allowed' }) }
    }
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v)
      else if (Array.isArray(v)) headers.set(k, v.join(', '))
    }
    const resp = await spec.resource(new Request(new URL(reqPath, 'http://localhost'), { method: req.method, headers }))
    const outHeaders: Record<string, string> = {}
    resp.headers.forEach((v, k) => { outHeaders[k] = v })
    return { status: resp.status, headers: outHeaders, body: new Uint8Array(await resp.arrayBuffer()) }
  }
  if (typeof spec.handler === 'function') {
    return await new Promise<ApiHttpResponse>((resolveResp, rejectResp) => {
      const bodyBuf = Buffer.from(req.body)
      const mockReq = {
        method: req.method,
        url: reqPath,
        headers: req.headers,
        socket: { remoteAddress: '127.0.0.1' },
        on(ev: string, fn: (...args: unknown[]) => void) {
          if (ev === 'data' && bodyBuf.byteLength > 0) queueMicrotask(() => fn(bodyBuf))
          if (ev === 'end') queueMicrotask(() => fn())
          return mockReq
        },
        once(ev: string, fn: (...args: unknown[]) => void) { return mockReq.on(ev, fn) },
        removeListener() { return mockReq },
        removeAllListeners() { return mockReq },
        resume() { return mockReq },
        [Symbol.asyncIterator]: async function* () {
          if (bodyBuf.byteLength > 0) yield bodyBuf
        },
      }
      let status = 200
      const outHeaders: Record<string, string> = {}
      const chunks: Buffer[] = []
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        resolveResp({ status, headers: outHeaders, body: Buffer.concat(chunks) })
      }
      const mockRes = {
        statusCode: 200,
        headersSent: false,
        on() { return mockRes },
        once() { return mockRes },
        setHeader(k: string, v: string | number | string[]) {
          outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v)
          return mockRes
        },
        removeHeader(k: string) { delete outHeaders[k.toLowerCase()] },
        getHeader(k: string) { return outHeaders[k.toLowerCase()] },
        writeHead(code: number, hdrs?: Record<string, string | number | string[]>) {
          status = code
          mockRes.statusCode = code
          if (hdrs) for (const [k, v] of Object.entries(hdrs)) mockRes.setHeader(k, v)
          mockRes.headersSent = true
          return mockRes
        },
        write(chunk: Uint8Array | string) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk))
          return true
        },
        end(chunk?: Uint8Array | string) {
          if (chunk !== undefined) mockRes.write(chunk)
          status = mockRes.statusCode || status
          finish()
          return mockRes
        },
      }
      Promise.resolve(spec.handler!(mockReq, mockRes)).then(() => {
        if (!finished && chunks.length > 0) finish()
      }).catch(rejectResp)
    })
  }
  return { status: 404, body: 'not implemented' }
}

export class DshToolAdapter {
  private readonly registry: RegistryService
  private readonly log: DshAdapterLogger
  private readonly api: ApiService | undefined
  private readonly mounted = new Map<string, AdaptedPluginHandle>()

  constructor(registry: RegistryService, log: DshAdapterLogger, api?: ApiService) {
    this.registry = registry
    this.log = log
    this.api = api
  }

  listMounted(): Map<string, string[]> {
    const out = new Map<string, string[]>()
    for (const [id, handle] of this.mounted) out.set(id, [...handle.tools])
    return out
  }

  toolsOf(id: string): string[] {
    return this.mounted.get(id)?.tools ?? []
  }

  routesOf(id: string): string[] {
    return this.mounted.get(id)?.routes ?? []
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
    const registeredRoutes: string[] = []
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

    const webServerApi = this.api
      ? {
          protocol: 'http:',
          getOrigin: () => `http://localhost:${process.env.PORT || 3092}`,
          register: (spec: DshWebRouteSpec) => {
            const path = typeof spec.path === 'string'
              ? spec.path.trim()
              : (typeof spec.prefix === 'string' ? spec.prefix.trim() : '')
            if (!path.startsWith('/')) return () => {}
            const dispose = this.api!.httpRoute({
              prefix: path,
              exact: spec.kind ? spec.kind === 'exact' : (spec.prefix ? false : !path.endsWith('/')),
              description: `DSH 插件 ${opts.id} 路由`,
              handler: (req) => bridgeWebRoute(spec, req),
            })
            disposers.push(dispose)
            registeredRoutes.push(path)
            return dispose
          },
          registerUpgrade: () => () => {},
        }
      : undefined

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
      ...(webServerApi ? { webServer: webServerApi } : {}),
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
        } catch (e) {
          this.log.warn(`DSH 插件 ${opts.id} effect 执行异常`, { error: e instanceof Error ? e.message : String(e) })
        }
        return () => {}
      },
      inject: (_deps: unknown, cb: (ctx: unknown) => unknown) => {
        if (typeof cb === 'function') {
          try { cb(shimCtx) } catch (e) {
            this.log.warn(`DSH 插件 ${opts.id} inject 执行异常`, { error: e instanceof Error ? e.message : String(e) })
          }
        }
        return () => {}
      },
      get: (serviceName: string) => {
        if (serviceName === 'tools' || serviceName === 'tool') return toolApi
        if (serviceName === 'log' || serviceName === 'logger') return this.log
        if (serviceName === 'webServer' && webServerApi) return webServerApi
        if (serviceName === 'api' && this.api) return this.api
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
      routes: registeredRoutes,
      dispose: () => {
        while (disposers.length > 0) {
          const d = disposers.pop()
          try { d?.() } catch { /* ignore */ }
        }
      },
    }
    this.mounted.set(opts.id, handle)
    this.log.info(`DSH 工具插件已桥接: ${opts.id}`, { entry, tools: registeredNames, routes: registeredRoutes })
    return handle
  }
}
