import fs from 'node:fs'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Duplex } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MetricsRingBuffer,
  OpsGateway,
  type NodeMetricSample,
} from '../packages/host/ops-core/src/index.js'
import {
  applyOtaUpdate,
  computeSha256File,
  MetricsCollector,
  OpsAgent,
  parseDarwinVmStat,
} from '../packages/host/ops-agent/src/index.js'

function createMemorySocketPair(): [net.Socket, net.Socket] {
  let peerA: Duplex
  let peerB: Duplex
  const makeEnd = (getOther: () => Duplex) => {
    const end = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        const other = getOther()
        if (!other.destroyed) other.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        callback()
      },
      final(callback) {
        const other = getOther()
        if (!other.destroyed) other.push(null)
        callback()
      },
      destroy(err, callback) {
        const other = getOther()
        if (!other.destroyed) {
          other.push(null)
          other.destroy()
        }
        callback(err)
      },
    })
    ;(end as unknown as { remoteAddress: string }).remoteAddress = '127.0.0.1'
    return end
  }
  peerA = makeEnd(() => peerB)
  peerB = makeEnd(() => peerA)
  return [peerA as unknown as net.Socket, peerB as unknown as net.Socket]
}

function waitForEvent<T>(emitter: NodeJS.EventEmitter, event: string, timeoutMs = 5000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, onEvent)
      reject(new Error(`timed out waiting for event "${event}"`))
    }, timeoutMs)
    const onEvent = (val: T) => {
      clearTimeout(timer)
      resolve(val)
    }
    emitter.once(event, onEvent)
  })
}

describe('ops-core MetricsRingBuffer', () => {
  it('retains bounded per-node history and returns latest snapshots', () => {
    const buf = new MetricsRingBuffer({ maxSamplesPerNode: 3 })
    const makeSample = (nodeId: string, ts: number): NodeMetricSample => ({
      nodeId,
      ts,
      uptimeSec: 100,
      cpu: { usagePercent: 10, cores: 4, loadAvg1m: 0.5, loadAvg5m: 0.4, loadAvg15m: 0.3 },
      memory: { totalBytes: 1000, usedBytes: 400, freeBytes: 600, usagePercent: 40 },
      disks: [],
      probes: [],
    })

    for (let i = 1; i <= 5; i++) buf.push(makeSample('node-a', i * 1000))
    buf.push(makeSample('node-b', 9000))

    expect(buf.nodeCount()).toBe(2)
    expect(buf.history('node-a', 10).map((s) => s.ts)).toEqual([3000, 4000, 5000])
    expect(buf.latest('node-a')?.ts).toBe(5000)
    expect(Object.keys(buf.latestAll()).sort()).toEqual(['node-a', 'node-b'])
  })
})

describe('ops-agent MetricsCollector & pluggable probes over mux stream', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!()
  })

  it('parses macOS vm_stat output using active + wired + compressed pages', () => {
    const sampleVmStat = [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages free:                                    23029.',
      'Pages active:                                 287315.',
      'Pages inactive:                               283626.',
      'Pages wired down:                             129291.',
      'Pages occupied by compressor:                 287193.',
    ].join('\n')
    const totalBytes = 16 * 1024 * 1024 * 1024 // 16 GiB
    const mem = parseDarwinVmStat(sampleVmStat, totalBytes)
    expect(mem).not.toBeNull()
    expect(mem?.usedBytes).toBe((287315 + 129291 + 287193) * 16384)
    expect(mem?.freeBytes).toBe(totalBytes - mem!.usedBytes)
    expect(mem?.usagePercent).toBe(67.1)
    expect(parseDarwinVmStat('invalid output', totalBytes)).toBeNull()
  })

  it('collects host metrics and custom product probes, isolating failing probes', async () => {
    const collector = new MetricsCollector({
      nodeId: 'test-host',
      probes: [
        {
          name: 'media-pipeline',
          collect: () => ({ activeStreams: 3, nvencUtilization: 42 }),
        },
        {
          name: 'broken-probe',
          collect: () => {
            throw new Error('sensor offline')
          },
        },
      ],
    })

    const sample = await collector.collect()
    expect(sample.nodeId).toBe('test-host')
    expect(sample.cpu.cores).toBeGreaterThan(0)
    expect(sample.memory.totalBytes).toBeGreaterThan(0)
    expect(sample.disks.length).toBeGreaterThan(0)

    const okProbe = sample.probes.find((p) => p.probe === 'media-pipeline')
    expect(okProbe).toEqual({
      probe: 'media-pipeline',
      ok: true,
      metrics: { activeStreams: 3, nvencUtilization: 42 },
    })

    const badProbe = sample.probes.find((p) => p.probe === 'broken-probe')
    expect(badProbe?.ok).toBe(false)
    expect(badProbe?.error).toContain('sensor offline')
  })

  it('streams live metrics from ops-agent to ops-core MetricsRingBuffer', async () => {
    const gateway = new OpsGateway({ tokens: ['metrics-token'] })
    cleanups.push(() => gateway.stop())

    const agent = new OpsAgent({
      host: '127.0.0.1',
      port: 9443,
      nodeId: 'gpu-node-01',
      token: 'metrics-token',
      metrics: {
        enabled: true,
        intervalMs: 250,
        probes: [
          {
            name: 'encoder-load',
            collect: () => ({ ffmpegCount: 2, fps: 59.94 }),
          },
        ],
      },
      connectTransport: async () => {
        const [clientEnd, serverEnd] = createMemorySocketPair()
        gateway.attachSocket(serverEnd, false)
        return clientEnd
      },
    })
    cleanups.push(() => agent.stop())

    const firstMetric = waitForEvent<NodeMetricSample>(gateway, 'metrics')
    agent.start()
    const sample = await firstMetric

    expect(sample.nodeId).toBe('gpu-node-01')
    expect(sample.probes).toContainEqual({
      probe: 'encoder-load',
      ok: true,
      metrics: { ffmpegCount: 2, fps: 59.94 },
    })
    expect(gateway.metrics.latest('gpu-node-01')?.nodeId).toBe('gpu-node-01')
  })
})

describe('ops-agent OTA atomic updater', () => {
  const dirs: string[] = []

  afterEach(() => {
    while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('verifies SHA-256, atomically swaps binary, and rolls back automatically on failed health check', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mediabase-ota-'))
    dirs.push(dir)

    const targetPath = path.join(dir, 'ops-agent-bin')
    const candidatePath = path.join(dir, 'ops-agent-v2')
    fs.writeFileSync(targetPath, 'version-1-binary')
    fs.writeFileSync(candidatePath, 'version-2-binary')
    const goodSha = computeSha256File(candidatePath)

    // 1. Rejects mismatched SHA-256 without touching target
    const badShaRes = await applyOtaUpdate({
      targetPath,
      candidatePath,
      expectedSha256: '0'.repeat(64),
      targetVersion: '0.2.0',
    })
    expect(badShaRes.ok).toBe(false)
    expect(badShaRes.error).toMatch(/SHA-256 mismatch/)
    expect(fs.readFileSync(targetPath, 'utf8')).toBe('version-1-binary')

    // 2. Rolls back automatically if post-swap healthCheck returns false
    const rollbackRes = await applyOtaUpdate({
      targetPath,
      candidatePath,
      expectedSha256: goodSha,
      targetVersion: '0.2.0',
      healthCheck: () => false,
    })
    expect(rollbackRes.ok).toBe(false)
    expect(rollbackRes.rolledBack).toBe(true)
    expect(fs.readFileSync(targetPath, 'utf8')).toBe('version-1-binary')

    // 3. Succeeds atomically when SHA-256 and healthCheck pass
    const okRes = await applyOtaUpdate({
      targetPath,
      candidatePath,
      expectedSha256: goodSha,
      targetVersion: '0.2.0',
      healthCheck: (installed) => fs.readFileSync(installed, 'utf8') === 'version-2-binary',
    })
    expect(okRes.ok).toBe(true)
    expect(okRes.rolledBack).toBe(false)
    expect(okRes.backupPath).toBeTruthy()
    expect(fs.readFileSync(targetPath, 'utf8')).toBe('version-2-binary')
  })
})
