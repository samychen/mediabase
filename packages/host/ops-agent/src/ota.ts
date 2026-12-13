// @mediabase/ops-agent — lightweight atomic OTA updater with SHA-256 verification and automatic rollback.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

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

export function computeSha256File(filePath: string): string {
  const hash = createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

/**
 * Perform a verified atomic OTA binary/bundle replacement:
 *  1. Verify candidate exists and matches expectedSha256.
 *  2. Stage candidate beside targetPath so rename is same-filesystem atomic.
 *  3. Back up current targetPath (if present) to `<targetPath>.bak.<ts>`.
 *  4. Atomically rename staged file into targetPath.
 *  5. Run optional healthCheck(); on failure, restore backup automatically.
 */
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

    // Atomic swap on POSIX filesystems (same directory)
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
        // Automatic rollback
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
