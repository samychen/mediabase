// @mediabase/ops-agent — lightweight atomic OTA updater with SHA-256 verification,
// automatic rollback, and multiplexed 'ota' channel handler.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { MuxStream } from '../../ops-core/src/protocol.js'

export interface OtaUpdateRequest {
  /** Target executable or bundle path on disk to replace atomically. */
  targetPath: string
  /** Path to the downloaded candidate artifact on disk. */
  candidatePath: string
  /** Expected lowercase/uppercase hex SHA-256 digest of candidatePath. */
  expectedSha256: string
  /** Target version label for backup naming and audit. */
  targetVersion: string
  /** Optional chmod mode to apply to the updated binary (default: 0o755). */
  mode?: number
  /** Optional health check executed after swap; returning false or throwing triggers rollback. */
  healthCheck?: (installedPath: string) => Promise<boolean> | boolean
}

export interface OtaUpdateResult {
  ok: boolean
  targetVersion: string
  sha256: string
  backupPath?: string
  rolledBack: boolean
  error?: string
}

export interface OtaChannelMessage {
  type: 'apply'
  id?: string
  targetPath: string
  candidatePath: string
  expectedSha256: string
  targetVersion: string
}

export function computeSha256File(filePath: string): string {
  const hash = createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

export async function applyOtaUpdate(req: OtaUpdateRequest): Promise<OtaUpdateResult> {
  if (!fs.existsSync(req.candidatePath)) {
    return {
      ok: false,
      targetVersion: req.targetVersion,
      sha256: '',
      rolledBack: false,
      error: `ota: candidate artifact not found: ${req.candidatePath}`,
    }
  }

  const actualSha = computeSha256File(req.candidatePath)
  const expected = req.expectedSha256.trim().toLowerCase()
  if (actualSha !== expected) {
    return {
      ok: false,
      targetVersion: req.targetVersion,
      sha256: actualSha,
      rolledBack: false,
      error: `ota: SHA-256 mismatch (expected ${expected}, got ${actualSha})`,
    }
  }

  const targetDir = path.dirname(req.targetPath)
  fs.mkdirSync(targetDir, { recursive: true })

  const stamp = `${Date.now()}-${process.pid}`
  const stagingPath = `${req.targetPath}.staging.${stamp}`
  const backupPath = `${req.targetPath}.bak.${stamp}`
  const hadOriginal = fs.existsSync(req.targetPath)

  try {
    fs.copyFileSync(req.candidatePath, stagingPath)
    fs.chmodSync(stagingPath, req.mode ?? 0o755)

    if (hadOriginal) {
      fs.copyFileSync(req.targetPath, backupPath)
    }

    fs.renameSync(stagingPath, req.targetPath)

    if (req.healthCheck) {
      let healthy = false
      let checkErr: string | undefined
      try {
        healthy = await req.healthCheck(req.targetPath)
      } catch (err) {
        checkErr = err instanceof Error ? err.message : String(err)
      }
      if (!healthy) {
        if (hadOriginal && fs.existsSync(backupPath)) {
          fs.renameSync(backupPath, req.targetPath)
        } else {
          fs.rmSync(req.targetPath, { force: true })
        }
        return {
          ok: false,
          targetVersion: req.targetVersion,
          sha256: actualSha,
          rolledBack: true,
          error: `ota: post-swap health check failed${checkErr ? `: ${checkErr}` : ''}; rolled back`,
        }
      }
    }

    return {
      ok: true,
      targetVersion: req.targetVersion,
      sha256: actualSha,
      ...(hadOriginal ? { backupPath } : {}),
      rolledBack: false,
    }
  } catch (err) {
    fs.rmSync(stagingPath, { force: true })
    let rolledBack = false
    if (hadOriginal && fs.existsSync(backupPath)) {
      try {
        fs.renameSync(backupPath, req.targetPath)
        rolledBack = true
      } catch {
        // best-effort rollback
      }
    }
    return {
      ok: false,
      targetVersion: req.targetVersion,
      sha256: actualSha,
      rolledBack,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Create a MuxStream channel handler for the `'ota'` channel.
 */
export function createOtaChannelHandler(): (stream: MuxStream) => void {
  return (stream) => {
    stream.on('data', (chunk: Buffer) => {
      let msg: OtaChannelMessage
      try {
        msg = JSON.parse(chunk.toString('utf8')) as OtaChannelMessage
      } catch {
        if (!stream.isClosed) {
          stream.sendJson({
            ok: false,
            targetVersion: '',
            sha256: '',
            rolledBack: false,
            error: 'malformed OTA request JSON',
          } satisfies OtaUpdateResult)
        }
        return
      }
      if (msg.type !== 'apply' || !msg.targetPath || !msg.candidatePath || !msg.expectedSha256) {
        if (!stream.isClosed) {
          stream.sendJson({
            ok: false,
            targetVersion: msg.targetVersion ?? '',
            sha256: '',
            rolledBack: false,
            error: 'invalid OTA apply payload',
          } satisfies OtaUpdateResult)
        }
        return
      }
      void applyOtaUpdate({
        targetPath: msg.targetPath,
        candidatePath: msg.candidatePath,
        expectedSha256: msg.expectedSha256,
        targetVersion: msg.targetVersion || 'unknown',
      }).then((res) => {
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
