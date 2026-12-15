// @mediabase/ops-core — command blocklist policy, port-forward allowlist policy,
// RBAC role guardrails, prod-node protection, and exportable audit log.

import fs from 'node:fs'
import path from 'node:path'

export type OpsRole = 'viewer' | 'operator' | 'admin'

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

const ROLE_RANK: Record<OpsRole, number> = {
  viewer: 0,
  operator: 1,
  admin: 2,
}

const METHOD_REQUIRED_ROLE: Record<string, OpsRole> = {
  'ops.nodes.ping': 'operator',
  'ops.terminal.exec': 'operator',
  'ops.terminal.start': 'operator',
  'ops.terminal.cancel': 'operator',
  'ops.terminal.batch': 'operator',
  'ops.fs.write': 'operator',
  'ops.jobs.run': 'operator',
  'ops.synthetic.run': 'operator',
  'ops.alerts.resolve': 'operator',
  'ops.nodes.disconnect': 'admin',
  'ops.nodes.forget': 'admin',
  'ops.nodes.setLabels': 'admin',
  'ops.nodes.ota': 'admin',
  'ops.nodes.otaUpload': 'admin',
  'ops.jobs.upsert': 'admin',
  'ops.jobs.delete': 'admin',
  'ops.synthetic.upsert': 'admin',
  'ops.synthetic.delete': 'admin',
  'ops.alerts.rules.upsert': 'admin',
  'ops.alerts.rules.delete': 'admin',
  'ops.alerts.channels.upsert': 'admin',
  'ops.alerts.channels.delete': 'admin',
  'ops.alerts.channels.test': 'admin',
  'ops.alerts.silences.upsert': 'admin',
  'ops.alerts.silences.delete': 'admin',
}

export interface OpsRbacOptions {
  /** Default role for control-plane callers (default: 'admin' for backward-compatible local trust). */
  defaultRole?: OpsRole
  /** Require explicit `confirmProd: true` flag on high-risk actions targeting `env=prod` nodes. */
  requireProdConfirmation?: boolean
}

export class OpsRbacPolicy {
  private defaultRole: OpsRole
  private requireProdConfirmation: boolean

  constructor(options: OpsRbacOptions = {}) {
    this.defaultRole = options.defaultRole ?? 'admin'
    this.requireProdConfirmation = Boolean(options.requireProdConfirmation)
  }

  getPolicy(): { defaultRole: OpsRole; requireProdConfirmation: boolean } {
    return {
      defaultRole: this.defaultRole,
      requireProdConfirmation: this.requireProdConfirmation,
    }
  }

  updatePolicy(next: Partial<{ defaultRole: OpsRole; requireProdConfirmation: boolean }>): void {
    if (next.defaultRole === 'viewer' || next.defaultRole === 'operator' || next.defaultRole === 'admin') {
      this.defaultRole = next.defaultRole
    }
    if (typeof next.requireProdConfirmation === 'boolean') {
      this.requireProdConfirmation = next.requireProdConfirmation
    }
  }

  requiredRole(methodName: string): OpsRole {
    return METHOD_REQUIRED_ROLE[methodName] ?? 'viewer'
  }

  checkRole(methodName: string, callerRole?: OpsRole): { allowed: boolean; required: OpsRole; actual: OpsRole; reason?: string } {
    const required = this.requiredRole(methodName)
    const actual = callerRole ?? this.defaultRole
    if (ROLE_RANK[actual] < ROLE_RANK[required]) {
      return {
        allowed: false,
        required,
        actual,
        reason: `role "${actual}" is not permitted to invoke "${methodName}" (requires "${required}")`,
      }
    }
    return { allowed: true, required, actual }
  }

  checkProdGuard(
    nodeLabels: Record<string, string> | undefined,
    confirmProd?: boolean,
  ): { allowed: boolean; reason?: string } {
    if (!this.requireProdConfirmation) return { allowed: true }
    const env = (nodeLabels?.['env'] ?? nodeLabels?.['tier'] ?? '').toLowerCase()
    if ((env === 'prod' || env === 'production') && !confirmProd) {
      return {
        allowed: false,
        reason: 'target node is marked env=prod; pass confirmProd=true to execute high-risk action',
      }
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
    | 'fs.write'
    | 'ota.update'
    | 'job.run'
    | 'remediation.run'
    | 'rbac.denied'
  target: string
  allowed: boolean
  detail?: string
}

export interface OpsAuditLogOptions {
  maxEntries?: number
  filePath?: string
}

function escapeCsvCell(val: string): string {
  if (/[",\n\r]/.test(val)) return `"${val.replaceAll('"', '""')}"`
  return val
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

  export(format: 'csv' | 'json', options: { nodeId?: string; limit?: number } = {}): string {
    const rows = this.list({ ...options, limit: options.limit ?? this.maxEntries })
    if (format === 'json') {
      return JSON.stringify(rows, null, 2)
    }
    const header = 'timestamp,isoTime,actor,nodeId,action,allowed,target,detail'
    const lines = rows.map((r) =>
      [
        String(r.ts),
        new Date(r.ts).toISOString(),
        escapeCsvCell(r.actor),
        escapeCsvCell(r.nodeId),
        escapeCsvCell(r.action),
        r.allowed ? 'true' : 'false',
        escapeCsvCell(r.target),
        escapeCsvCell(r.detail ?? ''),
      ].join(','),
    )
    return `${[header, ...lines].join('\n')}\n`
  }
}
