// cua-bridge.ts — Lightweight stdio MCP client bridge for Cua Driver (`cua-driver mcp`).
// Discovers Cua Driver's desktop automation tools and registers them into mediabase's
// `ctx.tools` as `cua.<tool>` so xmedia AI Copilot and /mcp can invoke them with
// Human-in-the-loop write-operation approval (`mutates: true` for interactive actions).

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { RegistryService, RegistryTool, ToolArgs } from '@mediabase/protocol'
import type { DshAdapterLogger } from './dsh-adapter.js'

export interface CuaToolInfo {
  name: string
  rawName: string
  description: string
  mutates: boolean
}

export interface CuaBridgeConfig {
  autoConnect: boolean
  autoReconnect: boolean
  binary?: string
}

export interface CuaStatus {
  installed: boolean
  binary: string | null
  connected: boolean
  reconnecting: boolean
  reconnectAttempts: number
  pid: number | null
  tools: CuaToolInfo[]
  config: CuaBridgeConfig
  lastError?: string
}

export interface CuaBridgeOptions {
  configFile?: string
  reconnectBaseDelayMs?: number
  maxReconnectAttempts?: number
}

interface McpToolDef {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const READONLY_CUA_TOOL_RE = /^(?:list|get|find|read|inspect|screenshot|capture|status|tree|windows|apps|describe|query|snapshot|ping|doctor|version|health|permissions_status)/i

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function findCuaDriverBinary(explicit?: string): string | null {
  const candidates: string[] = []
  if (explicit && explicit.trim() !== '') candidates.push(explicit.trim())
  if (process.env.XMEDIA_CUA_BIN) candidates.push(process.env.XMEDIA_CUA_BIN.trim())
  if (process.env.CUA_DRIVER_BIN) candidates.push(process.env.CUA_DRIVER_BIN.trim())

  const binName = process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
  candidates.push(
    join(homedir(), '.local', 'bin', binName),
    join('/opt/homebrew/bin', binName),
    join('/usr/local/bin', binName),
  )

  const pathEnv = process.env.PATH ?? ''
  for (const dir of pathEnv.split(delimiter)) {
    if (dir) candidates.push(join(dir, binName))
  }

  for (const c of candidates) {
    if (c && existsSync(c) && isExecutable(c)) return c
  }
  return null
}

export function classifyCuaMutates(rawName: string): boolean {
  return !READONLY_CUA_TOOL_RE.test(rawName.trim())
}

export class CuaDriverBridge {
  private readonly registry: RegistryService
  private readonly log: DshAdapterLogger
  private readonly configFile: string | undefined
  private readonly reconnectBaseDelayMs: number
  private readonly maxReconnectAttempts: number
  private child: ChildProcessWithoutNullStreams | null = null
  private connectedBinary: string | null = null
  private lastConnectOpts: { binary?: string; args?: string[]; timeoutMs?: number } = {}
  private nextId = 1
  private pending = new Map<number, PendingRpc>()
  private disposers: Array<() => void> = []
  private mountedTools: CuaToolInfo[] = []
  private lastError = ''
  private stdoutBuf = ''
  private manualDisconnect = false
  private reconnecting = false
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private cfg: CuaBridgeConfig = { autoConnect: false, autoReconnect: true }

  constructor(registry: RegistryService, log: DshAdapterLogger, opts: CuaBridgeOptions = {}) {
    this.registry = registry
    this.log = log
    this.configFile = opts.configFile
    this.reconnectBaseDelayMs = opts.reconnectBaseDelayMs ?? 1500
    this.maxReconnectAttempts = opts.maxReconnectAttempts ?? 3
    this.loadConfig()
  }

  private loadConfig(): void {
    if (!this.configFile || !existsSync(this.configFile)) return
    try {
      const parsed = JSON.parse(readFileSync(this.configFile, 'utf8')) as Partial<CuaBridgeConfig>
      this.cfg = {
        autoConnect: parsed.autoConnect === true,
        autoReconnect: parsed.autoReconnect !== false,
        ...(typeof parsed.binary === 'string' && parsed.binary.trim() ? { binary: parsed.binary.trim() } : {}),
      }
    } catch { /* ignore malformed config */ }
  }

  private saveConfig(): void {
    if (!this.configFile) return
    try {
      mkdirSync(dirname(this.configFile), { recursive: true })
      writeFileSync(this.configFile, JSON.stringify(this.cfg, null, 2), 'utf8')
    } catch { /* ignore write errors */ }
  }

  getConfig(): CuaBridgeConfig {
    return { ...this.cfg }
  }

  setConfig(patch: Partial<CuaBridgeConfig>): CuaBridgeConfig {
    const nextBinary = patch.binary !== undefined ? patch.binary.trim() : this.cfg.binary
    this.cfg = {
      autoConnect: patch.autoConnect !== undefined ? Boolean(patch.autoConnect) : this.cfg.autoConnect,
      autoReconnect: patch.autoReconnect !== undefined ? Boolean(patch.autoReconnect) : this.cfg.autoReconnect,
      ...(nextBinary ? { binary: nextBinary } : {}),
    }
    if (!this.cfg.autoReconnect) this.cancelReconnect()
    this.saveConfig()
    return this.getConfig()
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.reconnecting = false
  }

  private scheduleReconnect(): void {
    if (this.manualDisconnect || !this.cfg.autoReconnect) return
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.reconnecting = false
      return
    }
    if (this.reconnectTimer) return
    const attempt = this.reconnectAttempts + 1
    const delayMs = this.reconnectBaseDelayMs * Math.pow(2, this.reconnectAttempts)
    this.reconnecting = true
    this.reconnectAttempts = attempt
    this.log.info(`cua-driver 意外断开，将在 ${delayMs}ms 后自动重连 (${attempt}/${this.maxReconnectAttempts})`)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.manualDisconnect || !this.cfg.autoReconnect) {
        this.reconnecting = false
        return
      }
      void this.connect(this.lastConnectOpts).catch((e) => {
        this.log.warn(`cua-driver 自动重连第 ${attempt} 次失败`, { error: e instanceof Error ? e.message : String(e) })
        if (!this.manualDisconnect && this.cfg.autoReconnect && this.reconnectAttempts < this.maxReconnectAttempts) {
          this.scheduleReconnect()
        } else {
          this.reconnecting = false
        }
      })
    }, delayMs)
  }

  status(): CuaStatus {
    const detected = this.connectedBinary ?? findCuaDriverBinary(this.cfg.binary)
    return {
      installed: Boolean(detected),
      binary: detected,
      connected: Boolean(this.child && !this.child.killed && this.child.exitCode === null),
      reconnecting: this.reconnecting,
      reconnectAttempts: this.reconnectAttempts,
      pid: this.child?.pid ?? null,
      tools: [...this.mountedTools],
      config: this.getConfig(),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    }
  }

  private clearTools(): void {
    while (this.disposers.length > 0) {
      const d = this.disposers.pop()
      try { d?.() } catch { /* ignore */ }
    }
    this.mountedTools = []
  }

  private rejectAllPending(reason: string): void {
    for (const [id, slot] of this.pending) {
      clearTimeout(slot.timer)
      slot.reject(new Error(reason))
      this.pending.delete(id)
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('Content-Length:') || trimmed.startsWith('Content-Type:')) return
    let msg: { id?: number; result?: unknown; error?: { code?: number; message?: string } }
    try {
      msg = JSON.parse(trimmed) as { id?: number; result?: unknown; error?: { code?: number; message?: string } }
    } catch {
      return
    }
    if (typeof msg.id !== 'number') return
    const slot = this.pending.get(msg.id)
    if (!slot) return
    this.pending.delete(msg.id)
    clearTimeout(slot.timer)
    if (msg.error) {
      slot.reject(new Error(msg.error.message ?? `MCP error ${msg.error.code ?? -1}`))
    } else {
      slot.resolve(msg.result)
    }
  }

  private sendRpc<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<T> {
    if (!this.child || this.child.killed || this.child.exitCode !== null) {
      return Promise.reject(new Error('cua-driver 未连接'))
    }
    const id = this.nextId++
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`cua-driver MCP 调用超时 (${method})`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      })
      try {
        this.child!.stdin.write(payload)
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  private sendNotify(method: string, params: Record<string, unknown> = {}): void {
    if (!this.child || this.child.killed || this.child.exitCode !== null) return
    try {
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
    } catch { /* ignore */ }
  }

  async connect(opts: { binary?: string; args?: string[]; timeoutMs?: number } = {}): Promise<CuaStatus> {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.status()
    }
    this.cancelReconnect()
    this.cleanupProcessOnly()
    this.manualDisconnect = false
    this.lastError = ''
    this.lastConnectOpts = { ...opts }

    const binary = findCuaDriverBinary(opts.binary ?? this.cfg.binary)
    if (!binary) {
      this.lastError = '未找到 cua-driver 可执行文件（请先运行安装脚本并授予 macOS 辅助功能与录屏权限）'
      throw new Error(this.lastError)
    }

    const args = opts.args && opts.args.length > 0 ? opts.args : ['mcp']
    const child = spawn(binary, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    })
    this.child = child
    this.connectedBinary = binary
    this.stdoutBuf = ''

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      this.stdoutBuf += chunk
      let idx = this.stdoutBuf.indexOf('\n')
      while (idx >= 0) {
        const line = this.stdoutBuf.slice(0, idx)
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1)
        this.handleLine(line)
        idx = this.stdoutBuf.indexOf('\n')
      }
    })

    let stderrTail = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-800)
    })

    let handshakeDone = false
    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null
        this.clearTools()
        this.rejectAllPending(`cua-driver 已退出 (code=${code}, signal=${signal})`)
        if (code && code !== 0) {
          this.lastError = stderrTail.trim() || `cua-driver 异常退出 (code=${code})`
        }
        this.log.info('cua-driver MCP 已断开', { code, signal })
        if (handshakeDone && !this.manualDisconnect && this.cfg.autoReconnect) {
          this.scheduleReconnect()
        }
      }
    })

    child.on('error', (err) => {
      this.lastError = err.message
      this.rejectAllPending(`cua-driver 启动失败: ${err.message}`)
    })

    const timeout = opts.timeoutMs ?? 15_000
    try {
      await this.sendRpc('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'xmedia', version: '0.1.6' },
      }, timeout)
      this.sendNotify('notifications/initialized', {})

      const listRes = await this.sendRpc<{ tools?: McpToolDef[] }>('tools/list', {}, timeout)
      const defs = Array.isArray(listRes?.tools) ? listRes.tools : []
      for (const def of defs) {
        if (!def?.name) continue
        const rawName = def.name.trim()
        const finalName = rawName.startsWith('cua.') ? rawName : `cua.${rawName}`
        const mutates = classifyCuaMutates(rawName)
        const description = def.description
          ? `[Cua Driver] ${def.description}`
          : `[Cua Driver] 桌面操作工具 ${rawName}`
        const tool: RegistryTool = {
          name: finalName,
          description,
          mutates,
          execute: async (toolArgs: ToolArgs) => {
            return await this.sendRpc('tools/call', {
              name: rawName,
              arguments: toolArgs ?? {},
            }, 30_000)
          },
        }
        const dispose = this.registry.register(tool)
        this.disposers.push(dispose)
        this.mountedTools.push({ name: finalName, rawName, description, mutates })
      }
      handshakeDone = true
      this.reconnecting = false
      this.reconnectAttempts = 0
      this.log.info(`cua-driver MCP 已连接并桥接 ${this.mountedTools.length} 个桌面工具`, {
        binary,
        tools: this.mountedTools.map((t) => t.name),
      })
      return this.status()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.lastError = stderrTail.trim() ? `${msg} (${stderrTail.trim().slice(0, 200)})` : msg
      this.cleanupProcessOnly()
      throw new Error(this.lastError)
    }
  }

  private cleanupProcessOnly(): boolean {
    const wasConnected = Boolean(this.child)
    this.clearTools()
    this.rejectAllPending('cua-driver 已断开')
    if (this.child) {
      const proc = this.child
      this.child = null
      try { proc.kill('SIGTERM') } catch { /* ignore */ }
    }
    return wasConnected
  }

  disconnect(): boolean {
    this.manualDisconnect = true
    this.cancelReconnect()
    this.reconnectAttempts = 0
    return this.cleanupProcessOnly()
  }
}
