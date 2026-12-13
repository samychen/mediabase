// @mediabase/ops-core — constant-time token verification & optional mTLS client cert checks.

import { timingSafeEqual } from 'node:crypto'
import type { TLSSocket } from 'node:tls'

/**
 * Constant-time token verification against one or more configured registration tokens.
 * Returns true if `provided` matches any non-empty token in `expectedTokens`.
 */
export function verifyToken(provided: string | undefined, expectedTokens: readonly string[]): boolean {
  if (!provided) return false
  const providedBuf = Buffer.from(provided, 'utf8')
  let matched = false
  for (const candidate of expectedTokens) {
    if (!candidate) continue
    const candidateBuf = Buffer.from(candidate, 'utf8')
    if (providedBuf.length === candidateBuf.length && timingSafeEqual(providedBuf, candidateBuf)) {
      matched = true
    }
  }
  return matched
}

export interface ClientCertCheckResult {
  authorized: boolean
  subjectCn?: string
  fingerprint256?: string
  reason?: string
}

/**
 * Inspect a TLS socket's peer certificate when mTLS is enabled.
 */
export function verifyClientCertificate(
  socket: TLSSocket,
  allowedFingerprints?: readonly string[],
): ClientCertCheckResult {
  if (!socket.authorized) {
    return {
      authorized: false,
      reason: socket.authorizationError ? String(socket.authorizationError) : 'client certificate not authorized',
    }
  }
  const cert = socket.getPeerCertificate()
  if (!cert || Object.keys(cert).length === 0) {
    return { authorized: false, reason: 'missing peer certificate' }
  }
  const subjectCn = typeof cert.subject?.CN === 'string' ? cert.subject.CN : undefined
  const fingerprint256 = typeof cert.fingerprint256 === 'string' ? cert.fingerprint256.toUpperCase() : undefined

  if (allowedFingerprints && allowedFingerprints.length > 0) {
    const normalized = new Set(allowedFingerprints.map((fp) => fp.trim().toUpperCase()))
    if (!fingerprint256 || !normalized.has(fingerprint256)) {
      return {
        authorized: false,
        ...(subjectCn !== undefined ? { subjectCn } : {}),
        ...(fingerprint256 !== undefined ? { fingerprint256 } : {}),
        reason: 'peer certificate fingerprint not in allowlist',
      }
    }
  }

  return {
    authorized: true,
    ...(subjectCn !== undefined ? { subjectCn } : {}),
    ...(fingerprint256 !== undefined ? { fingerprint256 } : {}),
  }
}
