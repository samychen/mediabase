import { describe, expect, it } from 'vitest'
import { Metrics } from '../packages/host/engine/src/metrics.js'

describe('Metrics bounded retention & idempotency', () => {
  it('counts each job completion once and tracks active/recent windows', () => {
    const m = new Metrics(2, 4, 8)
    m.recordStart('j1', 'in1')
    m.recordStart('j2', 'in2')
    expect(m.snapshot().activeJobs).toBe(2)

    expect(m.recordCompletion('j1', true, 120)).toBe(true)
    expect(m.recordCompletion('j1', true, 120)).toBe(false)
    expect(m.recordCompletion('j2', false, 80, 'ENCODER_ERR')).toBe(true)

    const snap = m.snapshot()
    expect(snap.jobsStarted).toBe(2)
    expect(snap.jobsSucceeded).toBe(1)
    expect(snap.jobsFailed).toBe(1)
    expect(snap.activeJobs).toBe(0)
    expect(snap.lastElapsedMs).toBe(80)
    expect(snap.failureReasons).toEqual({ ENCODER_ERR: 1 })
    expect(snap.recent.map((r) => r.jobId)).toEqual(['j2', 'j1'])
  })

  it('bounds completed jobId set and buckets overflow failureReasons into (other)', () => {
    const m = new Metrics(2, 3, 8)
    for (let i = 0; i < 12; i += 1) {
      m.recordStart(`job-${i}`, 'in')
      m.recordCompletion(`job-${i}`, false, 10, `err-${i}`)
    }
    const snap = m.snapshot()
    expect(snap.jobsFailed).toBe(12)
    expect(snap.recent).toHaveLength(2)
    // 8 distinct keys + 1 overflow '(other)' bucket
    const keys = Object.keys(snap.failureReasons)
    expect(keys).toHaveLength(9)
    expect(snap.failureReasons['(other)']).toBe(4)
  })
})
