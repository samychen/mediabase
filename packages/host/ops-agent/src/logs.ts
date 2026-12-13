// @mediabase/ops-agent — guarded live log tailing handler over MuxStream ('logs' channel).

import { execFile } from 'node:child_process'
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

export interface LogTailResponse {
  ok: boolean
  id?: string
  source: LogSourceKind
  target: string
  lines: string[]
  truncated?: boolean
  error?: string
}

export interface LogsHandlerOptions {
  /** Allowed directory prefixes for 'file' log tailing. */
  allowedPrefixes?: string[]
  /** Maximum tail bytes read from a file (default 256 KiB). */
  maxReadBytes?: number
}

const DEFAULT_ALLOWED_PREFIXES = [
  '/var/log',
  '/tmp',
  '/private/tmp',
  path.join(os.homedir(), 'Library', 'Logs'),
]

const SAFE_UNIT_RE = /^[a-zA-Z0-9._@-]{1,128}$/

export function validateLogFilePath(filePath: string, allowedPrefixes: readonly string[]): { ok: boolean; resolved?: string; reason?: string } {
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
    // Drop partial leading line if we started mid-file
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
 */
export function createLogsChannelHandler(options: LogsHandlerOptions = {}): (stream: MuxStream) => void {
  return (stream: MuxStream) => {
    stream.on('data', (chunk: Buffer) => {
      let req: LogTailRequest
      try {
        req = JSON.parse(chunk.toString('utf8')) as LogTailRequest
      } catch {
        if (!stream.isClosed) {
          stream.sendJson({
            ok: false,
            source: 'file',
            target: '',
            lines: [],
            error: 'malformed log tail request JSON',
          } satisfies LogTailResponse)
        }
        return
      }
      if (req.type !== 'tail') {
        if (!stream.isClosed) {
          stream.sendJson({
            ok: false,
            ...(req.id !== undefined ? { id: req.id } : {}),
            source: req.source ?? 'file',
            target: req.target ?? '',
            lines: [],
            error: 'unsupported log request type',
          } satisfies LogTailResponse)
        }
        return
      }
      void executeLogTail(req, options).then((res) => {
        if (!stream.isClosed) {
          try {
            stream.sendJson(res)
          } catch {
            // ignore closed stream
          }
        }
      })
    })
  }
}
