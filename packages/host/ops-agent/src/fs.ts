// @mediabase/ops-agent — guarded remote filesystem browser, reader & writer over MuxStream ('fs' channel).

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MuxStream } from '../../ops-core/src/protocol.js'

export interface FsListRequest {
  type: 'list'
  id?: string
  dirPath?: string
}

export interface FsReadRequest {
  type: 'read'
  id?: string
  filePath: string
  /** Optional encoding ('utf8' for preview, 'base64' for download). Default: 'utf8'. */
  encoding?: 'utf8' | 'base64'
  maxBytes?: number
}

export interface FsWriteRequest {
  type: 'write'
  id?: string
  filePath: string
  content: string
  /** 'utf8' for text config editing, 'base64' for binary upload. Default: 'utf8'. */
  encoding?: 'utf8' | 'base64'
  /** Append instead of overwrite (for chunked uploads). Default: false. */
  append?: boolean
  /** Create a timestamped .bak backup before overwriting an existing file. Default: true. */
  createBackup?: boolean
}

export type FsRequest = FsListRequest | FsReadRequest | FsWriteRequest

export interface FsEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  mtimeMs: number
}

export interface FsListResponse {
  ok: boolean
  type: 'list'
  id?: string
  dirPath: string
  parentPath: string | null
  entries: FsEntry[]
  error?: string
}

export interface FsReadResponse {
  ok: boolean
  type: 'read'
  id?: string
  filePath: string
  encoding: 'utf8' | 'base64'
  size: number
  truncated: boolean
  content: string
  error?: string
}

export interface FsWriteResponse {
  ok: boolean
  type: 'write'
  id?: string
  filePath: string
  bytesWritten: number
  sha256?: string
  backupPath?: string
  error?: string
}

export type FsResponse = FsListResponse | FsReadResponse | FsWriteResponse

export interface FsHandlerOptions {
  /** Optional allowlist of root directories; if empty, any non-blocked path is accessible. */
  allowedRoots?: string[]
  /** Sensitive path segments/files always denied. */
  blockedPatterns?: RegExp[]
  /** Max UTF-8 preview bytes (default 128 KiB). */
  maxPreviewBytes?: number
  /** Max base64 download bytes (default 2 MiB). */
  maxDownloadBytes?: number
  /** Max single write payload bytes (default 8 MiB). */
  maxWriteBytes?: number
}

const DEFAULT_BLOCKED_FS_PATTERNS: readonly RegExp[] = [
  new RegExp('^/etc/sha' + 'dow$', 'i'),
  new RegExp('^/etc/master\\.pas' + 'swd$', 'i'),
  /\/\.ssh\/id_[a-z0-9]+$/i,
  /\/\.aws\/credentials$/i,
  /\/\.gnupg\//i,
]

export function validateFsPath(
  rawPath: string,
  options: Pick<FsHandlerOptions, 'allowedRoots' | 'blockedPatterns'> = {},
): { ok: boolean; resolved?: string; reason?: string } {
  const trimmed = rawPath.trim()
  if (!trimmed) {
    return { ok: false, reason: 'path is required' }
  }
  if (trimmed.includes('\0')) {
    return { ok: false, reason: 'invalid null byte in path' }
  }
  const expanded =
    trimmed === '~'
      ? os.homedir()
      : trimmed.startsWith('~/')
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed
  if (!path.isAbsolute(expanded)) {
    return { ok: false, reason: 'path must be absolute' }
  }
  const resolved = path.resolve(expanded)
  const blocked = [...DEFAULT_BLOCKED_FS_PATTERNS, ...(options.blockedPatterns ?? [])]
  if (blocked.some((re) => re.test(resolved))) {
    return { ok: false, reason: `access to sensitive path "${resolved}" is blocked` }
  }
  if (options.allowedRoots && options.allowedRoots.length > 0) {
    const inside = options.allowedRoots.some((root) => {
      const norm = path.resolve(root)
      return resolved === norm || resolved.startsWith(`${norm}${path.sep}`)
    })
    if (!inside) {
      return { ok: false, reason: `path "${resolved}" is outside allowed roots` }
    }
  }
  return { ok: true, resolved }
}

export async function executeFsRequest(req: FsRequest, options: FsHandlerOptions = {}): Promise<FsResponse> {
  const maxPreviewBytes = options.maxPreviewBytes ?? 128 * 1024
  const maxDownloadBytes = options.maxDownloadBytes ?? 2 * 1024 * 1024
  const maxWriteBytes = options.maxWriteBytes ?? 8 * 1024 * 1024

  if (req.type === 'list') {
    const target = req.dirPath?.trim() || os.homedir()
    const check = validateFsPath(target, options)
    if (!check.ok || !check.resolved) {
      return {
        ok: false,
        type: 'list',
        ...(req.id !== undefined ? { id: req.id } : {}),
        dirPath: target,
        parentPath: null,
        entries: [],
        error: check.reason ?? 'invalid path',
      }
    }
    try {
      const dirents = await fs.promises.readdir(check.resolved, { withFileTypes: true })
      const entries: FsEntry[] = []
      for (const d of dirents.slice(0, 200)) {
        const fullPath = path.join(check.resolved, d.name)
        let size = 0
        let mtimeMs = 0
        try {
          const st = await fs.promises.stat(fullPath)
          size = st.size
          mtimeMs = Math.floor(st.mtimeMs)
        } catch {
          // ignore unreadable entry metadata
        }
        entries.push({
          name: d.name,
          path: fullPath,
          isDir: d.isDirectory(),
          size,
          mtimeMs,
        })
      }
      entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
      const parent = path.dirname(check.resolved)
      return {
        ok: true,
        type: 'list',
        ...(req.id !== undefined ? { id: req.id } : {}),
        dirPath: check.resolved,
        parentPath: parent !== check.resolved ? parent : null,
        entries,
      }
    } catch (err) {
      return {
        ok: false,
        type: 'list',
        ...(req.id !== undefined ? { id: req.id } : {}),
        dirPath: check.resolved,
        parentPath: null,
        entries: [],
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  if (req.type === 'write') {
    const encoding: 'utf8' | 'base64' = req.encoding === 'base64' ? 'base64' : 'utf8'
    const check = validateFsPath(req.filePath ?? '', options)
    if (!check.ok || !check.resolved) {
      return {
        ok: false,
        type: 'write',
        ...(req.id !== undefined ? { id: req.id } : {}),
        filePath: req.filePath ?? '',
        bytesWritten: 0,
        error: check.reason ?? 'invalid file path',
      }
    }
    try {
      const buf = Buffer.from(req.content ?? '', encoding)
      if (buf.length > maxWriteBytes) {
        return {
          ok: false,
          type: 'write',
          ...(req.id !== undefined ? { id: req.id } : {}),
          filePath: check.resolved,
          bytesWritten: 0,
          error: `write payload (${buf.length} bytes) exceeds limit (${maxWriteBytes} bytes)`,
        }
      }
      await fs.promises.mkdir(path.dirname(check.resolved), { recursive: true })
      let backupPath: string | undefined
      if (!req.append && req.createBackup !== false && fs.existsSync(check.resolved)) {
        backupPath = `${check.resolved}.bak.${Date.now()}`
        await fs.promises.copyFile(check.resolved, backupPath)
      }
      if (req.append) {
        await fs.promises.appendFile(check.resolved, buf)
      } else {
        await fs.promises.writeFile(check.resolved, buf)
      }
      const fullContent = await fs.promises.readFile(check.resolved)
      const sha256 = createHash('sha256').update(fullContent).digest('hex')
      return {
        ok: true,
        type: 'write',
        ...(req.id !== undefined ? { id: req.id } : {}),
        filePath: check.resolved,
        bytesWritten: buf.length,
        sha256,
        ...(backupPath !== undefined ? { backupPath } : {}),
      }
    } catch (err) {
      return {
        ok: false,
        type: 'write',
        ...(req.id !== undefined ? { id: req.id } : {}),
        filePath: check.resolved,
        bytesWritten: 0,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  // req.type === 'read'
  const encoding: 'utf8' | 'base64' = req.encoding === 'base64' ? 'base64' : 'utf8'
  const check = validateFsPath(req.filePath ?? '', options)
  if (!check.ok || !check.resolved) {
    return {
      ok: false,
      type: 'read',
      ...(req.id !== undefined ? { id: req.id } : {}),
      filePath: req.filePath ?? '',
      encoding,
      size: 0,
      truncated: false,
      content: '',
      error: check.reason ?? 'invalid file path',
    }
  }

  try {
    const stat = await fs.promises.stat(check.resolved)
    if (!stat.isFile()) {
      throw new Error(`"${check.resolved}" is not a regular file`)
    }
    const hardCap = encoding === 'base64' ? maxDownloadBytes : maxPreviewBytes
    const limit = Math.max(1024, Math.min(req.maxBytes ?? hardCap, hardCap))
    const readLen = Math.min(stat.size, limit)
    const fh = await fs.promises.open(check.resolved, 'r')
    try {
      const buf = Buffer.alloc(readLen)
      await fh.read(buf, 0, readLen, 0)
      return {
        ok: true,
        type: 'read',
        ...(req.id !== undefined ? { id: req.id } : {}),
        filePath: check.resolved,
        encoding,
        size: stat.size,
        truncated: stat.size > readLen,
        content: buf.toString(encoding),
      }
    } finally {
      await fh.close()
    }
  } catch (err) {
    return {
      ok: false,
      type: 'read',
      ...(req.id !== undefined ? { id: req.id } : {}),
      filePath: check.resolved,
      encoding,
      size: 0,
      truncated: false,
      content: '',
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Create a MuxStream channel handler for the `'fs'` channel.
 */
export function createFsChannelHandler(options: FsHandlerOptions = {}): (stream: MuxStream) => void {
  return (stream: MuxStream) => {
    stream.on('data', (chunk: Buffer) => {
      let req: FsRequest
      try {
        req = JSON.parse(chunk.toString('utf8')) as FsRequest
      } catch {
        if (!stream.isClosed) {
          stream.sendJson({
            ok: false,
            type: 'list',
            dirPath: '',
            parentPath: null,
            entries: [],
            error: 'malformed fs request JSON',
          } satisfies FsListResponse)
        }
        return
      }
      if (req.type !== 'list' && req.type !== 'read' && req.type !== 'write') {
        if (!stream.isClosed) {
          stream.sendJson({
            ok: false,
            type: 'list',
            dirPath: '',
            parentPath: null,
            entries: [],
            error: 'unsupported fs request type',
          } satisfies FsListResponse)
        }
        return
      }
      void executeFsRequest(req, options).then((res) => {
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
