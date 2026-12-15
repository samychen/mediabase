// Local logged-in CLI agent backend (`codebuddy -p`, `claude -p`, `codex exec`).
// Reuses the user's already-authenticated CLI session (same mechanism as xmedia studio)
// with zero API key configuration, live streaming via stream-json, and AbortSignal cancel.

import { access, readdir } from 'node:fs/promises'
import { constants } from 'node:fs'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type CliBackendId = 'opencode' | 'codebuddy' | 'claude' | 'codex'

export interface DetectedCli {
  id: CliBackendId
  name: string
  path: string
}

export interface CliRunOptions {
  cli: DetectedCli
  prompt: string
  model?: string
  mcpUrl?: string
  signal?: AbortSignal
  timeoutMs?: number
  /** Abort a hung CLI if no new output arrives for this long after initial output (default 45s). */
  idleTimeoutMs?: number
  onDelta?: (text: string) => void
  onTool?: (name: string) => void
}

export interface CliRunResult {
  ok: boolean
  answer: string
  steps: Array<{ name: string; result?: unknown; error?: string }>
  cli: CliBackendId
  exitCode: number
}

const DEFAULT_CLI_TIMEOUT_MS = 180_000
const DEFAULT_CLI_IDLE_TIMEOUT_MS = 45_000

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Collect common macOS/Linux PATH directories including Homebrew, nvm, volta, and npm-global. */
export async function buildSearchPaths(home = homedir()): Promise<string[]> {
  const dirs = new Set<string>()
  for (const p of (process.env.PATH ?? '').split(':')) {
    if (p.trim()) dirs.add(p.trim())
  }
  const fixed = [
    join(process.cwd(), '.opencode-cli', 'node_modules', '.bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.local', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.pnpm'),
    join(home, 'Library', 'pnpm'),
    join(home, '.opencode', 'bin'),
  ]
  for (const d of fixed) dirs.add(d)

  // Also scan nvm node versions if present
  try {
    const nvmRoot = join(home, '.nvm', 'versions', 'node')
    const versions = await readdir(nvmRoot)
    for (const v of versions.sort().reverse()) {
      dirs.add(join(nvmRoot, v, 'bin'))
    }
  } catch { /* ignore */ }

  return [...dirs]
}

export async function findCliBinary(name: string, home = homedir()): Promise<string | null> {
  const dirs = await buildSearchPaths(home)
  for (const dir of dirs) {
    const candidate = join(dir, name)
    if (await isExecutable(candidate)) return candidate
  }
  return null
}

/** Detect installed local agent CLIs in priority order (`opencode` -> `codebuddy` -> `claude` -> `codex`). */
export async function detectLocalClis(home = homedir()): Promise<DetectedCli[]> {
  const specs: Array<{ id: CliBackendId; name: string }> = [
    { id: 'opencode', name: 'OpenCode CLI' },
    { id: 'codebuddy', name: 'CodeBuddy / WorkBuddy CLI' },
    { id: 'claude', name: 'Claude Code CLI' },
    { id: 'codex', name: 'Codex CLI' },
  ]
  const found = await Promise.all(specs.map(async (s) => {
    const bin = await findCliBinary(s.id, home)
    return bin ? { id: s.id, name: s.name, path: bin } : null
  }))
  return found.filter((x): x is DetectedCli => x !== null)
}

/** Parse `cli://opencode`, `cli://codebuddy`, `cli://claude`, `cli://codex`, or `cli://auto`. */
export function parseCliScheme(baseUrl: string): CliBackendId | 'auto' | null {
  const m = /^cli:\/\/(opencode|codebuddy|claude|codex|auto)\/?$/i.exec(baseUrl.trim())
  if (!m) return null
  return m[1]!.toLowerCase() as CliBackendId | 'auto'
}

/** Build OpenCode inline `OPENCODE_CONFIG_CONTENT` JSON mounting the local xmedia MCP endpoint. */
export function buildOpenCodeMcpConfig(mcpUrl: string): string {
  return JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    mcp: {
      xmedia: {
        type: 'remote',
        url: mcpUrl,
        enabled: true,
        oauth: false,
        timeout: 60_000,
      },
    },
  })
}

/** Build `--mcp-config` JSON for Claude Code / CodeBuddy CLI mounting the local xmedia HTTP MCP endpoint. */
export function buildClaudeMcpConfig(mcpUrl: string): string {
  return JSON.stringify({
    mcpServers: {
      xmedia: {
        type: 'http',
        url: mcpUrl,
      },
    },
  })
}

/** Build CLI argv for a given backend, optional model, and optional local MCP endpoint. */
export function buildCliArgs(id: CliBackendId, prompt: string, model?: string, mcpUrl?: string): string[] {
  const cleanModel = model?.trim() ?? ''
  const useModel = cleanModel !== '' && cleanModel.toLowerCase() !== 'auto'
  const cleanMcp = mcpUrl?.trim() ?? ''
  if (id === 'opencode') {
    const ocModel = useModel
      ? (cleanModel.includes('/') ? cleanModel : `opencode/${cleanModel}`)
      : ''
    return [
      '--standalone',
      'run',
      '--format', 'json',
      '--archived',
      '--auto',
      ...(ocModel ? ['--model', ocModel] : []),
      prompt,
    ]
  }
  if (id === 'codebuddy') {
    return [
      '-p',
      '--output-format', 'stream-json',
      '--permission-mode', 'acceptEdits',
      ...(cleanMcp ? ['--mcp-config', buildClaudeMcpConfig(cleanMcp)] : []),
      ...(useModel ? ['--model', cleanModel] : []),
      prompt,
    ]
  }
  if (id === 'claude') {
    return [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      ...(cleanMcp ? ['--mcp-config', buildClaudeMcpConfig(cleanMcp), '--allowedTools', 'mcp__xmedia__*'] : []),
      ...(useModel && /^claude/i.test(cleanModel) ? ['--model', cleanModel] : []),
      prompt,
    ]
  }
  return ['exec', prompt]
}

/** Parse one line of `stream-json` output from `codebuddy -p` or `claude -p`. */
export function parseStreamJsonLine(line: string): {
  texts: string[]
  tools: string[]
  result?: string
  isError?: boolean
  parsed: boolean
} {
  const trimmed = line.trim()
  if (!trimmed) return { texts: [], tools: [], parsed: false }
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return { texts: [], tools: [], parsed: false }
  }
  const texts: string[] = []
  const tools: string[] = []
  const etype = obj.type
  if (etype === 'assistant') {
    const msg = obj.message as { content?: Array<{ type?: string; text?: string; name?: string }> } | undefined
    for (const c of msg?.content ?? []) {
      if (c.type === 'text' && typeof c.text === 'string' && c.text) texts.push(c.text)
      else if (c.type === 'tool_use' && typeof c.name === 'string' && c.name) tools.push(c.name)
    }
    return { texts, tools, parsed: true }
  }
  if (etype === 'text') {
    const part = obj.part as { text?: string } | undefined
    const txt = typeof part?.text === 'string' ? part.text : (typeof obj.text === 'string' ? obj.text : '')
    if (txt) texts.push(txt)
    return { texts, tools, parsed: true }
  }
  if (etype === 'tool_use') {
    const part = obj.part as { tool?: string; name?: string } | undefined
    const name = part?.tool ?? part?.name ?? (typeof obj.name === 'string' ? obj.name : '')
    if (name) tools.push(name)
    return { texts, tools, parsed: true }
  }
  if (etype === 'error') {
    const errObj = obj.error as { message?: string; data?: { message?: string } } | undefined
    const msg = errObj?.data?.message ?? errObj?.message ?? (typeof obj.message === 'string' ? obj.message : 'CLI error')
    return { texts, tools, result: msg, isError: true, parsed: true }
  }
  if (etype === 'result') {
    const result = typeof obj.result === 'string' ? obj.result : undefined
    const isError = Boolean(obj.is_error)
    return { texts, tools, ...(result !== undefined ? { result } : {}), isError, parsed: true }
  }
  return { texts, tools, parsed: true }
}

/** Spawn the detected CLI backend, stream assistant deltas, and respect AbortSignal / timeout / idle stall. */
export async function runCliBackend(opts: CliRunOptions): Promise<CliRunResult> {
  const { cli, prompt, model, mcpUrl, signal, onDelta, onTool } = opts
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
  const idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_CLI_IDLE_TIMEOUT_MS
  const args = buildCliArgs(cli.id, prompt, model, mcpUrl)
  const searchPaths = await buildSearchPaths()
  const cleanMcp = mcpUrl?.trim() ?? ''
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: searchPaths.join(':'),
    ...(cli.id === 'opencode' && cleanMcp ? { OPENCODE_CONFIG_CONTENT: buildOpenCodeMcpConfig(cleanMcp) } : {}),
  }

  return new Promise<CliRunResult>((resolve, reject) => {
    const proc = spawn(cli.path, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdoutBuf = ''
    let stderrBuf = ''
    const plainLines: string[] = []
    const texts: string[] = []
    const steps: Array<{ name: string; result?: unknown; error?: string }> = []
    let resultText = ''
    let isError = false
    let settled = false
    let aborted = false
    let hasOutput = false
    let lastOutputAt = Date.now()
    let killTimer: ReturnType<typeof setTimeout> | null = null

    const killWithEscalation = (): void => {
      try { proc.kill('SIGTERM') } catch { /* ignore */ }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try { proc.kill('SIGKILL') } catch { /* ignore */ }
        }, 1_500)
      }
    }

    const cleanup = (): void => {
      clearTimeout(timer)
      clearInterval(idleWatcher)
      if (killTimer) clearTimeout(killTimer)
      signal?.removeEventListener('abort', onAbort)
    }

    const finish = (res: CliRunResult): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(res)
    }

    const onAbort = (): void => {
      aborted = true
      killWithEscalation()
    }
    if (signal?.aborted) {
      onAbort()
    } else {
      signal?.addEventListener('abort', onAbort, { once: true })
    }

    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL') } catch { /* ignore */ }
      finish({
        ok: false,
        answer: `${cli.name} 执行超时（${Math.round(timeoutMs / 1000)}s）`,
        steps,
        cli: cli.id,
        exitCode: -1,
      })
    }, timeoutMs)

    const idleWatcher = setInterval(() => {
      if (settled || !hasOutput) return
      if (Date.now() - lastOutputAt >= idleTimeoutMs) {
        killWithEscalation()
      }
    }, 2_000)

    const handleLine = (rawLine: string): void => {
      const trimmed = rawLine.trim()
      if (!trimmed) return
      lastOutputAt = Date.now()
      const ev = parseStreamJsonLine(trimmed)
      if (!ev.parsed) {
        plainLines.push(trimmed)
        hasOutput = true
        if (cli.id === 'codex') onDelta?.(`${trimmed}\n`)
        return
      }
      for (const t of ev.texts) {
        texts.push(t)
        hasOutput = true
        onDelta?.(t)
      }
      for (const toolName of ev.tools) {
        steps.push({ name: `${cli.id}:${toolName}`, result: { ok: true } })
        onTool?.(toolName)
      }
      if (ev.result) {
        resultText = ev.result
        hasOutput = true
      }
      if (ev.isError) isError = true
    }

    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      lastOutputAt = Date.now()
      stdoutBuf += chunk
      let nl: number
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, nl)
        stdoutBuf = stdoutBuf.slice(nl + 1)
        handleLine(line)
      }
    })

    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => {
      stderrBuf += chunk
    })

    proc.on('error', (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    })

    proc.on('close', (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf)
      if (aborted) {
        finish({ ok: false, answer: '已取消本轮智能体执行。', steps, cli: cli.id, exitCode: code ?? -1 })
        return
      }
      const answer = (resultText || texts[texts.length - 1] || plainLines.join('\n') || stderrBuf.trim()).trim()
      const exitCode = code ?? 0
      const ok = exitCode === 0 && !isError && answer !== ''
      finish({
        ok,
        answer: answer || (ok ? '(模型未返回文本)' : `${cli.name} 退出码 ${exitCode}`),
        steps,
        cli: cli.id,
        exitCode,
      })
    })
  })
}
