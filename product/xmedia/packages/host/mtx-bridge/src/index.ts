// @xmedia/host-mtx-bridge — host plugin: the MediaMTX bridge capability.
//
// WHY A HOST BRIDGE (the browser could talk to MediaMTX directly): the API
// credentials stay on the host (the page never sees them), cross-origin is
// solved once (MediaMTX's API has no CORS for arbitrary origins), and every
// panel/agent/tool consumes ONE normalized vocabulary instead of eight
// per-protocol shapes and a 122-key config blob. Bytes do NOT flow through
// here: live media goes browser ⇄ MediaMTX directly (WHEP/HLS on their own
// ports) — the control plane stays commands-only, as the base demands.
//
// Clean-room: the API surface was derived from a running MediaMTX v1.21 (MIT)
// and its published route table; no third-party console's code was read.

import { existsSync, readFileSync } from 'node:fs'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { parse, z, type Schema } from '@mediabase/schema'
import { RpcCode, RpcError } from '@mediabase/rpc'
// Type-only: registry services are declared by the base packages.
import type {} from '@mediabase/log'
import type {} from '@mediabase/api'
import {
  EndpointsS,
  MetricsSummary,
  PathRowS,
  PlaybackEntryS,
  SESSION_KINDS,
  SESSION_KICK_ROUTE,
  SESSION_LIST_ROUTE,
  ServerInfoS,
  SessionRowS,
  ManagedServerS,
  addressToUrl,
  classifyUpstream,
  parseMetrics,
  parsePlaybackList,
  rewriteOrigin,
  toPathRow,
  toRecordingRow,
  toSessionRow,
  type Endpoints,
  type ManagedServer,
  type PathRow,
  type PlaybackEntry,
  type SessionKind,
  type SessionRow,
} from '@xmedia/mtx-protocol'
import { ReplayPlaylistStore } from './replay-playlist.js'
import { ReplayPlayoutRouter, type XmediaPlayoutEngine } from './replay-playout.js'
import { VisionCompositeRouter, type XmediaMixerEngine } from './vision-composite.js'
import { FunAsrBridgeManager, probeAsrCapabilities, transcribeWithWhisperCli, type XmediaAsrEngine } from './asr-adapter.js'

export const name = 'mediamtx'

export const inject = ['api', 'capabilities', 'tools', 'log'] as const

export interface BridgeConfig {
  /** MediaMTX API base, e.g. http://127.0.0.1:9997 */
  serverUrl?: string
  /** Name of the env-seeded server in the registry (default "default"). */
  serverName?: string
  /** Basic-auth user for the API (MediaMTX `auth*` settings), when enabled. */
  username?: string
  password?: string
  /** Static bearer token (MediaMTX JWT auth); takes precedence over basic. */
  serverToken?: string
  /** Per-request timeout (default 8000 ms). */
  timeoutMs?: number
  /** Registry file; default `<appPaths.home>/xmedia-mtx-servers.json`. */
  serversFile?: string
  /** MediaMTX binary; empty = probe PATH + the usual local install spots. */
  binary?: string
  /** MediaMTX config file; empty = `<appPaths.root>/mediamtx.yml`. */
  configPath?: string
  /** Spawn the managed MediaMTX process when the host boots (default false). */
  autoStart?: boolean
  /** How long `mediamtx.start` waits for the API to answer after spawn. */
  startTimeoutMs?: number
}

export const Config: Schema<BridgeConfig, BridgeConfig> = z.object({
  serverUrl: z.string().default('http://127.0.0.1:9997').description('MediaMTX API base URL'),
  serverName: z.string().description('name of the env-seeded server (default "default")'),
  username: z.string().description('API basic-auth user'),
  password: z.string().description('API basic-auth password'),
  serverToken: z.string().description('static bearer/JWT for the API; takes precedence over basic'),
  timeoutMs: z.natural().default(8000).description('per-request timeout'),
  serversFile: z.string().description('server-registry JSON path; default <home>/xmedia-mtx-servers.json'),
  binary: z.string().description('MediaMTX binary path; empty = probe PATH + local install spots'),
  configPath: z.string().description('MediaMTX config file; empty = <appPaths.root>/mediamtx.yml'),
  autoStart: z.boolean().default(false).description('spawn the managed MediaMTX process on host boot'),
  startTimeoutMs: z.natural().default(10000).description('wait for the API after spawn (ms)'),
})

const API_METHODS = [
  'mediamtx.status',
  'mediamtx.start',
  'mediamtx.info',
  'mediamtx.endpoints',
  'mediamtx.paths.list',
  'mediamtx.paths.get',
  'mediamtx.config.paths.add',
  'mediamtx.config.paths.patch',
  'mediamtx.config.paths.delete',
  'mediamtx.config.global.get',
  'mediamtx.config.global.patch',
  'mediamtx.config.pathDefaults.get',
  'mediamtx.config.pathDefaults.patch',
  'mediamtx.sessions.list',
  'mediamtx.sessions.kick',
  'mediamtx.metrics',
  'mediamtx.recordings.list',
  'mediamtx.recordings.get',
  'mediamtx.recordings.stats',
  'mediamtx.recordings.deleteAll',
  'mediamtx.ingest.groups.list',
  'mediamtx.ingest.groups.save',
  'mediamtx.ingest.groups.delete',
  'mediamtx.ingest.group.toggleRecord',
  'mediamtx.playback.list',
  'mediamtx.replay.playlist.get',
  'mediamtx.replay.playlist.add',
  'mediamtx.replay.playlist.update',
  'mediamtx.replay.playlist.remove',
  'mediamtx.replay.playlist.reorder',
  'mediamtx.replay.playlist.play',
  'mediamtx.replay.playlist.next',
  'mediamtx.replay.playlist.stop',
  'mediamtx.replay.playlist.clear',
  'mediamtx.replay.playlist.push',
  'mediamtx.replay.playlist.pushStatus',
  'mediamtx.replay.playlist.pushStop',
  'mediamtx.mixer.start',
  'mediamtx.mixer.status',
  'mediamtx.mixer.stop',
  'mediamtx.asr.status',
  'mediamtx.asr.transcribe',
  'mediamtx.asr.stream.start',
  'mediamtx.asr.stream.status',
  'mediamtx.asr.stream.stop',
  'mediamtx.servers.list',
  'mediamtx.servers.add',
  'mediamtx.servers.update',
  'mediamtx.servers.remove',
  'mediamtx.servers.switch',
] as const

const TOOL_NAMES = [
  'mediamtx.status',
  'mediamtx.info',
  'mediamtx.endpoints',
  'mediamtx.paths.list',
  'mediamtx.path.add',
  'mediamtx.path.delete',
  'mediamtx.sessions.kick',
  'mediamtx.servers.list',
  'mediamtx.servers.switch',
] as const

// ---- wire schemas ------------------------------------------------------------

const PathRowsS = z.object({ paths: z.array(PathRowS).required() })
const PathRowS1 = z.object({ path: PathRowS.required() })
const OkS = z.object({ ok: z.const(true).required() })
const OK: { ok: true } = { ok: true }
const SessionsS = z.object({ sessions: z.array(SessionRowS).required() })
const EndpointsS1 = z.object({ endpoints: EndpointsS.required() })
const ServerInfoS1 = z.object({ info: ServerInfoS.required() })
const ManagedServerS1 = z.object({ server: ManagedServerS.required() })
const ServersListS = z.object({
  servers: z.array(ManagedServerS).required(),
  active: z.string().required(),
})
const ServerActiveS = z.object({ active: z.string().required() })
const NullableStringS = z.union([z.string(), z.const(null)])
const NullableNumberS = z.union([z.number(), z.const(null)])
const MtxProcessStatusS = z.object({
  /** The API answers — the only honest liveness check for a foreign process. */
  online: z.boolean().required(),
  /** A start() is currently waiting for the API to come up. */
  starting: z.boolean().required(),
  /** True when this host owns the running child (false for a manual/external one). */
  managed: z.boolean().required(),
  pid: NullableNumberS,
  api: z.string().required(),
  binary: z.string().required(),
  config: z.string().required(),
  error: NullableStringS,
})
const MtxStatusResultS = z.object({ status: MtxProcessStatusS.required() })

const kindS = z.union(SESSION_KINDS.map((k) => z.const(k)) as never)

export function apply(ctx: Context, rawConfig: BridgeConfig): void {
  const config = parse(Config, rawConfig ?? {})
  const log = ctx.log.child(name)
  const timeoutMs = config.timeoutMs ?? 8000

  // ---- the server registry (M3: one console, several MediaMTX servers) --------
  //
  // The env-seeded server always exists and wins name clashes; servers
  // registered at runtime persist to a JSON file under the host identity's
  // home (the base settings.json pattern — credentials are host-side ONLY,
  // plaintext on disk, never on the wire). The ACTIVE pick persists too, so a
  // restart comes back where the operator left off.

  /** A registered server WITH its credentials (never leaves the host). */
  interface ServerEntry {
    name: string
    url: string
    username?: string
    password?: string
    token?: string
  }

  /** Trim + strip trailing slashes; null when not an absolute http(s) URL. */
  const normalizeUrl = (raw: string): string | null => {
    const trimmed = raw.trim().replace(/\/+$/, '')
    if (trimmed === '') return null
    try {
      const u = new URL(trimmed)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    } catch {
      return null
    }
    return trimmed
  }

  const seedUrl = normalizeUrl(config.serverUrl ?? '') ?? 'http://127.0.0.1:9997'
  const seedName = (config.serverName ?? '').trim() === '' ? 'default' : (config.serverName ?? '').trim()
  const seed: ServerEntry = {
    name: seedName,
    url: seedUrl,
    ...(config.username !== undefined ? { username: config.username, password: config.password ?? '' } : {}),
    ...(config.serverToken !== undefined && config.serverToken !== '' ? { token: config.serverToken } : {}),
  }

  const appHome = (ctx.get('appPaths') as { home?: string } | undefined)?.home
  const registryFile = config.serversFile
    ?? join(appHome ?? join(homedir(), '.xmedia'), 'xmedia-mtx-servers.json')

  /** Best-effort load: a corrupt registry must not stop the host booting. */
  const persisted = ((): { active?: unknown; servers?: unknown } => {
    try {
      const raw = JSON.parse(readFileSync(registryFile, 'utf8')) as unknown
      return raw !== null && typeof raw === 'object' ? raw as { active?: unknown; servers?: unknown } : {}
    } catch {
      return {}
    }
  })()

  const servers: ServerEntry[] = [seed]
  for (const item of Array.isArray(persisted.servers) ? persisted.servers : []) {
    if (item === null || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const nm = typeof raw.name === 'string' ? raw.name.trim() : ''
    const url = typeof raw.url === 'string' ? normalizeUrl(raw.url) : null
    if (nm === '' || url === null || nm === seedName) continue // env seed wins its name
    if (servers.some((s) => s.name === nm)) continue
    servers.push({
      name: nm,
      url,
      ...(typeof raw.username === 'string' && raw.username !== ''
        ? { username: raw.username, password: typeof raw.password === 'string' ? raw.password : '' }
        : {}),
      ...(typeof raw.token === 'string' && raw.token !== '' ? { token: raw.token } : {}),
    })
  }
  let activeName = typeof persisted.active === 'string' && servers.some((s) => s.name === persisted.active)
    ? persisted.active
    : seedName

  /** Last known server info, for the health payload (no probing in health). */
  let lastVersion: string | null = null

  function activeServer(): ServerEntry {
    return servers.find((s) => s.name === activeName) ?? seed
  }

  /** Bearer wins over basic: a JWT-configured server never also sends basic. */
  function authHeaderFor(srv: ServerEntry): string | null {
    if (srv.token !== undefined && srv.token !== '') return `Bearer ${srv.token}`
    if (srv.username !== undefined) return `Basic ${Buffer.from(`${srv.username}:${srv.password ?? ''}`).toString('base64')}`
    return null
  }

  /**
   * Best-effort decode of a JWT's `exp` claim (epoch seconds). NO signature
   * verification — that is the streaming server's job and needs its keys;
   * this is a UX warning so an expiring token is visible before it turns
   * into a mysterious upstream 401.
   */
  function decodeTokenExp(token: string): number | null {
    const parts = token.split('.')
    if (parts.length < 2) return null
    try {
      const json = Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')
      const obj = JSON.parse(json) as unknown
      const exp = obj !== null && typeof obj === 'object' ? (obj as { exp?: unknown }).exp : undefined
      return typeof exp === 'number' && Number.isFinite(exp) ? exp : null
    } catch {
      return null
    }
  }

  function publicView(srv: ServerEntry): ManagedServer {
    const bearer = srv.token !== undefined && srv.token !== ''
    return {
      name: srv.name,
      url: srv.url,
      auth: bearer ? 'bearer' : srv.username !== undefined ? 'basic' : 'none',
      expiresAt: bearer ? decodeTokenExp(srv.token ?? '') : null,
    }
  }

  /**
   * WRITE the next registry state first, commit to memory only after the file
   * agrees (the settings-package rule: a failed write must never leave the
   * host reporting state that was not persisted).
   */
  async function persistRegistry(nextServers: ServerEntry[], nextActive: string): Promise<void> {
    try {
      await mkdir(dirname(registryFile), { recursive: true })
      await writeFile(registryFile, JSON.stringify({ active: nextActive, servers: nextServers }, null, 2))
    } catch (e) {
      throw new RpcError(
        RpcCode.INTERNAL,
        `cannot persist the server registry at ${registryFile}: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
  }

  async function switchActive(nm: string): Promise<string> {
    if (!servers.some((s) => s.name === nm)) {
      throw new RpcError(RpcCode.NOT_FOUND, `no such server: ${nm}`, undefined, {
        messageKey: 'mediamtx.serverUnknown',
        messageParams: { name: nm },
      })
    }
    if (nm !== activeName) {
      await persistRegistry(servers, nm)
      activeName = nm
      // A different server has a different identity; do not report the old one.
      lastVersion = null
      log.info(`active MediaMTX server → ${nm}`)
    }
    return activeName
  }

  /** One HTTP call to the ACTIVE MediaMTX, whole error contract in one place. */
  async function mtx<T>(method: string, path: string, body?: unknown): Promise<T> {
    const srv = activeServer()
    const auth = authHeaderFor(srv)
    const headers: Record<string, string> = {}
    if (auth !== null) headers.authorization = auth
    if (body !== undefined) headers['content-type'] = 'application/json'
    let res: Response
    try {
      res = await fetch(`${srv.url}${path}`, {
        method,
        signal: AbortSignal.timeout(timeoutMs),
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    } catch (e) {
      throw new RpcError(RpcCode.UNAVAILABLE, `MediaMTX unreachable at ${srv.url}: ${(e as Error).message}`, undefined, {
        messageKey: 'mediamtx.unreachable',
        messageParams: { url: srv.url },
      })
    }
    const text = await res.text()
    const parsed: unknown = text === '' ? null : JSON.parse(text) as unknown
    if (!res.ok) {
      const failure = classifyUpstream(res.status, parsed)
      const code = failure.kind === 'not_found'
        ? RpcCode.NOT_FOUND
        : failure.kind === 'invalid'
          ? RpcCode.INVALID_PARAMS
          : failure.kind === 'unavailable'
            ? RpcCode.UNAVAILABLE
            : RpcCode.CONFLICT
      throw new RpcError(code, `MediaMTX: ${failure.detail}`, { status: res.status, detail: failure.detail }, {
        messageKey: 'mediamtx.upstream',
        messageParams: { status: String(res.status), detail: failure.detail },
      })
    }
    return parsed as T
  }

  // ---- local MediaMTX process supervision -----------------------------------
  // Every method above talks to WHATEVER server is active (possibly remote).
  // These two are deliberately about the LOCAL process: the acceptance page
  // needs one button that starts the MediaMTX this product ships, plus an
  // honest status light. A foreign/manual MediaMTX is detected through the API
  // probe and is never spawned again or killed by us.

  interface MtxProcessStatus {
    online: boolean
    starting: boolean
    managed: boolean
    pid: number | null
    api: string
    binary: string
    config: string
    error: string | null
  }

  const processPaths = (ctx.get('appPaths') as { root?: string } | undefined) ?? {}
  const resolveBinary = (): string => {
    if (config.binary !== undefined && config.binary !== '') return config.binary
    const candidates = [
      processPaths.root === undefined ? '' : join(processPaths.root, 'mediamtx'),
      join(homedir(), '.local', 'bin', 'mediamtx'),
      '/usr/local/bin/mediamtx',
      '/usr/bin/mediamtx',
      '/opt/homebrew/bin/mediamtx',
    ].filter((c) => c !== '')
    for (const c of candidates) if (existsSync(c)) return c
    return 'mediamtx' // PATH fallback; a miss surfaces as a start() error
  }
  const mtxBinary = resolveBinary()
  const mtxConfigFile = config.configPath !== undefined && config.configPath !== ''
    ? config.configPath
    : processPaths.root === undefined ? 'mediamtx.yml' : join(processPaths.root, 'mediamtx.yml')

  let mtxChild: ChildProcess | null = null
  let mtxStarting = false
  let mtxError: string | null = null

  const childAlive = (child: ChildProcess | null): boolean =>
    child !== null && child.exitCode === null && child.signalCode === null

  /** The API answering is the only honest liveness check for a foreign child. */
  const probeOnline = async (): Promise<boolean> => {
    try {
      const srv = activeServer()
      const auth = authHeaderFor(srv)
      const res = await fetch(`${srv.url}/v3/paths/list?itemsPerPage=1`, {
        method: 'GET',
        signal: AbortSignal.timeout(Math.min(timeoutMs, 2000)),
        headers: auth === null ? {} : { authorization: auth },
      })
      return res.ok
    } catch {
      return false
    }
  }

  const readStatus = async (): Promise<MtxProcessStatus> => {
    const online = await probeOnline()
    if (online) mtxError = null
    return {
      online,
      starting: mtxStarting,
      managed: childAlive(mtxChild),
      pid: childAlive(mtxChild) ? mtxChild?.pid ?? null : null,
      api: activeServer().url,
      binary: mtxBinary,
      config: mtxConfigFile,
      error: mtxError,
    }
  }

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

  const startProcess = async (): Promise<MtxProcessStatus> => {
    if (mtxStarting) return readStatus()
    // Already up — possibly a manual/external server. Never spawn a second one
    // on the same ports; that is exactly the confusion this button removes.
    if (await probeOnline()) return readStatus()
    if (!existsSync(mtxConfigFile)) {
      throw new RpcError(RpcCode.NOT_FOUND, `MediaMTX config not found: ${mtxConfigFile}`, undefined, {
        messageKey: 'mediamtx.configMissing',
        messageParams: { path: mtxConfigFile },
      })
    }
    mtxStarting = true
    mtxError = null
    const boot: {
      lastOutput: string
      spawnErr: string | null
      exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null
    } = { lastOutput: '', spawnErr: null, exitInfo: null }
    try {
      if (!childAlive(mtxChild)) {
        const child = spawn(mtxBinary, [mtxConfigFile], {
          ...(processPaths.root === undefined ? {} : { cwd: processPaths.root }),
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        mtxChild = child
        const relay = (chunk: Buffer): void => {
          const line = String(chunk).trimEnd()
          if (line !== '') {
            boot.lastOutput = line.split('\n').pop()?.trim() ?? boot.lastOutput
            log.debug('[mediamtx]', { line })
          }
        }
        child.stdout?.on('data', relay)
        child.stderr?.on('data', relay)
        child.on('error', (err) => {
          boot.spawnErr = err.message
          mtxError = err.message
          mtxChild = null
          log.warn('MediaMTX 进程启动失败', { error: err.message })
        })
        child.on('exit', (code, signal) => {
          boot.exitInfo = { code, signal }
          if (mtxChild === child) mtxChild = null
          log.warn('MediaMTX 进程退出', { code, signal })
          ctx.events.emit('mediamtx.process', { phase: 'exit', code, signal })
        })
        log.info('MediaMTX 已启动', { binary: mtxBinary, config: mtxConfigFile, pid: child.pid ?? null })
        ctx.events.emit('mediamtx.process', { phase: 'start', pid: child.pid ?? null })
      }
      // Wait for the API, not a fixed sleep: "spawned" does not mean the
      // HTTP/RTMP listeners are accepting connections yet.
      const waitMs = config.startTimeoutMs ?? 10000
      const deadline = Date.now() + waitMs
      while (Date.now() < deadline) {
        await sleep(200)
        if (await probeOnline()) return readStatus()
        if (boot.spawnErr !== null) {
          mtxError = `MediaMTX 启动失败 (${mtxBinary}): ${boot.spawnErr}`
          throw new RpcError(RpcCode.UNAVAILABLE, mtxError, undefined, {
            messageKey: 'mediamtx.startFailed',
            messageParams: { detail: boot.spawnErr },
          })
        }
        if (boot.exitInfo !== null) {
          const detail = boot.lastOutput !== '' ? `：${boot.lastOutput}` : ''
          mtxError = `MediaMTX 进程启动后立即退出 (code=${boot.exitInfo.code ?? 'null'}${boot.exitInfo.signal ? `, signal=${boot.exitInfo.signal}` : ''})${detail}`
          throw new RpcError(RpcCode.UNAVAILABLE, mtxError, undefined, {
            messageKey: 'mediamtx.startExited',
            messageParams: { detail: boot.lastOutput || String(boot.exitInfo.code ?? 'unknown') },
          })
        }
      }
      mtxError = `MediaMTX API 在 ${waitMs}ms 内未响应: ${activeServer().url}`
      throw new RpcError(RpcCode.UNAVAILABLE, mtxError, undefined, {
        messageKey: 'mediamtx.startTimeout',
        messageParams: { url: activeServer().url },
      })
    } finally {
      mtxStarting = false
    }
  }

  /** The flat global config (122 keys upstream; we pass it through as a dict). */
  const globalConfig = (): Promise<Record<string, unknown>> =>
    mtx<Record<string, unknown>>('GET', '/v3/config/global/get')

  const str = (cfg: Record<string, unknown>, key: string): string | undefined =>
    typeof cfg[key] === 'string' ? (cfg[key] as string) : undefined

  async function deriveEndpoints(): Promise<Endpoints> {
    const serverUrl = activeServer().url
    const cfg = await globalConfig()
    // MediaMTX keeps the ADDRESS defaults even for disabled servers (observed
    // on v1.21: `webrtc: no` still reports webrtcAddress ":8889"), so the
    // enable flag — not the address — decides whether an endpoint exists. An
    // absent flag (older servers) counts as enabled: the address governs.
    const on = (key: string): boolean => cfg[key] !== false
    return {
      api: serverUrl,
      webrtc: on('webrtc') ? addressToUrl(str(cfg, 'webrtcAddress'), serverUrl) : null,
      hls: on('hls') ? addressToUrl(str(cfg, 'hlsAddress'), serverUrl) : null,
      rtsp: on('rtsp') ? addressToUrl(str(cfg, 'rtspAddress'), serverUrl, 'rtsp') : null,
      rtmp: on('rtmp') ? addressToUrl(str(cfg, 'rtmpAddress'), serverUrl, 'rtmp') : null,
      srt: on('srt') ? addressToUrl(str(cfg, 'srtAddress'), serverUrl, 'srt') : null,
      metrics: on('metrics') ? addressToUrl(str(cfg, 'metricsAddress'), serverUrl) : null,
      playback: on('playback') ? addressToUrl(str(cfg, 'playbackAddress'), serverUrl) : null,
    }
  }

  // Operator-deleted paths that MediaMTX may briefly retain as unready all_others
  // runtime entries (e.g. while hlsAlwaysRemux keeps the muxer alive).
  const dismissedPaths = new Set<string>()

  async function deletePath(pathName: string): Promise<void> {
    let configNotFound: RpcError | null = null
    try {
      await mtx('DELETE', `/v3/config/paths/delete/${encodeURIComponent(pathName)}`)
    } catch (e) {
      // Dynamic all_others paths have no dedicated config entry (MediaMTX answers 404).
      if (e instanceof RpcError && e.code === RpcCode.NOT_FOUND) {
        configNotFound = e
      } else {
        throw e
      }
    }
    let kicked = 0
    try {
      const sessions = await listSessions(SESSION_KINDS)
      for (const s of sessions) {
        if (s.path !== pathName) continue
        const route = SESSION_KICK_ROUTE[s.kind]
        if (route !== null) {
          await mtx('POST', `${route}${encodeURIComponent(s.id)}`).catch(() => undefined)
          kicked += 1
        }
      }
    } catch { /* best-effort */ }
    if (configNotFound !== null && kicked === 0) {
      // Only treat a missing config entry as OK when a dynamic runtime path
      // actually exists (all_others); deleting an already-gone path must still
      // surface MediaMTX's NOT_FOUND error contract.
      try {
        await mtx('GET', `/v3/paths/get/${encodeURIComponent(pathName)}`)
      } catch {
        throw configNotFound
      }
    }
    dismissedPaths.add(pathName)
    log.info(`path deleted: ${pathName}`)
  }

  /** Runtime paths + the config's record flags, merged into PathRows. */
  async function listPaths(): Promise<PathRow[]> {
    interface Page { items?: unknown[] }
    const [runtime, confRes] = await Promise.all([
      mtx<Page>('GET', '/v3/paths/list?itemsPerPage=500'),
      mtx<Page>('GET', '/v3/config/paths/list?itemsPerPage=500').catch(() => ({ items: [] })),
    ])
    const confFacts = new Map<string, { record: boolean; source?: string }>()
    for (const item of confRes.items ?? []) {
      if (item !== null && typeof item === 'object') {
        const c = item as Record<string, unknown>
        if (typeof c.name === 'string') {
          confFacts.set(c.name, {
            record: c.record === true,
            ...(typeof c.source === 'string' ? { source: c.source } : {}),
          })
        }
      }
    }
    const rows: PathRow[] = []
    for (const item of runtime.items ?? []) {
      const raw = item as { name?: string; confName?: string } | null
      const pathName = raw?.name ?? ''
      const confName = typeof raw?.confName === 'string' ? raw.confName : ''
      const conf = confFacts.get(pathName)
        ?? (confName !== '' ? confFacts.get(confName) : undefined)
        ?? { record: false }
      const row = toPathRow(item, conf)
      if (row !== null) {
        const hasDedicatedConfig = confFacts.has(row.name)
        if (row.ready || hasDedicatedConfig) {
          dismissedPaths.delete(row.name)
        } else if (row.readers === 0 && (dismissedPaths.has(row.name) || row.confName === 'all_others')) {
          continue
        }
        rows.push(row)
      }
    }
    return rows
  }

  async function listSessions(kinds: readonly SessionKind[]): Promise<SessionRow[]> {
    interface Page { items?: unknown[] }
    const results = await Promise.all(kinds.map(async (kind): Promise<SessionRow[]> => {
      try {
        const page = await mtx<Page>('GET', `${SESSION_LIST_ROUTE[kind]}?itemsPerPage=500`)
        return (page.items ?? []).map((item) => toSessionRow(kind, item)).filter((r): r is SessionRow => r !== null)
      } catch {
        // A kind whose server is disabled answers 404 — not an error worth
        // surfacing when the caller asked for "everything".
        return []
      }
    }))
    return results.flat()
  }

  // ---- control plane ----------------------------------------------------------

  ctx.api.register({
    name: 'mediamtx.status',
    description: '本地 MediaMTX 服务状态：API 是否响应、进程 PID、二进制/配置路径与最近错误（探测活动服务器，不代理任何字节）',
    params: z.object({}),
    result: MtxStatusResultS,
    handler: async () => ({ status: await readStatus() }),
  })

  ctx.api.register({
    name: 'mediamtx.start',
    description: '按需启动本地 MediaMTX：先探测 API，已在运行则什么都不做；否则拉起本产品自带的进程并等待 API 就绪',
    mutates: true,
    params: z.object({}),
    result: MtxStatusResultS,
    handler: async () => ({ status: await startProcess() }),
  })

  ctx.api.register({
    name: 'mediamtx.info',
    description: 'MediaMTX 服务器身份(/v3/info:版本与启动时间)与 API 地址',
    params: z.object({}),
    result: ServerInfoS1,
    handler: async () => {
      const info = await mtx<{ version: string; started: string }>('GET', '/v3/info')
      lastVersion = info.version
      return { info: { version: info.version, started: info.started, apiBase: activeServer().url } }
    },
  })

  ctx.api.register({
    name: 'mediamtx.endpoints',
    description: '浏览器该连哪里:从全局配置推导 webrtc(WHEP)/hls/rtsp/rtmp/srt/metrics/playback 的绝对地址',
    params: z.object({}),
    result: EndpointsS1,
    handler: async () => ({ endpoints: await deriveEndpoints() }),
  })

  ctx.api.register({
    name: 'mediamtx.paths.list',
    description: '流路径列表(归一化:就绪态/源/观看者/码率/轨道/录制开关)',
    params: z.object({}),
    result: PathRowsS,
    handler: async () => ({ paths: await listPaths() }),
  })

  ctx.api.register({
    name: 'mediamtx.paths.get',
    description: '单个流路径详情',
    params: z.object({ name: z.string().min(1).required() }),
    result: PathRowS1,
    handler: async (p) => {
      const raw = await mtx<unknown>('GET', `/v3/paths/get/${encodeURIComponent(p.name)}`)
      const row = toPathRow(raw, { record: false })
      if (row === null) throw new RpcError(RpcCode.INTERNAL, 'unexpected path shape from MediaMTX')
      return { path: row }
    },
  })

  ctx.api.register({
    name: 'mediamtx.config.paths.add',
    description: '新建路径;给 source 即拉流源(如 rtsp:// 摄像头),留空则等待推流(publisher)',
    mutates: true,
    params: z.object({
      name: z.string().min(1).max(200).required(),
      source: z.string().max(2000).description('static source URL; omit for a publish-point'),
      record: z.boolean(),
    }),
    result: OkS,
    handler: async (p) => {
      const body: Record<string, unknown> = {}
      if (p.source !== undefined && p.source.trim() !== '') body.source = p.source.trim()
      if (p.record !== undefined) body.record = p.record
      await mtx('POST', `/v3/config/paths/add/${encodeURIComponent(p.name)}`, body)
      log.info(`path added: ${p.name}${body.source !== undefined ? ` ← ${String(body.source)}` : ' (publisher)'}`)
      return OK
    },
  })

  ctx.api.register({
    name: 'mediamtx.config.paths.patch',
    description: '改路径配置(source/record 的子集补丁)',
    mutates: true,
    params: z.object({
      name: z.string().min(1).required(),
      source: z.string().max(2000),
      record: z.boolean(),
    }),
    result: OkS,
    handler: async (p) => {
      const body: Record<string, unknown> = {}
      if (p.source !== undefined) body.source = p.source.trim()
      if (p.record !== undefined) body.record = p.record
      await mtx('PATCH', `/v3/config/paths/patch/${encodeURIComponent(p.name)}`, body)
      return OK
    },
  })

  ctx.api.register({
    name: 'mediamtx.config.paths.delete',
    description: '删除路径',
    mutates: true,
    params: z.object({ name: z.string().min(1).required() }),
    result: OkS,
    handler: async (p) => {
      await deletePath(p.name)
      return OK
    },
  })

  ctx.api.register({
    name: 'mediamtx.config.global.get',
    description: '全局配置原样(122 键平面字典;只读审阅用)',
    params: z.object({}),
    result: z.object({ config: z.dict(z.any()).required() }),
    handler: async () => ({ config: await globalConfig() }),
  })

  ctx.api.register({
    name: 'mediamtx.config.global.patch',
    description: '全局配置子集补丁(小心:改监听地址等会立即生效)',
    mutates: true,
    params: z.object({ values: z.dict(z.any()).required() }),
    result: OkS,
    handler: async (p) => {
      await mtx('PATCH', '/v3/config/global/patch', p.values)
      log.warn('global config patched', { keys: Object.keys(p.values) })
      return OK
    },
  })

  ctx.api.register({
    name: 'mediamtx.config.pathDefaults.get',
    description: '路径默认配置(/v3/config/pathdefaults/get，含录制分段与保留时长)',
    params: z.object({}),
    result: z.object({ config: z.dict(z.any()).required() }),
    handler: async () => ({ config: await mtx<Record<string, unknown>>('GET', '/v3/config/pathdefaults/get') }),
  })

  ctx.api.register({
    name: 'mediamtx.config.pathDefaults.patch',
    description: '修改路径默认配置(如 recordDeleteAfter / recordSegmentDuration)',
    mutates: true,
    params: z.object({ values: z.dict(z.any()).required() }),
    result: OkS,
    handler: async (p) => {
      await mtx('PATCH', '/v3/config/pathdefaults/patch', p.values)
      log.info('pathDefaults patched', { keys: Object.keys(p.values) })
      return OK
    },
  })

  ctx.api.register({
    name: 'mediamtx.sessions.list',
    description: '会话列表(八种协议归一化);省略 kind 则聚合全部(被禁用的协议静默跳过)',
    params: z.object({ kind: kindS }),
    result: SessionsS,
    handler: async (p) => ({
      sessions: await listSessions(p.kind !== undefined ? [p.kind as SessionKind] : SESSION_KINDS),
    }),
  })

  ctx.api.register({
    name: 'mediamtx.sessions.kick',
    description: '踢掉一个会话(全部 8 种协议均可踢，含 rtmp 发布者；踢掉发布者会中断该路推流)',
    mutates: true,
    params: z.object({
      kind: kindS.required(),
      id: z.string().min(1).required(),
    }),
    result: OkS,
    handler: async (p) => {
      const route = SESSION_KICK_ROUTE[p.kind as SessionKind]
      if (route === null) {
        throw new RpcError(RpcCode.INVALID_PARAMS, `${p.kind} sessions cannot be kicked`, undefined, {
          messageKey: 'mediamtx.notKickable',
          messageParams: { kind: String(p.kind) },
        })
      }
      await mtx('POST', `${route}${encodeURIComponent(p.id)}`)
      return OK
    },
  })

  ctx.api.register({
    name: 'mediamtx.metrics',
    description: 'Prometheus 指标摘要(就绪/未就绪路径数、观看者、每路径进出字节)',
    params: z.object({}),
    handler: async (): Promise<MetricsSummary> => {
      const endpoints = await deriveEndpoints()
      if (endpoints.metrics === null) {
        throw RpcError.unavailable('metrics are disabled on this MediaMTX server', undefined, {
          messageKey: 'mediamtx.noMetrics',
        })
      }
      let text: string
      try {
        const auth = authHeaderFor(activeServer())
        const res = await fetch(`${endpoints.metrics}/metrics`, {
          signal: AbortSignal.timeout(timeoutMs),
          ...(auth !== null ? { headers: { authorization: auth } } : {}),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        text = await res.text()
      } catch (e) {
        throw new RpcError(RpcCode.UNAVAILABLE, `metrics unreachable: ${(e as Error).message}`, undefined, {
          messageKey: 'mediamtx.unreachable',
          messageParams: { url: `${endpoints.metrics}/metrics` },
        })
      }
      return parseMetrics(text)
    },
  })

  ctx.api.register({
    name: 'mediamtx.recordings.list',
    description: '有录像的路径与天粒度概要',
    params: z.object({}),
    handler: async (): Promise<{ recordings: unknown[] }> => {
      interface Page { items?: unknown[] }
      const page = await mtx<Page>('GET', '/v3/recordings/list?itemsPerPage=500')
      return { recordings: (page.items ?? []).map(toRecordingRow).filter((r) => r !== null) }
    },
  })

  ctx.api.register({
    name: 'mediamtx.recordings.get',
    description: '一个路径的录像天/段明细',
    params: z.object({ name: z.string().min(1).required() }),
    handler: async (p): Promise<{ recording: unknown }> => {
      const raw = await mtx<unknown>('GET', `/v3/recordings/get/${encodeURIComponent(p.name)}`)
      const row = toRecordingRow(raw)
      if (row === null) throw new RpcError(RpcCode.INTERNAL, 'unexpected recording shape from MediaMTX')
      return { recording: row }
    },
  })

  // MediaMTX exposes only per-segment deletion (DELETE
  // /v3/recordings/segments/delete?path=&start=). "Delete everything" is an
  // aggregation of that primitive over every recorded path/segment. The
  // explicit `confirm` literal keeps an accidental RPC from wiping a disk;
  // an optional `path` allows targeted cleanup. Per-segment failures are
  // counted (not thrown) so one busy/already-gone file cannot abort the rest.
  ctx.api.register({
    name: 'mediamtx.recordings.deleteAll',
    description: '一键删除所有录像段（不可恢复；按段逐个聚合 MediaMTX 原语）',
    params: z.object({
      confirm: z.const(true).required().description('must be true — destructive operation'),
      path: z.string().description('仅清理指定 path 的录像（可选）'),
    }),
    result: z.object({
      paths: z.number().required(),
      segments: z.number().required(),
      deleted: z.number().required(),
      failed: z.number().required(),
    }),
    handler: async (p): Promise<{ paths: number; segments: number; deleted: number; failed: number }> => {
      interface Page { items?: Array<{ name?: unknown }> }
      const page = await mtx<Page>('GET', '/v3/recordings/list?itemsPerPage=500')
      const names = (page.items ?? [])
        .map((it) => it?.name)
        .filter((n): n is string => typeof n === 'string' && n.length > 0 && (p.path === undefined || n === p.path))
      let segments = 0
      let deleted = 0
      let failed = 0
      for (const pathName of names) {
        interface Rec { segments?: Array<{ start?: unknown }> }
        const rec = await mtx<Rec>('GET', `/v3/recordings/get/${encodeURIComponent(pathName)}`)
        const starts = (rec.segments ?? [])
          .map((seg) => seg?.start)
          .filter((s): s is string => typeof s === 'string' && s.length > 0)
        segments += starts.length
        for (const start of starts) {
          try {
            const query = new URLSearchParams({ path: pathName, start })
            await mtx('DELETE', `/v3/recordings/segments/delete?${query.toString()}`)
            deleted += 1
          } catch {
            // A segment can vanish (another cleanup) or be mid-write. Report
            // it in `failed` instead of aborting the whole sweep.
            failed += 1
          }
        }
      }
      // MediaMTX's segment delete API only unlinks files it still indexes and
      // leaves empty per-path subdirectories (and orphaned recordings from
      // disabled/removed paths) behind on disk. For a local MediaMTX server,
      // clean up .DS_Store, stale orphaned recording files (>5s old so active
      // recordings are never touched), and empty subdirectories.
      try {
        const roots = await discoverLocalRecordingRoots()
        const staleCutoffMs = Date.now() - 5000
        const pruneRecordingDir = async (dir: string, removeSelf: boolean): Promise<boolean> => {
          let entries
          try {
            entries = await readdir(dir, { withFileTypes: true })
          } catch {
            return false
          }
          let remaining = 0
          for (const entry of entries) {
            const full = join(dir, entry.name)
            if (entry.isDirectory()) {
              const removed = await pruneRecordingDir(full, true)
              if (!removed) remaining += 1
            } else if (entry.isFile() && entry.name === '.DS_Store') {
              try {
                await unlink(full)
              } catch {
                remaining += 1
              }
            } else if (removeSelf && entry.isFile() && /\.(mp4|fmp4|ts)$/i.test(entry.name)) {
              try {
                const st = await stat(full)
                if (st.mtimeMs < staleCutoffMs) {
                  await unlink(full)
                  segments += 1
                  deleted += 1
                } else {
                  remaining += 1
                }
              } catch {
                remaining += 1
              }
            } else {
              remaining += 1
            }
          }
          if (remaining === 0 && removeSelf) {
            try {
              await rmdir(dir)
              return true
            } catch {
              return false
            }
          }
          return remaining === 0
        }

        for (const root of roots) {
          if (!existsSync(root)) continue
          if (p.path !== undefined && p.path !== '') {
            const target = resolve(root, p.path)
            if (target.startsWith(`${root}/`)) {
              await pruneRecordingDir(target, true)
            }
          } else {
            await pruneRecordingDir(root, false)
          }
        }
      } catch { /* best-effort local directory cleanup */ }
      return { paths: names.length, segments, deleted, failed }
    },
  })

  const isLocalActiveServer = (): boolean => {
    try {
      const host = new URL(activeServer().url).hostname
      return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
    } catch {
      return false
    }
  }

  const discoverLocalRecordingRoots = async (): Promise<string[]> => {
    if (!isLocalActiveServer()) return []
    const baseDirs = new Set<string>([
      dirname(mtxConfigFile),
      process.cwd(),
    ])
    try {
      const lsofOut = await new Promise<string>((res) => {
        execFile('lsof', ['-a', '-d', 'cwd', '-Fn', '-c', 'mediamtx'], { timeout: 2000 }, (err, stdout) => {
          res(err ? '' : String(stdout))
        })
      })
      for (const line of lsofOut.split('\n')) {
        if (line.startsWith('n/')) {
          const dir = line.slice(1).trim()
          if (dir !== '') baseDirs.add(dir)
        }
      }
    } catch { /* best-effort cwd discovery */ }
    const rootSet = new Set<string>()
    for (const base of baseDirs) {
      rootSet.add(resolve(base, 'recordings'))
    }
    try {
      const defaults = await mtx<Record<string, unknown>>('GET', '/v3/config/pathdefaults/get')
      if (typeof defaults.recordPath === 'string' && defaults.recordPath.trim() !== '') {
        const prefix = defaults.recordPath.split('%')[0]?.replace(/\/+$/, '') ?? ''
        if (prefix !== '' && prefix !== '.') {
          if (isAbsolute(prefix)) {
            rootSet.add(resolve(prefix))
          } else {
            for (const base of baseDirs) {
              rootSet.add(resolve(base, prefix))
            }
          }
        }
      }
    } catch { /* best-effort recordPath discovery */ }
    return Array.from(rootSet)
  }

  ctx.api.register({
    name: 'mediamtx.recordings.stats',
    description: '统计本地 MediaMTX 录像目录总占用字节、文件数与子目录数',
    params: z.object({}),
    result: z.object({
      local: z.boolean().required(),
      roots: z.array(z.string()).required(),
      files: z.number().required(),
      dirs: z.number().required(),
      bytes: z.number().required(),
    }),
    handler: async () => {
      const local = isLocalActiveServer()
      if (!local) return { local: false, roots: [], files: 0, dirs: 0, bytes: 0 }
      const roots = (await discoverLocalRecordingRoots()).filter((r) => existsSync(r))
      let files = 0
      let dirs = 0
      let bytes = 0
      const walk = async (dir: string, depth: number): Promise<void> => {
        let entries
        try {
          entries = await readdir(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const entry of entries) {
          const full = join(dir, entry.name)
          if (entry.isDirectory()) {
            if (depth === 0) dirs += 1
            await walk(full, depth + 1)
          } else if (entry.isFile() && /\.(mp4|fmp4|ts)$/i.test(entry.name)) {
            try {
              const st = await stat(full)
              files += 1
              bytes += st.size
            } catch { /* ignore */ }
          }
        }
      }
      for (const r of roots) await walk(r, 0)
      return { local: true, roots, files, dirs, bytes }
    },
  })

  // ---- ingest groups (multi-channel synchronized recording) ------------------
  interface IngestGroup {
    name: string
    paths: string[]
  }
  const ingestGroupsFile = join(dirname(registryFile), 'xmedia-ingest-groups.json')
  const IngestGroupS = z.object({
    name: z.string().required(),
    paths: z.array(z.string()).required(),
  })

  const loadIngestGroups = (): IngestGroup[] => {
    try {
      const raw = JSON.parse(readFileSync(ingestGroupsFile, 'utf8')) as unknown
      if (!Array.isArray(raw)) return []
      const out: IngestGroup[] = []
      for (const item of raw) {
        if (item === null || typeof item !== 'object') continue
        const rec = item as { name?: unknown; paths?: unknown }
        const nm = typeof rec.name === 'string' ? rec.name.trim() : ''
        const paths = Array.isArray(rec.paths)
          ? Array.from(new Set(rec.paths.filter((p): p is string => typeof p === 'string').map((p) => p.trim()).filter((p) => p !== '')))
          : []
        if (nm !== '' && paths.length > 0 && !out.some((g) => g.name === nm)) {
          out.push({ name: nm, paths })
        }
      }
      return out
    } catch {
      return []
    }
  }

  const ingestGroups: IngestGroup[] = loadIngestGroups()

  const persistIngestGroups = async (next: IngestGroup[]): Promise<void> => {
    try {
      await mkdir(dirname(ingestGroupsFile), { recursive: true })
      await writeFile(ingestGroupsFile, JSON.stringify(next, null, 2))
    } catch (e) {
      throw new RpcError(
        RpcCode.INTERNAL,
        `cannot persist ingest groups at ${ingestGroupsFile}: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
  }

  ctx.api.register({
    name: 'mediamtx.ingest.groups.list',
    description: '列出所有多通道收录编组',
    params: z.object({}),
    result: z.object({ groups: z.array(IngestGroupS).required() }),
    handler: async () => ({ groups: ingestGroups }),
  })

  ctx.api.register({
    name: 'mediamtx.ingest.groups.save',
    description: '新建或更新一个收录编组（组名 + 路径列表）',
    mutates: true,
    params: z.object({
      name: z.string().min(1).max(64).required(),
      paths: z.array(z.string().min(1)).required(),
    }),
    result: z.object({ group: IngestGroupS.required() }),
    handler: async (p) => {
      const nm = p.name.trim()
      const paths = Array.from(new Set((p.paths as string[]).map((s) => s.trim()).filter((s) => s !== '')))
      if (nm === '' || paths.length === 0) {
        throw new RpcError(RpcCode.INVALID_PARAMS, 'group name and at least one path are required')
      }
      const group: IngestGroup = { name: nm, paths }
      const idx = ingestGroups.findIndex((g) => g.name === nm)
      const next = idx >= 0 ? ingestGroups.map((g, i) => (i === idx ? group : g)) : [...ingestGroups, group]
      await persistIngestGroups(next)
      ingestGroups.length = 0
      ingestGroups.push(...next)
      log.info(`ingest group saved: ${nm} (${paths.join(', ')})`)
      return { group }
    },
  })

  ctx.api.register({
    name: 'mediamtx.ingest.groups.delete',
    description: '删除一个收录编组',
    mutates: true,
    params: z.object({ name: z.string().min(1).required() }),
    result: OkS,
    handler: async (p) => {
      const next = ingestGroups.filter((g) => g.name !== p.name)
      if (next.length === ingestGroups.length) {
        throw new RpcError(RpcCode.NOT_FOUND, `no such ingest group: ${p.name}`)
      }
      await persistIngestGroups(next)
      ingestGroups.length = 0
      ingestGroups.push(...next)
      log.info(`ingest group deleted: ${p.name}`)
      return OK
    },
  })

  ctx.api.register({
    name: 'mediamtx.ingest.group.toggleRecord',
    description: '一键同步开启或关闭指定收录编组内所有路径的录制开关',
    mutates: true,
    params: z.object({
      name: z.string().min(1).required(),
      record: z.boolean().required(),
    }),
    result: z.object({
      name: z.string().required(),
      record: z.boolean().required(),
      updated: z.array(z.string()).required(),
      failed: z.array(z.object({ path: z.string().required(), error: z.string().required() })).required(),
    }),
    handler: async (p) => {
      const group = ingestGroups.find((g) => g.name === p.name)
      if (!group) {
        throw new RpcError(RpcCode.NOT_FOUND, `no such ingest group: ${p.name}`)
      }
      const updated: string[] = []
      const failed: Array<{ path: string; error: string }> = []
      await Promise.all(group.paths.map(async (pathName) => {
        try {
          await mtx('PATCH', `/v3/config/paths/patch/${encodeURIComponent(pathName)}`, { record: p.record })
          updated.push(pathName)
        } catch (e) {
          if (e instanceof RpcError && e.code === RpcCode.NOT_FOUND) {
            try {
              await mtx('POST', `/v3/config/paths/add/${encodeURIComponent(pathName)}`, { record: p.record })
              updated.push(pathName)
              return
            } catch (e2) {
              failed.push({ path: pathName, error: e2 instanceof Error ? e2.message : String(e2) })
              return
            }
          }
          failed.push({ path: pathName, error: e instanceof Error ? e.message : String(e) })
        }
      }))
      log.info(`ingest group record=${p.record}: ${p.name} (ok=${updated.length}, fail=${failed.length})`)
      return { name: p.name, record: p.record, updated, failed }
    },
  })

  ctx.api.register({
    name: 'mediamtx.playback.list',
    description: '一个路径的可回放窗口(playback 服务器 /list,origin 已改写为浏览器可达地址)',
    params: z.object({
      name: z.string().min(1).required(),
      start: z.string().description('RFC3339 下界(可选)'),
      end: z.string().description('RFC3339 上界(可选)'),
    }),
    result: z.object({ entries: z.array(PlaybackEntryS).required() }),
    handler: async (p): Promise<{ entries: PlaybackEntry[] }> => {
      const eps = await deriveEndpoints()
      if (eps.playback === null) {
        throw new RpcError(
          RpcCode.UNAVAILABLE,
          'playback server disabled upstream — set `playback: yes` in mediamtx.yml',
          undefined,
          { messageKey: 'mediamtx.playbackDisabled' },
        )
      }
      const query = new URLSearchParams({ path: p.name })
      if (p.start !== undefined) query.set('start', p.start)
      if (p.end !== undefined) query.set('end', p.end)
      let res: Response
      try {
        const auth = authHeaderFor(activeServer())
        res = await fetch(`${eps.playback}/list?${query.toString()}`, {
          signal: AbortSignal.timeout(timeoutMs),
          ...(auth !== null ? { headers: { authorization: auth } } : {}),
        })
      } catch (e) {
        throw new RpcError(
          RpcCode.UNAVAILABLE,
          `playback server unreachable at ${eps.playback} — set \`playback: yes\` in mediamtx.yml (${(e as Error).message})`,
          undefined,
          { messageKey: 'mediamtx.playbackUnreachable', messageParams: { url: eps.playback } },
        )
      }
      const text = await res.text()
      const parsed: unknown = text === '' ? null : JSON.parse(text) as unknown
      if (!res.ok) {
        const failure = classifyUpstream(res.status, parsed)
        // An empty range is a NORMAL state, not an error: upstream answers 404
        // "no segments found", and 400 "lstat …: no such file or directory"
        // for a path that has never recorded. Both mean: nothing to play yet.
        if (failure.kind === 'not_found' || /no such file|no segments/i.test(failure.detail)) {
          return { entries: [] }
        }
        throw new RpcError(
          failure.kind === 'invalid' ? RpcCode.INVALID_PARAMS : RpcCode.CONFLICT,
          `MediaMTX playback: ${failure.detail}`,
          { status: res.status, detail: failure.detail },
          { messageKey: 'mediamtx.upstream', messageParams: { status: String(res.status), detail: failure.detail } },
        )
      }
      const entries = parsePlaybackList(parsed)
      for (const entry of entries) {
        // Upstream builds the /get URL from the request Host IT saw (the
        // host's view, often 127.0.0.1) — swap in the origin the browser uses.
        if (entry.url !== '') entry.url = rewriteOrigin(entry.url, eps.playback) ?? entry.url
      }
      return { entries }
    },
  })

  ctx.api.register({
    name: 'mediamtx.servers.list',
    description: '托管的 MediaMTX 服务器注册表(名称/地址/认证方式——凭据不过线)与当前活动服务器',
    params: z.object({}),
    result: ServersListS,
    handler: async () => ({ servers: servers.map(publicView), active: activeName }),
  })

  ctx.api.register({
    name: 'mediamtx.servers.add',
    description: '登记一个 MediaMTX 服务器(凭据只存宿主侧文件,永不出线;token 优先于 basic)',
    mutates: true,
    params: z.object({
      name: z.string().min(1).max(64).required().description('unique registry name'),
      url: z.string().min(1).max(2000).required().description('API base, e.g. http://192.168.1.10:9997'),
      username: z.string().max(200).description('basic-auth user'),
      password: z.string().max(200).description('basic-auth password'),
      token: z.string().max(4000).description('static bearer/JWT; takes precedence over basic'),
    }),
    result: ManagedServerS1,
    handler: async (p) => {
      const nm = p.name.trim()
      if (nm === '') {
        throw new RpcError(RpcCode.INVALID_PARAMS, 'server name must not be blank', undefined, {
          messageKey: 'mediamtx.serverBadName',
        })
      }
      const url = normalizeUrl(p.url)
      if (url === null) {
        throw new RpcError(RpcCode.INVALID_PARAMS, `not an absolute http(s) URL: ${p.url}`, undefined, {
          messageKey: 'mediamtx.serverBadUrl',
          messageParams: { url: p.url },
        })
      }
      if (servers.some((srv) => srv.name === nm)) {
        throw new RpcError(RpcCode.INVALID_PARAMS, `server already registered: ${nm}`, undefined, {
          messageKey: 'mediamtx.serverExists',
          messageParams: { name: nm },
        })
      }
      const entry: ServerEntry = {
        name: nm,
        url,
        ...(p.username !== undefined && p.username !== '' ? { username: p.username, password: p.password ?? '' } : {}),
        ...(p.token !== undefined && p.token !== '' ? { token: p.token } : {}),
      }
      const next = [...servers, entry]
      await persistRegistry(next, activeName) // write first, commit after
      servers.length = 0
      servers.push(...next)
      log.info(`server registered: ${nm} → ${url}`)
      return { server: publicView(entry) }
    },
  })

  ctx.api.register({
    name: 'mediamtx.servers.update',
    description: '就地更新一个已登记的服务器(轮换 token/改地址,免「切走-移除-重登记」):给出的字段替换、省略的字段保持、空字符串凭据=清除;活动服务器也可更新',
    mutates: true,
    params: z.object({
      name: z.string().min(1).required().description('which registered server to update'),
      url: z.string().max(2000).description('new API base; omit to keep'),
      username: z.string().max(200).description('basic-auth user; empty string clears basic auth'),
      password: z.string().max(200),
      token: z.string().max(4000).description('new bearer/JWT; empty string clears the token'),
    }),
    result: ManagedServerS1,
    handler: async (p) => {
      const idx = servers.findIndex((srv) => srv.name === p.name)
      if (idx < 0) {
        throw new RpcError(RpcCode.NOT_FOUND, `no such server: ${p.name}`, undefined, {
          messageKey: 'mediamtx.serverUnknown',
          messageParams: { name: p.name },
        })
      }
      const cur = servers[idx]!
      let url = cur.url
      if (p.url !== undefined) {
        const normalized = normalizeUrl(p.url)
        if (normalized === null) {
          throw new RpcError(RpcCode.INVALID_PARAMS, `not an absolute http(s) URL: ${p.url}`, undefined, {
            messageKey: 'mediamtx.serverBadUrl',
            messageParams: { url: p.url },
          })
        }
        url = normalized
      }
      // Field rules: OMITTED keeps, '' clears a credential, anything else sets.
      const nextEntry: ServerEntry = { name: cur.name, url }
      if (p.username !== undefined) {
        if (p.username !== '') {
          nextEntry.username = p.username
          nextEntry.password = p.password ?? cur.password ?? ''
        }
      } else if (cur.username !== undefined) {
        nextEntry.username = cur.username
        if (cur.password !== undefined) nextEntry.password = cur.password
      }
      if (p.password !== undefined && p.password !== '' && nextEntry.username !== undefined) {
        nextEntry.password = p.password
      }
      if (p.token !== undefined) {
        if (p.token !== '') nextEntry.token = p.token
      } else if (cur.token !== undefined) {
        nextEntry.token = cur.token
      }
      const next = [...servers]
      next[idx] = nextEntry
      await persistRegistry(next, activeName) // write first, commit after
      servers.length = 0
      servers.push(...next)
      // A new url on the ACTIVE server means a new identity: forget its version.
      if (url !== cur.url && p.name === activeName) lastVersion = null
      log.info(`server updated: ${p.name}${url !== cur.url ? ` → ${url}` : ''}`)
      return { server: publicView(nextEntry) }
    },
  })

  ctx.api.register({
    name: 'mediamtx.servers.remove',
    description: '移除一个已登记的服务器(活动服务器不可移除——先切走)',
    mutates: true,
    params: z.object({ name: z.string().min(1).required() }),
    result: OkS,
    handler: async (p) => {
      if (!servers.some((srv) => srv.name === p.name)) {
        throw new RpcError(RpcCode.NOT_FOUND, `no such server: ${p.name}`, undefined, {
          messageKey: 'mediamtx.serverUnknown',
          messageParams: { name: p.name },
        })
      }
      if (p.name === activeName) {
        throw new RpcError(RpcCode.CONFLICT, `cannot remove the ACTIVE server: ${p.name} — switch away first`, undefined, {
          messageKey: 'mediamtx.serverActive',
          messageParams: { name: p.name },
        })
      }
      const next = servers.filter((srv) => srv.name !== p.name)
      await persistRegistry(next, activeName)
      servers.length = 0
      servers.push(...next)
      log.info(`server removed: ${p.name}`)
      return OK
    },
  })

  ctx.api.register({
    name: 'mediamtx.servers.switch',
    description: '切换活动服务器:其后每个方法都路由到它(面板应刷新各自的视图)',
    mutates: true,
    params: z.object({ name: z.string().min(1).required() }),
    result: ServerActiveS,
    handler: async (p) => ({ active: await switchActive(p.name) }),
  })

  // ---- dual-operator shared replay playlist (SimplyLive-style) -----------------
  const replayPlaylistFile = join(dirname(registryFile), 'xmedia-replay-playlist.json')
  const replayPlaylist = new ReplayPlaylistStore(replayPlaylistFile, (state) => {
    ctx.events.emit('mediamtx.replay.playlist', { playlist: state })
  })
  const replayPlayout = new ReplayPlayoutRouter({
    getXmedia: () => ctx.get('xmedia') as XmediaPlayoutEngine | undefined,
    onStatus: (status) => {
      ctx.events.emit('mediamtx.replay.playout', { playout: status })
    },
  })
  const visionComposite = new VisionCompositeRouter({
    getXmedia: () => ctx.get('xmedia') as XmediaMixerEngine | undefined,
    onStatus: (status) => {
      ctx.events.emit('mediamtx.mixer.status', { mixer: status })
    },
  })
  const funAsrBridge = new FunAsrBridgeManager(
    (ev) => {
      ctx.events.emit('mediamtx.asr.result', ev)
    },
    () => ctx.get('xmedia') as XmediaAsrEngine | undefined,
  )
  const unsubMixerXmediaEvent = ctx.events.on('xmedia.event', (payload: unknown) => {
    if (payload && typeof payload === 'object') {
      const ev = payload as Record<string, unknown>
      visionComposite.handlePublishEvent(ev)
      replayPlayout.handlePublishEvent(ev)
      funAsrBridge.handlePublishEvent(ev)
    }
  })
  const unsubMixerXmediaPublish = ctx.events.on('xmedia.publish', (payload: unknown) => {
    if (payload && typeof payload === 'object') {
      const ev = payload as Record<string, unknown>
      visionComposite.handlePublishEvent(ev)
      replayPlayout.handlePublishEvent(ev)
      funAsrBridge.handlePublishEvent(ev)
    }
  })

  const ReplayTransitionS = z.union([z.const('cut'), z.const('dissolve')])
  const ReplayStatusS = z.union([z.const('QUEUED'), z.const('ON_AIR_LOCKED'), z.const('PLAYED')])
  const ReplayItemS = z.object({
    id: z.string().required(),
    title: z.string().required(),
    path: z.string().required(),
    angleLabel: z.string().required(),
    startIso: z.string(),
    startMs: z.number().required(),
    durationSec: z.number().required(),
    speed: z.number().required(),
    transition: ReplayTransitionS.required(),
    transitionMs: z.number().required(),
    tag: z.string().required(),
    url: z.string(),
    status: ReplayStatusS.required(),
    addedBy: z.string().required(),
    updatedAt: z.string().required(),
  })
  const ReplayPlaylistStateS = z.object({
    revision: z.number().required(),
    playing: z.boolean().required(),
    activeItemId: NullableStringS,
    loopPlaylist: z.boolean().required(),
    items: z.array(ReplayItemS).required(),
    updatedAt: z.string().required(),
  })
  const ReplayPlaylistResultS = z.object({ playlist: ReplayPlaylistStateS.required() })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.get',
    description: '获取慢动作回放台双操作员共享播单的当前状态与版本号',
    params: z.object({}),
    result: ReplayPlaylistResultS,
    handler: async () => ({ playlist: replayPlaylist.getState() }),
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.add',
    description: '向共享回放播单追加或热插队（insertAfterActive）一个慢放片段',
    mutates: true,
    params: z.object({
      title: z.string().max(120),
      path: z.string().min(1).max(200).required(),
      angleLabel: z.string().max(64),
      startIso: z.string().max(64),
      startMs: z.number(),
      durationSec: z.number(),
      speed: z.number(),
      transition: ReplayTransitionS,
      transitionMs: z.number(),
      tag: z.string().max(64),
      url: z.string().max(2000),
      addedBy: z.string().max(64),
      insertAfterActive: z.boolean(),
    }),
    result: z.object({
      playlist: ReplayPlaylistStateS.required(),
      item: ReplayItemS.required(),
    }),
    handler: async (p) => {
      const { state, item } = await replayPlaylist.addItem(p)
      return { playlist: state, item }
    },
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.update',
    description: '修改共享播单中待播片段的倍速、时长、转场或标题（ON_AIR_LOCKED 正在播出的片段受锁保护，禁止修改）',
    mutates: true,
    params: z.object({
      id: z.string().min(1).required(),
      title: z.string().max(120),
      path: z.string().min(1).max(200),
      angleLabel: z.string().max(64),
      startIso: z.string().max(64),
      startMs: z.number(),
      durationSec: z.number(),
      speed: z.number(),
      transition: ReplayTransitionS,
      transitionMs: z.number(),
      tag: z.string().max(64),
      url: z.string().max(2000),
    }),
    result: z.object({
      playlist: ReplayPlaylistStateS.required(),
      item: ReplayItemS.required(),
    }),
    handler: async (p) => {
      const { id, ...patch } = p
      const { state, item } = await replayPlaylist.updateItem(id, patch)
      return { playlist: state, item }
    },
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.remove',
    description: '从共享播单删除指定片段（ON_AIR_LOCKED 正在播出的片段受锁保护，禁止删除）',
    mutates: true,
    params: z.object({ id: z.string().min(1).required() }),
    result: ReplayPlaylistResultS,
    handler: async (p) => ({ playlist: (await replayPlaylist.removeItem(p.id)).state }),
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.reorder',
    description: '重排共享播单顺序（支持操作员 B 在播出期间热调整后续片段顺序）',
    mutates: true,
    params: z.object({ orderedIds: z.array(z.string().min(1)).required() }),
    result: ReplayPlaylistResultS,
    handler: async (p) => ({ playlist: (await replayPlaylist.reorder(p.orderedIds as string[])).state }),
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.play',
    description: '启动共享播单播出并将当前项加锁为 ON_AIR_LOCKED',
    mutates: true,
    params: z.object({
      itemId: z.string().min(1),
      loopPlaylist: z.boolean(),
    }),
    result: z.object({
      playlist: ReplayPlaylistStateS.required(),
      activeItem: z.union([ReplayItemS, z.const(null)]),
    }),
    handler: async (p) => {
      const { state, activeItem } = await replayPlaylist.play(p.itemId, p.loopPlaylist)
      return { playlist: state, activeItem }
    },
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.next',
    description: '预读下一条：结束当前 ON_AIR_LOCKED 片段并自动切入列表中的下一条（实时响应操作员 B 热插队）',
    mutates: true,
    params: z.object({}),
    result: z.object({
      playlist: ReplayPlaylistStateS.required(),
      activeItem: z.union([ReplayItemS, z.const(null)]),
    }),
    handler: async () => {
      const { state, activeItem } = await replayPlaylist.next()
      return { playlist: state, activeItem }
    },
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.stop',
    description: '停止共享播单播出并释放 ON_AIR_LOCKED 锁',
    mutates: true,
    params: z.object({}),
    result: ReplayPlaylistResultS,
    handler: async () => ({ playlist: (await replayPlaylist.stop()).state }),
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.clear',
    description: '清理共享播单中的已播/待播或全部片段（播出中禁止清空全部）',
    mutates: true,
    params: z.object({
      mode: z.union([z.const('played'), z.const('queued'), z.const('all')]),
    }),
    result: ReplayPlaylistResultS,
    handler: async (p) => ({ playlist: (await replayPlaylist.clear(p.mode)).state }),
  })

  const ReplayPlayoutPhaseS = z.union([
    z.const('idle'),
    z.const('running'),
    z.const('done'),
    z.const('stopped'),
    z.const('error'),
  ])
  const ReplayPlayoutStatusS = z.object({
    jobId: NullableStringS,
    phase: ReplayPlayoutPhaseS.required(),
    targetPath: z.string().required(),
    rtmpUrl: z.string().required(),
    itemCount: z.number().required(),
    totalDurationSec: z.number().required(),
    pid: NullableNumberS,
    startedAt: NullableStringS,
    endedAt: NullableStringS,
    error: NullableStringS,
    engine: z.union([z.const('xmedia-kit'), z.const('ffmpeg-cli'), z.const(null)]),
  })
  const ReplayPlayoutResultS = z.object({ playout: ReplayPlayoutStatusS.required() })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.push',
    description: '服务端播单级连续推播：优先由原生 xmedia-kit C++ 引擎执行（setpts 慢放变速与 xfade 叠化转场），引擎离线时自动回退 FFmpeg CLI（默认推入 pgm-replay）',
    mutates: true,
    params: z.object({
      targetPath: z.string().max(120),
      mode: z.union([z.const('queued'), z.const('all')]),
      itemIds: z.array(z.string().min(1)),
      width: z.number().min(320).max(3840),
      height: z.number().min(180).max(2160),
      fps: z.number().min(15).max(60),
      videoBitrateKbps: z.number().min(500).max(50000),
    }),
    result: ReplayPlayoutResultS,
    handler: async (p) => {
      const eps = await deriveEndpoints()
      if (eps.rtmp === null) {
        throw new RpcError(RpcCode.UNAVAILABLE, 'MediaMTX RTMP 服务未启用，无法推播播单')
      }
      const targetPath = (p.targetPath ?? 'pgm-replay').replace(/^\/+/, '').trim() || 'pgm-replay'
      const state = replayPlaylist.getState()
      let selected = state.items
      if (Array.isArray(p.itemIds) && p.itemIds.length > 0) {
        const set = new Set(p.itemIds as string[])
        selected = state.items.filter((it) => set.has(it.id))
      } else if ((p.mode ?? 'queued') === 'queued') {
        const pending = state.items.filter((it) => it.status !== 'PLAYED')
        selected = pending.length > 0 ? pending : state.items
      }
      const rtmpUrl = `${eps.rtmp.replace(/\/+$/, '')}/${encodeURIComponent(targetPath)}`
      const playout = await replayPlayout.start(selected, {
        playbackBase: eps.playback,
        rtmpUrl,
        targetPath,
        ...(p.width !== undefined ? { width: p.width } : {}),
        ...(p.height !== undefined ? { height: p.height } : {}),
        ...(p.fps !== undefined ? { fps: p.fps } : {}),
        ...(p.videoBitrateKbps !== undefined ? { videoBitrateKbps: p.videoBitrateKbps } : {}),
      })
      log.info(`replay playlist playout started → ${targetPath} (${playout.itemCount} items, ${playout.totalDurationSec}s, engine=${playout.engine ?? 'unknown'})`)
      return { playout }
    },
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.pushStatus',
    description: '查询服务端播单连续推播任务状态',
    params: z.object({}),
    result: ReplayPlayoutResultS,
    handler: async () => ({ playout: await replayPlayout.syncStatus() }),
  })

  ctx.api.register({
    name: 'mediamtx.replay.playlist.pushStop',
    description: '停止正在运行的播单连续推播进程',
    mutates: true,
    params: z.object({}),
    result: ReplayPlayoutResultS,
    handler: async () => ({ playout: await replayPlayout.stop() }),
  })

  // ---- multi-input vision mixer composite push (xmedia-kit C++ → FFmpeg CLI fallback) ----
  const VisionCompositeStatusS = z.object({
    jobId: NullableStringS,
    phase: z.union([z.const('idle'), z.const('running'), z.const('stopped'), z.const('error')]).required(),
    outputPath: z.string().required(),
    rtmpUrl: z.string().required(),
    inputs: z.array(z.string()).required(),
    pid: NullableNumberS,
    startedAt: NullableStringS,
    endedAt: NullableStringS,
    error: NullableStringS,
    engine: z.union([z.const('xmedia-kit'), z.const('ffmpeg-cli'), z.const(null)]),
  })
  const VisionCompositeResultS = z.object({ mixer: VisionCompositeStatusS.required() })

  ctx.api.register({
    name: 'mediamtx.mixer.start',
    description: '多机位导播合成推流：优先由原生 xmedia-kit C++ 引擎拉取 1–4 路 MediaMTX RTSP 流经 filter_complex 合成推流，引擎离线时自动回退 FFmpeg CLI',
    mutates: true,
    params: z.object({
      inputs: z.array(z.string().min(1)).required(),
      filterComplex: z.string().min(1).required(),
      outputPath: z.string().max(120),
      fps: z.number().min(15).max(60),
      videoBitrateKbps: z.number().min(500).max(50000),
      includeAudio: z.boolean(),
    }),
    result: VisionCompositeResultS,
    handler: async (p) => {
      const eps = await deriveEndpoints()
      if (eps.rtmp === null) {
        throw new RpcError(RpcCode.UNAVAILABLE, 'MediaMTX RTMP 服务未启用，无法启动合成推流')
      }
      if (eps.rtsp === null) {
        throw new RpcError(RpcCode.UNAVAILABLE, 'MediaMTX RTSP 服务未启用，无法拉取多机位输入流')
      }
      const rtspBase = eps.rtsp.replace(/\/+$/, '')
      const inputUrls = (p.inputs as string[]).map((raw) => {
        const trimmed = raw.trim()
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed
        return `${rtspBase}/${encodeURIComponent(trimmed.replace(/^\/+/, ''))}`
      })
      const outputPath = (p.outputPath ?? 'pgm-live').replace(/^\/+/, '').trim() || 'pgm-live'
      const rtmpUrl = `${eps.rtmp.replace(/\/+$/, '')}/${encodeURIComponent(outputPath)}`
      const mixer = await visionComposite.start({
        inputUrls,
        filterComplex: p.filterComplex,
        outputPath,
        rtmpUrl,
        ...(p.fps !== undefined ? { fps: p.fps } : {}),
        ...(p.videoBitrateKbps !== undefined ? { videoBitrateKbps: p.videoBitrateKbps } : {}),
        ...(p.includeAudio !== undefined ? { includeAudio: p.includeAudio } : {}),
      })
      log.info(`vision mixer composite started → ${outputPath} (${inputUrls.length} inputs)`)
      return { mixer }
    },
  })

  ctx.api.register({
    name: 'mediamtx.mixer.status',
    description: '查询多机位导播合成推流任务状态',
    params: z.object({}),
    result: VisionCompositeResultS,
    handler: async () => ({ mixer: await visionComposite.syncStatus() }),
  })

  ctx.api.register({
    name: 'mediamtx.mixer.stop',
    description: '停止正在运行的多机位导播合成推流进程',
    mutates: true,
    params: z.object({}),
    result: VisionCompositeResultS,
    handler: async () => ({ mixer: await visionComposite.stop() }),
  })

  // ---- offline open-source ASR (whisper.cpp CLI + FunASR endpoint probe) ----
  ctx.api.register({
    name: 'mediamtx.asr.status',
    description: '探测本地开源 ASR 引擎（ffmpeg / whisper-cli 可执行文件与默认 FunASR WebSocket 地址）',
    params: z.object({}),
    result: z.object({
      ffmpegBinary: NullableStringS,
      whisperBinary: NullableStringS,
      defaultFunAsrWsUrl: z.string().required(),
    }),
    handler: async () => probeAsrCapabilities(),
  })

  ctx.api.register({
    name: 'mediamtx.asr.transcribe',
    description: '提取 16kHz 单声道音频（优先原生 xmedia-kit C++ 引擎，离线时回退 FFmpeg CLI）并调用开源 whisper.cpp (whisper-cli) 离线转写音视频文件',
    mutates: false,
    params: z.object({
      input: z.string().min(1).required(),
      modelPath: z.string().min(1).required(),
      language: z.string().max(16),
      binaryPath: z.string().max(500),
      threads: z.number().min(1).max(64),
    }),
    result: z.object({
      cues: z.array(z.object({
        startSec: z.number().required(),
        endSec: z.number().required(),
        text: z.string().required(),
      })).required(),
      elapsedMs: z.number().required(),
      engine: z.union([z.const('xmedia-kit'), z.const('ffmpeg-cli')]).required(),
    }),
    handler: async (p) => {
      try {
        const result = await transcribeWithWhisperCli(p.input, {
          modelPath: p.modelPath,
          xmedia: ctx.get('xmedia') as XmediaAsrEngine | undefined,
          ...(p.language !== undefined ? { language: p.language } : {}),
          ...(p.binaryPath !== undefined ? { binaryPath: p.binaryPath } : {}),
          ...(p.threads !== undefined ? { threads: p.threads } : {}),
        })
        ctx.events.emit('mediamtx.asr.result', { input: p.input, cues: result.cues, elapsedMs: result.elapsedMs, engine: result.engine })
        return result
      } catch (e) {
        throw new RpcError(
          RpcCode.UNAVAILABLE,
          `whisper.cpp 离线转写失败: ${e instanceof Error ? e.message : String(e)}`,
        )
      }
    },
  })

  const FunAsrBridgeStatusS = z.object({
    running: z.boolean().required(),
    sourcePath: z.string().required(),
    wsUrl: z.string().required(),
    pid: NullableNumberS,
    error: NullableStringS,
    engine: z.union([z.const('xmedia-kit'), z.const('ffmpeg-cli'), z.const(null)]),
  })

  ctx.api.register({
    name: 'mediamtx.asr.stream.start',
    description: '启动宿主侧实时抽音（优先原生 xmedia-kit C++ 引擎，离线时回退 FFmpeg CLI，输出 16kHz PCM）并推送至 FunASR 2pass WebSocket，实时返回字幕事件',
    mutates: true,
    params: z.object({
      sourcePath: z.string().min(1).required(),
      wsUrl: z.string().max(300),
    }),
    result: z.object({ asr: FunAsrBridgeStatusS.required() }),
    handler: async (p) => {
      const eps = await deriveEndpoints()
      if (eps.rtsp === null) {
        throw new RpcError(RpcCode.UNAVAILABLE, 'MediaMTX RTSP 服务未启用，无法实时拉取音轨推送至 FunASR')
      }
      const trimmed = p.sourcePath.trim()
      const inputUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
        ? trimmed
        : `${eps.rtsp.replace(/\/+$/, '')}/${encodeURIComponent(trimmed.replace(/^\/+/, ''))}`
      try {
        const asr = await funAsrBridge.start({
          inputUrl,
          sourcePath: trimmed,
          ...(p.wsUrl !== undefined ? { wsUrl: p.wsUrl } : {}),
        })
        return { asr }
      } catch (e) {
        throw new RpcError(
          RpcCode.UNAVAILABLE,
          `FunASR 实时字幕流启动失败: ${e instanceof Error ? e.message : String(e)}`,
        )
      }
    },
  })

  ctx.api.register({
    name: 'mediamtx.asr.stream.status',
    description: '查询宿主侧 FunASR 实时字幕音频桥接进程状态',
    params: z.object({}),
    result: z.object({ asr: FunAsrBridgeStatusS.required() }),
    handler: async () => ({ asr: funAsrBridge.getStatus() }),
  })

  ctx.api.register({
    name: 'mediamtx.asr.stream.stop',
    description: '停止宿主侧 FunASR 实时字幕音频桥接进程',
    mutates: true,
    params: z.object({}),
    result: z.object({ asr: FunAsrBridgeStatusS.required() }),
    handler: async () => ({ asr: await funAsrBridge.stop() }),
  })

  // ---- agent tools -------------------------------------------------------------

  ctx.tools.register({
    name: 'mediamtx.status',
    mutates: false,
    description: 'Check the local MediaMTX service: is its API answering, is the process owned by this host, and what binary/config would be started.',
    execute: async () => readStatus(),
  })

  ctx.tools.register({
    name: 'mediamtx.start',
    mutates: true,
    description: 'Start the local MediaMTX service on demand. Idempotent: reports the current state when it is already running.',
    execute: async () => startProcess(),
  })

  ctx.tools.register({
    name: 'mediamtx.info',
    mutates: false,
    description: 'MediaMTX server identity: version, start time, API base.',
    execute: async () => (await mtx<{ version: string; started: string }>('GET', '/v3/info')),
  })

  ctx.tools.register({
    name: 'mediamtx.endpoints',
    mutates: false,
    description: 'Where a viewer connects: absolute webrtc(WHEP)/hls/rtsp/rtmp/srt/metrics/playback URLs derived from the server config.',
    execute: async () => deriveEndpoints(),
  })

  ctx.tools.register({
    name: 'mediamtx.paths.list',
    mutates: false,
    description: 'List stream paths with normalized runtime state: ready, source, readers, tracks, byte counters.',
    execute: async () => listPaths(),
  })

  ctx.tools.register({
    name: 'mediamtx.path.add',
    mutates: true,
    description: 'Create a stream path. Give `source` (e.g. an rtsp:// camera URL) to make the server PULL it; omit source to create a publish-point that waits for a live push. This is how a camera goes on air.',
    params: z.object({
      name: z.string().min(1).max(200).description('path name, e.g. cam3').required(),
      source: z.string().max(2000).description('static source URL; omit for a publish-point'),
      record: z.boolean().description('record this path to disk'),
    }),
    execute: async (args) => {
      const body: Record<string, unknown> = {}
      if (args.source !== undefined) body.source = String(args.source)
      if (args.record !== undefined) body.record = args.record === true
      await mtx('POST', `/v3/config/paths/add/${encodeURIComponent(String(args.name))}`, body)
      return { ok: true, name: String(args.name) }
    },
  })

  ctx.tools.register({
    name: 'mediamtx.path.delete',
    mutates: true,
    description: 'Delete a stream path.',
    params: z.object({ name: z.string().min(1).required() }),
    execute: async (args) => {
      await deletePath(String(args.name))
      return { ok: true, name: String(args.name) }
    },
  })

  ctx.tools.register({
    name: 'mediamtx.sessions.kick',
    mutates: true,
    description: 'Kick one viewer/publisher session by protocol kind and id (all eight protocols including rtmp; ids come from the sessions panel).',
    params: z.object({
      kind: z.string().description('rtsp|rtsps|rtmp|rtmps|hls|webrtc|srt|moq (all kickable; kicking rtmp stops that publish)').required(),
      id: z.string().required(),
    }),
    execute: async (args) => {
      const kind = String(args.kind) as SessionKind
      const route = SESSION_KICK_ROUTE[kind]
      if (route === undefined || route === null) throw new RpcError(RpcCode.INVALID_PARAMS, `${kind} sessions cannot be kicked`)
      await mtx('POST', `${route}${encodeURIComponent(String(args.id))}`)
      return { ok: true }
    },
  })

  ctx.tools.register({
    name: 'mediamtx.servers.list',
    mutates: false,
    description: 'List the managed MediaMTX servers (name, api url, auth kind — never credentials) and which one is ACTIVE. Every other tool routes to the active one.',
    execute: async () => ({ servers: servers.map(publicView), active: activeName }),
  })

  ctx.tools.register({
    name: 'mediamtx.servers.switch',
    mutates: true,
    description: 'Switch which managed MediaMTX server the console talks to (names come from mediamtx.servers.list). Registration/removal of servers is operator-only RPC, not a tool: credentials are not model input.',
    params: z.object({ name: z.string().min(1).required() }),
    execute: async (args) => ({ active: await switchActive(String(args.name)) }),
  })

  // ---- manifest + health --------------------------------------------------------

  ctx.capabilities.register({
    id: 'mediamtx',
    title: 'MediaMTX 桥',
    description: 'MediaMTX v3 API 的宿主侧代理:路径/配置/会话/指标/录像归一化,凭据不出宿主;媒体流由浏览器直连 WHEP/HLS',
    api: [...API_METHODS],
    tools: [...TOOL_NAMES],
    events: ['mediamtx.process', 'mediamtx.replay.playlist', 'mediamtx.replay.playout', 'mediamtx.mixer.status', 'mediamtx.asr.result'],
  })

  ctx.api.health(() => ({
    mediamtx: {
      server: activeServer().url,
      name: activeName,
      registered: servers.length,
      version: lastVersion,
      // Synchronous facts only: health must never probe the network.
      local: {
        binary: mtxBinary,
        config: mtxConfigFile,
        managed: childAlive(mtxChild),
        pid: childAlive(mtxChild) ? mtxChild?.pid ?? null : null,
      },
    },
  }))

  if (config.autoStart) {
    void startProcess().catch((e: unknown) => log.warn('MediaMTX 自动启动失败', { error: e instanceof Error ? e.message : String(e) }))
  }
  ctx.effect(() => () => {
    unsubMixerXmediaEvent()
    unsubMixerXmediaPublish()
    replayPlayout.dispose()
    visionComposite.dispose()
    funAsrBridge.dispose()
    if (childAlive(mtxChild)) mtxChild?.kill('SIGTERM')
    mtxChild = null
  }, `${name}: mediamtx process`)

  log.info(`MediaMTX API 桥 → ${activeServer().url}(注册表 ${servers.length} 台,活动:${activeName};${registryFile})`)
}
