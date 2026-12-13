// Shared FFmpeg binary resolution and graceful SIGTERM → SIGKILL child teardown
// for host-side supervised media pipelines (vision composite, replay playout, FunASR PCM bridge).

import { existsSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'

const DEFAULT_FFMPEG_CANDIDATES = [
  '/opt/homebrew/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
  '/usr/bin/ffmpeg',
] as const

/**
 * Resolves the local FFmpeg executable, honoring `FFMPEG_BIN` if set,
 * then probing standard macOS/Linux install paths before falling back to PATH.
 */
export function resolveFfmpegBinary(override?: string): string {
  const explicit = (override ?? process.env.FFMPEG_BIN ?? '').trim()
  if (explicit && existsSync(explicit)) return explicit
  for (const candidate of DEFAULT_FFMPEG_CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  return explicit || 'ffmpeg'
}

/**
 * Terminates a child process with SIGTERM and escalates to SIGKILL if it does
 * not exit within `graceMs` (default 2000 ms), preventing zombie FFmpeg processes
 * on stalled RTSP/RTMP sockets.
 */
export function killChildGracefully(child: ChildProcess, graceMs = 2000): Promise<void> {
  return new Promise((resolve) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    child.once('exit', done)
    child.once('error', done)
    try {
      child.kill('SIGTERM')
    } catch {
      done()
      return
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
      done()
    }, Math.max(200, graceMs))
  })
}
