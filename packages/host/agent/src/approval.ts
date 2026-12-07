// approval.ts — Human-in-the-loop approval gate for mutating agent tool calls.

export interface ApprovalDecision {
  approved: boolean
  reason?: 'rejected' | 'timeout' | 'cancelled'
}

export interface ApprovalRequest {
  id: string
  promise: Promise<ApprovalDecision>
}

/**
 * Returns true when a tool call should pause for explicit user confirmation.
 * Only mutating tools are gated; internal memory writes stay seamless.
 */
export function shouldRequireApproval(
  tool: { name: string; mutates?: boolean },
  enabled?: boolean,
): boolean {
  if (!enabled) return false
  if (tool.mutates !== true) return false
  if (tool.name.startsWith('agent.memory.')) return false
  return true
}

const DEFAULT_APPROVAL_TIMEOUT_MS = 120_000

export class ApprovalGate {
  private seq = 0
  private pending = new Map<string, { run: number; finish: (d: ApprovalDecision) => void }>()

  request(opts: { run: number; signal?: AbortSignal; timeoutMs?: number }): ApprovalRequest {
    const id = `appr-${opts.run}-${++this.seq}`
    if (opts.signal?.aborted) {
      return { id, promise: Promise.resolve({ approved: false, reason: 'cancelled' }) }
    }
    const timeoutMs = Math.max(100, opts.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS)
    const promise = new Promise<ApprovalDecision>((resolve) => {
      let settled = false
      const cleanup = (): void => {
        clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onAbort)
        this.pending.delete(id)
      }
      const finish = (decision: ApprovalDecision): void => {
        if (settled) return
        settled = true
        cleanup()
        resolve(decision)
      }
      const onAbort = (): void => finish({ approved: false, reason: 'cancelled' })
      const timer = setTimeout(() => finish({ approved: false, reason: 'timeout' }), timeoutMs)
      opts.signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, { run: opts.run, finish })
    })
    return { id, promise }
  }

  resolve(approvalId: string, approved: boolean): boolean {
    const entry = this.pending.get(approvalId)
    if (!entry) return false
    entry.finish(approved ? { approved: true } : { approved: false, reason: 'rejected' })
    return true
  }

  cancelRun(run?: number): number {
    let count = 0
    for (const [id, entry] of [...this.pending.entries()]) {
      if (run === undefined || entry.run === run) {
        this.pending.delete(id)
        entry.finish({ approved: false, reason: 'cancelled' })
        count += 1
      }
    }
    return count
  }

  pendingCount(): number {
    return this.pending.size
  }
}
