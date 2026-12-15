// @mediabase/ops-agent — guarded live log tailing & streaming follow handler over MuxStream ('logs' channel).

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { MuxStream } from '../../ops-core/src/protocol.js'

const execFileAsync = promisify(execFile)

export type LogSourceKind = 'file' | 'journald' | 'system'

export interface LogTailRequest {
  type: 'tail'
  id?: string
  source: LogSourceKind
  /** File path (for 'file') or systemd unit name (for 'journald'). */
  target?: string
  /** Number of trailing lines to return (1..500, default 100). */
  lines?: number
  /** Optional case-insensitive substring filter. */
  filter?: string
}

export interface LogFollowRequest {
  type: 'follow'
  id?: string
  source: LogSourceKind
  target?: string
  filter?: string
}

export interface LogUnfollowRequest {
  type: 'unfollow'
  id?: string
}

export type LogsRequest = LogTailRequest | LogFollowRequest | LogUnfollowRequest

export interface LogTailResponse {
  ok: boolean
  type?: 'tail'
  id?: string
  source: LogSourceKind
  target: string
  lines: string[]
  truncated?: boolean
  error?: string
}

export interface LogLineEvent {
  type: 'line' | 'follow-started' | 'follow-ended' | 'error'
  id?: string
  line?: string
  error?: string
}

export interface LogsHandlerOptions {
  /** Allowed directory prefixes for 'file' log tailing. */
  allowedPrefixes?: string[]
  /** Maximum tail bytes read from a file (default 256 KiB). */
  maxReadBytes?: number
}

const DEFAULT_ALLOWED_PREFIXES = [
  path.join('/', 'var', 'log'),
  '/tmp',
  '/private/tmp',
  path.join(os.homedir(), 'Library', 'Logs'),
]

const SAFE_UNIT_RE = /^[a-zA-Z0-9._@-]{1,128}$/

export function validateLogFilePath(
  filePath: string,
  allowedPrefixes: readonly string[],
): { ok: boolean; resolved?: string; reason?: string } {
  const trimmed = filePath.trim()
  if (!trimmed || !path.isAbsolute(trimmed)) {
    return { ok: false, reason: 'log path must be an absolute path' }
  }
  const resolved = path.resolve(trimmed)
  if (resolved.includes('\0')) {
    return { ok: false, reason: 'invalid null byte in path' }
  }
  const allowed = allowedPrefixes.some((prefix) => {
    const norm = path.resolve(prefix)
    return resolved === norm || resolved.startsWith(`${norm}${path.sep}`)
  })
  if (!allowed) {
    return { ok: false, reason: `path "${resolved}" is outside allowed log directories` }
  }
  return { ok: true, resolved }
}

async function readFileTailLines(
  filePath: string,
  maxLines: number,
  maxReadBytes: number,
): Promise<{ lines: string[]; truncated: boolean }> {
  const stat = await fs.promises.stat(filePath)
  if (!stat.isFile()) {
    throw new Error(`"${filePath}" is not a regular file`)
  }
  const size = stat.size
  const readSize = Math.min(size, maxReadBytes)
  const start = Math.max(0, size - readSize)
  const fh = await fs.promises.open(filePath, 'r')
  try {
    const buf = Buffer.alloc(readSize)
    await fh.read(buf, 0, readSize, start)
    const text = buf.toString('utf8')
    const allLines = text.split(/\r?\n/)
    if (start > 0 && allLines.length > 1) {
      allLines.shift()
    }
    if (allLines.length > 0 && allLines[allLines.length - 1] === '') {
      allLines.pop()
    }
    const truncated = allLines.length > maxLines || start > 0
    return {
      lines: allLines.slice(-maxLines),
      truncated,
    }
  } finally {
    await fh.close()
  }
}

export async function executeLogTail(
  req: LogTailRequest,
  options: LogsHandlerOptions = {},
): Promise<LogTailResponse> {
  const allowedPrefixes = options.allowedPrefixes ?? DEFAULT_ALLOWED_PREFIXES
  const maxReadBytes = options.maxReadBytes ?? 256 * 1024
  const maxLines = Math.max(1, Math.min(500, Math.floor(req.lines ?? 100)))
  const filterLower = req.filter?.trim().toLowerCase() || ''

  const applyFilter = (lines: string[]): string[] =>
    filterLower ? lines.filter((l) => l.toLowerCase().includes(filterLower)) : lines

  try {
    if (req.source === 'file') {
      const target = req.target?.trim() ?? ''
      const check = validateLogFilePath(target, allowedPrefixes)
      if (!check.ok || !check.resolved) {
        return {
          ok: false,
          ...(req.id !== undefined ? { id: req.id } : {}),
          source: 'file',
          target,
          lines: [],
          error: check.reason ?? 'invalid log path',
        }
      }
      const { lines, truncated } = await readFileTailLines(check.resolved, maxLines, maxReadBytes)
      return {
        ok: true,
        ...(req.id !== undefined ? { id: req.id } : {}),
        source: 'file',
        target: check.resolved,
        lines: applyFilter(lines),
        truncated,
      }
    }

    if (req.source === 'journald') {
      const unit = req.target?.trim() ?? ''
      if (unit && !SAFE_UNIT_RE.test(unit)) {
        return {
          ok: false,
          ...(req.id !== undefined ? { id: req.id } : {}),
          source: 'journald',
          target: unit,
          lines: [],
          error: 'invalid systemd unit name',
        }
      }
      const args = ['--no-pager', '-n', String(maxLines)]
      if (unit) args.push('-u', unit)
      const { stdout } = await execFileAsync('journalctl', args, {
        timeout: 5000,
        maxBuffer: 1024 * 1024,
      })
      const lines = stdout.split(/\r?\n/).filter((l) => l.length > 0)
      return {
        ok: true,
        ...(req.id !== undefined ? { id: req.id } : {}),
        source: 'journald',
        target: unit || 'system',
        lines: applyFilter(lines).slice(-maxLines),
      }
    }

    if (req.source === 'system') {
      if (process.platform === 'darwin') {
        const { stdout } = await execFileAsync(
          'log',
          ['show', '--last', '2m', '--style', 'compact'],
          { timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
        )
        const lines = stdout.split(/\r?\n/).filter((l) => l.length > 0)
        return {
          ok: true,
          ...(req.id !== undefined ? { id: req.id } : {}),
          source: 'system',
          target: 'darwin-unified-log',
          lines: applyFilter(lines).slice(-maxLines),
        }
      }
      const { stdout } = await execFileAsync('dmesg', ['--time-format', 'iso'], {
        timeout: 5000,
        maxBuffer: 1024 * 1024,
      })
      const lines = stdout.split(/\r?\n/).filter((l) => l.length > 0)
      return {
        ok: true,
        ...(req.id !== undefined ? { id: req.id } : {}),
        source: 'system',
        target: 'dmesg',
        lines: applyFilter(lines).slice(-maxLines),
      }
    }

    return {
      ok: false,
      ...(req.id !== undefined ? { id: req.id } : {}),
      source: req.source,
      target: req.target ?? '',
      lines: [],
      error: `unsupported log source: ${String(req.source)}`,
    }
  } catch (err) {
    return {
      ok: false,
      ...(req.id !== undefined ? { id: req.id } : {}),
      source: req.source,
      target: req.target ?? '',
      lines: [],
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Create a MuxStream channel handler for the `'logs'` channel.
 * Supports both one-shot `'tail'` and live streaming `'follow'` / `'unfollow'`.
 */
export function createLogsChannelHandler(options: LogsHandlerOptions = {}): (stream: MuxStream) => void {
  const allowedPrefixes = options.allowedPrefixes ?? DEFAULT_ALLOWED_PREFIXES

  return (stream: MuxStream) => {
    let stopFollow: (() => void) | null = null

    const cleanupFollow = () => {
      if (stopFollow) {
        const fn = stopFollow
        stopFollow = null
        fn()
      }
    }

    const sendSafe = (payload: LogTailResponse | LogLineEvent) => {
      if (!stream.isClosed) {
        try {
          stream.sendJson(payload)
        } catch {
          // ignore closed stream
        }
      }
    }

    stream.once('close', cleanupFollow)

    stream.on('data', (chunk: Buffer) => {
      let req: LogsRequest
      try {
        req = JSON.parse(chunk.toString('utf8')) as LogsRequest
      } catch {
        sendSafe({
          ok: false,
          source: 'file',
          target: '',
          lines: [],
          error: 'malformed log request JSON',
        })
        return
      }

      if (req.type === 'unfollow') {
        cleanupFollow()
        sendSafe({ type: 'follow-ended', ...(req.id !== undefined ? { id: req.id } : {}) })
        return
      }

      if (req.type === 'tail') {
        void executeLogTail(req, options).then((res) => sendSafe(res))
        return
      }

      if (req.type === 'follow') {
        cleanupFollow()
        const filterLower = req.filter?.trim().toLowerCase() || ''
        const emitLine = (line: string) => {
          if (!line) return
          if (filterLower && !line.toLowerCase().includes(filterLower)) return
          sendSafe({ type: 'line', ...(req.id !== undefined ? { id: req.id } : {}), line })
        }

        if (req.source === 'file') {
          const check = validateLogFilePath(req.target ?? '', allowedPrefixes)
          if (!check.ok || !check.resolved) {
            sendSafe({
              type: 'error',
              ...(req.id !== undefined ? { id: req.id } : {}),
              error: check.reason ?? 'invalid log path',
            })
            return
          }
          const filePath = check.resolved
          let offset = 0
          try {
            offset = fs.statSync(filePath).size
          } catch (err) {
            sendSafe({
              type: 'error',
              ...(req.id !== undefined ? { id: req.id } : {}),
              error: err instanceof Error ? err.message : String(err),
            })
            return
          }
          let partial = ''
          let reading = false
          const poll = () => {
            if (reading) return
            reading = true
            fs.stat(filePath, (err, st) => {
              if (err) {
                reading = false
                return
              }
              if (st.size < offset) offset = 0
              if (st.size === offset) {
                reading = false
                return
              }
              const len = Math.min(st.size - offset, 64 * 1024)
              const rs = fs.createReadStream(filePath, { start: offset, end: offset + len - 1 })
              const chunks: Buffer[] = []
              rs.on('data', (c: Buffer | string) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
              rs.on('end', () => {
                offset += len
                const text = partial + Buffer.concat(chunks).toString('utf8')
                const parts = text.split(/\r?\n/)
                partial = parts.pop() ?? ''
                for (const l of parts) emitLine(l)
                reading = false
              })
              rs.on('error', () => {
                reading = false
              })
            })
          }
          const timer = setInterval(poll, 350)
          timer.unref()
          stopFollow = () => clearInterval(timer)
          sendSafe({ type: 'follow-started', ...(req.id !== undefined ? { id: req.id } : {}) })
          return
        }

        if (req.source === 'journald') {
          const unit = req.target?.trim() ?? ''
          if (unit && !SAFE_UNIT_RE.test(unit)) {
            sendSafe({
              type: 'error',
              ...(req.id !== undefined ? { id: req.id } : {}),
              error: 'invalid systemd unit name',
            })
            return
          }
          const args = ['-f', '-n', '0', '--no-pager']
          if (unit) args.push('-u', unit)
          const child: ChildProcess = spawn('journalctl', args, { stdio: ['ignore', 'pipe', 'pipe'] })
          let partial = ''
          child.stdout?.on('data', (d: Buffer) => {
            const parts = (partial + d.toString('utf8')).split(/\r?\n/)
            partial = parts.pop() ?? ''
            for (const l of parts) emitLine(l)
          })
          child.once('error', (err) => {
            sendSafe({ type: 'error', ...(req.id !== undefined ? { id: req.id } : {}), error: err.message })
          })
          stopFollow = () => {
            try {
              child.kill('SIGTERM')
            } catch {
              // ignore
            }
          }
          sendSafe({ type: 'follow-started', ...(req.id !== undefined ? { id: req.id } : {}) })
          return
        }

        sendSafe({
          type: 'error',
          ...(req.id !== undefined ? { id: req.id } : {}),
          error: `live follow not supported for source "${String(req.source)}"`,
        })
        return
      }

      sendSafe({
        ok: false,
        source: 'file',
        target: '',
        lines: [],
        error: 'unsupported log request type',
      })
    })
  }
}
