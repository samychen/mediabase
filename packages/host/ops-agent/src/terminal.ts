// @mediabase/ops-agent — guarded remote command / terminal session handler over MuxStream.

import { spawn } from 'node:child_process'
import type { MuxStream } from '../../ops-core/src/protocol.js'
import { CommandPolicy, type CommandPolicyOptions } from '../../ops-core/src/security.js'

export interface TerminalRequestMessage {
  type: 'exec'
  id?: string
  command: string
  cwd?: string
  timeoutMs?: number
}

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
 * Enforces CommandPolicy on the agent side (defense-in-depth) before spawning any command.
 */
export function createTerminalChannelHandler(options: TerminalHandlerOptions = {}): (stream: MuxStream) => void {
  const policy = options.policy instanceof CommandPolicy ? options.policy : new CommandPolicy(options.policy)
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000
  const maxOutputBytes = options.maxOutputBytes ?? 512 * 1024

  return (stream: MuxStream) => {
    stream.on('data', (chunk: Buffer) => {
      let msg: TerminalRequestMessage
      try {
        msg = JSON.parse(chunk.toString('utf8')) as TerminalRequestMessage
      } catch {
        if (!stream.isClosed) {
          stream.sendJson({ type: 'error', message: 'malformed terminal request JSON' } satisfies TerminalResponseMessage)
        }
        return
      }

      if (msg.type !== 'exec' || typeof msg.command !== 'string') {
        if (!stream.isClosed) {
          stream.sendJson({
            type: 'error',
            ...(msg.id !== undefined ? { id: msg.id } : {}),
            message: 'unsupported terminal request type',
          } satisfies TerminalResponseMessage)
        }
        return
      }

      const verdict = policy.evaluate(msg.command)
      if (!verdict.allowed) {
        if (!stream.isClosed) {
          stream.sendJson({
            type: 'denied',
            ...(msg.id !== undefined ? { id: msg.id } : {}),
            reason: verdict.reason ?? 'command blocked by policy',
            ...(verdict.matchedRule !== undefined ? { matchedRule: verdict.matchedRule } : {}),
          } satisfies TerminalResponseMessage)
        }
        return
      }

      const timeoutMs = Math.max(500, Math.min(msg.timeoutMs ?? defaultTimeoutMs, 120_000))
      const child = spawn(msg.command, {
        shell: options.shell ?? true,
        ...(msg.cwd ? { cwd: msg.cwd } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      let emittedBytes = 0
      let finished = false

      const sendSafe = (payload: TerminalResponseMessage) => {
        if (!stream.isClosed) {
          try {
            stream.sendJson(payload)
          } catch {
            // stream closed while sending
          }
        }
      }

      const timer = setTimeout(() => {
        if (!finished) {
          child.kill('SIGTERM')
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
        sendSafe({
          type: 'error',
          ...(msg.id !== undefined ? { id: msg.id } : {}),
          message: err.message,
        })
      })

      child.once('close', (code, signal) => {
        finished = true
        clearTimeout(timer)
        sendSafe({
          type: 'exit',
          ...(msg.id !== undefined ? { id: msg.id } : {}),
          code,
          signal,
        })
      })

      stream.once('close', () => {
        if (!finished) {
          clearTimeout(timer)
          child.kill('SIGTERM')
        }
      })
    })
  }
}
