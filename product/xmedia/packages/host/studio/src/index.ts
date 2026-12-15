// @xmedia/host-studio — the capability that owns the Xmedia Studio web app
// (single source of truth Python stdlib server under product/xmedia/studio/).
//
// Boundary (the base's one layering rule, applied to this slice):
//   * the Studio serves ITS OWN editor UI + REST API on its own loopback
//     port; the browser talks to it DIRECTLY, like it talks to MediaMTX.
//     The host never proxies studio bytes — no data-plane routes here.
//   * control plane: process supervision (spawn / start / stop / restart /
//     ring-buffered stderr logs / events), deployment seams (bake binary env,
//     shared LLM config with drift detection, projects root metadata scan),
//     and the state/url surface the workbench UI links to.
//
// The child is a LONG-RUNNING `python3 studio.py --serve --home` process —
// an HTTP server, NOT the engine line protocol, so this capability spawns it
// directly instead of using @mediabase/engine-client (which would impose a
// tab-line FIFO the Studio does not speak). Supervision policy still lives in
// the product: auto-restart with a cap, manual-stop suppression, ctx.effect
// cleanup — the same shape the engine capability applies.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { RpcCode, RpcError } from '@mediabase/rpc'
import { parse, z, type Schema } from '@mediabase/schema'
import type {} from '@mediabase/api'
import type {} from '@mediabase/log'
import type {} from '@mediabase/settings'
import type {} from '@mediabase/tools'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Xmedia Studio web-app facade (the supervised Python server). */
    'xmedia-studio': XmediaStudioService
  }
}

export interface StudioLogEntry {
  ts: number
  line: string
}

export interface StudioProjectSummary {
  name: string
  title: string
  scenes: number
  duration: number
  updatedAt: number
  hasHtml: boolean
  url: string
}

export interface StudioProjectsResult {
  root: string
  total: number
  projects: StudioProjectSummary[]
}

export interface XmediaStudioState {
  running: boolean
  pid: number | null
  /** Loopback URL the browser opens: http://127.0.0.1:<port>/ */
  url: string
  port: number
  restarts: number
  script: string
  python: string
  uptimeMs: number | null
  manualStopped: boolean
  bakeBinary: string
  bakeAvailable: boolean
  llmModel: string
  llmConfigured: boolean
  llmSynced: boolean
}

export interface XmediaStudioService {
  state(): XmediaStudioState
  url(): string
  start(): Promise<XmediaStudioState>
  stop(): XmediaStudioState
  restart(): Promise<XmediaStudioState>
  logs(limit?: number): StudioLogEntry[]
  projects(limit?: number): StudioProjectsResult
}

export const name = 'xmedia-studio'

export const inject = ['api', 'capabilities', 'settings', 'tools', 'log'] as const

export interface XmediaStudioConfig {
  /** Interpreter for the Studio server. */
  pythonBin: string
  /** studio.py path (single source of truth under product/xmedia/studio/). */
  scriptPath: string
  /** Loopback port the Studio binds (default 8120). */
  port: number
  /** Serve the Home (project-management) page at `/`, not a single contract. */
  homeMode: boolean
  /** Absolute path handed to the Studio as XMEDIA_BAKE_BIN — its export and
   *  storyboard-frame features shell out to the bake CLI. Empty = the
   *  Studio's own bake_bin() seam (env > product sibling probe). */
  bakeBinary: string
  /** 模型设置公用宿主配置：经 XMEDIA_LLM_ENDPOINT/API_KEY/MODEL 下发给 Studio
   *  子进程。空字段不下发，Studio 走自身三级回退（内存 → 环境变量 → llm.json）；
   *  模型名不再内置 DeepSeek 默认。 */
  llmEndpoint: string
  llmApiKey: string
  llmModel: string
  autoStart: boolean
  autoRestart: boolean
  maxRestarts: number
  restartDelayMs: number
}

export const Config: Schema<XmediaStudioConfig, XmediaStudioConfig> = z.object({
  pythonBin: z.string().default('python3').description('运行 Studio 服务器的解释器'),
  scriptPath: z.string().default('')
    .description('studio.py 路径;空 = 组合层的 appPaths 默认(随产品分发)'),
  port: z.number().default(8120).description('Studio 绑定的 loopback 端口(仅 127.0.0.1)'),
  homeMode: z.boolean().default(true).description('以 --home 启动:/ 为项目管理页'),
  bakeBinary: z.string().default('')
    .description('烘焙 CLI 绝对路径,经 XMEDIA_BAKE_BIN 传给 Studio(导出/分镜帧);空 = Studio 自身 bake_bin 接缝'),
  llmEndpoint: z.string().default('')
    .description('模型端点(模型设置公用宿主配置,经 XMEDIA_LLM_ENDPOINT 下发);空 = Studio 自身回退链'),
  llmApiKey: z.string().default('')
    .description('模型密钥(公用宿主配置,经 XMEDIA_LLM_API_KEY 下发);空 = Studio 自身回退链'),
  llmModel: z.string().default('')
    .description('模型名(公用宿主配置,经 XMEDIA_LLM_MODEL 下发);不内置默认,未配置由 Studio 明确报错'),
  autoStart: z.boolean().default(true).description('宿主启动时拉起 Studio'),
  autoRestart: z.boolean().default(true).description('Studio 进程退出后自动重启'),
  maxRestarts: z.number().default(3).description('重启次数上限'),
  restartDelayMs: z.number().default(500).description('重启延迟(ms)'),
})

/** Control-plane methods this capability registers (kept in one place for the manifest). */
export const API_NAMES = [
  'xmedia.studio.state',
  'xmedia.studio.url',
  'xmedia.studio.start',
  'xmedia.studio.stop',
  'xmedia.studio.restart',
  'xmedia.studio.logs',
  'xmedia.studio.projects',
] as const

/** Tools exposed to the agent / MCP bridge (same verbs, one declaration). */
export const TOOL_NAMES = [
  'xmedia.studio.state',
  'xmedia.studio.url',
  'xmedia.studio.start',
  'xmedia.studio.stop',
  'xmedia.studio.restart',
  'xmedia.studio.logs',
  'xmedia.studio.projects',
] as const

const MAX_LOG_ENTRIES = 200

const StateParamsS = z.object({})
const LogsParamsS = z.object({
  limit: z.number().min(1).max(MAX_LOG_ENTRIES).default(80)
    .description('返回最近日志条数(默认 80，最大 200)'),
})
const ProjectsParamsS = z.object({
  limit: z.number().min(1).max(100).default(30)
    .description('返回最近项目数量(默认 30，最大 100)'),
})

interface SharedModelSnapshot {
  XMEDIA_LLM_ENDPOINT: string
  XMEDIA_LLM_API_KEY: string
  XMEDIA_LLM_MODEL: string
}

const execFileAsync = promisify(execFile)

function isAlive(child: ChildProcess | null): boolean {
  return child !== null && child.exitCode === null && child.signalCode === null
}

function modelsEqual(a: SharedModelSnapshot, b: SharedModelSnapshot): boolean {
  return a.XMEDIA_LLM_ENDPOINT === b.XMEDIA_LLM_ENDPOINT
    && a.XMEDIA_LLM_API_KEY === b.XMEDIA_LLM_API_KEY
    && a.XMEDIA_LLM_MODEL === b.XMEDIA_LLM_MODEL
}

/** Strictly identify whether a process command line belongs to Xmedia Studio.
 *  Used before reclaiming an occupied port so non-Studio processes are never killed. */
export function isStudioProcessCommand(command: string, scriptPath = ''): boolean {
  const cmd = command.trim()
  if (cmd === '') return false
  const normCmd = cmd.replace(/\\/g, '/')
  const hasPython = /(?:^|[\s/])python(?:\d+(?:\.\d+)?)?(?=$|[\s'"])/i.test(normCmd)
  if (!hasPython) return false
  const normScript = scriptPath.trim().replace(/\\/g, '/')
  if (normScript !== '' && normCmd.includes(normScript)) return true
  const hasStudioScript = /(?:^|[\s/'"])studio\.py(?=$|[\s'"])/i.test(normCmd)
  if (!hasStudioScript) return false
  return /(?:^|\s)--serve(?=\s|$)/.test(normCmd) || normCmd.includes('product/xmedia/studio')
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function listListeningPids(port: number): Promise<number[]> {
  if (process.platform === 'win32') return []
  try {
    const { stdout } = await execFileAsync(
      'lsof',
      ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'],
      { timeout: 2000 },
    )
    const pids = new Set<number>()
    for (const line of stdout.split(/\r?\n/)) {
      const pid = Number.parseInt(line.trim(), 10)
      if (Number.isInteger(pid) && pid > 0) pids.add(pid)
    }
    return [...pids]
  } catch {
    return []
  }
}

async function readProcessCommand(pid: number): Promise<string> {
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'command=', '-p', String(pid)], { timeout: 2000 })
    return stdout.trim()
  } catch {
    return ''
  }
}

async function terminateStalePid(pid: number, timeoutMs = 1500): Promise<boolean> {
  try {
    process.kill(pid, 'SIGTERM')
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'ESRCH'
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true
    await sleep(100)
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ESRCH') return true
    return false
  }
  await sleep(200)
  return !isPidAlive(pid)
}

async function reclaimStaleStudioPort(
  port: number,
  scriptPath: string,
  ignorePids: Set<number>,
  pushLog: (line: string) => void,
  log: { warn: (msg: string, meta?: Record<string, unknown>) => void },
): Promise<void> {
  const pids = await listListeningPids(port)
  for (const pid of pids) {
    if (ignorePids.has(pid)) continue
    const cmd = await readProcessCommand(pid)
    if (!isStudioProcessCommand(cmd, scriptPath)) {
      pushLog(`[host] port ${port} is occupied by non-studio process (pid=${pid}), skipping kill`)
      log.warn('Studio 端口被非 Studio 进程占用，跳过清理', { port, pid, command: cmd || 'unknown' })
      continue
    }
    const killed = await terminateStalePid(pid)
    if (killed) {
      pushLog(`[host] reclaimed port ${port} from stale studio process (pid=${pid})`)
      log.warn('已清理占用 Studio 端口的残留 Studio 进程', { port, pid })
    } else {
      pushLog(`[host] failed to terminate stale studio process (pid=${pid}) on port ${port}`)
      log.warn('清理残留 Studio 进程失败', { port, pid })
    }
  }
}

function resolveProjectsRoot(): string {
  const envRoot = process.env.XMEDIA_STUDIO_PROJECTS?.trim()
  if (envRoot) return envRoot
  return join(homedir(), '.xmedia', 'projects')
}

export function scanStudioProjects(baseUrl: string, limit = 30): StudioProjectsResult {
  const root = resolveProjectsRoot()
  if (!existsSync(root)) return { root, total: 0, projects: [] }
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return { root, total: 0, projects: [] }
  }
  const summaries: StudioProjectSummary[] = []
  for (const name of entries) {
    if (name.startsWith('.')) continue
    const dir = join(root, name)
    let dirStat
    try {
      dirStat = statSync(dir)
    } catch {
      continue
    }
    if (!dirStat.isDirectory()) continue
    const specFile = join(dir, 'spec.json')
    if (!existsSync(specFile)) continue
    let title = name
    let scenes = 0
    let duration = 0
    let updatedAt = dirStat.mtimeMs
    try {
      const specStat = statSync(specFile)
      if (specStat.mtimeMs > updatedAt) updatedAt = specStat.mtimeMs
      const parsed = JSON.parse(readFileSync(specFile, 'utf8')) as {
        composition?: { title?: string; id?: string }
        scenes?: Array<{ duration?: number }>
      }
      const candidateTitle = parsed.composition?.title?.trim() || parsed.composition?.id?.trim()
      if (candidateTitle) title = candidateTitle
      if (Array.isArray(parsed.scenes)) {
        scenes = parsed.scenes.length
        for (const s of parsed.scenes) {
          if (typeof s?.duration === 'number' && Number.isFinite(s.duration) && s.duration > 0) {
            duration += s.duration
          }
        }
      }
    } catch {
      // Malformed spec.json still surfaces as a project entry with defaults
    }
    const hasHtml = existsSync(join(dir, 'index.html')) || existsSync(join(dir, 'contract.html'))
    const sep = baseUrl.includes('?') ? '&' : '?'
    summaries.push({
      name,
      title,
      scenes,
      duration: Math.round(duration * 10) / 10,
      updatedAt: Math.round(updatedAt),
      hasHtml,
      url: `${baseUrl}${sep}project=${encodeURIComponent(name)}`,
    })
  }
  summaries.sort((a, b) => b.updatedAt - a.updatedAt)
  return {
    root,
    total: summaries.length,
    projects: summaries.slice(0, limit),
  }
}

export function apply(ctx: Context, rawConfig: XmediaStudioConfig): void {
  const config = parse(Config, rawConfig)
  const log = ctx.log.child(name)
  const disposers: Array<() => void> = []
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const logRing: StudioLogEntry[] = []

  let child: ChildProcess | null = null
  let startedAt: number | null = null
  let restarts = 0
  let disposed = false
  let starting = false
  let manualStopped = false
  let launchedModel: SharedModelSnapshot = {
    XMEDIA_LLM_ENDPOINT: config.llmEndpoint,
    XMEDIA_LLM_API_KEY: config.llmApiKey,
    XMEDIA_LLM_MODEL: config.llmModel,
  }

  function pushLog(line: string): void {
    const trimmed = line.trimEnd()
    if (trimmed === '') return
    logRing.push({ ts: Date.now(), line: trimmed })
    if (logRing.length > MAX_LOG_ENTRIES) {
      logRing.splice(0, logRing.length - MAX_LOG_ENTRIES)
    }
  }

  function resolveBakeBinary(): string {
    if (config.bakeBinary !== '') return config.bakeBinary
    const appRoot = (ctx.get('appPaths') as { root?: string } | undefined)?.root
    if (!appRoot) return ''
    return process.platform === 'darwin'
      ? `${appRoot}engine/build/xmedia-bake.app/Contents/MacOS/xmedia-bake`
      : `${appRoot}engine/build/xmedia-bake`
  }

  /** Studio 模型设置公用 xmedia 模型：与 @mediabase/agent 的 resolveLLM 同序——
   *  settings llm.*（设置面板 / Copilot「模型配置」）覆盖行级环境值
   *  （LLM_BASE/LLM_KEY/LLM_MODEL）；两者皆空的字段不下发——Studio 保持
   *  自身三级回退；读取失败不阻断启动。 */
  async function resolveSharedModel(): Promise<SharedModelSnapshot> {
    const shared: SharedModelSnapshot = {
      XMEDIA_LLM_ENDPOINT: '',
      XMEDIA_LLM_API_KEY: '',
      XMEDIA_LLM_MODEL: '',
    }
    try {
      const [base, key, model] = await Promise.all([
        ctx.settings.get('llm.base'), ctx.settings.get('llm.key'), ctx.settings.get('llm.model'),
      ])
      const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
      const rawBase = s(base) || config.llmEndpoint
      const rawKey = s(key) || config.llmApiKey
      const rawModel = s(model) || config.llmModel
      // Studio's Python LLM client speaks HTTP OpenAI-compatible endpoints, not
      // Host `cli://` schemes: translate `cli://opencode` to OpenCode's public
      // HTTP inference endpoint, and strip other `cli://` schemes so Studio
      // falls back to its own local CLI probe instead of failing on `cli://`.
      const lowerBase = rawBase.toLowerCase()
      if (lowerBase === 'cli://opencode' || lowerBase === 'cli://opencode/') {
        shared.XMEDIA_LLM_ENDPOINT = ['https', '://opencode.ai/inference/v1'].join('')
      } else if (lowerBase.startsWith('cli://')) {
        shared.XMEDIA_LLM_ENDPOINT = ''
      } else {
        shared.XMEDIA_LLM_ENDPOINT = rawBase
      }
      shared.XMEDIA_LLM_API_KEY = rawKey
      shared.XMEDIA_LLM_MODEL = lowerBase.startsWith('cli://') && !lowerBase.startsWith('cli://opencode')
        ? ''
        : rawModel
    } catch (e) {
      log.warn('读取宿主模型设置失败，Studio 模型走行级配置/自身回退链', { error: String(e) })
      shared.XMEDIA_LLM_ENDPOINT = config.llmEndpoint
      shared.XMEDIA_LLM_API_KEY = config.llmApiKey
      shared.XMEDIA_LLM_MODEL = config.llmModel
    }
    return shared
  }

  async function startStudio(): Promise<void> {
    if (disposed || starting) return
    starting = true
    try {
      const sharedModel = await resolveSharedModel()
      if (disposed) return
      const ignorePids = new Set<number>([process.pid])
      if (child?.pid) ignorePids.add(child.pid)
      await reclaimStaleStudioPort(config.port, config.scriptPath, ignorePids, pushLog, log)
      if (disposed) return
      // Keep ~/.xmedia/model-catalog.json fresh so Studio's model selector
      // matches Xmedia Copilot's scanned catalog.
      void ctx.api.call('agent.models.scan', {}).catch(() => {})
      manualStopped = false
      launch(sharedModel)
    } finally {
      starting = false
    }
  }

  function launch(sharedModel: SharedModelSnapshot): void {
    const args = [config.scriptPath, '--serve', '--home', '--port', String(config.port)]
    const env: NodeJS.ProcessEnv = { ...process.env }
    // 只下发非空的共享模型字段——空值不覆盖继承到的 XMEDIA_LLM_* 环境变量，
    // 让「未声明的部署环境配置」仍能沿 Studio 自身回退链生效。
    for (const [k, value] of Object.entries(sharedModel)) {
      if (value !== '') env[k] = value
    }
    launchedModel = { ...sharedModel }
    const bake = resolveBakeBinary()
    if (bake !== '') env.XMEDIA_BAKE_BIN = bake
    env.XMEDIA_STUDIO_PARENT_PID = String(process.pid)
    const spawned = spawn(config.pythonBin, args, {
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    child = spawned
    startedAt = Date.now()
    pushLog(`[host] studio started (pid=${spawned.pid ?? 'unknown'}, port=${config.port})`)
    log.info('xmedia-studio 已启动', { url: service.url(), pid: spawned.pid ?? null })
    ctx.events.emit('xmedia.studio', { phase: 'start', url: service.url(), pid: spawned.pid ?? null })
    spawned.stderr?.on('data', (chunk: Buffer) => {
      const text = String(chunk)
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trimEnd()
        if (line !== '') {
          pushLog(line)
          log.debug('[xmedia-studio]', { line })
        }
      }
    })
    spawned.on('exit', (code, signal) => {
      // A restart kills the old child and immediately starts a new one. The
      // old process's async "exit" must not clear the NEW child reference —
      // that made health report running=false right after a successful restart.
      if (child === spawned) {
        child = null
        startedAt = null
      }
      pushLog(`[host] studio exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`)
      if (disposed) return
      log.warn('xmedia-studio 进程退出', { code, signal })
      ctx.events.emit('xmedia.studio', { phase: 'exit', code, signal })
      if (manualStopped || !config.autoRestart || restarts >= config.maxRestarts) return
      restarts += 1
      const timer = setTimeout(() => {
        timers.delete(timer)
        if (!disposed && !manualStopped) void startStudio()
      }, config.restartDelayMs)
      timers.add(timer)
    })
  }

  function killWithFallback(target: ChildProcess, timeoutMs = 2000): Promise<void> {
    if (!isAlive(target)) return Promise.resolve()
    return new Promise((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(killTimer)
        timers.delete(killTimer)
        resolve()
      }
      target.once('exit', finish)
      const killTimer = setTimeout(() => {
        if (isAlive(target)) {
          try { target.kill('SIGKILL') } catch { /* ignore */ }
        }
        finish()
      }, timeoutMs)
      killTimer.unref?.()
      timers.add(killTimer)
      try { target.kill('SIGTERM') } catch { finish() }
    })
  }

  function stopStudio(manual = false): Promise<void> {
    if (manual) {
      manualStopped = true
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    }
    const target = child
    if (child === target) {
      child = null
      startedAt = null
    }
    const done = target !== null ? killWithFallback(target) : Promise.resolve()
    if (manual) {
      pushLog('[host] studio stopped by operator')
      ctx.events.emit('xmedia.studio', { phase: 'stop', url: service.url(), pid: null })
    }
    return done
  }

  function buildState(llmSynced = true): XmediaStudioState {
    const alive = isAlive(child)
    const bake = resolveBakeBinary()
    return {
      running: alive,
      pid: alive ? child?.pid ?? null : null,
      url: service.url(),
      port: config.port,
      restarts,
      script: config.scriptPath,
      python: config.pythonBin,
      uptimeMs: alive && startedAt !== null ? Math.max(0, Date.now() - startedAt) : null,
      manualStopped,
      bakeBinary: bake,
      bakeAvailable: bake !== '' && existsSync(bake),
      llmModel: launchedModel.XMEDIA_LLM_MODEL,
      llmConfigured: Boolean(launchedModel.XMEDIA_LLM_ENDPOINT && launchedModel.XMEDIA_LLM_MODEL),
      llmSynced,
    }
  }

  const service: XmediaStudioService = {
    state(): XmediaStudioState {
      return buildState(true)
    },
    url(): string {
      return `http://127.0.0.1:${config.port}/`
    },
    async start(): Promise<XmediaStudioState> {
      if (disposed) {
        throw new RpcError(RpcCode.ENGINE, 'xmedia-studio: capability already disposed')
      }
      if (isAlive(child)) {
        const current = await resolveSharedModel()
        return buildState(modelsEqual(current, launchedModel))
      }
      restarts = 0
      manualStopped = false
      await startStudio()
      return buildState(true)
    },
    stop(): XmediaStudioState {
      void stopStudio(true)
      return buildState(true)
    },
    async restart(): Promise<XmediaStudioState> {
      if (disposed) {
        throw new RpcError(RpcCode.ENGINE, 'xmedia-studio: capability already disposed')
      }
      restarts = 0
      await stopStudio(false)
      await startStudio()
      return buildState(true)
    },
    logs(limit = 80): StudioLogEntry[] {
      const n = Math.max(1, Math.min(MAX_LOG_ENTRIES, Math.floor(limit)))
      return logRing.slice(-n)
    },
    projects(limit = 30): StudioProjectsResult {
      const n = Math.max(1, Math.min(100, Math.floor(limit)))
      return scanStudioProjects(service.url(), n)
    },
  }
  ctx.reflect.provide('xmedia-studio', service)

  const getStateWithDrift = async (): Promise<XmediaStudioState> => {
    const current = await resolveSharedModel()
    return buildState(modelsEqual(current, launchedModel))
  }

  disposers.push(ctx.api.register({
    name: 'xmedia.studio.state',
    description: 'Xmedia Studio 状态(运行/端口/时长/烘焙引擎/共享模型同步/重启计数)',
    params: StateParamsS,
    handler: () => getStateWithDrift(),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.studio.url',
    description: 'Xmedia Studio 浏览器入口(宿主不代理任何 Studio 字节,浏览器直连)',
    params: StateParamsS,
    handler: () => ({ url: service.url() }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.studio.start',
    description: '启动 Xmedia Studio 服务器(幂等;已停止时拉起并重置重启计数)',
    mutates: true,
    params: StateParamsS,
    handler: () => service.start(),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.studio.stop',
    description: '停止 Xmedia Studio 服务器(SIGTERM;手动停止不触发自动重启)',
    mutates: true,
    params: StateParamsS,
    handler: () => service.stop(),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.studio.restart',
    description: '重启 Xmedia Studio 服务器(重新解析共享模型配置并拉起)',
    mutates: true,
    params: StateParamsS,
    handler: () => service.restart(),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.studio.logs',
    description: '读取 Xmedia Studio 进程最近 stderr 诊断日志(环形缓冲)',
    params: LogsParamsS,
    handler: (p) => ({ entries: service.logs(p.limit) }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.studio.projects',
    description: '列出本地 Xmedia Studio 项目摘要(按更新时间倒序,纯元数据不代理媒体)',
    params: ProjectsParamsS,
    handler: (p) => service.projects(p.limit),
  }))

  const tool = (method: Parameters<typeof ctx.tools.register>[0]): void => {
    disposers.push(ctx.tools.register(method))
  }
  tool({
    name: 'xmedia.studio.state',
    description: '查询 Xmedia Studio 状态、烘焙引擎可用性、共享模型同步状态与浏览器入口 URL',
    params: StateParamsS,
    execute: () => getStateWithDrift(),
  })
  tool({
    name: 'xmedia.studio.url',
    description: '获取 Xmedia Studio 浏览器入口 URL(项目/分镜/时间线/导出的编辑器)',
    params: StateParamsS,
    execute: () => ({ url: service.url() }),
  })
  tool({
    name: 'xmedia.studio.start',
    description: '启动 Xmedia Studio 服务器',
    params: StateParamsS,
    execute: () => service.start(),
  })
  tool({
    name: 'xmedia.studio.stop',
    description: '停止 Xmedia Studio 服务器',
    params: StateParamsS,
    execute: () => service.stop(),
  })
  tool({
    name: 'xmedia.studio.restart',
    description: '重启 Xmedia Studio 服务器(应用最新共享模型配置)',
    mutates: true,
    params: StateParamsS,
    execute: () => service.restart(),
  })
  tool({
    name: 'xmedia.studio.logs',
    description: '查看 Xmedia Studio 进程最近运行与报错日志',
    params: LogsParamsS,
    execute: (p) => ({ entries: service.logs(typeof p.limit === 'number' ? p.limit : undefined) }),
  })
  tool({
    name: 'xmedia.studio.projects',
    description: '列出本地 Xmedia Studio 项目及场景数、时长与直达链接',
    params: ProjectsParamsS,
    execute: (p) => service.projects(typeof p.limit === 'number' ? p.limit : undefined),
  })

  disposers.push(ctx.capabilities.register({
    id: name,
    title: 'Xmedia Studio 编辑器',
    description: '视频创作工作台(Home 项目管理 / agent 对话 / 分镜叙事 / 时间线 / 导出),作为独立 Python 进程运行在 loopback 端口;浏览器直连,宿主只做监督与入口分发',
    services: [name],
    api: [...API_NAMES],
    tools: [...TOOL_NAMES],
    events: ['xmedia.studio'],
  }))
  disposers.push(ctx.api.health(() => ({
    studio: service.state(),
  })))

  if (config.autoStart) void startStudio()

  ctx.effect(() => () => {
    disposed = true
    for (const dispose of disposers) dispose()
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    stopStudio(false)
  }, `${name}: studio`)
}
