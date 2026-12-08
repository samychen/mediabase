// market.ts — Plugin market catalog search (DSH Format 1 + npm registry) and safe local installer.

import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { resolvePluginClientEntry, resolvePluginEntry } from './dsh-adapter.js'

export type PluginCompatibility = 'xmedia-native' | 'dsh-tool' | 'dsh-only'

export interface MarketSource {
  id: string
  name: string
  url: string
  kind: 'dsh-catalog' | 'npm-search' | 'json'
  enabled: boolean
  builtin?: boolean
}

export interface MarketPluginItem {
  id: string
  name: string
  description: string
  version?: string
  license?: string
  author?: string
  stars?: number
  category?: string
  updatedAt?: string
  tags?: string[]
  homepage?: string
  repository?: string
  sourceId: string
  sourceName: string
  compatibility: PluginCompatibility
  installed?: boolean
  enabled?: boolean
}

export interface MarketPluginDetail {
  id: string
  name: string
  version: string
  description: string
  license?: string
  author?: string
  homepage?: string
  repository?: string
  keywords?: string[]
  dependencies?: string[]
  engines?: Record<string, string>
  unpackedSize?: number
  modifiedAt?: string
  readme?: string
  hasDshBundle?: boolean
  hasDshClient?: boolean
}

export interface InstalledPluginRecord {
  id: string
  packageName: string
  version: string
  license?: string
  description: string
  installDir: string
  entryModule?: string
  clientModule?: string
  compatibility: PluginCompatibility
  hasDshBundle: boolean
  hasDshClient: boolean
  hasCordisEntry: boolean
  permissions: string[]
  installedAt: number
  enabled: boolean
  source?: string
}

export interface PluginUpdateInfo {
  id: string
  packageName: string
  currentVersion: string
  latestVersion?: string
  hasUpdate: boolean
  error?: string
}

const ASSET_MIME_MAP: Record<string, string> = {
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

export function isNewerSemver(latest: string, current: string): boolean {
  const parseVer = (v: string): [number, number, number] | null => {
    const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/i.exec(v.trim())
    if (!m) return null
    return [Number(m[1] ?? 0), Number(m[2] ?? 0), Number(m[3] ?? 0)]
  }
  const a = parseVer(latest)
  const b = parseVer(current)
  if (!a || !b) return latest.trim() !== '' && latest.trim() !== current.trim()
  for (let i = 0; i < 3; i++) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!
  }
  return false
}

export function resolvePluginAssetFile(
  pkgDir: string,
  relPath: string,
): { filePath: string; contentType: string } | null {
  const clean = relPath.replace(/^\/+/, '').replace(/\\/g, '/')
  if (!clean || clean.includes('\0') || clean.split('/').some((seg) => seg === '..')) return null
  const root = resolve(pkgDir)
  const candidates = [
    resolve(root, 'assets', clean),
    resolve(root, 'dist', 'assets', clean),
    resolve(root, 'client', 'assets', clean),
    resolve(root, 'public', clean),
    resolve(root, clean),
  ]
  for (const full of candidates) {
    if (!full.startsWith(root + sep)) continue
    try {
      if (existsSync(full) && statSync(full).isFile()) {
        const ext = extname(full).toLowerCase()
        return { filePath: full, contentType: ASSET_MIME_MAP[ext] ?? 'application/octet-stream' }
      }
    } catch { /* ignore */ }
  }
  return null
}

export const DEFAULT_MARKET_SOURCES: MarketSource[] = [
  {
    id: 'dsh-catalog',
    name: '社区插件目录 (dsh-plugin-catalog · CC0)',
    url: 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json',
    kind: 'dsh-catalog',
    enabled: true,
    builtin: true,
  },
  {
    id: 'npm-search',
    name: 'npm 实时检索 (dsh / xmedia 插件)',
    url: 'https://registry.npmjs.org/-/v1/search',
    kind: 'npm-search',
    enabled: true,
    builtin: true,
  },
]

const SAFE_PKG_SPEC = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+(?:@[a-z0-9._+-]+)?$/i

export function validatePackageSpec(spec: string): { ok: true; packageName: string; spec: string } | { ok: false; reason: string } {
  const trimmed = spec.trim()
  if (!trimmed || trimmed.length > 160) return { ok: false, reason: '包名不能为空且长度不超过 160 字符' }
  if (!SAFE_PKG_SPEC.test(trimmed)) {
    return { ok: false, reason: '包名格式非法（仅允许标准 npm 包名，如 dshmarket 或 @scope/pkg）' }
  }
  // Extract package name without trailing @version
  const atIdx = trimmed.startsWith('@') ? trimmed.indexOf('@', 1) : trimmed.indexOf('@')
  const packageName = atIdx > 0 ? trimmed.slice(0, atIdx) : trimmed
  return { ok: true, packageName, spec: trimmed }
}

export function safeDirSlug(packageName: string): string {
  return packageName.replace(/^@/, '').replace(/[^a-z0-9._-]+/gi, '__').toLowerCase()
}

export function classifyCompatibility(meta: {
  name?: string
  keywords?: string[]
  description?: string
  hasDshBundle?: boolean
  hasDshClient?: boolean
  hasCordisEntry?: boolean
}): PluginCompatibility {
  const hay = `${meta.name ?? ''} ${(meta.keywords ?? []).join(' ')} ${meta.description ?? ''}`.toLowerCase()
  if (meta.hasCordisEntry || /\b(xmedia-plugin|mediabase-plugin|@xmedia\/|@mediabase\/)\b/.test(hay)) {
    return 'xmedia-native'
  }
  if (meta.hasDshBundle) return 'dsh-tool'
  if (meta.hasDshClient && !meta.hasDshBundle) return 'dsh-only'
  if (/\b(theme|skin|desktop|sidebar|canvas|overlay|ui)\b/.test(hay) && !/\b(mcp|tool|search|memory|skill)\b/.test(hay)) {
    return 'dsh-only'
  }
  if (/\b(mcp|tool|skill|search|memory|provider|agent|plugin)\b/.test(hay)) {
    return 'dsh-tool'
  }
  return 'dsh-only'
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function pickLocalizedText(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const rec = v as Record<string, unknown>
    return asStr(rec['zh-CN'] ?? rec.zh ?? rec.zh_CN ?? rec.en ?? rec['en-US']) || ''
  }
  return ''
}

function asNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function asStrArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : []
}

function normalizeRepoUrl(repo: unknown): string {
  if (typeof repo === 'string') return repo.replace(/^git\+/, '').replace(/\.git$/, '')
  if (repo && typeof repo === 'object' && 'url' in repo && typeof (repo as { url?: unknown }).url === 'string') {
    return String((repo as { url: string }).url).replace(/^git\+/, '').replace(/\.git$/, '')
  }
  return ''
}

export function parseDshCatalog(raw: unknown, source: MarketSource): MarketPluginItem[] {
  let list: unknown[] = []
  if (Array.isArray(raw)) {
    list = raw
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    if (Array.isArray(obj.plugins)) list = obj.plugins
    else if (Array.isArray(obj.items)) list = obj.items
    else if (Array.isArray(obj.packages)) list = obj.packages
  }
  const out: MarketPluginItem[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const pkg = asStr(rec.package ?? rec.npm ?? rec.pkg ?? rec.id ?? rec.name)
    if (!pkg) continue
    const displayName = asStr(rec.title ?? rec.displayName ?? rec.name) || pkg
    const description = pickLocalizedText(rec.description_zh ?? rec.descriptionZh ?? rec.desc_zh ?? rec.summary_zh)
      || pickLocalizedText(rec.description ?? rec.desc ?? rec.summary ?? rec.tagline ?? rec.intro ?? rec.bio)
    const tags = asStrArr(rec.tags ?? rec.keywords ?? rec.categories)
    const category = asStr(rec.category) || tags[0] || ''
    const author = typeof rec.author === 'string'
      ? rec.author
      : (rec.author && typeof rec.author === 'object'
        ? asStr((rec.author as Record<string, unknown>).name)
        : asStr(rec.owner ?? rec.publisher))
    const stars = asNum(rec.stars ?? rec.stargazers_count ?? rec.stargazers ?? rec.githubStars)
    const version = asStr(rec.version)
    const license = asStr(rec.license ?? rec.spdx)
    const updatedAt = asStr(rec.updatedAt ?? rec.pushedAt ?? rec.lastPush ?? rec.updated_at)
    const repository = normalizeRepoUrl(rec.repository ?? rec.repo ?? rec.github)
    const homepage = asStr(rec.homepage ?? rec.url) || repository
    out.push({
      id: pkg,
      name: displayName,
      description,
      ...(version ? { version } : {}),
      ...(license ? { license } : {}),
      ...(author ? { author } : {}),
      ...(stars !== undefined ? { stars } : {}),
      ...(category ? { category } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(tags.length > 0 ? { tags: tags.slice(0, 8) } : {}),
      ...(homepage ? { homepage } : {}),
      ...(repository ? { repository } : {}),
      sourceId: source.id,
      sourceName: source.name,
      compatibility: classifyCompatibility({ name: pkg, keywords: tags, description }),
    })
  }
  return out
}

export function parseNpmSearch(raw: unknown, source: MarketSource): MarketPluginItem[] {
  if (!raw || typeof raw !== 'object') return []
  const objects = (raw as { objects?: unknown[] }).objects
  if (!Array.isArray(objects)) return []
  const out: MarketPluginItem[] = []
  for (const entry of objects) {
    const pkg = (entry as { package?: Record<string, unknown> })?.package
    if (!pkg) continue
    const id = asStr(pkg.name)
    if (!id) continue
    const description = asStr(pkg.description)
    const version = asStr(pkg.version)
    const license = asStr(pkg.license)
    const updatedAt = asStr(pkg.date)
    const tags = asStrArr(pkg.keywords)
    const links = (pkg.links ?? {}) as Record<string, unknown>
    const repository = normalizeRepoUrl(links.repository)
    const homepage = asStr(links.homepage) || asStr(links.npm) || repository
    const publisher = (pkg.publisher ?? {}) as Record<string, unknown>
    const author = asStr(publisher.username)
    out.push({
      id,
      name: id,
      description,
      ...(version ? { version } : {}),
      ...(license ? { license } : {}),
      ...(author ? { author } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(tags.length > 0 ? { tags: tags.slice(0, 8) } : {}),
      ...(homepage ? { homepage } : {}),
      ...(repository ? { repository } : {}),
      sourceId: source.id,
      sourceName: source.name,
      compatibility: classifyCompatibility({ name: id, keywords: tags, description }),
    })
  }
  return out
}

export function scanPluginPermissions(pkgDir: string): string[] {
  const perms = new Set<string>()
  const queue: string[] = [pkgDir]
  let scanned = 0
  while (queue.length > 0 && scanned < 24) {
    const cur = queue.shift()!
    let entries: string[]
    try {
      entries = readdirSync(cur)
    } catch {
      continue
    }
    for (const name of entries) {
      if (name === 'node_modules' || name === '.git' || name.startsWith('.')) continue
      const full = join(cur, name)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        if (queue.length < 24) queue.push(full)
        continue
      }
      if (!/\.(?:m?js|cjs|ts)$/i.test(name) || st.size > 192_000) continue
      scanned += 1
      let text = ''
      try {
        text = readFileSync(full, 'utf8')
      } catch {
        continue
      }
      if (/\b(?:node:)?fs\b|readFile|writeFile/.test(text)) perms.add('fs')
      if (/\b(?:node:)?child_process\b|\bexecFile?\b|\bspawn\b/.test(text)) perms.add('exec')
      if (/\bfetch\s*\(|\b(?:node:)?https?\b|WebSocket/.test(text)) perms.add('network')
      if (/\bprocess\.env\b/.test(text)) perms.add('env')
    }
  }
  return [...perms]
}

export function inspectInstalledPackage(
  pkgDir: string,
  packageName: string,
): Omit<InstalledPluginRecord, 'id' | 'installDir' | 'installedAt' | 'enabled' | 'source'> {
  const pkgJsonPath = join(pkgDir, 'package.json')
  let pkgJson: Record<string, unknown> = {}
  if (existsSync(pkgJsonPath)) {
    try {
      pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as Record<string, unknown>
    } catch { /* ignore */ }
  }
  const version = asStr(pkgJson.version) || '0.0.0'
  const license = typeof pkgJson.license === 'string'
    ? pkgJson.license.trim()
    : (pkgJson.license && typeof pkgJson.license === 'object' ? asStr((pkgJson.license as Record<string, unknown>).type) : '')
  const description = asStr(pkgJson.description)
  const keywords = asStrArr(pkgJson.keywords)
  const dshField = (pkgJson.dsh ?? {}) as Record<string, unknown>
  const hasDshBundle = Boolean(dshField.bundle)
  const clientModule = resolvePluginClientEntry(pkgDir)
  const hasDshClient = Boolean(dshField.client) || Boolean(clientModule)
  const mediabaseField = (pkgJson.mediabase ?? pkgJson.xmedia ?? {}) as Record<string, unknown>

  // Resolve potential Cordis / DSH entry module (supports exports, dsh.entry, module, main)
  const explicitEntry = asStr(mediabaseField.entry ?? mediabaseField.main)
  const entryModule = resolvePluginEntry(pkgDir)
  let hasCordisEntry = Boolean(explicitEntry)
  if (!hasCordisEntry && entryModule && /\.(?:m?js|cjs|ts)$/i.test(entryModule)) {
    try {
      const head = readFileSync(entryModule, 'utf8').slice(0, 6000)
      if (/export\s+(?:async\s+)?function\s+apply\b|exports\.apply\s*=/.test(head)) {
        hasCordisEntry = true
      }
    } catch { /* ignore */ }
  }

  const compatibility = classifyCompatibility({
    name: packageName,
    keywords,
    description,
    hasDshBundle,
    hasDshClient,
    hasCordisEntry: Boolean(explicitEntry) || (hasCordisEntry && !hasDshBundle && !hasDshClient),
  })
  const permissions = scanPluginPermissions(pkgDir)

  return {
    packageName,
    version,
    ...(license ? { license } : {}),
    description,
    ...(entryModule ? { entryModule } : {}),
    ...(clientModule ? { clientModule } : {}),
    compatibility,
    hasDshBundle,
    hasDshClient,
    hasCordisEntry,
    permissions,
  }
}

function runNpmInstall(installDir: string, spec: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    execFile(
      npmBin,
      ['install', '--prefix', installDir, '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund', spec],
      { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || stdout || err.message).trim().slice(0, 400)
          rejectPromise(new Error(`npm install 失败：${detail}`))
          return
        }
        resolvePromise({ stdout: String(stdout), stderr: String(stderr) })
      },
    )
  })
}

export class PluginMarketStore {
  readonly homeDir: string
  readonly pluginsDir: string
  readonly installedFile: string
  readonly sourcesFile: string
  private catalogCache = new Map<string, { items: MarketPluginItem[]; fetchedAt: number }>()
  private npmMetaCache = new Map<string, { detail: MarketPluginDetail; fetchedAt: number }>()

  constructor(homeDir: string) {
    this.homeDir = homeDir
    this.pluginsDir = join(homeDir, 'plugins')
    this.installedFile = join(homeDir, 'installed-plugins.json')
    this.sourcesFile = join(homeDir, 'plugin-sources.json')
  }

  listSources(): MarketSource[] {
    if (existsSync(this.sourcesFile)) {
      try {
        const parsed = JSON.parse(readFileSync(this.sourcesFile, 'utf8')) as unknown
        if (Array.isArray(parsed) && parsed.length > 0) return parsed as MarketSource[]
      } catch { /* fallback */ }
    }
    return DEFAULT_MARKET_SOURCES.map((s) => ({ ...s }))
  }

  saveSources(sources: MarketSource[]): MarketSource[] {
    mkdirSync(this.homeDir, { recursive: true })
    writeFileSync(this.sourcesFile, JSON.stringify(sources, null, 2), 'utf8')
    return sources
  }

  addSource(src: { name: string; url: string; kind?: MarketSource['kind'] }): MarketSource[] {
    const url = src.url.trim()
    if (!/^https?:\/\//i.test(url)) throw new Error('索引源地址必须是 http:// 或 https:// URL')
    const sources = this.listSources()
    const id = `custom-${Date.now().toString(36)}`
    sources.push({
      id,
      name: src.name.trim() || new URL(url).hostname,
      url,
      kind: src.kind ?? 'dsh-catalog',
      enabled: true,
    })
    return this.saveSources(sources)
  }

  removeSource(id: string): MarketSource[] {
    const next = this.listSources().filter((s) => s.id !== id || s.builtin)
    return this.saveSources(next)
  }

  toggleSource(id: string, enabled: boolean): MarketSource[] {
    const next = this.listSources().map((s) => (s.id === id ? { ...s, enabled } : s))
    return this.saveSources(next)
  }

  listInstalled(): InstalledPluginRecord[] {
    if (!existsSync(this.installedFile)) return []
    try {
      const parsed = JSON.parse(readFileSync(this.installedFile, 'utf8')) as unknown
      return Array.isArray(parsed) ? (parsed as InstalledPluginRecord[]) : []
    } catch {
      return []
    }
  }

  saveInstalled(records: InstalledPluginRecord[]): void {
    mkdirSync(this.homeDir, { recursive: true })
    writeFileSync(this.installedFile, JSON.stringify(records, null, 2), 'utf8')
  }

  async fetchPackageDetail(packageName: string, forceRefresh = false): Promise<MarketPluginDetail | null> {
    const check = validatePackageSpec(packageName)
    if (!check.ok) return null
    const cached = !forceRefresh ? this.npmMetaCache.get(check.packageName) : undefined
    if (cached && Date.now() - cached.fetchedAt < 10 * 60_000) return cached.detail
    try {
      const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(check.packageName)}`, {
        headers: { accept: 'application/vnd.npm.install-v1+json, application/json' },
        signal: AbortSignal.timeout(8_000),
      })
      if (!res.ok) return null
      const raw = (await res.json()) as Record<string, unknown>
      const distTags = (raw['dist-tags'] ?? {}) as Record<string, unknown>
      const latestTag = asStr(distTags.latest)
      const versions = (raw.versions ?? {}) as Record<string, Record<string, unknown>>
      const latestPkg = (latestTag && versions[latestTag]) ? versions[latestTag]! : {} as Record<string, unknown>
      const dshField = (latestPkg.dsh ?? {}) as Record<string, unknown>
      const dist = (latestPkg.dist ?? {}) as Record<string, unknown>
      const timeMap = (raw.time ?? {}) as Record<string, unknown>
      const authorRaw = latestPkg.author ?? raw.author
      const author = typeof authorRaw === 'string'
        ? authorRaw
        : (authorRaw && typeof authorRaw === 'object' ? asStr((authorRaw as Record<string, unknown>).name) : '')
      const licenseRaw = latestPkg.license ?? raw.license
      const license = typeof licenseRaw === 'string'
        ? licenseRaw.trim()
        : (licenseRaw && typeof licenseRaw === 'object' ? asStr((licenseRaw as Record<string, unknown>).type) : '')
      const deps = latestPkg.dependencies && typeof latestPkg.dependencies === 'object'
        ? Object.keys(latestPkg.dependencies as Record<string, unknown>).slice(0, 20)
        : []
      const engines = latestPkg.engines && typeof latestPkg.engines === 'object'
        ? Object.fromEntries(Object.entries(latestPkg.engines as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>
        : undefined
      const readme = typeof raw.readme === 'string' ? raw.readme.slice(0, 6000) : ''
      const unpackedSize = asNum(dist.unpackedSize)
      const detail: MarketPluginDetail = {
        id: check.packageName,
        name: asStr(raw.name) || check.packageName,
        version: latestTag || asStr(latestPkg.version) || '0.0.0',
        description: asStr(latestPkg.description) || asStr(raw.description),
        ...(license ? { license } : {}),
        ...(author ? { author } : {}),
        ...(asStr(latestPkg.homepage ?? raw.homepage) ? { homepage: asStr(latestPkg.homepage ?? raw.homepage) } : {}),
        ...(normalizeRepoUrl(latestPkg.repository ?? raw.repository) ? { repository: normalizeRepoUrl(latestPkg.repository ?? raw.repository) } : {}),
        ...(asStrArr(latestPkg.keywords ?? raw.keywords).length > 0 ? { keywords: asStrArr(latestPkg.keywords ?? raw.keywords).slice(0, 12) } : {}),
        ...(deps.length > 0 ? { dependencies: deps } : {}),
        ...(engines && Object.keys(engines).length > 0 ? { engines } : {}),
        ...(unpackedSize !== undefined ? { unpackedSize } : {}),
        ...(asStr(timeMap.modified) ? { modifiedAt: asStr(timeMap.modified) } : {}),
        ...(readme ? { readme } : {}),
        hasDshBundle: Boolean(dshField.bundle),
        hasDshClient: Boolean(dshField.client),
      }
      this.npmMetaCache.set(check.packageName, { detail, fetchedAt: Date.now() })
      return detail
    } catch {
      return null
    }
  }

  private async enrichMissingDetails(items: MarketPluginItem[]): Promise<MarketPluginItem[]> {
    const targets = items.filter((it) => !it.description || !it.version || !it.license).slice(0, 18)
    if (targets.length === 0) return items
    const resolved = new Map<string, MarketPluginDetail>()
    await Promise.all(targets.map(async (it) => {
      if (!validatePackageSpec(it.id).ok) return
      const d = await this.fetchPackageDetail(it.id)
      if (d) resolved.set(it.id.toLowerCase(), d)
    }))
    return items.map((it) => {
      const d = resolved.get(it.id.toLowerCase())
      if (!d) return it
      const nextDesc = it.description || d.description
      const nextTags = (it.tags && it.tags.length > 0) ? it.tags : (d.keywords ?? [])
      return {
        ...it,
        description: nextDesc,
        ...(it.version || d.version ? { version: it.version || d.version } : {}),
        ...(it.license || d.license ? { license: it.license || d.license } : {}),
        ...(it.author || d.author ? { author: it.author || d.author } : {}),
        ...(it.updatedAt || d.modifiedAt ? { updatedAt: it.updatedAt || d.modifiedAt } : {}),
        ...(it.homepage || d.homepage ? { homepage: it.homepage || d.homepage } : {}),
        ...(it.repository || d.repository ? { repository: it.repository || d.repository } : {}),
        ...(nextTags.length > 0 ? { tags: nextTags.slice(0, 8) } : {}),
        compatibility: classifyCompatibility({
          name: it.id,
          keywords: nextTags,
          description: nextDesc,
          ...(d.hasDshBundle !== undefined ? { hasDshBundle: d.hasDshBundle } : {}),
          ...(d.hasDshClient !== undefined ? { hasDshClient: d.hasDshClient } : {}),
        }),
      }
    })
  }

  async search(opts: { query?: string; compat?: string; category?: string; sort?: string; limit?: number; refresh?: boolean } = {}): Promise<{
    items: MarketPluginItem[]
    total: number
    categories: string[]
    sources: Array<{ id: string; name: string; ok: boolean; count: number; error?: string }>
  }> {
    const q = (opts.query ?? '').trim().toLowerCase()
    const sources = this.listSources().filter((s) => s.enabled)
    const installedMap = new Map(this.listInstalled().map((r) => [r.packageName.toLowerCase(), r]))
    const sourceStatus: Array<{ id: string; name: string; ok: boolean; count: number; error?: string }> = []
    const merged = new Map<string, MarketPluginItem>()

    await Promise.all(sources.map(async (src) => {
      try {
        let items: MarketPluginItem[] = []
        if (src.kind === 'npm-search') {
          const text = q ? `${q} dsh` : 'dsh-plugin'
          const u = `${src.url}?text=${encodeURIComponent(text)}&size=40`
          const res = await fetch(u, { signal: AbortSignal.timeout(12_000) })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          items = parseNpmSearch(await res.json(), src)
        } else {
          const cached = !opts.refresh ? this.catalogCache.get(src.id) : undefined
          if (cached && Date.now() - cached.fetchedAt < 5 * 60_000) {
            items = cached.items
          } else {
            const res = await fetch(src.url, { signal: AbortSignal.timeout(15_000) })
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            items = parseDshCatalog(await res.json(), src)
            this.catalogCache.set(src.id, { items, fetchedAt: Date.now() })
          }
        }
        sourceStatus.push({ id: src.id, name: src.name, ok: true, count: items.length })
        for (const it of items) {
          const key = it.id.toLowerCase()
          const prev = merged.get(key)
          if (!prev || (!prev.description && it.description)) merged.set(key, it)
        }
      } catch (e) {
        sourceStatus.push({
          id: src.id,
          name: src.name,
          ok: false,
          count: 0,
          error: e instanceof Error ? e.message : String(e),
        })
      }
    }))

    let list = [...merged.values()].map((item) => {
      const inst = installedMap.get(item.id.toLowerCase())
      return inst ? { ...item, installed: true, enabled: inst.enabled } : item
    })

    const categories = [...new Set(list.map((it) => it.category).filter((c): c is string => Boolean(c)))].sort()

    if (q) {
      list = list.filter((it) =>
        it.id.toLowerCase().includes(q)
        || it.name.toLowerCase().includes(q)
        || it.description.toLowerCase().includes(q)
        || (it.category ?? '').toLowerCase().includes(q)
        || (it.tags ?? []).some((t) => t.toLowerCase().includes(q)),
      )
    }
    if (opts.compat && opts.compat !== 'all') {
      list = list.filter((it) => it.compatibility === opts.compat)
    }
    if (opts.category && opts.category !== 'all') {
      list = list.filter((it) => it.category === opts.category)
    }

    const sortMode = opts.sort || 'compat'
    list.sort((a, b) => {
      if (sortMode === 'stars') return (b.stars ?? -1) - (a.stars ?? -1)
      if (sortMode === 'name') return a.id.localeCompare(b.id)
      const rank = (c: PluginCompatibility): number => (c === 'xmedia-native' ? 0 : c === 'dsh-tool' ? 1 : 2)
      if (rank(a.compatibility) !== rank(b.compatibility)) return rank(a.compatibility) - rank(b.compatibility)
      const richA = (a.description ? 2 : 0) + (a.stars ? 1 : 0)
      const richB = (b.description ? 2 : 0) + (b.stars ? 1 : 0)
      if (richA !== richB) return richB - richA
      return (b.stars ?? 0) - (a.stars ?? 0)
    })

    const total = list.length
    const limit = Math.max(12, Math.min(120, opts.limit ?? 24))
    const sliced = await this.enrichMissingDetails(list.slice(0, limit))
    return { items: sliced, total, categories, sources: sourceStatus }
  }

  async install(packageSpec: string, source?: string): Promise<InstalledPluginRecord> {
    const check = validatePackageSpec(packageSpec)
    if (!check.ok) throw new Error(check.reason)
    const slug = safeDirSlug(check.packageName)
    const installDir = join(this.pluginsDir, slug)
    mkdirSync(installDir, { recursive: true })
    await runNpmInstall(installDir, check.spec)

    const pkgDir = join(installDir, 'node_modules', ...check.packageName.split('/'))
    if (!existsSync(pkgDir)) {
      throw new Error(`安装完成但未找到包目录：${pkgDir}`)
    }
    const meta = inspectInstalledPackage(pkgDir, check.packageName)
    const record: InstalledPluginRecord = {
      id: slug,
      ...meta,
      installDir,
      installedAt: Date.now(),
      enabled: meta.compatibility === 'xmedia-native' || meta.compatibility === 'dsh-tool' || meta.hasDshClient || meta.hasDshBundle,
      ...(source ? { source } : {}),
    }
    const all = this.listInstalled().filter((r) => r.id !== slug)
    all.unshift(record)
    this.saveInstalled(all)
    return record
  }

  uninstall(id: string): boolean {
    const all = this.listInstalled()
    const target = all.find((r) => r.id === id || r.packageName === id)
    if (!target) return false
    try {
      if (target.installDir && target.installDir.startsWith(this.pluginsDir) && existsSync(target.installDir)) {
        rmSync(target.installDir, { recursive: true, force: true })
      }
    } catch { /* ignore */ }
    this.saveInstalled(all.filter((r) => r.id !== target.id))
    return true
  }

  setEnabled(id: string, enabled: boolean): InstalledPluginRecord | null {
    const all = this.listInstalled()
    const target = all.find((r) => r.id === id || r.packageName === id)
    if (!target) return null
    target.enabled = enabled
    this.saveInstalled(all)
    return target
  }

  async checkUpdates(forceRefresh = true): Promise<PluginUpdateInfo[]> {
    const installed = this.listInstalled()
    return await Promise.all(installed.map(async (rec): Promise<PluginUpdateInfo> => {
      try {
        const detail = await this.fetchPackageDetail(rec.packageName, forceRefresh)
        if (!detail || !detail.version) {
          return { id: rec.id, packageName: rec.packageName, currentVersion: rec.version, hasUpdate: false, error: '未查询到远端版本' }
        }
        return {
          id: rec.id,
          packageName: rec.packageName,
          currentVersion: rec.version,
          latestVersion: detail.version,
          hasUpdate: isNewerSemver(detail.version, rec.version),
        }
      } catch (e) {
        return {
          id: rec.id,
          packageName: rec.packageName,
          currentVersion: rec.version,
          hasUpdate: false,
          error: e instanceof Error ? e.message : String(e),
        }
      }
    }))
  }
}
