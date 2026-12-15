import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Duplex } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  AlertEngine,
  MetricsArchive,
  OpsAuditLog,
  OpsGateway,
  OpsRbacPolicy,
  signChannelWebhook,
  type LogLineStreamEvent,
  type NodeMetricSample,
  type TerminalOutputEvent,
} from '../packages/host/ops-core/src/index.js'
import {
  createFsChannelHandler,
  createLogsChannelHandler,
  createOtaChannelHandler,
  createTerminalChannelHandler,
  OpsAgent,
} from '../packages/host/ops-agent/src/index.js'
import { createXmediaMediaProbe } from '../product/xmedia/packages/host/engine/src/ops-probe.js'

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

describe('Optimization 1 & 2: Streaming Terminal, Live Log Follow, Remote FS Write & One-Click Upload OTA', () => {
  it('streams terminal output, cancels with SIGINT, follows log file appends, writes files with .bak, and performs upload OTA', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-adv-opt-'))
    const logFile = path.join(tmpDir, 'app.log')
    const cfgFile = path.join(tmpDir, 'config.json')
    const binFile = path.join(tmpDir, 'agent-bin')
    fs.writeFileSync(logFile, 'initial line\n', 'utf8')
    fs.writeFileSync(cfgFile, '{"v":1}\n', 'utf8')
    fs.writeFileSync(binFile, 'old-binary-v1', 'utf8')

    const [clientEnd, serverEnd] = createInMemoryPair()
    const gateway = new OpsGateway({ tokens: ['adv-token'], statePath: path.join(tmpDir, 'state.json') })
    const agent = new OpsAgent({
      host: '127.0.0.1',
      port: 9443,
      nodeId: 'adv-node-1',
      token: 'adv-token',
      connectTransport: async () => {
        gateway.attachSocket(serverEnd, false)
        return clientEnd
      },
    })
    agent.registerChannelHandler('terminal', createTerminalChannelHandler())
    agent.registerChannelHandler('logs', createLogsChannelHandler({ allowedPrefixes: [tmpDir] }))
    agent.registerChannelHandler('fs', createFsChannelHandler({ allowedRoots: [tmpDir] }))
    agent.registerChannelHandler('ota', createOtaChannelHandler())

    try {
      await new Promise<void>((resolve) => {
        gateway.once('node-connected', () => resolve())
        agent.start()
      })

      // 1a. Streaming terminal + SIGINT cancel
      const termEvents: TerminalOutputEvent[] = []
      const termDone = new Promise<TerminalOutputEvent>((resolve) => {
        gateway.on('terminal-output', (ev: TerminalOutputEvent) => {
          termEvents.push(ev)
          if (ev.type === 'exit') resolve(ev)
        })
      })
      const started = gateway.startTerminalSession('adv-node-1', 'echo stream-ready; sleep 5')
      expect(started.allowed).toBe(true)

      await new Promise<void>((resolve) => {
        const check = () => {
          if (termEvents.some((e) => e.type === 'stdout' && e.data?.includes('stream-ready'))) {
            resolve()
          } else {
            setTimeout(check, 25)
          }
        }
        check()
      })
      expect(gateway.cancelTerminalSession(started.sessionId, 'SIGINT')).toBe(true)
      const exitEv = await termDone
      expect(exitEv.type).toBe('exit')

      // 1b. Live log follow
      const logLines: LogLineStreamEvent[] = []
      const followReady = new Promise<void>((resolve) => {
        const onLine = (ev: LogLineStreamEvent) => {
          logLines.push(ev)
          if (ev.type === 'follow-started') resolve()
        }
        gateway.on('log-line', onLine)
      })
      const { followId } = gateway.startLogFollow('adv-node-1', {
        source: 'file',
        target: logFile,
        filter: 'ERROR',
      })
      await followReady

      fs.appendFileSync(logFile, 'INFO ignored line\nERROR disk latency spike\n', 'utf8')
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 2500
        const check = () => {
          if (logLines.some((e) => e.type === 'line' && e.line?.includes('disk latency spike'))) {
            resolve()
          } else if (Date.now() > deadline) {
            reject(new Error('timed out waiting for followed log line'))
          } else {
            setTimeout(check, 40)
          }
        }
        check()
      })
      expect(logLines.some((e) => e.type === 'line' && e.line?.includes('ignored'))).toBe(false)
      expect(gateway.stopLogFollow(followId)).toBe(true)

      // 2a. Remote FS write with auto .bak backup & SHA-256
      const newCfg = '{"v":2,"mode":"prod"}\n'
      const writeRes = await gateway.browseNodeFs('adv-node-1', {
        type: 'write',
        filePath: cfgFile,
        content: newCfg,
        encoding: 'utf8',
        createBackup: true,
      })
      expect(writeRes.ok).toBe(true)
      if (writeRes.type === 'write') {
        expect(writeRes.sha256).toBe(crypto.createHash('sha256').update(newCfg).digest('hex'))
        expect(writeRes.backupPath).toBeTruthy()
        expect(fs.existsSync(writeRes.backupPath!)).toBe(true)
        expect(fs.readFileSync(writeRes.backupPath!, 'utf8')).toBe('{"v":1}\n')
      }
      expect(fs.readFileSync(cfgFile, 'utf8')).toBe(newCfg)

      // 2b. One-click upload + OTA
      const newBinPayload = Buffer.from('new-binary-v3-payload', 'utf8')
      const otaRes = await gateway.uploadAndOtaNode('adv-node-1', {
        targetPath: binFile,
        contentBase64: newBinPayload.toString('base64'),
        targetVersion: '3.0.0',
      })
      expect(otaRes.ok).toBe(true)
      expect(otaRes.targetVersion).toBe('3.0.0')
      expect(fs.readFileSync(binFile, 'utf8')).toBe('new-binary-v3-payload')
    } finally {
      await agent.stop()
      await gateway.stop()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('Optimization 3: Rolling Daily NDJSON MetricsArchive', () => {
  it('appends samples to daily NDJSON files, queries with downsampling, and prunes expired days', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-archive-'))
    try {
      const archive = new MetricsArchive({ dirPath: tmpDir, retentionDays: 7 })
      const now = Date.now()
      for (let i = 0; i < 30; i++) {
        archive.append({
          nodeId: 'arch-node-1',
          ts: now - (30 - i) * 60_000,
          uptimeSec: 1000 + i * 60,
          cpu: { usagePercent: 20 + i, cores: 4, loadAvg1m: 1, loadAvg5m: 1, loadAvg15m: 1 },
          memory: { totalBytes: 8e9, usedBytes: 4e9, freeBytes: 4e9, usagePercent: 50 },
          disks: [],
          probes: [],
        })
      }

      const queried = archive.queryRange('arch-node-1', 3600_000, 10)
      expect(queried).toHaveLength(10)
      expect(queried[0]!.ts).toBeLessThan(queried[9]!.ts)

      const oldFile = path.join(tmpDir, 'metrics-2020-01-01.ndjson')
      fs.writeFileSync(oldFile, '{}\n', 'utf8')
      const pruned = archive.pruneExpired()
      expect(pruned).toBe(1)
      expect(fs.existsSync(oldFile)).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('Optimization 4: Auto-Remediation, Repeat Notifications, Storm Aggregation & HMAC Webhook Signing', () => {
  it('signs Feishu/DingTalk webhooks, aggregates firing storms, repeats notifications, and triggers remediation event', async () => {
    const sentUrls: string[] = []
    const sentBodies: Record<string, unknown>[] = []
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      sentUrls.push(String(input))
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return new Response('ok', { status: 200 })
    }) as typeof fetch

    const feishuSigned = signChannelWebhook('feishu', 'sec-feishu', 1_700_000_000_000)
    expect(feishuSigned).not.toBeNull()
    expect(typeof feishuSigned!.sign).toBe('string')
    expect(feishuSigned!.timestamp).toBe('1700000000')

    const dingSigned = signChannelWebhook('dingtalk', 'sec-ding', 1_700_000_000_000)
    expect(dingSigned).not.toBeNull()
    expect(typeof dingSigned!.sign).toBe('string')
    expect(dingSigned!.timestamp).toBe('1700000000000')

    const engine = new AlertEngine({ fetchFn: mockFetch })
    engine.upsertChannel({
      name: 'Signed Feishu',
      type: 'feishu',
      url: 'https://hook.local/feishu/test',
      enabled: true,
      minSeverity: 'warning',
      secret: 'my-secret',
    })
    const rule = engine.upsertRule({
      name: 'High CPU Auto-Heal',
      enabled: true,
      metric: 'cpu',
      operator: '>=',
      threshold: 85,
      severity: 'critical',
      remediationJobId: 'job-heal-cpu',
      repeatIntervalMs: 1000,
    })

    const remediations: Array<{ jobId: string; ruleId: string }> = []
    engine.on('remediation-trigger', (ev: { jobId: string; ruleId: string }) => remediations.push(ev))

    const baseTime = Date.now()
    const makeSample = (nodeId: string, ts: number): NodeMetricSample => ({
      nodeId,
      ts,
      uptimeSec: 100,
      cpu: { usagePercent: 92, cores: 4, loadAvg1m: 4, loadAvg5m: 3, loadAvg15m: 2 },
      memory: { totalBytes: 8e9, usedBytes: 4e9, freeBytes: 4e9, usagePercent: 50 },
      disks: [],
      probes: [],
    })

    engine.evaluateMetrics(makeSample('node-a', baseTime))
    engine.evaluateMetrics(makeSample('node-b', baseTime))

    expect(remediations).toHaveLength(2)
    expect(remediations[0]!.jobId).toBe('job-heal-cpu')

    const aggregated = engine.aggregateFiringAlerts()
    const customGroup = aggregated.find((g) => g.ruleId === `custom:${rule.id}`)
    expect(customGroup).toBeDefined()
    expect(customGroup!.count).toBe(2)
    expect(customGroup!.nodes).toEqual(expect.arrayContaining(['node-a', 'node-b']))

    await new Promise((r) => setTimeout(r, 20))
    const beforeCount = sentBodies.length
    const repeated = engine.evaluateRepeatNotifications(baseTime + 2000)
    expect(repeated).toBe(2)
    await new Promise((r) => setTimeout(r, 20))
    expect(sentBodies.length).toBe(beforeCount + 2)
    expect(typeof sentBodies[sentBodies.length - 1]!['sign']).toBe('string')
  })
})

describe('Optimization 5: XMedia Audio/Video Per-Stream Bitrate & Disconnect Telemetry', () => {
  it('computes per-stream rx/tx bitrate in kbps, tracks codecs and disconnect counts across collect ticks', async () => {
    let callNum = 0
    const mockFetch = (async () => {
      callNum++
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            items: [
              { name: 'live/ch1', ready: true, tracks: ['H264', 'Opus'], readers: [{ id: 'r1' }], bytesReceived: 100_000, bytesSent: 200_000 },
              { name: 'live/ch2', ready: true, tracks: ['H265'], readers: [], bytesReceived: 50_000, bytesSent: 50_000 },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          items: [
            { name: 'live/ch1', ready: true, tracks: ['H264', 'Opus'], readers: [{ id: 'r1' }, { id: 'r2' }], bytesReceived: 225_000, bytesSent: 450_000 },
            { name: 'live/ch2', ready: false, tracks: ['H265'], readers: [], bytesReceived: 50_000, bytesSent: 50_000 },
          ],
        }),
        { status: 200 },
      )
    }) as typeof fetch

    const probe = createXmediaMediaProbe({ mtxApiBase: 'http://127.0.0.1:9997', fetchFn: mockFetch })
    const first = await probe.collect()
    expect(first.ok).toBe(true)
    expect(first.metrics['activePaths']).toBe(2)

    await new Promise((r) => setTimeout(r, 120))
    const second = await probe.collect()
    expect(second.ok).toBe(true)
    expect(second.metrics['activePaths']).toBe(1)
    expect(second.metrics['totalDisconnects']).toBe(1)
    expect(Number(second.metrics['totalRxBitrateKbps'])).toBeGreaterThan(0)
    const streams = JSON.parse(String(second.metrics['streamsJson'] ?? '[]')) as Array<Record<string, unknown>>
    const ch1 = streams.find((s) => s['name'] === 'live/ch1')
    const ch2 = streams.find((s) => s['name'] === 'live/ch2')
    expect(ch1?.['codecs']).toEqual(['H264', 'Opus'])
    expect(Number(ch1?.['rxBitrateKbps'])).toBeGreaterThan(0)
    expect(ch2?.['disconnectCount']).toBe(1)
  })
})

describe('Optimization 6: Fine-Grained RBAC, Prod Guardrails & Audit CSV/JSON Export', () => {
  it('enforces viewer/operator/admin roles, guards env=prod nodes, and exports audit log in CSV & JSON', () => {
    const rbac = new OpsRbacPolicy({ defaultRole: 'viewer', requireProdConfirmation: true })
    expect(rbac.checkRole('ops.nodes.list').allowed).toBe(true)
    expect(rbac.checkRole('ops.terminal.exec').allowed).toBe(false)

    rbac.updatePolicy({ defaultRole: 'operator' })
    expect(rbac.checkRole('ops.terminal.exec').allowed).toBe(true)
    expect(rbac.checkRole('ops.nodes.otaUpload').allowed).toBe(false)

    rbac.updatePolicy({ defaultRole: 'admin' })
    expect(rbac.checkRole('ops.nodes.otaUpload').allowed).toBe(true)

    expect(rbac.checkProdGuard({ env: 'prod' }, false).allowed).toBe(false)
    expect(rbac.checkProdGuard({ env: 'prod' }, true).allowed).toBe(true)
    expect(rbac.checkProdGuard({ env: 'staging' }, false).allowed).toBe(true)

    const audit = new OpsAuditLog()
    audit.record({
      actor: 'admin',
      nodeId: 'prod-1',
      action: 'fs.write',
      target: '/tmp/app.conf',
      allowed: true,
      detail: 'updated "timeout", backup created',
    })
    const csv = audit.export('csv')
    expect(csv).toContain('timestamp,isoTime,actor,nodeId,action,allowed,target,detail')
    expect(csv).toContain('""timeout""')

    const parsedJson = JSON.parse(audit.export('json')) as Array<Record<string, unknown>>
    expect(parsedJson).toHaveLength(1)
    expect(parsedJson[0]!['action']).toBe('fs.write')
  })
})
