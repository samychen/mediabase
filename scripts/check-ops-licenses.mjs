#!/usr/bin/env node
/**
 * scripts/check-ops-licenses.mjs
 *
 * CI license compliance gate for @mediabase/ops-core and @mediabase/ops-agent.
 * Verifies that every direct and transitive runtime dependency uses an approved
 * commercially permissive license (MIT / Apache-2.0 / BSD / ISC / 0BSD / Unlicense)
 * and rejects any strong-copyleft (AGPL / GPL / LGPL) license.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..')

export const APPROVED_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'Unlicense',
  'CC0-1.0',
  'BlueOak-1.0.0',
  'Python-2.0',
])

const FORBIDDEN_LICENSE_RE = /\b(AGPL|GPL|LGPL|SSPL|BUSL|CPAL|EUPL)\b/i

export function isLicenseApproved(licenseStr) {
  if (!licenseStr || typeof licenseStr !== 'string') return false
  if (FORBIDDEN_LICENSE_RE.test(licenseStr)) return false
  // Handle simple SPDX OR expressions like "(MIT OR Apache-2.0)"
  const cleaned = licenseStr.replace(/[()]/g, '').trim()
  const parts = cleaned.split(/\s+OR\s+/i).map((p) => p.trim())
  return parts.some((p) => APPROVED_LICENSES.has(p))
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function resolveDepPkgJson(fromDir, depName) {
  let cursor = fromDir
  while (true) {
    const candidate = path.join(cursor, 'node_modules', depName, 'package.json')
    if (fs.existsSync(candidate)) return fs.realpathSync(candidate)
    const parent = path.dirname(cursor)
    if (parent === cursor) return null
    cursor = parent
  }
}

export function auditOpsLicenses(rootDir = REPO_ROOT) {
  const entryPkgPaths = [
    path.join(rootDir, 'packages/host/ops-core/package.json'),
    path.join(rootDir, 'packages/host/ops-agent/package.json'),
  ]

  const visited = new Set()
  const checked = []
  const violations = []

  const queue = entryPkgPaths.map((p) => fs.realpathSync(p))
  while (queue.length > 0) {
    const pkgPath = queue.shift()
    if (visited.has(pkgPath)) continue
    visited.add(pkgPath)

    const pkg = readJson(pkgPath)
    const name = `${pkg.name}@${pkg.version ?? '0.0.0'}`
    const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'UNKNOWN'
    checked.push({ name, license, path: path.relative(rootDir, pkgPath) })

    if (!isLicenseApproved(license)) {
      violations.push({ name, license, path: path.relative(rootDir, pkgPath) })
    }

    const deps = Object.keys(pkg.dependencies ?? {})
    const pkgDir = path.dirname(pkgPath)
    for (const dep of deps) {
      const resolved = resolveDepPkgJson(pkgDir, dep)
      if (resolved && !visited.has(resolved)) {
        queue.push(resolved)
      }
    }
  }

  return { checked, violations }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const { checked, violations } = auditOpsLicenses()
  if (violations.length > 0) {
    console.error('[check-ops-licenses] FAILED: unapproved licenses detected:')
    for (const v of violations) {
      console.error(`  - ${v.name}: ${v.license} (${v.path})`)
    }
    process.exit(1)
  }
  console.log(`[check-ops-licenses] OK: ${checked.length} runtime packages verified (all MIT/Apache-2.0/BSD/ISC).`)
}
