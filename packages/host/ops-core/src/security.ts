// @mediabase/ops-core — command blocklist policy, port-forward allowlist policy, and audit log.

import fs from 'node:fs'
import path from 'node:path'

export interface CommandRule {
  name: string
  pattern: RegExp
  reason: string
}

export const DEFAULT_BLOCKED_COMMAND_RULES: readonly CommandRule[] = [
  {
    name: 'rm-root',
    pattern: /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)*\/(\s|$|\*)/,
    reason: 'destructive recursive removal on root filesystem is blocked',
  },
  {
    name: 'mkfs',
    pattern: /\bmkfs(\.[a-z0-9]+)?\b/i,
    reason: 'filesystem formatting command is blocked',
  },
  {
    name: 'dd-block-device',
    pattern: /\bdd\b[^;&|]*\bof=\/dev\//i,
    reason: 'raw block device write via dd is blocked',
  },
  {
    name: 'fork-bomb',
    pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    reason: 'fork bomb pattern is blocked',
  },
  {
    name: 'power-control',
    pattern: /(^|[;&|]\s*)(shutdown|reboot|halt|poweroff|init\s+[06])\b/i,
    reason: 'host power state manipulation is blocked',
  },
  {
    name: 'chmod-root-777',
    pattern: /\bchmod\s+(-R\s+)?777\s+\/(\s|$)/,
    reason: 'world-writable root chmod is blocked',
  },
  {
    name: 'remote-pipe-shell',
    pattern: /\b(curl|wget)\b[^|]*\|\s*(ba|z|da|a)?sh\b/i,
    reason: 'piping remote script directly into shell is blocked',
  },
]

export interface CommandPolicyOptions {
  extraBlockedRules?: CommandRule[]
  /** When non-empty, only commands matching at least one allowlist pattern are permitted. */
  allowlist?: RegExp[]
  maxCommandLength?: number
}

export interface CommandEvaluation {
  allowed: boolean
  reason?: string
  matchedRule?: string
}

export class CommandPolicy {
  private readonly blockedRules: CommandRule[]
  private readonly allowlist: RegExp[]
  private readonly maxCommandLength: number

  constructor(options: CommandPolicyOptions = {}) {
    this.blockedRules = [...DEFAULT_BLOCKED_COMMAND_RULES, ...(options.extraBlockedRules ?? [])]
    this.allowlist = options.allowlist ?? []
    this.maxCommandLength = options.maxCommandLength ?? 4096
  }

  evaluate(command: string): CommandEvaluation {
    const trimmed = command.trim()
    if (!trimmed) {
      return { allowed: false, reason: 'empty command is not allowed', matchedRule: 'empty' }
    }
    if (trimmed.length > this.maxCommandLength) {
      return {
        allowed: false,
        reason: `command exceeds maximum length (${this.maxCommandLength})`,
        matchedRule: 'max-length',
      }
    }
    for (const rule of this.blockedRules) {
      if (rule.pattern.test(trimmed)) {
        return { allowed: false, reason: rule.reason, matchedRule: rule.name }
      }
    }
    if (this.allowlist.length > 0 && !this.allowlist.some((re) => re.test(trimmed))) {
      return {
        allowed: false,
        reason: 'command does not match configured allowlist',
        matchedRule: 'allowlist',
      }
    }
    return { allowed: true }
  }
}

export interface PortForwardPolicyOptions {
  /** Allowed destination hosts (default: loopback only: 127.0.0.1, localhost, ::1). */
  allowedHosts?: string[]
  /** Explicitly allowed destination TCP ports (empty array blocks all unless allowAnyLoopbackPort=true). */
  allowedPorts?: number[]
  allowAnyLoopbackPort?: boolean
}

export interface PortForwardEvaluation {
  allowed: boolean
  reason?: string
}

export class PortForwardPolicy {
  private readonly allowedHosts: Set<string>
  private readonly allowedPorts: Set<number>
  private readonly allowAnyLoopbackPort: boolean

  constructor(options: PortForwardPolicyOptions = {}) {
    this.allowedHosts = new Set(
      (options.allowedHosts ?? ['127.0.0.1', 'localhost', '::1']).map((h) => h.trim().toLowerCase()),
    )
    this.allowedPorts = new Set(options.allowedPorts ?? [])
    this.allowAnyLoopbackPort = options.allowAnyLoopbackPort ?? false
  }

  evaluate(host: string, port: number): PortForwardEvaluation {
    const normalizedHost = host.trim().toLowerCase()
    if (!normalizedHost || !this.allowedHosts.has(normalizedHost)) {
      return { allowed: false, reason: `target host "${host}" is not in port-forward allowlist` }
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { allowed: false, reason: `invalid target port: ${String(port)}` }
    }
    if (this.allowedPorts.size > 0 && !this.allowedPorts.has(port)) {
      return { allowed: false, reason: `target port ${port} is not in port-forward allowlist` }
    }
    if (this.allowedPorts.size === 0 && !this.allowAnyLoopbackPort) {
      return { allowed: false, reason: 'no target ports are enabled for port forwarding' }
    }
    return { allowed: true }
  }
}

export interface OpsAuditEntry {
  ts: number
  actor: string
  nodeId: string
  action:
    | 'terminal.exec'
    | 'terminal.denied'
    | 'portfwd.open'
    | 'portfwd.denied'
    | 'node.disconnect'
    | 'logs.tail'
    | 'fs.list'
    | 'fs.read'
    | 'ota.update'
    | 'job.run'
  target: string
  allowed: boolean
  detail?: string
}

export interface OpsAuditLogOptions {
  maxEntries?: number
  filePath?: string
}

export class OpsAuditLog {
  private readonly maxEntries: number
  private readonly filePath: string | undefined
  private readonly entries: OpsAuditEntry[] = []

  constructor(options: OpsAuditLogOptions = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? 1000)
    this.filePath = options.filePath
  }

  record(entry: Omit<OpsAuditEntry, 'ts'> & { ts?: number }): OpsAuditEntry {
    const full: OpsAuditEntry = {
      ts: entry.ts ?? Date.now(),
      actor: entry.actor,
      nodeId: entry.nodeId,
      action: entry.action,
      target: entry.target,
      allowed: entry.allowed,
      ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
    }
    this.entries.push(full)
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries)
    }
    if (this.filePath) {
      try {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
        fs.appendFileSync(this.filePath, `${JSON.stringify(full)}\n`, 'utf8')
      } catch {
        // best-effort file sink
      }
    }
    return full
  }

  list(options: { nodeId?: string; limit?: number } = {}): OpsAuditEntry[] {
    const filtered = options.nodeId
      ? this.entries.filter((e) => e.nodeId === options.nodeId)
      : this.entries
    const limit = Math.max(1, options.limit ?? 100)
    return filtered.slice(Math.max(0, filtered.length - limit))
  }
}
