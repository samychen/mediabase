// Model catalog scanner for @mediabase/agent.
// Discovers:
//   1. Local WorkBuddy / CodeBuddy model catalogs (metadata only; never reads secrets)
//   2. OpenCode free models (via local `opencode models` CLI or public OpenCode /models catalog)
//   3. Live OpenAI-compatible `/models` from the currently configured endpoint

import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildSearchPaths, detectLocalClis, type DetectedCli } from './cli-backend.js'

const execFileAsync = promisify(execFile)

export interface ScannedModel {
  id: string
  name: string
  provider: 'workbuddy' | 'opencode' | 'endpoint'
  vendor?: string
  baseUrl?: string
  free?: boolean
  badge?: string
  rate?: string
  source: string
}

export interface ModelScanResult {
  workbuddy: ScannedModel[]
  opencode: ScannedModel[]
  endpoint: ScannedModel[]
  clis: DetectedCli[]
  sources: string[]
  scannedAt: number
}

export interface ScanOptions {
  homeDir?: string
  endpoint?: string
  apiKey?: string
  opencodeCatalogUrl?: string
  skipNetwork?: boolean
  skipCli?: boolean
  includeWorkBuddyBuiltin?: boolean
}

const DEFAULT_OPENCODE_CATALOG_URL = 'https://opencode.ai/inference/v1/models'
const SCAN_TIMEOUT_MS = 5000
/**
 * Where a container deployment can reach the HOST-side WorkBuddy gateway, if the
 * deployment ships the loopback relay (deploy/wb-relay.mjs + host-gateway).
 * Probed ONLY when no local models.json exists, with a short timeout: a dev
 * machine without the relay fails this in milliseconds and falls back to the
 * builtin preset list exactly as before.
 */
const WORKBUDDY_GATEWAY_DISCOVERY = 'http://host.docker.internal:34250/v1'

export const WORKBUDDY_BUILTIN_MODELS: ScannedModel[] = [
  { id: 'auto', name: 'Auto', provider: 'workbuddy', vendor: 'auto', source: 'workbuddy-builtin' },
  { id: 'hy4', name: 'Hy4', provider: 'workbuddy', vendor: 'hunyuan', badge: '上新', rate: '0.29x', source: 'workbuddy-builtin' },
  { id: 'hy4-flash', name: 'Hy4 flash', provider: 'workbuddy', vendor: 'hunyuan', badge: '限免', rate: '0.00x', free: true, source: 'workbuddy-builtin' },
  { id: 'step-5', name: 'Step-5', provider: 'workbuddy', vendor: 'stepfun', rate: '0.33x', source: 'workbuddy-builtin' },
  { id: 'space-bunny', name: 'Space-Bunny', provider: 'workbuddy', vendor: 'space-bunny', rate: '0.08x', source: 'workbuddy-builtin' },
  { id: 'minimax-m4', name: 'MiniMax-M4', provider: 'workbuddy', vendor: 'minimax', rate: '0.35x', source: 'workbuddy-builtin' },
  { id: 'deepseek-v4.1-flash', name: 'Deepseek-V4.1-Flash', provider: 'workbuddy', vendor: 'deepseek', rate: '0.11x', source: 'workbuddy-builtin' },
  { id: 'deepseek-v4-pro', name: 'Deepseek-V4-Pro', provider: 'workbuddy', vendor: 'deepseek', badge: '错峰优惠', rate: '0.51x', source: 'workbuddy-builtin' },
  { id: 'glm-5.4', name: 'GLM-5.4', provider: 'workbuddy', vendor: 'zhipu', badge: '订阅优先', rate: '0.69x', source: 'workbuddy-builtin' },
]

const OPENCODE_FALLBACK_FREE_MODELS: Array<{ id: string; name: string }> = [
  { id: 'hy4-flash-free', name: 'Hy4 flash' },
  { id: 'big-pickle', name: 'Big Pickle' },
  { id: 'deepseek-v4.1-flash-free', name: 'DeepSeek-V4.1-Flash' },
  { id: 'minimax-m2.5-free', name: 'MiniMax-M2.5' },
  { id: 'mimo-v2.6-flash-free', name: 'MiMo-V2.6-Flash' },
  { id: 'nemotron-3-super-free', name: 'Nemotron-3-Super' },
  { id: 'gpt-5-nano', name: 'GPT-5-Nano' },
]

/** Strip trailing `/chat/completions` so stored base URLs stay normalized. */
export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/, '')
}

/** Derive OpenAI-compatible `/models` URL from any base or completions URL. */
export function modelsUrlFrom(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl)
  if (/\/models$/i.test(base)) return base
  return `${base}/models`
}

/** Identify OpenCode free models by ID pattern or explicit zero-cost metadata. */
export function isOpenCodeFreeModel(id: string, raw?: Record<string, unknown>): boolean {
  const low = id.toLowerCase().trim()
  if (!low) return false
  if (low.includes('-free') || low.includes(':free') || low.endsWith('/free')) return true
  const short = low.includes('/') ? low.slice(low.indexOf('/') + 1) : low
  if (short === 'big-pickle' || short === 'gpt-5-nano') return true
  if (raw && typeof raw === 'object') {
    if (raw.free === true) return true
    const cost = raw.cost as { text?: { input?: { price?: number }; output?: { price?: number } }; input?: number; output?: number } | undefined
    if (cost) {
      if (cost.text?.input?.price === 0 && cost.text?.output?.price === 0) return true
      if (cost.input === 0 && cost.output === 0) return true
    }
  }
  return false
}

/**
 * Parse a WorkBuddy / CodeBuddy `models.json` payload.
 * Strictly extracts ONLY non-secret display/routing metadata (id, name, vendor, url).
 */
export function parseWorkBuddyModelsJson(rawText: string, sourceLabel: string): ScannedModel[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return []
  }
  const list: unknown[] = []
  if (Array.isArray(parsed)) {
    list.push(...parsed)
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj.models)) list.push(...obj.models)
    if (Array.isArray(obj.availableModels)) list.push(...obj.availableModels)
    if (Array.isArray(obj.customModels)) list.push(...obj.customModels)
  }

  const out: ScannedModel[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (typeof item === 'string') {
      const id = item.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({ id, name: id, provider: 'workbuddy', source: sourceLabel })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = String(rec.id ?? rec.model ?? rec.modelId ?? rec.name ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const displayName = String(rec.name ?? rec.displayName ?? rec.title ?? id).trim() || id
    const vendor = typeof rec.vendor === 'string' && rec.vendor.trim()
      ? rec.vendor.trim()
      : (typeof rec.provider === 'string' && rec.provider.trim() ? rec.provider.trim() : undefined)
    const rawUrl = typeof rec.url === 'string' ? rec.url
      : (typeof rec.baseUrl === 'string' ? rec.baseUrl
        : (typeof rec.baseURL === 'string' ? rec.baseURL : undefined))
    const baseUrl = rawUrl && rawUrl.trim() ? normalizeBaseUrl(rawUrl) : undefined
    const free = /lite|free/i.test(id) || /免费|free/i.test(displayName)
    out.push({
      id,
      name: displayName,
      provider: 'workbuddy',
      ...(vendor ? { vendor } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(free ? { free: true } : {}),
      source: sourceLabel,
    })
  }
  return out
}

/** Parse stdout from `opencode models` CLI into free models. */
export function parseOpenCodeCliOutput(stdout: string): ScannedModel[] {
  const out: ScannedModel[] = []
  const seen = new Set<string>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('─')) continue
    const token = line.split(/\s+/)[0] ?? ''
    if (!token || !/[a-z0-9]/i.test(token)) continue
    if (!isOpenCodeFreeModel(token)) continue
    const id = token.startsWith('opencode/') ? token.slice('opencode/'.length) : token
    if (seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      name: id,
      provider: 'opencode',
      vendor: 'opencode',
      free: true,
      badge: '免费',
      rate: '0.00x',
      source: 'opencode-cli',
    })
  }
  return out
}

/** Parse an OpenAI-compatible `/models` response into ScannedModel items. */
export function parseModelsApiPayload(
  payload: unknown,
  provider: 'opencode' | 'endpoint' | 'workbuddy',
  sourceLabel: string,
  baseUrl?: string,
  freeOnly = false,
): ScannedModel[] {
  if (!payload || typeof payload !== 'object') return []
  const obj = payload as Record<string, unknown>
  const list = Array.isArray(obj.data)
    ? obj.data
    : (Array.isArray(obj.models) ? obj.models : [])
  const out: ScannedModel[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const rawId = String(rec.id ?? rec.name ?? rec.model ?? '').trim()
    if (!rawId) continue
    const free = isOpenCodeFreeModel(rawId, rec)
    if (freeOnly && !free) continue
    const id = provider === 'opencode' && rawId.startsWith('opencode/')
      ? rawId.slice('opencode/'.length)
      : rawId
    if (seen.has(id)) continue
    seen.add(id)
    const label = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : id
    const vendor = typeof rec.owned_by === 'string' && rec.owned_by.trim() ? rec.owned_by.trim() : undefined
    out.push({
      id,
      name: label,
      provider,
      ...(vendor ? { vendor } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(free ? { free: true, badge: '免费', rate: '0.00x' } : {}),
      source: sourceLabel,
    })
  }
  return out
}

export async function scanWorkBuddyModels(home = homedir(), includeBuiltin = true, opts: { workbuddyGateway?: string } = {}): Promise<{ models: ScannedModel[]; sources: string[] }> {
  const candidates = [
    { path: join(home, '.workbuddy-ai', 'models.json'), label: '~/.workbuddy-ai/models.json' },
    { path: join(home, '.workbuddy', 'models.json'), label: '~/.workbuddy/models.json' },
    { path: join(home, '.codebuddy', 'models.json'), label: '~/.codebuddy/models.json' },
  ]
  const localByKey = new Map<string, ScannedModel>()
  const localList: ScannedModel[] = []
  const sources: string[] = []

  for (const c of candidates) {
    let raw: string
    try {
      raw = await readFile(c.path, 'utf8')
    } catch {
      continue
    }
    const found = parseWorkBuddyModelsJson(raw, c.label)
    if (found.length > 0) {
      sources.push(c.label)
      for (const m of found) {
        const key = m.id.toLowerCase()
        if (localByKey.has(key)) continue
        localByKey.set(key, m)
        localList.push(m)
      }
    }
  }

  // Container deployments have no ~/.workbuddy*: the models.json lives on the HOST,
  // whose magpie gateway binds 127.0.0.1 only. When a reachable gateway is known
  // (deployments relay it), its live catalog REPLACES the builtin preset list —
  // real ids with real baseUrls, so the presets are usable without any CLI.
  if (localList.length === 0) {
    const gateway = (opts.workbuddyGateway ?? WORKBUDDY_GATEWAY_DISCOVERY).trim().replace(/\/+$/, '')
    if (gateway) {
      try {
        const res = await fetch(modelsUrlFrom(gateway), {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(2500),
        })
        if (res.ok) {
          const json = await res.json() as unknown
          const found = parseModelsApiPayload(json, 'workbuddy', 'workbuddy-gateway', gateway, false)
          if (found.length > 0) {
            sources.push(gateway)
            return { models: found, sources }
          }
        }
      } catch {
        // no relay / no gateway — fall through to the builtin preset list
      }
    }
  }

  const models: ScannedModel[] = []
  const seen = new Set<string>()
  const builtinByKey = new Map(WORKBUDDY_BUILTIN_MODELS.map((b) => [b.id.toLowerCase(), b]))

  // Put local models with an explicit HTTP baseUrl first so picking the top model works immediately.
  const withUrl = localList.filter((m) => Boolean(m.baseUrl))
  const withoutUrl = localList.filter((m) => !m.baseUrl)
  for (const m of [...withUrl, ...withoutUrl]) {
    const key = m.id.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const b = builtinByKey.get(key)
    models.push({
      ...(b ? { badge: b.badge, rate: b.rate, vendor: b.vendor } : {}),
      ...m,
    })
  }

  if (includeBuiltin) {
    sources.push('WorkBuddy 内置')
    for (const b of WORKBUDDY_BUILTIN_MODELS) {
      const key = b.id.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      models.push({ ...b })
    }
  }

  return { models, sources }
}

export async function scanOpenCodeFreeModels(opts: ScanOptions = {}): Promise<{ models: ScannedModel[]; sources: string[] }> {
  const home = opts.homeDir ?? homedir()
  const models: ScannedModel[] = []
  const sources: string[] = []
  const seen = new Set<string>()

  // 1) Try local `opencode models` CLI if installed
  if (!opts.skipCli) {
    try {
      const searchPaths = await buildSearchPaths(home)
      const env = { ...process.env, PATH: searchPaths.join(':') }
      const { stdout } = await execFileAsync('opencode', ['--standalone', 'models'], { timeout: 10_000, env })
      const cliModels = parseOpenCodeCliOutput(stdout)
      if (cliModels.length > 0) {
        sources.push('opencode CLI')
        for (const m of cliModels) {
          if (seen.has(m.id)) continue
          seen.add(m.id)
          models.push(m)
        }
      }
    } catch {
      // opencode CLI not installed or failed; fall through to public catalog
    }
  }

  // 2) Try public OpenCode /models catalog (no API key required)
  if (!opts.skipNetwork) {
    const catalogUrl = opts.opencodeCatalogUrl?.trim() || DEFAULT_OPENCODE_CATALOG_URL
    try {
      const res = await fetch(catalogUrl, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(SCAN_TIMEOUT_MS),
      })
      if (res.ok) {
        const json = await res.json() as unknown
        const baseUrl = normalizeBaseUrl(catalogUrl.replace(/\/models\/?$/i, ''))
        const apiModels = parseModelsApiPayload(json, 'opencode', 'opencode-api', baseUrl, true)
        if (apiModels.length > 0) {
          sources.push('opencode.ai/inference')
          for (const m of apiModels) {
            if (seen.has(m.id)) continue
            seen.add(m.id)
            models.push(m)
          }
        }
      }
    } catch {
      // network unavailable; fall through to fallback list
    }
  }

  // 3) Curated fallback when offline and CLI not installed
  if (models.length === 0) {
    sources.push('opencode-builtin')
    const baseUrl = normalizeBaseUrl(DEFAULT_OPENCODE_CATALOG_URL.replace(/\/models\/?$/i, ''))
    for (const f of OPENCODE_FALLBACK_FREE_MODELS) {
      models.push({
        id: f.id,
        name: f.name,
        provider: 'opencode',
        vendor: 'opencode',
        baseUrl,
        free: true,
        badge: '免费',
        rate: '0.00x',
        source: 'opencode-builtin',
      })
    }
  }

  return { models, sources }
}

export async function scanEndpointModels(endpoint?: string, apiKey?: string): Promise<{ models: ScannedModel[]; sources: string[] }> {
  const trimmed = endpoint?.trim() ?? ''
  if (!trimmed) return { models: [], sources: [] }
  const url = modelsUrlFrom(trimmed)
  try {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (apiKey?.trim()) headers.authorization = `Bearer ${apiKey.trim()}`
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(SCAN_TIMEOUT_MS),
    })
    if (!res.ok) return { models: [], sources: [] }
    const json = await res.json() as unknown
    const baseUrl = normalizeBaseUrl(trimmed)
    const models = parseModelsApiPayload(json, 'endpoint', url, baseUrl, false)
    return { models, sources: models.length > 0 ? [url] : [] }
  } catch {
    return { models: [], sources: [] }
  }
}

export async function scanAllModels(opts: ScanOptions = {}): Promise<ModelScanResult> {
  const [wb, oc, ep, clis] = await Promise.all([
    scanWorkBuddyModels(opts.homeDir, opts.includeWorkBuddyBuiltin !== false),
    scanOpenCodeFreeModels(opts),
    opts.skipNetwork ? Promise.resolve({ models: [], sources: [] }) : scanEndpointModels(opts.endpoint, opts.apiKey),
    opts.skipCli ? Promise.resolve([]) : detectLocalClis(opts.homeDir),
  ])

  const hasOpenCode = clis.some((c) => c.id === 'opencode')
  const hasCodeBuddy = clis.some((c) => c.id === 'codebuddy')
  const hasClaude = clis.some((c) => c.id === 'claude')
  const opencode = hasOpenCode
    ? oc.models.map((m) => ({ ...m, baseUrl: 'cli://opencode' }))
    : oc.models
  const workbuddy = wb.models.map((m) =>
    !m.baseUrl && hasCodeBuddy ? { ...m, baseUrl: 'cli://codebuddy' } : m,
  )
  if (hasClaude && !workbuddy.some((m) => m.id === 'claude-code-cli')) {
    workbuddy.unshift({
      id: 'claude-code-cli',
      name: 'Claude Code（本机已登录）',
      provider: 'workbuddy',
      vendor: 'claude',
      baseUrl: 'cli://claude',
      badge: '免密钥',
      source: 'claude CLI',
    })
  }
  const cliSources = clis.map((c) => `${c.id} CLI`)
  return {
    workbuddy,
    opencode,
    endpoint: ep.models,
    clis,
    sources: [...cliSources, ...wb.sources, ...oc.sources, ...ep.sources],
    scannedAt: Date.now(),
  }
}
