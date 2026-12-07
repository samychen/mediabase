import { describe, expect, it } from 'vitest'
import { ApprovalGate, shouldRequireApproval } from '../../../packages/host/agent/src/approval.ts'

describe('shouldRequireApproval', () => {
  it('gates mutating domain tools only when enabled', () => {
    expect(shouldRequireApproval({ name: 'mediamtx.stop', mutates: true }, true)).toBe(true)
    expect(shouldRequireApproval({ name: 'mediamtx.stop', mutates: true }, false)).toBe(false)
    expect(shouldRequireApproval({ name: 'mediamtx.stop', mutates: true }, undefined)).toBe(false)
  })

  it('skips read-only tools and internal agent.memory writes', () => {
    expect(shouldRequireApproval({ name: 'mediamtx.status', mutates: false }, true)).toBe(false)
    expect(shouldRequireApproval({ name: 'mediamtx.status' }, true)).toBe(false)
    expect(shouldRequireApproval({ name: 'agent.memory.save', mutates: true }, true)).toBe(false)
    expect(shouldRequireApproval({ name: 'agent.memory.delete', mutates: true }, true)).toBe(false)
  })
})

describe('ApprovalGate', () => {
  it('resolves approved and rejected requests cleanly', async () => {
    const gate = new ApprovalGate()
    const r1 = gate.request({ run: 1, timeoutMs: 5_000 })
    const r2 = gate.request({ run: 1, timeoutMs: 5_000 })
    expect(gate.pendingCount()).toBe(2)

    expect(gate.resolve(r1.id, true)).toBe(true)
    expect(gate.resolve(r2.id, false)).toBe(true)
    expect(gate.resolve('missing-id', true)).toBe(false)

    expect(await r1.promise).toEqual({ approved: true })
    expect(await r2.promise).toEqual({ approved: false, reason: 'rejected' })
    expect(gate.pendingCount()).toBe(0)
  })

  it('auto-cancels when AbortSignal aborts or cancelRun is invoked', async () => {
    const gate = new ApprovalGate()
    const ac = new AbortController()
    const r1 = gate.request({ run: 2, signal: ac.signal, timeoutMs: 5_000 })
    const r2 = gate.request({ run: 3, timeoutMs: 5_000 })

    ac.abort()
    expect(await r1.promise).toEqual({ approved: false, reason: 'cancelled' })

    expect(gate.cancelRun(3)).toBe(1)
    expect(await r2.promise).toEqual({ approved: false, reason: 'cancelled' })
    expect(gate.pendingCount()).toBe(0)
  })

  it('times out without leaking pending entries', async () => {
    const gate = new ApprovalGate()
    const req = gate.request({ run: 4, timeoutMs: 120 })
    expect(await req.promise).toEqual({ approved: false, reason: 'timeout' })
    expect(gate.pendingCount()).toBe(0)
  })
})
