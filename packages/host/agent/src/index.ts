// @mediabase/agent — host plugin: LLM agent loop over the HOST TOOL REGISTRY.
// The model plans steps against whatever ctx.tools exposes — no hard-coded tool
// list here; adding a capability = registering a tool.
//
// Endpoint configured at runtime via env (composed by apps/cli short names):
//   LLM_BASE (default https://api.deepseek.com/v1) · LLM_KEY ·
//   LLM_MODEL (default deepseek-chat).
//
// The loop streams: the LLM request asks for SSE and every content delta is
// re-emitted as an `agent.delta` event (the server forwards declared events to
// connected clients), so a panel can render while the model still talks. Tool
// executions surface as `agent.progress` events. The host keeps NO
// conversation state: the caller passes prior turns as `history` and appends
// the returned `thread` — the client owns the thread, like every other piece
// of UI state.

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type {
  AgentResult,
  AgentService,
  AgentStep,
  AgentThreadRecord,
  AgentTurn,
  RegistryService,
  RegistryToolView,
} from '@mediabase/protocol'
import { AgentStore } from './store.js'
import { isOpenCodeFreeModel, scanAllModels, scanOpenCodeFreeModels, scanWorkBuddyModels } from './scanner.js'
import { detectLocalClis, parseCliScheme, runCliBackend, type DetectedCli } from './cli-backend.js'
import { ApprovalGate, shouldRequireApproval } from './approval.js'
import {
  buildVisionObservationMessage,
  extractToolImagesForVision,
  isVisionUnsupportedError,
  shouldAttachVisionImages,
  stripVisionMessages,
  type ChatContentPart,
  type VisionImagePart,
  type VisionMode,
} from './vision.js'
import { parse, z, type Schema } from '@mediabase/schema'
export * from './scanner.js'
export * from './cli-backend.js'
export * from './approval.js'
export * from './vision.js'
import { RpcCode, RpcError, describeRpcError } from '@mediabase/rpc'
import { wireNames } from '@mediabase/tools'
import type {} from '@mediabase/tools'
// Type-only imports keep each package compilable STANDALONE (see
// scripts/build-base.mjs): ctx.settings is declared by @mediabase/settings.
import type {} from '@mediabase/settings'
import type {} from '@mediabase/api'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** LLM agent (function calling over registered tools). */
    agent: AgentService
  }
}

/** Plugin name (stable identity). */
export const name = 'agent'

import type {} from '@mediabase/log'

/** Services required before apply() runs. */
export const inject = ['tools', 'settings', 'api', 'capabilities', 'log'] as const

export interface AgentConfig {
  baseUrl: string
  apiKey: string
  model: string
  /**
   * Stream the LLM response (SSE) and forward content deltas as `agent.delta`
   * events. Off for endpoints whose OpenAI-compatible /chat/completions does
   * not support `stream`.
   */
  stream?: boolean
  /**
   * Longest tool result handed back to the model, in JSON characters. A tool
   * that returns more is replaced by a {truncated:true, preview} marker — the
   * model's context, not the caller's, is what this bounds (the RPC result
   * still carries the full value).
   */
  maxToolChars?: number
  /** 本部署的环境前缀,只用于把「该设哪个变量」说对(行里交 `ctx.env.prefix`)。 */
  envPrefix?: string
}

/** The endpoint config a composition row owns; defaults are the public DeepSeek ones. */
export const Config: Schema<AgentConfig, AgentConfig> = z.object({
  baseUrl: z.string().default('https://api.deepseek.com/v1').description('OpenAI-compatible base URL'),
  apiKey: z.string().default('').description('LLM key; empty means "not configured"'),
  model: z.string().default('deepseek-chat').description('model name'),
  stream: z.boolean().default(true).description('stream the LLM response and forward agent.delta events'),
  maxToolChars: z.natural().default(24_000).description('longest tool result (JSON chars) fed back to the model'),
  envPrefix: z.string().default('MEDIABASE_').description('env prefix in force; names the variable a user must set'),
})

const STEP_CAP = 12
const REQUEST_TIMEOUT_MS = 60_000
/** Conversation turns accepted in `history` (the client may hold more; the loop needs few). */
const HISTORY_TURNS = 20

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | ChatContentPart[] | null
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
  tool_call_id?: string
}

interface ChatChoice {
  message: ChatMessage
  finish_reason?: string
}

/** Replace large inline base64 image payloads before feeding tool results to text-only LLMs. */
export function redactImagesForModel(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value
  if (typeof value === 'string') {
    if (value.startsWith('data:image/') && value.length > 512) {
      const mime = value.slice(5, value.indexOf(';')) || 'image'
      return `[${mime} dataUrl omitted (${Math.round(value.length / 1024)}KB) — rendered inline in UI]`
    }
    return value
  }
  if (Array.isArray(value)) return value.map((item) => redactImagesForModel(item, depth + 1))
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (obj.type === 'image' && typeof obj.data === 'string' && obj.data.length > 512) {
      const mime = typeof obj.mimeType === 'string' ? obj.mimeType : 'image/png'
      return { ...obj, data: `[${mime} base64 omitted (${Math.round(obj.data.length / 1024)}KB) — rendered inline in UI]` }
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(obj)) {
      if ((k === 'screenshot' || k === 'image_base64' || k === 'base64') && typeof v === 'string' && v.length > 512) {
        out[k] = `[image base64 omitted (${Math.round(v.length / 1024)}KB) — rendered inline in UI]`
      } else {
        out[k] = redactImagesForModel(v, depth + 1)
      }
    }
    return out
  }
  return value
}

/** Keep the model's context bounded: a too-large tool result becomes a marker. */
function budget(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content
  return JSON.stringify({ truncated: true, totalChars: content.length, preview: content.slice(0, maxChars) })
}

/**
 * Context-window hygiene (Claude Code / DeepSeek harness style):
 * compact older `role: 'tool'` payloads while keeping the latest `keepRecentTools`
 * tool outputs intact so multi-round loops do not bloat prompt tokens or latency.
 */
export function compactOlderToolResults(
  messages: ChatMessage[],
  keepRecentTools = 4,
  maxOldChars = 1_200,
): void {
  const toolIndices: number[] = []
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role === 'tool') toolIndices.push(i)
  }
  const cutoff = toolIndices.length - keepRecentTools
  if (cutoff <= 0) return
  for (let k = 0; k < cutoff; k++) {
    const msg = messages[toolIndices[k]!]!
    if (typeof msg.content === 'string' && msg.content.length > maxOldChars) {
      msg.content = JSON.stringify({
        compacted: true,
        originalChars: msg.content.length,
        preview: msg.content.slice(0, maxOldChars),
      })
    }
  }
}

/** True for transient HTTP/network failures (429/502/503/504 or connection resets) worth retrying. */
export function isTransientRpcError(err: unknown): boolean {
  if (err instanceof RpcError) {
    const status = typeof (err.data as { status?: unknown } | undefined)?.status === 'number'
      ? (err.data as { status: number }).status
      : 0
    if (status === 429 || status === 502 || status === 503 || status === 504) return true
    if (status === 0 && err.code === RpcCode.UNAVAILABLE && /无法连接|fetch failed|ECONNRESET|ETIMEDOUT|socket/i.test(err.message)) {
      return true
    }
    return false
  }
  return false
}

/** Retry transient LLM transport/rate-limit errors with short exponential backoff. */
export async function withTransientRetry<T>(
  fn: () => Promise<T>,
  opts: { maxRetries?: number; baseDelayMs?: number; signal?: AbortSignal; canRetry?: () => boolean } = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 2
  const baseDelayMs = opts.baseDelayMs ?? 400
  let attempt = 0
  while (true) {
    try {
      return await fn()
    } catch (err) {
      if (attempt >= maxRetries || opts.signal?.aborted || !isTransientRpcError(err) || (opts.canRetry && !opts.canRetry())) {
        throw err
      }
      const delayMs = baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 120)
      attempt += 1
      await new Promise<void>((resolve, reject) => {
        if (opts.signal?.aborted) {
          reject(err)
          return
        }
        const t = setTimeout(() => {
          opts.signal?.removeEventListener('abort', onAbort)
          resolve()
        }, delayMs)
        const onAbort = (): void => {
          clearTimeout(t)
          reject(err)
        }
        opts.signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
  }
}

export function apply(ctx: Context, rawConfig: AgentConfig): void {
  const config = parse(Config, rawConfig)
  const registry: RegistryService = ctx.tools
  const settings = ctx.settings
  const log = ctx.log.child(name)
  const appHome = (ctx.get('appPaths') as { home?: string } | undefined)?.home
  const store = new AgentStore(appHome ?? join(homedir(), '.mediabase'))
  log.debug('agent 就绪', { baseUrl: config.baseUrl, model: config.model, key: config.apiKey !== '', stream: config.stream, memoryFile: store.memoryFile })

  interface ActiveLLM { baseUrl: string; apiKey: string; model: string; vision: VisionMode }

  /** The error mapping shared by both request shapes. */
  function httpError(res: Response, detail: string): RpcError {
    const message = `agent: LLM ${res.status}: ${detail.slice(0, 300)}`
    // 401/403 are credentials; anything else is the endpoint being unavailable.
    return res.status === 401 || res.status === 403
      ? RpcError.unauthorized(message, { status: res.status }, {
        messageKey: 'agent.llmStatus',
        messageParams: { status: res.status, detail: detail.slice(0, 200) },
      })
      : RpcError.unavailable(message, { status: res.status }, {
        messageKey: 'agent.llmStatus',
        messageParams: { status: res.status, detail: detail.slice(0, 200) },
      })
  }

  /** The tool surface for one request, named through the disambiguated wire map. */
  function toolSurface(wire: Map<string, string>): Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }> {
    return registry.list().map((t) => ({
      type: 'function',
      function: {
        name: wire.get(t.name)!,
        description: t.description,
        parameters: t.parameters ?? { type: 'object', properties: {} },
      },
    }))
  }

  /** Shared tail of both request shapes: turn a body into the assistant message. */
  function parseChoices(text: string, url: string): ChatMessage {
    let data: { choices?: ChatChoice[] }
    try {
      data = JSON.parse(text) as { choices?: ChatChoice[] }
    } catch (e) {
      throw new RpcError(RpcCode.INTERNAL, 'agent: LLM 响应不是合法 JSON', { url }, {
        cause: e,
        messageKey: 'agent.badJson',
        messageParams: { url },
      })
    }
    const msg = data.choices?.[0]?.message
    if (!msg) {
      throw new RpcError(RpcCode.INTERNAL, 'agent: LLM 响应缺少 choices[0].message', { url }, {
        messageKey: 'agent.noMessage',
        messageParams: { url },
      })
    }
    return msg
  }

  /** True for endpoints that do not require an API key (local loopback or public OpenCode free inference). */
  function isLocalEndpoint(baseUrl: string): boolean {
    try {
      const { hostname, pathname } = new URL(baseUrl)
      if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]') return true
      if (hostname === 'opencode.ai' && (/^\/inference\b/i.test(pathname) || /^\/zen\b/i.test(pathname))) return true
      return false
    } catch {
      return false
    }
  }

  function authHeaders(apiKey: string): Record<string, string> {
    return apiKey
      ? { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }
      : { 'content-type': 'application/json' }
  }

  function completionsUrl(baseUrl: string): string {
    const base = baseUrl.replace(/\/+$/, '')
    return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`
  }

  function combinedSignal(cancelSignal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    return cancelSignal ? AbortSignal.any([timeout, cancelSignal]) : timeout
  }

  /** One non-streaming request: the whole message comes back at once. */
  async function chatOnce(messages: ChatMessage[], llm: ActiveLLM, wire: Map<string, string>, cancelSignal?: AbortSignal): Promise<ChatMessage> {
    const url = completionsUrl(llm.baseUrl)
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: authHeaders(llm.apiKey),
        body: JSON.stringify({
          model: llm.model,
          messages,
          // Built from the registry on every call: a tool that was registered
          // (or unregistered) after boot shows up immediately.
          tools: toolSurface(wire),
          tool_choice: 'auto',
        }),
        signal: combinedSignal(cancelSignal),
      })
    } catch (e) {
      throw RpcError.unavailable(
        `agent: 无法连接 ${url};请检查 LLM_BASE/KEY(${e instanceof Error ? e.message : String(e)})`,
        { url },
        {
          messageKey: 'agent.unreachable',
          messageParams: { url, detail: e instanceof Error ? e.message : String(e) },
        },
      )
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw httpError(res, body)
    }
    return parseChoices(await res.text(), url)
  }

  /**
   * One streaming request (SSE). Content deltas are re-emitted as `agent.delta`
   * events while the model talks; tool calls arrive split across chunks and are
   * assembled here — execution still waits for the complete message.
   */
  async function chatStream(messages: ChatMessage[], llm: ActiveLLM, wire: Map<string, string>, run: number, cancelSignal?: AbortSignal, onFirstDelta?: () => void): Promise<ChatMessage> {
    const url = completionsUrl(llm.baseUrl)
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: authHeaders(llm.apiKey),
        body: JSON.stringify({
          model: llm.model,
          messages,
          tools: toolSurface(wire),
          tool_choice: 'auto',
          stream: true,
        }),
        signal: combinedSignal(cancelSignal),
      })
    } catch (e) {
      throw RpcError.unavailable(
        `agent: 无法连接 ${url};请检查 LLM_BASE/KEY(${e instanceof Error ? e.message : String(e)})`,
        { url },
        {
          messageKey: 'agent.unreachable',
          messageParams: { url, detail: e instanceof Error ? e.message : String(e) },
        },
      )
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw httpError(res, body)
    }
    if (res.body === null) {
      throw new RpcError(RpcCode.INTERNAL, 'agent: LLM 流式响应没有 body', { url }, {
        messageKey: 'agent.noMessage',
        messageParams: { url },
      })
    }
    // An endpoint (or a proxy) that ignored `stream: true` answers plain JSON:
    // parse it the non-streaming way instead of reading zero SSE frames as an
    // empty answer.
    if (!(res.headers.get('content-type') ?? '').includes('event-stream')) {
      return parseChoices(await res.text(), url)
    }

    let content = ''
    const calls = new Map<number, { id: string; name: string; arguments: string }>()
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let done = false
    while (!done) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += decoder.decode(chunk.value, { stream: true })
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice('data:'.length).trim()
        if (payload === '[DONE]') {
          done = true
          break
        }
        let parsed: {
          choices?: Array<{ delta?: { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }>
        }
        try {
          parsed = JSON.parse(payload)
        } catch {
          continue // a keep-alive comment or a partial frame: skip, not fail
        }
        const delta = parsed.choices?.[0]?.delta
        if (typeof delta?.content === 'string' && delta.content !== '') {
          if (content === '') onFirstDelta?.()
          content += delta.content
          ctx.events.emit('agent.delta', { run, text: delta.content })
        }
        for (const tc of delta?.tool_calls ?? []) {
          const index = tc.index ?? 0
          const acc = calls.get(index) ?? { id: '', name: '', arguments: '' }
          if (typeof tc.id === 'string') acc.id = tc.id
          if (typeof tc.function?.name === 'string') acc.name = tc.function.name
          if (typeof tc.function?.arguments === 'string') acc.arguments += tc.function.arguments
          calls.set(index, acc)
        }
      }
    }

    const toolCalls = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, c]) => c.id !== '' || c.name !== '')
      .map(([, c]) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments } }))
    return {
      role: 'assistant',
      content: content === '' ? null : content,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    }
  }

  async function lookupScannedBaseUrl(modelId: string): Promise<string> {
    const target = modelId.trim().toLowerCase()
    if (!target) return ''
    try {
      const wb = await scanWorkBuddyModels(undefined, true, { workbuddyGateway: workbuddyGatewayFromEnv() })
      const hitWb = wb.models.find((m) => m.id.toLowerCase() === target)
      if (hitWb?.baseUrl) return hitWb.baseUrl
      const oc = await scanOpenCodeFreeModels({ skipCli: true })
      const hitOc = oc.models.find((m) => m.id.toLowerCase() === target)
      if (hitOc?.baseUrl) return hitOc.baseUrl
    } catch { /* ignore */ }
    return ''
  }

  /** WorkBuddy built-in ids ("auto", "hy4", ...) are ROUTER-side names: they are
    * served either by the local CLI or by an endpoint from a local models.json.
    * When neither exists, the request would go to whatever default endpoint is
    * configured and die there as an opaque upstream 400 ("Model is unavailable") —
    * refuse locally instead, with the paths that can actually work. */
  async function workBuddyModelNeedsCli(model: string): Promise<boolean> {
    const target = model.trim().toLowerCase()
    if (!target) return false
    try {
      const wb = await scanWorkBuddyModels(undefined, true, { workbuddyGateway: workbuddyGatewayFromEnv() })
      const hit = wb.models.find((m) => m.id.toLowerCase() === target)
      // CLI-mapped models carry a `cli://` baseUrl and are handled by resolveCliTarget;
      // a models.json entry carries a real URL. Neither here => nothing can serve it.
      return hit !== undefined && !hit.baseUrl
    } catch {
      return false
    }
  }

  /** The deployment-relayed WorkBuddy gateway, if this identity configures one
    * (XMEDIA_WORKBUDDY_GATEWAY / MEDIABASE_WORKBUDDY_GATEWAY). Scanned as a
    * models.json replacement inside containers. */
  function workbuddyGatewayFromEnv(): string {
    const v = process.env[`${config.envPrefix}WORKBUDDY_GATEWAY`]
    return typeof v === 'string' ? v.trim() : ''
  }

  function requiresKey(baseUrl: string): boolean {
    if (isLocalEndpoint(baseUrl)) return false
    return baseUrl.replace(/\/+$/, '') === config.baseUrl.replace(/\/+$/, '')
  }

  async function resolveLLM(overrideBase?: string, overrideModel?: string): Promise<ActiveLLM> {
    const [storedKey, storedBase, storedModel, storedVision] = await Promise.all([
      settings.get('llm.key'), settings.get('llm.base'), settings.get('llm.model'), settings.get('llm.vision'),
    ])
    const s = (v: unknown): string => (typeof v === 'string' ? v : '')
    const storedM = s(storedModel).trim()
    const model = (overrideModel?.trim() || storedM || config.model).trim()
    // Do NOT leak storedBase from a previously saved model when testing a
    // different overrideModel or when the caller explicitly passes baseUrl=''.
    const hasOverrideBase = overrideBase !== undefined
    const modelChanged = Boolean(overrideModel?.trim()) && overrideModel!.trim() !== storedM
    let baseUrl = hasOverrideBase
      ? overrideBase.trim()
      : (modelChanged ? '' : s(storedBase).trim())
    if (!baseUrl && model && model !== config.model) {
      baseUrl = await lookupScannedBaseUrl(model)
    }
    const rawVision = s(storedVision).trim().toLowerCase()
    const vision: VisionMode = rawVision === 'on' || rawVision === 'off' ? rawVision : 'auto'
    return {
      apiKey: s(storedKey) || config.apiKey,
      baseUrl: baseUrl || config.baseUrl,
      model,
      vision,
    }
  }

  async function resolveCliTarget(baseUrl: string, model: string, apiKey: string): Promise<{ cli: DetectedCli | null; explicit: boolean }> {
    const scheme = parseCliScheme(baseUrl)
    const isOpenCodeHttp = !apiKey && /opencode\.ai\/(inference|zen)\b/i.test(baseUrl)
    const isDefaultDeepSeek = baseUrl.replace(/\/+$/, '') === config.baseUrl.replace(/\/+$/, '')
    const implicitWorkBuddy = !scheme && !apiKey && isDefaultDeepSeek && Boolean(model) && !/^deepseek/i.test(model)
    if (!scheme && !isOpenCodeHttp && !implicitWorkBuddy) return { cli: null, explicit: false }
    const clis = await detectLocalClis()
    if (isOpenCodeHttp) {
      // Only route OpenCode free models through opencode CLI; non-OpenCode
      // models (e.g. WorkBuddy's `hy4-flash`) fail with `Model unavailable`.
      if (!isOpenCodeFreeModel(model) && !/^opencode\//i.test(model)) {
        return { cli: null, explicit: false }
      }
      const oc = clis.find((c) => c.id === 'opencode') ?? null
      return { cli: oc, explicit: false }
    }
    if (scheme && scheme !== 'auto') {
      return { cli: clis.find((c) => c.id === scheme) ?? null, explicit: true }
    }
    if (scheme === 'auto') {
      const picked = clis.find((c) => c.id === 'codebuddy') ?? clis.find((c) => c.id === 'opencode') ?? clis.find((c) => c.id === 'claude') ?? clis[0] ?? null
      return { cli: picked, explicit: true }
    }
    // Match model family to its compatible CLI instead of blindly sending
    // WorkBuddy models (e.g. `hy4-flash`) to `opencode` CLI, where they fail
    // with `Model unavailable: opencode/<model>`.
    if (/^claude/i.test(model)) {
      return { cli: clis.find((c) => c.id === 'claude') ?? clis.find((c) => c.id === 'codebuddy') ?? null, explicit: false }
    }
    if (isOpenCodeFreeModel(model) || /^opencode\//i.test(model)) {
      return { cli: clis.find((c) => c.id === 'opencode') ?? clis.find((c) => c.id === 'codebuddy') ?? null, explicit: false }
    }
    return { cli: clis.find((c) => c.id === 'codebuddy') ?? null, explicit: false }
  }

  async function resolveLocalMcpUrl(): Promise<string> {
    const mcpInfo = ctx.get('mcp') as { path?: string } | undefined
    const mcpPath = mcpInfo?.path || '/mcp'
    try {
      const info = await ctx.api.call('server.info', {}) as { host?: string; port?: number } | undefined
      if (info?.port) {
        const host = !info.host || info.host === '0.0.0.0' || info.host === '::' ? '127.0.0.1' : info.host
        return `http://${host}:${info.port}${mcpPath}`
      }
    } catch { /* server not mounted */ }
    return ''
  }

  let runSeq = 0
  const activeRuns = new Map<number, AbortController>()
  const approvals = new ApprovalGate()

  const agent: AgentService = {
    async run(o): Promise<AgentResult> {
      const llm = await resolveLLM()
      const cliTarget = await resolveCliTarget(llm.baseUrl, llm.model, llm.apiKey)
      if (cliTarget.explicit && !cliTarget.cli) {
        throw RpcError.unavailable('本机未检测到已安装的 opencode / codebuddy / claude CLI；请先安装登录，或配置其他兼容模型接口。', undefined, {
          messageKey: 'agent.cli.notInstalled',
        })
      }
      if (cliTarget.cli) {
        const cli = cliTarget.cli
        const run = ++runSeq
        const ac = new AbortController()
        activeRuns.set(run, ac)
        const history = (o.history ?? [])
          .filter((t) => (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
          .slice(-HISTORY_TURNS)
        const mcpUrl = await resolveLocalMcpUrl()
        const baseSystem = (typeof o.systemPrompt === 'string' && o.systemPrompt.trim() !== '')
          ? o.systemPrompt.trim()
          : (mcpUrl
            ? '你是 xmedia 音视频控制台的 AI 助手。你已通过 MCP 服务 xmedia 挂载了本机全部音视频与流媒体工具（含 MediaMTX 状态/启停/路径/录像/会话、xmedia 推流与任务池、agent.memory 长期记忆读写，以及通过插件市场挂载的扩展工具）。\n【重要规则】\n1. 查询状态、排障、管理流或试用插件工具时，请**直接调用对应的 xmedia MCP 工具**，不要使用 shell / execute / bash / grep / read 去翻找本地代码仓库。\n2. 只有当用户明确要求查看或修改源码文件时，才允许使用文件或 shell 工具。\n3. 回答保持简明直接。'
            : '你是 xmedia 音视频控制台的 AI 助手，请结合上下文直接、简洁地回答或协助排查问题。')
        const memoryBlock = await store.formatMemoryBlock(30)
        const histText = history.length > 0
          ? `\n\n[最近对话]\n${history.slice(-8).map((t) => `${t.role === 'user' ? '用户' : '助手'}: ${t.content.slice(0, 600)}`).join('\n')}`
          : ''
        const fullPrompt = `${baseSystem}${memoryBlock}${histText}\n\n[当前请求]\n${o.prompt}`
        ctx.events.emit('agent.progress', { run, phase: 'start' })
        ctx.events.emit('agent.progress', { run, phase: 'tool-start', name: mcpUrl ? `${cli.id} CLI + xmedia MCP` : `${cli.id} CLI` })
        try {
          const res = await runCliBackend({
            cli,
            prompt: fullPrompt,
            model: llm.model === 'claude-code-cli' ? '' : llm.model,
            ...(mcpUrl ? { mcpUrl } : {}),
            signal: ac.signal,
            onDelta: (text) => ctx.events.emit('agent.delta', { run, text }),
            onTool: (toolName) => ctx.events.emit('agent.progress', { run, phase: 'tool-start', name: `${cli.id}:${toolName}` }),
          })
          ctx.events.emit('agent.progress', { run, phase: 'tool-done', name: mcpUrl ? `${cli.id} CLI + xmedia MCP` : `${cli.id} CLI`, ...(res.ok ? {} : { error: res.answer.slice(0, 120) }) })
          const thread: AgentTurn[] = [...history, { role: 'user', content: o.prompt }, { role: 'assistant', content: res.answer }]
          ctx.events.emit('agent.progress', { run, phase: 'done', ok: res.ok, answer: res.answer, cancelled: ac.signal.aborted })
          return { ok: res.ok, answer: res.answer, steps: res.steps, thread }
        } finally {
          activeRuns.delete(run)
        }
      }
      if (await workBuddyModelNeedsCli(llm.model) || await workBuddyModelNeedsCli(config.model)) {
        // WorkBuddy models without a scanned HTTP endpoint require `codebuddy` CLI;
        // `opencode` CLI only serves OpenCode free models (e.g. `hy4-flash-free`).
        throw RpcError.unavailable(
            `模型 "${llm.model}" 是 WorkBuddy/CodeBuddy 内置模型，需本机已登录 codebuddy CLI 或带接口地址的 models.json（OpenCode CLI 仅支持带 -free 后缀的免费模型，如 hy4-flash-free）。可操作：① 切换到「OpenCode（免费模型）」选用 hy4-flash-free 等免密钥模型；② 选择「Claude Code（本机已登录）」；③ 安装并登录 codebuddy CLI（npm i -g @tencent-ai/codebuddy-code）。`, undefined, {
          messageKey: 'agent.modelNeedsCli',
          messageParams: { model: llm.model },
        })
      }
      if (!llm.apiKey && requiresKey(llm.baseUrl)) {
        const isDefaultDeepSeek = llm.baseUrl.replace(/\/+$/, '') === config.baseUrl.replace(/\/+$/, '')
        const nonDeepSeekModel = isDefaultDeepSeek && llm.model && !/^deepseek/i.test(llm.model)
        if (nonDeepSeekModel) {
          throw RpcError.unavailable(`模型 "${llm.model}" 没有独立 HTTP 地址，且本机未检测到 codebuddy/claude CLI。请安装并登录 CodeBuddy CLI（npm i -g @tencent-ai/codebuddy-code && codebuddy），或切换到「OpenCode 免费模型」（免密钥直连）。`, undefined, {
            messageKey: 'agent.cli.modelNoEndpoint',
            messageParams: { model: llm.model },
          })
        }
        const variable = `${config.envPrefix ?? 'MEDIABASE_'}LLM_KEY`
        throw RpcError.unavailable(`agent: 未配置 LLM key(设置面板或 ${variable} 环境变量；也可直接切换 OpenCode 免费模型或本机已登录 CLI)`, undefined, {
          messageKey: 'agent.noKey',
          messageParams: { prefix: config.envPrefix ?? 'MEDIABASE_' },
        })
      }
      const run = ++runSeq
      const ac = new AbortController()
      activeRuns.set(run, ac)
      const history = (o.history ?? [])
        .filter((t) => (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
        .slice(-HISTORY_TURNS)
      const baseSystem = (typeof o.systemPrompt === 'string' && o.systemPrompt.trim() !== '')
        ? o.systemPrompt.trim()
        : '你是本应用的助手，用提供的工具完成任务，简明直接回答。普通知识问答或闲聊直接回答，不要调用无关工具；需要查询多项状态或排障时，可一次并发调用多个只读工具。遇到用户明确表达的偏好、常用路径或重要排障结论时，可调用 agent.memory.save 记住。'
      const memoryBlock = await store.formatMemoryBlock(30)
      const systemContent = `${baseSystem}${memoryBlock}`
      const messages: ChatMessage[] = [
        { role: 'system', content: systemContent },
        ...history.map((t) => ({ role: t.role, content: t.content }) as ChatMessage),
        { role: 'user', content: o.prompt },
      ]
      const steps: AgentStep[] = []
      const maxSteps = Math.max(1, Math.min(STEP_CAP, o.maxSteps ?? 6))
      ctx.events.emit('agent.progress', { run, phase: 'start' })

      let surface: RegistryToolView[] = registry.list()
      let wire = wireNames(surface)
      const byWire = new Map<string, RegistryToolView>()
      const indexTools = (): void => {
        byWire.clear()
        for (const t of surface) byWire.set(wire.get(t.name)!, t)
      }
      indexTools()

      let answer = ''
      let ok = false
      let visionEnabled = shouldAttachVisionImages(llm.model, o.vision ?? llm.vision)
      let visionAttached = false
      const callRepeatCounts = new Map<string, number>()
      try {
        for (let round = 0; round < maxSteps; round++) {
          if (ac.signal.aborted) {
            answer = '已取消本轮智能体执行。'
            break
          }
          if (round > 0) {
            compactOlderToolResults(messages)
          }
          let reply: ChatMessage
          const requestReply = (): Promise<ChatMessage> => {
            let emittedDelta = false
            return withTransientRetry(
              () => (config.stream
                ? chatStream(messages, llm, wire, run, ac.signal, () => { emittedDelta = true })
                : chatOnce(messages, llm, wire, ac.signal)),
              { signal: ac.signal, canRetry: () => !emittedDelta },
            )
          }
          try {
            reply = await requestReply()
          } catch (e) {
            if (ac.signal.aborted) {
              answer = '已取消本轮智能体执行。'
              break
            }
            const status = e instanceof RpcError && typeof (e.data as { status?: unknown } | undefined)?.status === 'number'
              ? (e.data as { status: number }).status
              : 0
            if (visionAttached && isVisionUnsupportedError(status, e instanceof Error ? e.message : String(e))) {
              log.warn(`模型 ${llm.model} 端点不支持 image_url，自动降级为纯文本重试`, { status })
              visionEnabled = false
              visionAttached = false
              const downgraded = stripVisionMessages(messages)
              messages.splice(0, messages.length, ...downgraded)
              reply = await requestReply()
            } else {
              throw e
            }
          }
          if (ac.signal.aborted) {
            answer = '已取消本轮智能体执行。'
            break
          }
          if (!reply.tool_calls || reply.tool_calls.length === 0) {
            ok = true
            answer = typeof reply.content === 'string' ? reply.content : '(模型未返回文本)'
            break
          }
          messages.push({ role: 'assistant', content: reply.content ?? null, tool_calls: reply.tool_calls })
          const roundImages: VisionImagePart[] = []
          const imageToolNames: string[] = []

          // Parallel read-only tool batching (Claude Code / DeepSeek harness pattern):
          // when the model emits 2+ independent read-only tools with no approval gate,
          // run them concurrently via Promise.all while preserving step/message order.
          const allParallelSafe = reply.tool_calls.length > 1 && reply.tool_calls.every((call) => {
            const v = byWire.get(call.function.name)
            return Boolean(v && !v.mutates && !shouldRequireApproval(v, o.approveMutations))
          })

          if (allParallelSafe) {
            const batchResults = await Promise.all(reply.tool_calls.map(async (call) => {
              const view = byWire.get(call.function.name)!
              let parsed: Record<string, unknown>
              try {
                parsed = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>
              } catch {
                parsed = {}
              }
              const sig = `${view.name}:${JSON.stringify(parsed)}`
              const seen = (callRepeatCounts.get(sig) ?? 0) + 1
              callRepeatCounts.set(sig, seen)
              const step: AgentStep = { name: call.function.name, args: parsed }
              if (seen >= 3) {
                step.error = '检测到重复调用相同工具与参数，请基于已有结果直接回答或更换查询条件'
                return { call, view, step }
              }
              ctx.events.emit('agent.progress', { run, phase: 'tool-start', name: view.name })
              try {
                step.result = await ctx.api.call('tools.run', { name: view.name, args: parsed })
              } catch (e) {
                step.error = describeRpcError(e)
              }
              ctx.events.emit('agent.progress', {
                run,
                phase: 'tool-done',
                name: view.name,
                ...(step.error !== undefined ? { error: step.error } : {}),
              })
              return { call, view, step }
            }))
            for (const { call, view, step } of batchResults) {
              steps.push(step)
              if (visionEnabled && step.error === undefined && roundImages.length < 3) {
                const extracted = extractToolImagesForVision(step.result, { maxImages: 3 - roundImages.length })
                if (extracted.length > 0) {
                  roundImages.push(...extracted)
                  imageToolNames.push(view.name)
                }
              }
              messages.push({
                role: 'tool',
                tool_call_id: call.id,
                content: budget(
                  JSON.stringify(step.error !== undefined ? { error: step.error } : redactImagesForModel(step.result)),
                  config.maxToolChars ?? 24_000,
                ),
              })
            }
          } else {
            for (const call of reply.tool_calls) {
              if (ac.signal.aborted) break
              const view = byWire.get(call.function.name)
              if (!view) {
                steps.push({ name: call.function.name, error: `agent: 注册表无此工具 "${call.function.name}"` })
                messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error: 'unknown tool' }) })
                continue
              }
              let parsed: Record<string, unknown>
              try {
                parsed = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>
              } catch {
                parsed = {}
              }
              const step: AgentStep = { name: call.function.name, args: parsed }
              const sig = `${view.name}:${JSON.stringify(parsed)}`
              const seen = (callRepeatCounts.get(sig) ?? 0) + 1
              callRepeatCounts.set(sig, seen)
              if (seen >= 3) {
                step.error = '检测到重复调用相同工具与参数，请基于已有结果直接回答或更换查询条件'
                steps.push(step)
                messages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify({ error: step.error, loopGuarded: true }),
                })
                continue
              }
              if (shouldRequireApproval(view, o.approveMutations)) {
                const req = approvals.request({ run, signal: ac.signal })
                ctx.events.emit('agent.progress', {
                  run,
                  phase: 'approval-required',
                  approvalId: req.id,
                  name: view.name,
                  description: view.description,
                  args: parsed,
                })
                const decision = await req.promise
                if (!decision.approved) {
                  step.error = decision.reason === 'timeout'
                    ? '写操作审批超时，已自动拒绝'
                    : decision.reason === 'cancelled'
                      ? '已取消本轮执行，写操作未执行'
                      : '用户已拒绝执行该写操作'
                  ctx.events.emit('agent.progress', {
                    run,
                    phase: 'tool-done',
                    name: view.name,
                    error: step.error,
                  })
                  steps.push(step)
                  messages.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    content: JSON.stringify({ error: step.error, rejected: true }),
                  })
                  continue
                }
              }
              ctx.events.emit('agent.progress', { run, phase: 'tool-start', name: view.name })
              try {
                step.result = await ctx.api.call('tools.run', { name: view.name, args: parsed })
              } catch (e) {
                step.error = describeRpcError(e)
              }
              ctx.events.emit('agent.progress', {
                run,
                phase: 'tool-done',
                name: view.name,
                ...(step.error !== undefined ? { error: step.error } : {}),
              })
              steps.push(step)
              if (visionEnabled && step.error === undefined && roundImages.length < 3) {
                const extracted = extractToolImagesForVision(step.result, { maxImages: 3 - roundImages.length })
                if (extracted.length > 0) {
                  roundImages.push(...extracted)
                  imageToolNames.push(view.name)
                }
              }
              messages.push({
                role: 'tool',
                tool_call_id: call.id,
                content: budget(
                  JSON.stringify(step.error !== undefined ? { error: step.error } : redactImagesForModel(step.result)),
                  config.maxToolChars ?? 24_000,
                ),
              })
            }
          }
          if (visionEnabled && roundImages.length > 0) {
            messages.push(buildVisionObservationMessage(imageToolNames, roundImages))
            visionAttached = true
            ctx.events.emit('agent.progress', {
              run,
              phase: 'vision-attached',
              name: imageToolNames.join(', '),
              count: roundImages.length,
              model: llm.model,
            })
          }
          surface = registry.list()
          wire = wireNames(surface)
          indexTools()
        }
      } finally {
        activeRuns.delete(run)
      }
      if (!ok && answer === '') answer = 'agent: 达到最大步骤数仍未收敛'
      const thread: AgentTurn[] = [...history, { role: 'user', content: o.prompt }, { role: 'assistant', content: answer }]
      ctx.events.emit('agent.progress', { run, phase: 'done', ok, answer, cancelled: ac.signal.aborted })
      return { ok, answer, steps, thread }
    },
  }

  ctx.reflect.provide('agent', agent)

  // ---- self-registration: control plane + manifest --------------------------
  const disposers = [
    ctx.api.register({
      name: 'agent.run',
      description: '让 LLM agent 用注册表中的工具完成一次任务(函数调用循环,流式经 agent.delta/agent.progress 事件可见)',
      mutates: true,
      params: z.object({
        prompt: z.string().required().description('任务描述'),
        maxSteps: z.number().description('最大步数(默认 6)'),
        systemPrompt: z.string().description('可选系统提示词(领域角色与操作规范)'),
        approveMutations: z.boolean().description('对写操作工具(mutates:true)在执行前暂停并请求用户确认'),
        vision: z.union([z.boolean(), z.string()]).description('多模态看图模式：auto(默认自动识别视觉模型) / on / off / boolean'),
        history: z.array(z.object({
          role: z.string().description('user 或 assistant'),
          content: z.string(),
        })).description('往轮对话(客户端持有并追加,宿主无状态)'),
      }),
      handler: (p) => agent.run({
        prompt: p.prompt,
        ...(p.maxSteps !== undefined ? { maxSteps: p.maxSteps } : {}),
        ...(p.systemPrompt !== undefined ? { systemPrompt: p.systemPrompt } : {}),
        ...(p.approveMutations !== undefined ? { approveMutations: p.approveMutations } : {}),
        ...(p.vision !== undefined ? { vision: p.vision as boolean | VisionMode } : {}),
        ...(p.history !== undefined && p.history.length > 0 ? { history: p.history as AgentTurn[] } : {}),
      }),
    }),
    ctx.api.register({
      name: 'agent.approve',
      description: '批准或拒绝正在等待确认的写操作工具调用',
      mutates: true,
      params: z.object({
        approvalId: z.string().required().description('待审批的工具调用 ID'),
        approved: z.boolean().required().description('true 允许执行，false 拒绝执行'),
      }),
      handler: (p) => ({ resolved: approvals.resolve(p.approvalId, p.approved) }),
    }),
    ctx.api.register({
      name: 'agent.cancel',
      description: '中止正在执行的 agent.run 会话(未传 run 时中止全部进行中的运行)',
      mutates: true,
      params: z.object({
        run: z.number().description('可选 run 编号；省略时中止全部进行中的运行'),
      }),
      handler: (p) => {
        let cancelled = 0
        if (p.run !== undefined) {
          const ac = activeRuns.get(p.run)
          if (ac) { ac.abort(); cancelled = 1 }
        } else {
          for (const ac of activeRuns.values()) { ac.abort(); cancelled += 1 }
        }
        approvals.cancelRun(p.run)
        return { cancelled }
      },
    }),
    ctx.api.register({
      name: 'agent.test',
      description: '测试当前已保存（或临时指定）的大模型接口连通性并返回延迟',
      params: z.object({
        baseUrl: z.string().description('可选临时测试 Base URL'),
        model: z.string().description('可选临时测试模型名'),
        apiKey: z.string().description('可选临时测试 Key'),
      }),
      handler: async (p) => {
        const cur = await resolveLLM(p.baseUrl, p.model)
        const baseUrl = cur.baseUrl
        const model = cur.model
        const apiKey = (p.apiKey?.trim() || cur.apiKey).trim()
        const cliTarget = await resolveCliTarget(baseUrl, model, apiKey)
        if (cliTarget.explicit && !cliTarget.cli) {
          throw RpcError.unavailable('本机未检测到 codebuddy / claude CLI；请执行 npm install -g @tencent-ai/codebuddy-code && codebuddy 登录', undefined, {
            messageKey: 'agent.cli.installCodebuddy',
          })
        }
        if (cliTarget.cli) {
          const t0 = Date.now()
          const res = await runCliBackend({
            cli: cliTarget.cli,
            prompt: '请只回复 OK',
            model: model === 'claude-code-cli' ? '' : model,
            timeoutMs: 25_000,
          })
          if (!res.ok) {
            throw RpcError.unavailable(`${cliTarget.cli.name} 测试失败：${res.answer.slice(0, 240)}`, undefined, {
              messageKey: 'agent.cli.testFailed',
              messageParams: { name: cliTarget.cli.name, detail: res.answer.slice(0, 240) },
            })
          }
          return { ok: true, model: `${model || cliTarget.cli.id} (${cliTarget.cli.id} CLI)`, url: `cli://${cliTarget.cli.id}`, latencyMs: Date.now() - t0 }
        }
        if (await workBuddyModelNeedsCli(model)) {
          throw RpcError.unavailable(
              `模型 "${model}" 是 WorkBuddy/CodeBuddy 内置模型，需本机已登录 codebuddy CLI 或独立 HTTP 接口地址（OpenCode CLI 仅支持带 -free 后缀的免费模型，如 hy4-flash-free）。请切换到「OpenCode（免费模型）」选择 hy4-flash-free、选择「Claude Code（本机已登录）」，或安装登录 codebuddy CLI。`, undefined, {
            messageKey: 'agent.modelNeedsCli',
            messageParams: { model },
          })
        }
        if (!apiKey && requiresKey(baseUrl)) {
          const isDefaultDeepSeek = baseUrl.replace(/\/+$/, '') === config.baseUrl.replace(/\/+$/, '')
          if (isDefaultDeepSeek && model && !/^deepseek/i.test(model)) {
            throw RpcError.unavailable(`模型 "${model}" 没有独立 HTTP 地址，且本机未检测到 codebuddy/claude CLI。请安装登录 CodeBuddy CLI，或切换到「OpenCode 免费模型」免密钥直连`, undefined, {
              messageKey: 'agent.cli.modelNoEndpoint',
              messageParams: { model },
            })
          }
          throw RpcError.unavailable('当前使用官方 DeepSeek 默认接口，需填写访问密钥；或切换 OpenCode 免费模型 / 本机已登录 CLI', undefined, {
            messageKey: 'agent.deepseekKeyRequired',
          })
        }
        const url = completionsUrl(baseUrl)
        const t0 = Date.now()
        let res: Response
        try {
          res = await fetch(url, {
            method: 'POST',
            headers: authHeaders(apiKey),
            body: JSON.stringify({
              model,
              messages: [{ role: 'user', content: 'ping' }],
              max_tokens: 4,
              stream: false,
            }),
            signal: AbortSignal.timeout(15_000),
          })
        } catch (e) {
          throw RpcError.unavailable(`无法连接 ${url}：${e instanceof Error ? e.message : String(e)}`, undefined, {
            messageKey: 'agent.unreachable',
            messageParams: { url, detail: e instanceof Error ? e.message : String(e) },
          })
        }
        if (!res.ok) {
          const body = await res.text().catch(() => '')
          throw httpError(res, body)
        }
        return { ok: true, model, url, latencyMs: Date.now() - t0 }
      },
    }),
    ctx.api.register({
      name: 'agent.models.scan',
      description: '扫描本机 WorkBuddy/CodeBuddy 模型配置、OpenCode 免费模型列表以及当前接口的实时 /models 目录',
      params: z.object({
        endpoint: z.string().description('可选接口 Base URL，用于实时拉取 /models'),
        apiKey: z.string().description('可选接口访问密钥'),
      }),
      handler: async (p) => {
        const cur = await resolveLLM()
        const endpoint = p.endpoint?.trim() || (cur.baseUrl !== config.baseUrl ? cur.baseUrl : '')
        const apiKey = p.apiKey?.trim() || cur.apiKey
        const result = await scanAllModels({
          ...(workbuddyGatewayFromEnv() ? { workbuddyGateway: workbuddyGatewayFromEnv() } : {}),
          ...(endpoint ? { endpoint } : {}),
          ...(apiKey ? { apiKey } : {}),
        })
        // Persist metadata-only catalog snapshot so Xmedia Studio shares the
        // exact same model dropdown list as Xmedia Host Copilot.
        try {
          const catDir = dirname(store.memoryFile)
          await mkdir(catDir, { recursive: true })
          await writeFile(join(catDir, 'model-catalog.json'), JSON.stringify(result, null, 2), 'utf8')
        } catch { /* non-fatal */ }
        return result
      },
    }),
    ctx.api.register({
      name: 'agent.memory.list',
      description: '列出宿主持久化的长期记忆(支持关键词过滤)',
      params: z.object({
        query: z.string().description('可选搜索关键词'),
      }),
      handler: async (p) => ({ items: await store.listMemories(p.query), file: store.memoryFile }),
    }),
    ctx.api.register({
      name: 'agent.memory.add',
      description: '新增或更新一条宿主持久化长期记忆',
      mutates: true,
      params: z.object({
        content: z.string().required().description('记忆内容'),
        category: z.string().description('可选分类，如 preference / environment / note'),
        tags: z.array(z.string()).description('可选标签'),
      }),
      handler: async (p) => {
        if (!p.content.trim()) throw new RpcError(RpcCode.INVALID_PARAMS, 'agent.memory.add: content 不能为空', undefined, { messageKey: 'agent.memoryAddEmpty' })
        return { item: await store.addMemory({ content: p.content, ...(p.category ? { category: p.category } : {}), ...(p.tags ? { tags: p.tags } : {}) }) }
      },
    }),
    ctx.api.register({
      name: 'agent.memory.delete',
      description: '按 ID 删除一条长期记忆',
      mutates: true,
      params: z.object({
        id: z.string().required().description('记忆 ID'),
      }),
      handler: async (p) => ({ deleted: await store.deleteMemory(p.id) }),
    }),
    ctx.api.register({
      name: 'agent.threads.list',
      description: '列出宿主持久化的多会话对话历史(支持关键词搜索)',
      params: z.object({
        query: z.string().description('可选搜索关键词'),
      }),
      handler: async (p) => ({ threads: await store.listThreads(p.query), file: store.threadsFile }),
    }),
    ctx.api.register({
      name: 'agent.threads.save',
      description: '保存或更新一条对话线程到宿主磁盘',
      mutates: true,
      params: z.object({
        thread: z.any().required().description('AgentThreadRecord 对象'),
      }),
      handler: async (p) => {
        const t = p.thread as AgentThreadRecord | undefined
        if (!t || typeof t.id !== 'string' || !Array.isArray(t.messages)) {
          throw new RpcError(RpcCode.INVALID_PARAMS, 'agent.threads.save: 缺少合法 thread 对象', undefined, { messageKey: 'agent.threadsSaveInvalid' })
        }
        return { thread: await store.saveThread(t) }
      },
    }),
    ctx.api.register({
      name: 'agent.threads.delete',
      description: '按 ID 删除宿主持久化的一条对话线程',
      mutates: true,
      params: z.object({
        id: z.string().required().description('线程 ID'),
      }),
      handler: async (p) => ({ deleted: await store.deleteThread(p.id) }),
    }),
    registry.register({
      name: 'agent.memory.save',
      description: '保存一条跨会话长期记忆（如用户偏好、常用路径、排障经验），后续所有对话自动生效',
      mutates: true,
      params: z.object({
        content: z.string().required().description('要记住的简洁事实或偏好'),
        category: z.string().description('分类：preference / environment / note'),
      }),
      execute: async (args) => {
        const content = String(args.content ?? '').trim()
        if (!content) return { error: 'content 不能为空' }
        const category = typeof args.category === 'string' ? args.category : undefined
        const item = await store.addMemory({ content, ...(category ? { category } : {}) })
        return { saved: true, item }
      },
    }),
    registry.register({
      name: 'agent.memory.list',
      description: '查看当前已保存的全部长期记忆',
      mutates: false,
      params: z.object({
        query: z.string().description('可选关键词过滤'),
      }),
      execute: async (args) => ({ items: await store.listMemories(typeof args.query === 'string' ? args.query : undefined) }),
    }),
    registry.register({
      name: 'agent.memory.delete',
      description: '按 ID 删除一条过时或错误的长期记忆',
      mutates: true,
      params: z.object({
        id: z.string().required().description('记忆 ID'),
      }),
      execute: async (args) => ({ deleted: await store.deleteMemory(String(args.id ?? '')) }),
    }),
  ]

  ctx.capabilities.register({
    id: 'agent',
    title: 'AI 助手',
    description: 'LLM function-calling 循环 + 宿主级长期记忆与会话历史持久化',
    services: ['agent'],
    api: [
      'agent.run', 'agent.approve', 'agent.cancel', 'agent.test', 'agent.models.scan',
      'agent.memory.list', 'agent.memory.add', 'agent.memory.delete',
      'agent.threads.list', 'agent.threads.save', 'agent.threads.delete',
    ],
    tools: ['agent.memory.save', 'agent.memory.list', 'agent.memory.delete'],
    events: ['agent.delta', 'agent.progress'],
  })

  ctx.effect(() => () => disposers.forEach((d) => d()), `${name}: api`)
}
