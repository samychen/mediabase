import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Duplex } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  AlertEngine,
  buildFleetInspectionReport,
  MetricsRingBuffer,
  OpsGateway,
  renderPrometheusMetrics,
  type NodeMetricSample,
} from '../packages/host/ops-core/src/index.js'
import {
  computeSha256File,
  createFsChannelHandler,
  createOtaChannelHandler,
  createTerminalChannelHandler,
  OpsAgent,
  validateFsPath,
} from '../packages/host/ops-agent/src/index.js'

function createInMemoryPair(): [net.Socket, net.Socket] {
  let peerA: Duplex
  let peerB: Duplex
  const makeEnd = (getOther: () => Duplex) => {
    const end = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        const buf = Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(chunk)
        queueMicrotask(() => {
          const other = getOther()
          if (!other.destroyed) other.push(buf)
        })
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

describe('Module 1 & 3: Remote FS Browser, Online OTA Channel, Offline Nodes & Labels', () => {
  it('validates paths, lists & reads files (utf8/base64), triggers atomic OTA, and retains offline nodes with labels', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-ext-fs-ota-'))
    const sampleFile = path.join(tmpDir, 'hello.txt')
    const subDir = path.join(tmpDir, 'nested')
    const statePath = path.join(tmpDir, 'ops-state.json')
    const targetBin = path.join(tmpDir, 'agent-bin')
    const candidateBin = path.join(tmpDir, 'agent-bin.new')
    fs.mkdirSync(subDir, { recursive: true })
    fs.writeFileSync(sampleFile, 'hello mediabase ops\nline2', 'utf8')
    fs.writeFileSync(targetBin, 'v1-binary', 'utf8')
    fs.writeFileSync(candidateBin, 'v2-binary-payload', 'utf8')
    const expectedSha = computeSha256File(candidateBin)

    expect(validateFsPath('relative/path').ok).toBe(false)
    expect(validateFsPath(path.join('/', 'etc', 'shadow')).ok).toBe(false)
    expect(validateFsPath(sampleFile, { allowedRoots: [tmpDir] }).ok).toBe(true)
    expect(validateFsPath('/tmp/other', { allowedRoots: [tmpDir] }).ok).toBe(false)

    const [clientEnd, serverEnd] = createInMemoryPair()
    const gateway = new OpsGateway({ tokens: ['ext-token'], statePath })
    const agent = new OpsAgent({
      host: '127.0.0.1',
      port: 9443,
      nodeId: 'edge-node-1',
      token: 'ext-token',
      labels: { env: 'prod', region: 'sg' },
      connectTransport: async () => {
        gateway.attachSocket(serverEnd, false)
        return clientEnd
      },
    })
    agent.registerChannelHandler('fs', createFsChannelHandler({ allowedRoots: [tmpDir] }))
    agent.registerChannelHandler('ota', createOtaChannelHandler())
    agent.registerChannelHandler('terminal', createTerminalChannelHandler())

    try {
      await new Promise<void>((resolve) => {
        gateway.once('node-connected', () => resolve())
        agent.start()
      })

      // 1. FS list & read
      const listed = await gateway.browseNodeFs('edge-node-1', { type: 'list', dirPath: tmpDir })
      expect(listed.ok).toBe(true)
      if (listed.type === 'list') {
        expect(listed.entries.some((e) => e.name === 'hello.txt' && !e.isDir)).toBe(true)
        expect(listed.entries.some((e) => e.name === 'nested' && e.isDir)).toBe(true)
      }

      const readUtf8 = await gateway.browseNodeFs('edge-node-1', {
        type: 'read',
        filePath: sampleFile,
        encoding: 'utf8',
      })
      expect(readUtf8.ok).toBe(true)
      if (readUtf8.type === 'read') {
        expect(readUtf8.content).toContain('hello mediabase ops')
      }

      const readB64 = await gateway.browseNodeFs('edge-node-1', {
        type: 'read',
        filePath: sampleFile,
        encoding: 'base64',
      })
      expect(readB64.ok).toBe(true)
      if (readB64.type === 'read') {
        expect(Buffer.from(readB64.content, 'base64').toString('utf8')).toContain('line2')
      }

      // 2. Online OTA channel
      const otaRes = await gateway.triggerNodeOta('edge-node-1', {
        targetPath: targetBin,
        candidatePath: candidateBin,
        expectedSha256: expectedSha,
        targetVersion: '2.0.0',
      })
      expect(otaRes.ok).toBe(true)
      expect(otaRes.targetVersion).toBe('2.0.0')
      expect(fs.readFileSync(targetBin, 'utf8')).toBe('v2-binary-payload')

      // 3. Labels update & offline retention
      const updated = gateway.setNodeLabels('edge-node-1', { env: 'prod', group: 'transcode' })
      expect(updated?.labels).toEqual({ env: 'prod', group: 'transcode' })

      gateway.disconnectNode('edge-node-1')
      const offlineSnap = gateway.getNode('edge-node-1')
      expect(offlineSnap?.status).toBe('offline')
      expect(offlineSnap?.labels).toEqual({ env: 'prod', group: 'transcode' })

      // Reload state into a fresh gateway instance -> offline node & labels persist
      const gwReloaded = new OpsGateway({ statePath })
      const reloadedNode = gwReloaded.getNode('edge-node-1')
      expect(reloadedNode?.status).toBe('offline')
      expect(reloadedNode?.labels).toEqual({ env: 'prod', group: 'transcode' })
      expect(gwReloaded.forgetNode('edge-node-1')).toBe(true)
      expect(gwReloaded.getNode('edge-node-1')).toBeUndefined()
    } finally {
      await agent.stop()
      await gateway.stop()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('Module 2: Batch Execution & Scheduled Maintenance Jobs', () => {
  it('executes commands across multiple online nodes and records job runs & failure alerts', async () => {
    const gateway = new OpsGateway({ tokens: ['batch-tok'] })
    const agents: OpsAgent[] = []

    const connectAgent = async (nodeId: string) => {
      const [c, s] = createInMemoryPair()
      const ag = new OpsAgent({
        host: '127.0.0.1',
        port: 9443,
        nodeId,
        token: 'batch-tok',
        connectTransport: async () => {
          gateway.attachSocket(s, false)
          return c
        },
      })
      ag.registerChannelHandler('terminal', createTerminalChannelHandler())
      agents.push(ag)
      await new Promise<void>((resolve) => {
        gateway.once('node-connected', () => resolve())
        ag.start()
      })
    }

    try {
      await connectAgent('worker-a')
      await connectAgent('worker-b')

      const batch = await gateway.execBatchCommand('echo hello-fleet', [])
      expect(batch).toHaveLength(2)
      expect(batch.every((r) => r.ok && r.stdout.trim() === 'hello-fleet')).toBe(true)

      const job = gateway.jobs.upsertJob({
        name: 'Check Hostname',
        command: 'echo ok-job',
        targetNodes: ['worker-a', 'offline-node-z'],
        intervalSec: 0,
        enabled: true,
        alertOnFailure: true,
      })

      const run = await gateway.jobs.runJob(job.id)
      expect(run).not.toBeNull()
      expect(run?.ok).toBe(false)
      expect(run?.results.find((r) => r.nodeId === 'worker-a')?.ok).toBe(true)
      expect(run?.results.find((r) => r.nodeId === 'offline-node-z')?.ok).toBe(false)
      expect(gateway.jobs.listRuns(job.id)).toHaveLength(1)
      expect(gateway.alerts.list({ status: 'firing' }).some((a) => a.ruleId === `job.failed:${job.id}`)).toBe(true)
    } finally {
      for (const ag of agents) await ag.stop()
      await gateway.stop()
    }
  })
})

describe('Module 4 & 5: Time-Range Downsampling, Snapshot, Prometheus Export, Silences & Fleet Inspection', () => {
  it('supports historyRange downsampling, snapshot save/load, and Prometheus text rendering', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-metrics-snap-'))
    const snapPath = path.join(tmpDir, 'metrics.json')
    try {
      const buf = new MetricsRingBuffer({ maxSamplesPerNode: 500 })
      const now = Date.now()
      for (let i = 0; i < 60; i++) {
        buf.push({
          nodeId: 'node-1',
          ts: now - (60 - i) * 1000,
          uptimeSec: 100 + i,
          cpu: { usagePercent: 10 + (i % 40), cores: 8, loadAvg1m: 1.2, loadAvg5m: 1.0, loadAvg15m: 0.8 },
          memory: { totalBytes: 16e9, usedBytes: 8e9, freeBytes: 8e9, usagePercent: 50 },
          disks: [{ mount: '/', totalBytes: 100e9, usedBytes: 40e9, freeBytes: 60e9, usagePercent: 40 }],
          network: [{ iface: 'en0', rxBytesPerSec: 1024, txBytesPerSec: 2048, totalRxBytes: 10000, totalTxBytes: 20000 }],
          probes: [],
        })
      }

      const downsampled = buf.historyRange('node-1', 120_000, 15)
      expect(downsampled).toHaveLength(15)
      expect(downsampled[0]!.ts).toBeLessThan(downsampled[14]!.ts)

      buf.saveSnapshot(snapPath, 20)
      const buf2 = new MetricsRingBuffer()
      buf2.loadSnapshot(snapPath)
      expect(buf2.history('node-1', 100)).toHaveLength(20)

      const prom = renderPrometheusMetrics({
        latestByNode: buf2.latestAll(),
        firingAlertsCount: 2,
        syntheticResults: [{ id: 's1', name: 'API', type: 'http', ok: true, latencyMs: 42 }],
      })
      expect(prom).toContain('mediabase_ops_alerts_firing 2')
      expect(prom).toContain('mediabase_node_cpu_usage_percent{node="node-1"}')
      expect(prom).toContain('mediabase_synthetic_up{id="s1",name="API",type="http"} 1')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('suppresses webhook notifications during active maintenance silences and builds fleet health inspection report', async () => {
    let notified = 0
    const mockFetch = (async () => {
      notified++
      return new Response('ok', { status: 200 })
    }) as typeof fetch

    const engine = new AlertEngine({ fetchFn: mockFetch })
    engine.upsertChannel({
      name: 'Hook',
      type: 'webhook',
      url: 'https://hook.local/alert',
      enabled: true,
      minSeverity: 'warning',
    })
    const now = Date.now()
    const silence = engine.upsertSilence({
      name: 'Night Maintenance',
      nodePattern: 'maint-node',
      startsAt: now - 60_000,
      endsAt: now + 600_000,
    })

    const sample: NodeMetricSample = {
      nodeId: 'maint-node-1',
      ts: now,
      uptimeSec: 500,
      cpu: { usagePercent: 96, cores: 4, loadAvg1m: 4, loadAvg5m: 3, loadAvg15m: 2 },
      memory: { totalBytes: 8e9, usedBytes: 4e9, freeBytes: 4e9, usagePercent: 50 },
      disks: [{ mount: '/', totalBytes: 100e9, usedBytes: 92e9, freeBytes: 8e9, usagePercent: 92 }],
      containers: [{ id: 'c1', name: 'worker', image: 'img:1', state: 'exited', status: 'Exited (1)' }],
      probes: [],
    }

    const alerts = engine.evaluateMetrics(sample)
    expect(alerts.length).toBeGreaterThanOrEqual(2)
    expect(alerts.every((a) => a.silenced === true)).toBe(true)
    expect(notified).toBe(0)
    expect(engine.deleteSilence(silence.id)).toBe(true)

    const report = buildFleetInspectionReport({
      nodes: [
        {
          nodeId: 'maint-node-1',
          sessionId: 's1',
          hostname: 'maint-node-1',
          platform: 'linux',
          arch: 'x64',
          version: '0.1.0',
          labels: {},
          capabilities: [],
          remoteAddress: '127.0.0.1',
          connectedAt: now,
          lastHeartbeatAt: now,
          rttMs: 1,
          status: 'online',
        },
        {
          nodeId: 'dead-node-2',
          sessionId: 's2',
          hostname: 'dead-node-2',
          platform: 'linux',
          arch: 'x64',
          version: '0.1.0',
          labels: {},
          capabilities: [],
          remoteAddress: '127.0.0.1',
          connectedAt: now - 3600_000,
          lastHeartbeatAt: now - 3600_000,
          rttMs: null,
          status: 'offline',
        },
      ],
      latestByNode: { 'maint-node-1': sample },
      firingAlerts: engine.list({ status: 'firing' }),
      syntheticResults: [
        { id: 'syn-1', name: 'Gateway', type: 'http', target: 'http://gw', ok: false, latencyMs: 5000, checkedAt: now, error: 'timeout' },
      ],
    })

    expect(report.score).toBeLessThan(80)
    expect(report.onlineNodes).toBe(1)
    expect(report.offlineNodes).toBe(1)
    expect(report.findings.length).toBeGreaterThanOrEqual(4)
    expect(report.markdown).toContain('全局运维健康巡检报告')
  })
})
