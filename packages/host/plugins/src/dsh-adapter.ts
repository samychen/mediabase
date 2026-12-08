// dsh-adapter.ts — Thin compatibility bridge that mounts DSH tool plugins (dsh.bundle / Cordis apply / declarative tools)
// into mediabase's ctx.tools registry so xmedia AI Copilot and /mcp can invoke them directly.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ApiHttpRequest, ApiHttpResponse, ApiService } from '@mediabase/api'
import type { RegistryService, RegistryTool, ToolArgs } from '@mediabase/protocol'

const DSH_HOME_PATHS_SHIM_SOURCE = `
import { opendir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const DSH_HOME_DIR_NAME = '.dsh';
export const DEFAULT_DSH_HOME_DISPLAY = '~/' + DSH_HOME_DIR_NAME;
export const DSH_HOME_ENV = 'DSH_HOME';
export const AGENTS_HOME_DIR_NAME = '.agents';
export const DEFAULT_AGENTS_HOME_DISPLAY = '~/' + AGENTS_HOME_DIR_NAME;

export function defaultDshHome() {
  return join(homedir(), DSH_HOME_DIR_NAME);
}

export function defaultAgentsHome() {
  return join(homedir(), AGENTS_HOME_DIR_NAME);
}

export function expandHomePath(p) {
  if (typeof p !== 'string') return '';
  if (p === '~') return homedir();
  if (p.startsWith('~/') || p.startsWith('~\\\\')) return join(homedir(), p.slice(2));
  return p;
}

export function resolveDshHome(configured) {
  const explicit = typeof configured === 'string' ? configured.trim() : '';
  if (explicit) return resolve(expandHomePath(explicit));
  const envVal = typeof process.env[DSH_HOME_ENV] === 'string' ? process.env[DSH_HOME_ENV].trim() : '';
  if (envVal) return resolve(expandHomePath(envVal));
  return defaultDshHome();
}

export function resolveAgentsHome(configured) {
  const explicit = typeof configured === 'string' ? configured.trim() : '';
  if (explicit) return resolve(expandHomePath(explicit));
  return defaultAgentsHome();
}

export function dshHomePath(optionsOrSegment, ...segments) {
  if (optionsOrSegment && typeof optionsOrSegment === 'object') {
    return join(resolveDshHome(optionsOrSegment.dshHome), ...segments);
  }
  const all = typeof optionsOrSegment === 'string' ? [optionsOrSegment, ...segments] : segments;
  return join(resolveDshHome(), ...all);
}

export function dshCachePath(optionsOrSegment = {}, ...segments) {
  if (typeof optionsOrSegment === 'string') {
    return dshHomePath('cache', optionsOrSegment, ...segments);
  }
  return join(resolveDshHome(optionsOrSegment?.dshHome), 'cache', ...segments);
}

export function dshPath(categoryOrOptions, ...segments) {
  if (categoryOrOptions && typeof categoryOrOptions === 'object') {
    return join(resolveDshHome(categoryOrOptions.dshHome), String(categoryOrOptions.category ?? 'data'), ...segments);
  }
  return join(resolveDshHome(), String(categoryOrOptions ?? 'data'), ...segments);
}

export function dshHomeDisplay(configured) {
  const explicit = typeof configured === 'string' ? configured.trim() : '';
  const envVal = typeof process.env[DSH_HOME_ENV] === 'string' ? process.env[DSH_HOME_ENV].trim() : '';
  if (explicit || envVal) return '$' + DSH_HOME_ENV;
  return DEFAULT_DSH_HOME_DISPLAY;
}

export async function canonicalizeWatchPath(target) {
  let current = resolve(expandHomePath(String(target ?? '')));
  const missing = [];
  while (true) {
    try {
      const canonical = await realpath(current);
      if (missing.length > 0) {
        const dir = await opendir(canonical);
        await dir.close();
      }
      return missing.length > 0 ? join(canonical, ...missing.reverse()) : canonical;
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        const parent = dirname(current);
        if (parent === current) return resolve(String(target ?? ''));
        missing.push(basename(current));
        current = parent;
        continue;
      }
      throw err;
    }
  }
}

export default {
  DSH_HOME_DIR_NAME,
  DEFAULT_DSH_HOME_DISPLAY,
  DSH_HOME_ENV,
  AGENTS_HOME_DIR_NAME,
  DEFAULT_AGENTS_HOME_DISPLAY,
  defaultDshHome,
  defaultAgentsHome,
  expandHomePath,
  resolveDshHome,
  resolveAgentsHome,
  dshHomePath,
  dshCachePath,
  dshPath,
  dshHomeDisplay,
  canonicalizeWatchPath,
};
`

const DSH_CREDENTIALS_SHIM_SOURCE = `
export function credentialRef(name) {
  return String(name ?? '').trim();
}

export function credentialKey(scope, id) {
  return id === undefined ? String(scope ?? '') : String(scope) + '/' + String(id);
}

export function parseCredentialKey(value) {
  return String(value ?? '');
}

export function credentialKeyScope(key) {
  const s = String(key ?? '');
  const idx = s.indexOf('/');
  return idx >= 0 ? s.slice(0, idx) : s;
}

export function credentialKeyId(key) {
  const s = String(key ?? '');
  const idx = s.indexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : '';
}

export function assertUsableApiKey(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export async function resolveCredentialRef(ctx, ref) {
  const name = credentialRef(ref);
  if (!name) return undefined;
  const svc = ctx?.get?.('credentials') ?? ctx?.credentials;
  if (svc && typeof svc.resolve === 'function') {
    const hit = await svc.resolve(name);
    if (hit && typeof hit.value === 'string' && hit.value.trim()) return hit;
  }
  const envVal = typeof process.env[name] === 'string' ? process.env[name].trim() : '';
  return envVal ? { value: envVal, source: 'env' } : undefined;
}

export async function isCredentialRefConfigured(ctx, ref) {
  return (await resolveCredentialRef(ctx, ref)) !== undefined;
}

export async function describeCredentialRef(ctx, ref) {
  const hit = await resolveCredentialRef(ctx, ref);
  return hit ? { configured: true, source: hit.source, writable: false } : { configured: false, writable: false };
}

export class CredentialProvider {}

export default {
  credentialRef,
  credentialKey,
  parseCredentialKey,
  credentialKeyScope,
  credentialKeyId,
  assertUsableApiKey,
  resolveCredentialRef,
  isCredentialRefConfigured,
  describeCredentialRef,
  CredentialProvider,
};
`

const DSH_LLM_SHIM_SOURCE = `
export function assertUsableApiKey(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function ReasoningEffortId(v) { return String(v ?? ''); }
export function ProviderId(v) { return String(v ?? ''); }
export function ModelId(v) { return String(v ?? ''); }
export function ToolCallId(v) { return String(v ?? ''); }

export function createUserMessage(content, extra = {}) {
  const blocks = typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : (Array.isArray(content) ? content : []);
  return { role: 'user', content: blocks, ...extra };
}

export function createAssistantMessage(content, extra = {}) {
  const blocks = typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : (Array.isArray(content) ? content : []);
  return { role: 'assistant', content: blocks, ...extra };
}

export class HarnessError extends Error {
  constructor(code, message, opts) {
    super(message ?? code);
    this.name = 'HarnessError';
    this.code = code;
    if (opts && typeof opts === 'object') Object.assign(this, opts);
  }
}

export class BlockAssembler {
  constructor() {
    this.partials = new Map();
    this.order = [];
    this._usage = undefined;
    this._finish = undefined;
    this._replayState = undefined;
  }
  ensure(index, blockType) {
    let p = this.partials.get(index);
    if (!p) {
      this.order.push(index);
      p = { blockType, text: '', toolCallArguments: '' };
      this.partials.set(index, p);
    }
    return p;
  }
  push(chunk) {
    if (!chunk || typeof chunk !== 'object') return;
    switch (chunk.type) {
      case 'block-start':
        this.ensure(chunk.index ?? 0, chunk.blockType ?? 'text');
        break;
      case 'text-delta': {
        const p = this.ensure(chunk.index ?? 0, 'text');
        if (!p.block && typeof chunk.text === 'string') p.text += chunk.text;
        break;
      }
      case 'reasoning-delta':
      case 'thinking-delta': {
        const p = this.ensure(chunk.index ?? 0, 'reasoning');
        if (!p.block && typeof chunk.text === 'string') p.text += chunk.text;
        break;
      }
      case 'tool-call-delta': {
        const p = this.ensure(chunk.index ?? 0, 'tool-call');
        if (!p.block) {
          if (chunk.id) p.toolCallId = chunk.id;
          if (chunk.name) p.toolCallName = chunk.name;
          if (typeof chunk.arguments === 'string') p.toolCallArguments += chunk.arguments;
        }
        break;
      }
      case 'block-end': {
        const p = this.ensure(chunk.index ?? 0, chunk.block?.type ?? 'text');
        if (chunk.block) p.block = chunk.block;
        break;
      }
      case 'finish':
        this._finish = chunk.reason ?? chunk.finish ?? chunk;
        if (chunk.usage) this._usage = chunk.usage;
        if (chunk.replayState) this._replayState = chunk.replayState;
        break;
      default:
        break;
    }
  }
  blocks() {
    return this.order.map((idx) => {
      const p = this.partials.get(idx);
      if (!p) return null;
      if (p.block) return p.block;
      if (p.blockType === 'tool-call') {
        let input = {};
        try { input = p.toolCallArguments ? JSON.parse(p.toolCallArguments) : {}; } catch { /* ignore */ }
        return { type: 'tool-call', id: p.toolCallId ?? '', name: p.toolCallName ?? '', input };
      }
      return { type: p.blockType || 'text', text: p.text };
    }).filter(Boolean);
  }
  interruptedBlocks() { return this.blocks(); }
  message(extra = {}) { return createAssistantMessage(this.blocks(), extra); }
  get usage() { return this._usage; }
  get finish() { return this._finish; }
  get replayState() { return this._replayState; }
}

export class AssistantStreamAccumulator extends BlockAssembler {}
export class LlmService {}

export default {
  assertUsableApiKey,
  ReasoningEffortId,
  ProviderId,
  ModelId,
  ToolCallId,
  createUserMessage,
  createAssistantMessage,
  HarnessError,
  BlockAssembler,
  AssistantStreamAccumulator,
  LlmService,
};
`

const DSH_GENERIC_SHIM_PACKAGES: Record<string, string> = {
  'dsh-home-paths': DSH_HOME_PATHS_SHIM_SOURCE,
  'dsh-credentials': DSH_CREDENTIALS_SHIM_SOURCE,
  'dsh-llm': DSH_LLM_SHIM_SOURCE,
  'dsh-commands': `
export class CommandService {}
export default { CommandService };
`,
  'dsh-agent-default-model': `
export function resolveDefaultModel() { return undefined; }
export default { resolveDefaultModel };
`,
  'dsh-host-webserver': `
export class WebServerService {}
export default { WebServerService };
`,
  'dsh-settings': `
export function settingsNamespace(ns) { return String(ns ?? ''); }
export function installSettingsSection() { return () => {}; }
export default { settingsNamespace, installSettingsSection };
`,
  'dsh-brand': `
export function brandString(v) { return String(v ?? ''); }
export default { brandString };
`,
  'dsh-error': `
export class DshError extends Error {
  constructor(message, opts) { super(message); this.name = 'DshError'; Object.assign(this, opts); }
}
export function isDshError(e) { return e instanceof DshError; }
export default { DshError, isDshError };
`,
}

const SHIM_PKG_VERSION = '0.0.0-mediabase-shim'

/**
 * Materialize lightweight `@deepseek-ai/dsh-*` runtime shims inside the plugin's
 * own `node_modules` when not already resolvable. Works cleanly across native
 * Node ESM, tsx, and Vite/Vitest without interfering with host loaders.
 */
function ensureDshRuntimeShimPackages(pkgDir: string): void {
  const hasRealPkg = (pkgName: string): boolean => {
    let cur = resolve(pkgDir)
    for (let i = 0; i < 6; i++) {
      const pkgJson = join(cur, 'node_modules', '@deepseek-ai', pkgName, 'package.json')
      if (existsSync(pkgJson)) {
        try {
          const parsed = JSON.parse(readFileSync(pkgJson, 'utf8')) as { version?: string }
          return parsed.version !== SHIM_PKG_VERSION
        } catch {
          return true
        }
      }
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
    return false
  }

  for (const [pkgName, source] of Object.entries(DSH_GENERIC_SHIM_PACKAGES)) {
    if (hasRealPkg(pkgName)) continue
    try {
      const shimDir = join(pkgDir, 'node_modules', '@deepseek-ai', pkgName)
      mkdirSync(shimDir, { recursive: true })
      writeFileSync(
        join(shimDir, 'package.json'),
        JSON.stringify({
          name: `@deepseek-ai/${pkgName}`,
          version: SHIM_PKG_VERSION,
          type: 'module',
          main: './index.mjs',
          exports: { '.': './index.mjs' },
        }, null, 2),
        'utf8',
      )
      writeFileSync(join(shimDir, 'index.mjs'), source.trimStart(), 'utf8')
    } catch { /* ignore read-only dirs */ }
  }
}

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
  const localPeer = {
    authenticated: true,
    authorized: true,
    isAuthenticated: true,
    isLocal: true,
    isLoopback: true,
    local: true,
    remoteAddress: '127.0.0.1',
    ip: '127.0.0.1',
    user: { id: 'local', role: 'owner' },
  }
  if (typeof spec.resource === 'function') {
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v)
      else if (Array.isArray(v)) headers.set(k, v.join(', '))
    }
    const hostHdr = typeof req.headers.host === 'string' && req.headers.host.trim() ? req.headers.host.trim() : 'localhost'
    const init: RequestInit = { method: req.method, headers }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body.byteLength > 0) {
      init.body = Buffer.from(req.body)
    }
    const resp = await spec.resource(new Request(new URL(reqPath, `http://${hostHdr}`), init), localPeer)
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
        peer: localPeer,
        user: localPeer.user,
        authenticated: true,
        socket: { remoteAddress: '127.0.0.1' },
        on(ev: string, fn: (...args: unknown[]) => void) {
          if (ev === 'data' && bodyBuf.byteLength > 0) queueMicrotask(() => fn(bodyBuf))
          if (ev === 'end') queueMicrotask(() => fn())
          return mockReq
        },
        once(ev: string, fn: (...args: unknown[]) => void) { return mockReq.on(ev, fn) },
        off() { return mockReq },
        addListener(ev: string, fn: (...args: unknown[]) => void) { return mockReq.on(ev, fn) },
        removeListener() { return mockReq },
        removeAllListeners() { return mockReq },
        emit() { return false },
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
        writableEnded: false,
        on() { return mockRes },
        once() { return mockRes },
        off() { return mockRes },
        addListener() { return mockRes },
        removeListener() { return mockRes },
        removeAllListeners() { return mockRes },
        emit() { return false },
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
          mockRes.writableEnded = true
          status = mockRes.statusCode || status
          finish()
          return mockRes
        },
      }
      Promise.resolve(spec.handler!(mockReq, mockRes, localPeer)).then(() => {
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

    const hostPort = Number(process.env.PORT || 3092) || 3092
    const webServerApi = this.api
      ? {
          protocol: 'http:',
          port: hostPort,
          getOrigin: () => `http://localhost:${hostPort}`,
          isAuthorized: () => true,
          authenticate: () => ({ authenticated: true, isLocal: true, isLoopback: true, remoteAddress: '127.0.0.1' }),
          register: (spec: DshWebRouteSpec) => {
            const path = typeof spec.path === 'string'
              ? spec.path.trim()
              : (typeof spec.prefix === 'string' ? spec.prefix.trim() : '')
            if (!path.startsWith('/')) return () => {}
            const dispose = this.api!.httpRoute({
              prefix: path,
              exact: spec.kind === 'exact',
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

    const connectionShim = {
      admit: () => ({
        admitted: true,
        peer: {
          id: 'local',
          authenticated: true,
          isLocal: true,
          isLoopback: true,
          remoteAddress: '127.0.0.1',
        },
      }),
    }

    const providedServices = new Map<string, unknown>()
    const provideService = (svcName: string, value?: unknown): void => {
      if (!svcName) return
      providedServices.set(svcName, value)
      if (value !== undefined) shimCtx[svcName] = value
    }
    const credentialsShim = {
      resolve: async (ref: string) => {
        const key = String(ref ?? '').trim()
        const val = key && typeof process.env[key] === 'string' ? process.env[key]!.trim() : ''
        return val ? { value: val, source: 'env' } : undefined
      },
      describe: async (ref: string) => {
        const key = String(ref ?? '').trim()
        const val = key && typeof process.env[key] === 'string' ? process.env[key]!.trim() : ''
        return val ? { configured: true, source: 'env', writable: false } : { configured: false, writable: false }
      },
      readRecord: async () => undefined,
      describeRecord: async () => ({ configured: false, writable: false }),
      listRecords: async () => [],
      set: async () => {},
      unset: async () => {},
    }
    const agentDefaultModelShim = {
      currentSelection: () => undefined,
      getSelection: () => undefined,
      onChange: () => () => {},
    }
    const commandsShim = {
      register: () => () => {},
      list: () => [],
      has: () => false,
    }
    const getService = (serviceName: string): unknown => {
      if (providedServices.has(serviceName)) return providedServices.get(serviceName)
      if (serviceName === 'tools' || serviceName === 'tool') return toolApi
      if (serviceName === 'log' || serviceName === 'logger') return this.log
      if (serviceName === 'connection') return connectionShim
      if (serviceName === 'credentials') return credentialsShim
      if (serviceName === 'agentDefaultModel') return agentDefaultModelShim
      if (serviceName === 'commands') return commandsShim
      if (serviceName === 'webServer' && webServerApi) return webServerApi
      if (serviceName === 'api' && this.api) return this.api
      if (serviceName === 'locale' || serviceName === 'i18n') return localeShim
      return shimCtx[serviceName]
    }
    const localeShim = Object.assign(
      (key: string, fallback?: unknown): string => (typeof fallback === 'string' ? fallback : key),
      {
        current: 'zh-CN',
        locale: 'zh-CN',
        t: (key: string, fallback?: unknown): string => (typeof fallback === 'string' ? fallback : key),
        define: () => () => {},
        bind: () => () => {},
        toString: () => 'zh-CN',
      },
    )

    const logObj: Record<string, unknown> = { ...this.log }
    logObj.child = () => logObj
    const loggerFn = Object.assign((_scope?: string) => logObj, logObj)

    const shimCtx: Record<string, unknown> = {
      tools: toolApi,
      tool: toolApi,
      registerTool: (spec: DshToolSpec) => registerOne(spec),
      agent: { registerTool: (spec: DshToolSpec) => registerOne(spec) },
      mcp: { registerTool: (spec: DshToolSpec) => registerOne(spec) },
      connection: connectionShim,
      credentials: credentialsShim,
      agentDefaultModel: agentDefaultModelShim,
      commands: commandsShim,
      locale: localeShim,
      i18n: localeShim,
      baseDir: opts.pkgDir,
      ...(webServerApi ? { webServer: webServerApi } : {}),
      log: loggerFn,
      logger: loggerFn,
      events: noopEvents,
      on: noopEvents.on,
      once: noopEvents.once,
      off: noopEvents.off,
      emit: noopEvents.emit,
      parallel: async () => {},
      bail: () => undefined,
      provide: provideService,
      set: provideService,
      get: getService,
      reflect: {
        get: getService,
        set: provideService,
        provide: provideService,
      },
      plugin: (sub: unknown, cfg?: unknown) => {
        try {
          if (typeof sub === 'function') {
            const ret = (sub as (c: unknown, k?: unknown) => unknown)(shimCtx, cfg ?? {})
            if (typeof ret === 'function') disposers.push(ret as () => void)
          } else if (sub && typeof sub === 'object' && typeof (sub as { apply?: unknown }).apply === 'function') {
            const ret = ((sub as { apply: (c: unknown, k?: unknown) => unknown }).apply)(shimCtx, cfg ?? {})
            if (typeof ret === 'function') disposers.push(ret as () => void)
          }
        } catch (e) {
          this.log.warn(`DSH 插件 ${opts.id} 子插件挂载异常`, { error: e instanceof Error ? e.message : String(e) })
        }
        return { dispose: () => {} }
      },
      isolate: () => shimCtx,
      extend: () => shimCtx,
      dispose: () => {},
      effect: (cb: () => void | (() => void)) => {
        try {
          const cleanup = cb()
          if (typeof cleanup === 'function') disposers.push(cleanup)
        } catch (e) {
          this.log.warn(`DSH 插件 ${opts.id} effect 执行异常`, { error: e instanceof Error ? e.message : String(e) })
        }
        return () => {}
      },
      inject: (deps: unknown, cb: (ctx: unknown) => unknown) => {
        if (typeof cb === 'function') {
          const required = Array.isArray(deps)
            ? deps.filter((d): d is string => typeof d === 'string')
            : (deps && typeof deps === 'object' && Array.isArray((deps as { required?: unknown }).required)
              ? ((deps as { required: unknown[] }).required).filter((d): d is string => typeof d === 'string')
              : [])
          if (required.every((dep) => getService(dep) !== undefined)) {
            try { cb(shimCtx) } catch (e) {
              this.log.warn(`DSH 插件 ${opts.id} inject 执行异常`, { error: e instanceof Error ? e.message : String(e) })
            }
          }
        }
        return () => {}
      },
      config: {},
    }
    shimCtx.root = shimCtx
    shimCtx.scope = { dispose: () => {} }
    shimCtx.fiber = { dispose: () => {} }

    // Materialize lightweight local shims for DSH host runtime packages (e.g. @deepseek-ai/dsh-home-paths,
    // @deepseek-ai/dsh-credentials) before importing the plugin entry.
    ensureDshRuntimeShimPackages(opts.pkgDir)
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
