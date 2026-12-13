import { describe, expect, it } from 'vitest'
import {
  AlertEngine,
  OpsGateway,
  type NodeMetricSample,
} from '../packages/host/ops-core/src/index.js'
// @ts-expect-error ESM script without declaration file
import { auditOpsLicenses, isLicenseApproved } from '../scripts/check-ops-licenses.mjs'

function makeSample(overrides: Partial<NodeMetricSample> = {}): NodeMetricSample {
  return {
    nodeId: 'node-1',
    ts: Date.now(),
    uptimeSec: 3600,
    cpu: { usagePercent: 25, cores: 8, loadAvg1m: 1.2, loadAvg5m: 1.0, loadAvg15m: 0.8 },
    memory: { totalBytes: 16e9, usedBytes: 4e9, freeBytes: 12e9, usagePercent: 25 },
    disks: [{ mount: '/', totalBytes: 500e9, usedBytes: 100e9, freeBytes: 400e9, usagePercent: 20 }],
    probes: [{ probe: 'engine', ok: true, metrics: { active: 1 } }],
    ...overrides,
  }
}

describe('ops-core AlertEngine & AI diagnostic context', () => {
  it('fires threshold & probe alerts, deduplicates repeats, and auto-resolves on recovery', () => {
    const engine = new AlertEngine({
      thresholds: {
        cpuPercentWarning: 80,
        cpuPercentCritical: 90,
        memoryPercentWarning: 85,
        memoryPercentCritical: 95,
      },
    })

    // Normal sample -> no alerts
    expect(engine.evaluateMetrics(makeSample())).toHaveLength(0)

    // High CPU + failed probe -> 2 alerts
    const hotSample = makeSample({
      cpu: { usagePercent: 95, cores: 8, loadAvg1m: 9.5, loadAvg5m: 7.0, loadAvg15m: 5.0 },
      probes: [{ probe: 'engine', ok: false, metrics: {}, error: 'nvenc init failed' }],
    })
    const fired = engine.evaluateMetrics(hotSample)
    expect(fired).toHaveLength(2)
    expect(engine.activeForNode('node-1')).toHaveLength(2)

    // Repeat evaluation deduplicates active alerts (still 2 active in history)
    engine.evaluateMetrics(hotSample)
    expect(engine.list({ nodeId: 'node-1', status: 'firing' })).toHaveLength(2)

    // Recovery auto-resolves both alerts
    engine.evaluateMetrics(makeSample())
    expect(engine.activeForNode('node-1')).toHaveLength(0)
    expect(engine.list({ nodeId: 'node-1', status: 'resolved' })).toHaveLength(2)
  })

  it('builds structured AI diagnostic bundle combining alerts, metrics trend, and audit log', () => {
    const gateway = new OpsGateway({ tokens: ['diag-token'] })
    const sample = makeSample({
      nodeId: 'gpu-01',
      memory: { totalBytes: 16e9, usedBytes: 15.5e9, freeBytes: 0.5e9, usagePercent: 96.8 },
    })
    gateway.metrics.push(sample)
    gateway.alerts.evaluateMetrics(sample)
    gateway.audit.record({
      actor: 'operator',
      nodeId: 'gpu-01',
      action: 'terminal.exec',
      target: 'nvidia-smi',
      allowed: true,
    })

    const bundle = gateway.buildDiagnosticBundle('gpu-01', ['[warn] OOM pressure detected'])
    expect(bundle.nodeId).toBe('gpu-01')
    expect(bundle.activeAlerts).toHaveLength(1)
    expect(bundle.activeAlerts[0]?.ruleId).toBe('memory.high')
    expect(bundle.metricTrend).toHaveLength(1)
    expect(bundle.recentAudit).toHaveLength(1)
    expect(bundle.recentLogs).toEqual(['[warn] OOM pressure detected'])
    expect(bundle.summary).toContain('memory.high')
  })
})

describe('ops license compliance gate', () => {
  it('approves permissive licenses and rejects copyleft licenses', () => {
    expect(isLicenseApproved('MIT')).toBe(true)
    expect(isLicenseApproved('Apache-2.0')).toBe(true)
    expect(isLicenseApproved('BSD-3-Clause')).toBe(true)
    expect(isLicenseApproved('(MIT OR Apache-2.0)')).toBe(true)
    expect(isLicenseApproved('AGPL-3.0')).toBe(false)
    expect(isLicenseApproved('GPL-3.0-only')).toBe(false)
    expect(isLicenseApproved('LGPL-2.1')).toBe(false)
  })

  it('verifies all runtime dependencies of ops-core and ops-agent are compliant', () => {
    const result = auditOpsLicenses() as { checked: unknown[]; violations: unknown[] }
    expect(result.checked.length).toBeGreaterThanOrEqual(2)
    expect(result.violations).toEqual([])
  })
})
