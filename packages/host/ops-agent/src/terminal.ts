// @mediabase/ops-agent — guarded remote command / streaming terminal session handler over MuxStream.

import { spawn, type ChildProcess } from 'node:child_process'
import type { MuxStream } from '../../ops-core/src/protocol.js'
import { CommandPolicy, type CommandPolicyOptions } from '../../ops-core/src/security.js'

export interface TerminalExecMessage {
  type: 'exec'
  id?: string
  command: string
  cwd?: string
  timeoutMs?: number
}

export interface TerminalSignalMessage {
  type: 'signal'
  id?: string
  signal?: 'SIGINT' | 'SIGTERM' | 'SIGKILL'
}

export type TerminalRequestMessage = TerminalExecMessage | TerminalSignalMessage

export interface TerminalResponseMessage {
  type: 'stdout' | 'stderr' | 'exit' | 'denied' | 'error'
  id?: string
  data?: string
  code?: number | null
  signal?: string | null
  reason?: string
  matchedRule?: string
  message?: string
}

export interface TerminalHandlerOptions {
  policy?: CommandPolicy | CommandPolicyOptions
  defaultTimeoutMs?: number
  maxOutputBytes?: number
  shell?: string
}

/**
 * Create a MuxStream channel handler for the `'terminal'` channel.
 * Enforces CommandPolicy on the agent side (defense-in-depth) before spawning any command,
 * streams stdout/stderr chunks in real time, and supports SIGINT/SIGTERM cancellation.
 */
export function createTerminalChannelHandler(options: TerminalHandlerOptions = {}): (stream: MuxStream) => void {
  const policy = options.policy instanceof CommandPolicy ? options.policy : new CommandPolicy(options.policy)
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000
  const maxOutputBytes = options.maxOutputBytes ?? 512 * 1024

  return (stream: MuxStream) => {
    const activeChildren = new Map<string, ChildProcess>()

    const sendSafe = (payload: TerminalResponseMessage) => {
      if (!stream.isClosed) {
        try {
          stream.sendJson(payload)
        } catch {
          // stream closed while sending
        }
      }
    }

    const killTree = (child: ChildProcess, sig: NodeJS.Signals) => {
      try {
        if (process.platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0) {
          process.kill(-child.pid, sig)
          return
        }
      } catch {
        // fallback to direct kill
      }
      try {
        child.kill(sig)
      } catch {
        // ignore
      }
    }

    stream.once('close', () => {
      for (const child of activeChildren.values()) {
        killTree(child, 'SIGTERM')
      }
      activeChildren.clear()
    })

    stream.on('data', (chunk: Buffer) => {
      let msg: TerminalRequestMessage
      try {
        msg = JSON.parse(chunk.toString('utf8')) as TerminalRequestMessage
      } catch {
        sendSafe({ type: 'error', message: 'malformed terminal request JSON' })
        return
      }

      if (msg.type === 'signal') {
        const sig = msg.signal === 'SIGKILL' || msg.signal === 'SIGTERM' ? msg.signal : 'SIGINT'
        const targetId = msg.id
        if (targetId && activeChildren.has(targetId)) {
          killTree(activeChildren.get(targetId)!, sig)
        } else {
          for (const child of activeChildren.values()) {
            killTree(child, sig)
          }
        }
        return
      }

      if (msg.type !== 'exec' || typeof msg.command !== 'string') {
        sendSafe({
          type: 'error',
          ...(msg.id !== undefined ? { id: msg.id } : {}),
          message: 'unsupported terminal request type',
        })
        return
      }

      const verdict = policy.evaluate(msg.command)
      if (!verdict.allowed) {
        sendSafe({
          type: 'denied',
          ...(msg.id !== undefined ? { id: msg.id } : {}),
          reason: verdict.reason ?? 'command blocked by policy',
          ...(verdict.matchedRule !== undefined ? { matchedRule: verdict.matchedRule } : {}),
        })
        return
      }

      const reqKey = msg.id ?? `exec-${Date.now()}`
      const timeoutMs = Math.max(500, Math.min(msg.timeoutMs ?? defaultTimeoutMs, 300_000))
      const child = spawn(msg.command, {
        shell: options.shell ?? true,
        detached: process.platform !== 'win32',
        ...(msg.cwd ? { cwd: msg.cwd } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      activeChildren.set(reqKey, child)

      let emittedBytes = 0
      let finished = false

      const timer = setTimeout(() => {
        if (!finished) {
          killTree(child, 'SIGTERM')
          sendSafe({
            type: 'error',
            ...(msg.id !== undefined ? { id: msg.id } : {}),
            message: `command timed out after ${timeoutMs}ms`,
          })
        }
      }, timeoutMs)

      const forwardPipe = (kind: 'stdout' | 'stderr', data: Buffer) => {
        if (emittedBytes >= maxOutputBytes) return
        const slice = data.subarray(0, Math.max(0, maxOutputBytes - emittedBytes))
        emittedBytes += slice.length
        sendSafe({
          type: kind,
          ...(msg.id !== undefined ? { id: msg.id } : {}),
          data: slice.toString('utf8'),
        })
      }

      child.stdout?.on('data', (d: Buffer) => forwardPipe('stdout', d))
      child.stderr?.on('data', (d: Buffer) => forwardPipe('stderr', d))

      child.once('error', (err) => {
        finished = true
        clearTimeout(timer)
        activeChildren.delete(reqKey)
        sendSafe({
          type: 'error',
          ...(msg.id !== undefined ? { id: msg.id } : {}),
          message: err.message,
        })
      })

      child.once('close', (code, signal) => {
        finished = true
        clearTimeout(timer)
        activeChildren.delete(reqKey)
        sendSafe({
          type: 'exit',
          ...(msg.id !== undefined ? { id: msg.id } : {}),
          code,
          signal,
        })
      })
    })
  }
}
