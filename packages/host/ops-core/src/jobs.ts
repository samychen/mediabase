// @mediabase/ops-core — scheduled maintenance jobs, reusable playbooks, and batch execution history.

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { ExecCommandResult } from './gateway.js'

export interface OpsScheduledJob {
  id: string
  name: string
  command: string
  /** Target nodeIds; empty array targets all currently online nodes. */
  targetNodes: string[]
  /** Periodic interval in seconds; 0 means manual playbook only. */
  intervalSec: number
  enabled: boolean
  timeoutMs?: number
  alertOnFailure?: boolean
  lastRunAt?: number
  lastOk?: boolean
}

export interface OpsBatchNodeResult {
  nodeId: string
  ok: boolean
  allowed: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  deniedReason?: string
  error?: string
}

export interface OpsJobRunRecord {
  runId: string
  jobId: string
  jobName: string
  command: string
  startedAt: number
  finishedAt: number
  ok: boolean
  results: OpsBatchNodeResult[]
}

export interface OpsJobSchedulerOptions {
  execBatch: (
    command: string,
    targetNodes: string[],
    options?: { actor?: string; timeoutMs?: number },
  ) => Promise<OpsBatchNodeResult[]>
  maxRuns?: number
}

export class OpsJobScheduler extends EventEmitter {
  private readonly jobs = new Map<string, OpsScheduledJob>()
  private readonly runs: OpsJobRunRecord[] = []
  private readonly maxRuns: number
  private readonly execBatch: OpsJobSchedulerOptions['execBatch']
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(options: OpsJobSchedulerOptions) {
    super()
    this.execBatch = options.execBatch
    this.maxRuns = Math.max(10, options.maxRuns ?? 100)
  }

  listJobs(): OpsScheduledJob[] {
    return [...this.jobs.values()].map((j) => ({ ...j, targetNodes: [...j.targetNodes] }))
  }

  upsertJob(input: Omit<OpsScheduledJob, 'id'> & { id?: string }): OpsScheduledJob {
    const id = input.id?.trim() || randomUUID()
    const existing = this.jobs.get(id)
    const job: OpsScheduledJob = {
      id,
      name: input.name.trim() || input.command.trim().slice(0, 40),
      command: input.command.trim(),
      targetNodes: Array.isArray(input.targetNodes)
        ? input.targetNodes.map((n) => n.trim()).filter((n) => n.length > 0)
        : [],
      intervalSec: Math.max(0, Math.floor(input.intervalSec ?? 0)),
      enabled: input.enabled ?? true,
      timeoutMs: Math.max(1000, Math.min(120_000, input.timeoutMs ?? 20_000)),
      alertOnFailure: input.alertOnFailure ?? true,
      ...(existing?.lastRunAt !== undefined ? { lastRunAt: existing.lastRunAt } : {}),
      ...(existing?.lastOk !== undefined ? { lastOk: existing.lastOk } : {}),
    }
    this.jobs.set(id, job)
    return { ...job, targetNodes: [...job.targetNodes] }
  }

  deleteJob(id: string): boolean {
    return this.jobs.delete(id)
  }

  listRuns(jobId?: string, limit = 30): OpsJobRunRecord[] {
    const filtered = jobId ? this.runs.filter((r) => r.jobId === jobId) : this.runs
    const count = Math.max(1, limit)
    return filtered.slice(Math.max(0, filtered.length - count)).map((r) => ({ ...r }))
  }

  exportState(): OpsScheduledJob[] {
    return this.listJobs()
  }

  importState(jobs: OpsScheduledJob[]): void {
    this.jobs.clear()
    for (const j of jobs) {
      if (j && j.id && j.command) {
        this.jobs.set(j.id, { ...j, targetNodes: Array.isArray(j.targetNodes) ? [...j.targetNodes] : [] })
      }
    }
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      const now = Date.now()
      for (const job of this.jobs.values()) {
        if (!job.enabled || job.intervalSec <= 0) continue
        const last = job.lastRunAt ?? 0
        if (now - last >= job.intervalSec * 1000) {
          job.lastRunAt = now
          void this.runJob(job.id, 'scheduler')
        }
      }
    }, 5_000)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  async runJob(id: string, actor = 'api'): Promise<OpsJobRunRecord | null> {
    const job = this.jobs.get(id)
    if (!job) return null
    const startedAt = Date.now()
    job.lastRunAt = startedAt
    const results = await this.execBatch(job.command, job.targetNodes, {
      actor,
      ...(job.timeoutMs !== undefined ? { timeoutMs: job.timeoutMs } : {}),
    })
    const finishedAt = Date.now()
    const ok = results.length > 0 && results.every((r) => r.ok)
    job.lastOk = ok
    const record: OpsJobRunRecord = {
      runId: randomUUID(),
      jobId: job.id,
      jobName: job.name,
      command: job.command,
      startedAt,
      finishedAt,
      ok,
      results,
    }
    this.runs.push(record)
    if (this.runs.length > this.maxRuns) {
      this.runs.splice(0, this.runs.length - this.maxRuns)
    }
    this.emit('job-run', { job: { ...job }, record })
    return record
  }
}

export function toBatchNodeResult(
  nodeId: string,
  res: ExecCommandResult,
  durationMs: number,
): OpsBatchNodeResult {
  const ok = res.allowed && res.exitCode === 0
  return {
    nodeId,
    ok,
    allowed: res.allowed,
    exitCode: res.exitCode,
    stdout: res.stdout,
    stderr: res.stderr,
    durationMs,
    ...(res.deniedReason !== undefined ? { deniedReason: res.deniedReason } : {}),
  }
}
