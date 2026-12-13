import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AlertEngine,
  formatNotificationPayload,
  OpsGateway,
  SyntheticMonitor,
  type NodeMetricSample,
} from '../packages/host/ops-core/src/index.js'
import {
  createLogsChannelHandler,
  executeLogTail,
  OpsAgent,
  parseDarwinNetstatIbn,
  parseDfOutput,
  parseDockerPs,
  parseLinuxDiskStats,
  parseLinuxProcNetDev,
  parseListeningPorts,
  parseNvidiaSmiCsv,
  parseServicesOutput,
  parseTcpStates,
  parseTopProcesses,
  validateLogFilePath,
} from '../packages/host/ops-agent/src/index.js'

describe('Stage A: Extended Host & Hardware Parsers', () => {
  it('parses POSIX df -kP filtering pseudo mounts', () => {
    const sample = [
      'Filesystem 1024-blocks Used Available Capacity Mounted on',
      '/dev/disk3s1s1 482797652 200000000 282797652 42% /',
      'devfs 200 200 0 100% /dev',
      '/dev/disk3s6 482797652 1000000 282797652 1% /System/Volumes/VM',
      '/dev/nvme0n1p2 104857600 52428800 52428800 50% /data',
    ].join('\n')
    const disks = parseDfOutput(sample)
    expect(disks.map((d) => d.mount)).toEqual(['/', '/data'])
    expect(disks[1]!.usagePercent).toBe(50)
  })

  it('parses Linux /proc/net/dev and macOS netstat -ibn', () => {
    const procNet = [
      'Inter-|   Receive |  Transmit',
      ' face |bytes packets errs drop fifo frame compressed multicast|bytes packets',
      '    lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0',
      '  eth0: 500000 100 0 0 0 0 0 0 250000 80 0 0 0 0 0 0',
    ].join('\n')
    const linuxMap = parseLinuxProcNetDev(procNet)
    expect(linuxMap.has('lo')).toBe(false)
    expect(linuxMap.get('eth0')).toEqual({ rxBytes: 500000, txBytes: 250000 })

    const darwinNet = [
      'Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll',
      'lo0 16384 <Link#1> 100 0 10000 100 0 10000 0',
      'en0 1500 <Link#6> aa:bb:cc:dd:ee:ff 500 0 987654 400 0 123456 0',
    ].join('\n')
    const darwinMap = parseDarwinNetstatIbn(darwinNet)
    expect(darwinMap.has('lo0')).toBe(false)
    expect(darwinMap.get('en0')).toEqual({ rxBytes: 987654, txBytes: 123456 })
  })

  it('parses Linux /proc/diskstats, TCP states, nvidia-smi, top processes, and listening ports', () => {
    const diskStats = [
      '   8       0 sda 100 0 2000 10 50 0 1000 5 0 0 0',
      '   8       1 sda1 100 0 2000 10 50 0 1000 5 0 0 0',
      ' 259       0 nvme0n1 200 0 4000 20 80 0 1600 8 0 0 0',
    ].join('\n')
    const io = parseLinuxDiskStats(diskStats)
    expect(io.readOps).toBe(300)
    expect(io.writeOps).toBe(130)
    expect(io.readBytes).toBe(6000 * 512)
    expect(io.writeBytes).toBe(2600 * 512)

    const tcp = parseTcpStates('tcp4 0 0 127.0.0.1.3092 *.* LISTEN\ntcp4 0 0 10.0.0.1.50000 10.0.0.2.443 ESTABLISHED\ntcp4 0 0 10.0.0.1.50001 10.0.0.2.443 TIME_WAIT\n')
    expect(tcp).toEqual({ established: 1, listen: 1, timeWait: 1, closeWait: 0, total: 3 })

    const gpus = parseNvidiaSmiCsv('0, NVIDIA RTX 4090, 62, 12000, 24576, 68, 45, 12')
    expect(gpus).toHaveLength(1)
    expect(gpus[0]).toMatchObject({
      index: 0,
      name: 'NVIDIA RTX 4090',
      vendor: 'nvidia',
      utilizationPercent: 62,
      memoryUsedMb: 12000,
      memoryTotalMb: 24576,
      temperatureC: 68,
      encoderPercent: 45,
      decoderPercent: 12,
    })

    const procs = parseTopProcesses('  123 12.5 1.2 40960 /usr/bin/ffmpeg\n  456 55.0 4.5 102400 /usr/bin/node\n', 5)
    expect(procs[0]!.pid).toBe(456)
    expect(procs[0]!.name).toBe('node')

    const darwinPorts = parseListeningPorts(
      'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\nnode 888 user 20u IPv4 0x1 0t0 TCP 127.0.0.1:3092 (LISTEN)\n',
      'darwin',
    )
    expect(darwinPorts).toEqual([{ protocol: 'tcp', address: '127.0.0.1', port: 3092, pid: 888, process: 'node' }])

    const linuxPorts = parseListeningPorts(
      'Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port Process\ntcp LISTEN 0 511 0.0.0.0:9443 0.0.0.0:* users:(("node",pid=42,fd=18))\n',
      'linux',
    )
    expect(linuxPorts).toEqual([{ protocol: 'tcp', address: '0.0.0.0', port: 9443, pid: 42, process: 'node' }])
  })

  it('parses Docker containers and systemd/launchd services', () => {
    const stats = new Map([['abc123456789', { cpuPercent: 14.2, memUsage: '256MiB / 4GiB' }]])
    const containers = parseDockerPs('abc123456789\tmediamtx\tbluenviron/mediamtx:latest\trunning\tUp 3 hours', stats)
    expect(containers[0]).toMatchObject({
      id: 'abc123456789',
      name: 'mediamtx',
      state: 'running',
      cpuPercent: 14.2,
    })

    const linuxSvcs = parseServicesOutput('xmedia-ops.service loaded active running XMedia Ops\nnginx.service loaded failed failed Nginx\n', 'linux')
    expect(linuxSvcs[0]!.name).toBe('nginx')
    expect(linuxSvcs[0]!.status).toBe('failed')
  })
})

describe('Stage B: Synthetic Monitor & Guarded Log Tailing', () => {
  it('runs HTTP synthetic checks, parses targets, and reports status/latency', async () => {
    const monitor = new SyntheticMonitor({
      fetchFn: (async (url: string | URL | Request) => {
        const s = String(url)
        return new Response('ok', { status: s.includes('fail') ? 503 : 200 })
      }) as typeof fetch,
    })

    const httpOk = monitor.upsertTarget({ name: 'API Health', type: 'http', target: 'http://example.local/health', enabled: true })
    const httpBad = monitor.upsertTarget({ name: 'Broken API', type: 'http', target: 'http://example.local/fail', enabled: true })

    const results = await monitor.runAll()
    expect(results.find((r) => r.id === httpOk.id)?.ok).toBe(true)
    expect(results.find((r) => r.id === httpBad.id)?.ok).toBe(false)
    expect(results.find((r) => r.id === httpBad.id)?.statusCode).toBe(503)
    expect(monitor.deleteTarget(httpBad.id)).toBe(true)
    expect(monitor.listTargets()).toHaveLength(1)
  })

  it('validates log paths and tails allowed files with filter over MuxStream', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-logs-test-'))
    const logFile = path.join(tmpDir, 'app.log')
    fs.writeFileSync(logFile, 'INFO boot ok\nWARN high latency\nERROR stream dropped\nINFO recovered\n', 'utf8')

    expect(validateLogFilePath('/etc/passwd', [tmpDir]).ok).toBe(false)
    expect(validateLogFilePath('relative.log', [tmpDir]).ok).toBe(false)
    expect(validateLogFilePath(logFile, [tmpDir]).ok).toBe(true)

    const direct = await executeLogTail(
      { type: 'tail', source: 'file', target: logFile, lines: 10, filter: 'error' },
      { allowedPrefixes: [tmpDir] },
    )
    expect(direct.ok).toBe(true)
    expect(direct.lines).toEqual(['ERROR stream dropped'])

    // End-to-end over OpsGateway + OpsAgent using in-memory Duplex pair
    const { Duplex } = await import('node:stream')
    let peerA: InstanceType<typeof Duplex>
    let peerB: InstanceType<typeof Duplex>
    const makeEnd = (getOther: () => InstanceType<typeof Duplex>) => {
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

    const gateway = new OpsGateway({ tokens: ['log-secret'] })
    const agent = new OpsAgent({
      host: '127.0.0.1',
      port: 9443,
      nodeId: 'log-node',
      token: 'log-secret',
      connectTransport: async () => {
        gateway.attachSocket(peerB as unknown as net.Socket, false)
        return peerA as unknown as net.Socket
      },
    })
    agent.registerChannelHandler('logs', createLogsChannelHandler({ allowedPrefixes: [tmpDir] }))

    try {
      await new Promise<void>((resolve) => {
        gateway.once('node-connected', () => resolve())
        agent.start()
      })
      const res = await gateway.tailNodeLogs('log-node', { source: 'file', target: logFile, lines: 2 })
      expect(res.ok).toBe(true)
      expect(res.lines).toEqual(['ERROR stream dropped', 'INFO recovered'])
    } finally {
      await agent.stop()
      await gateway.stop()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('Stage C: Custom Alert Rules, Multi-Channel Webhooks & Persistence', () => {
  it('evaluates custom GPU rules with durationMs and dispatches formatted webhook notifications', async () => {
    const sent: Array<{ url: string; body: Record<string, unknown> }> = []
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
      return new Response('ok', { status: 200 })
    }) as typeof fetch

    const engine = new AlertEngine({ fetchFn: mockFetch })
    engine.upsertRule({
      id: 'gpu-hot',
      name: 'GPU Overheat',
      enabled: true,
      metric: 'gpu_temp',
      operator: '>=',
      threshold: 80,
      severity: 'critical',
      durationMs: 10_000,
    })

    const ch = engine.upsertChannel({
      name: 'Feishu Oncall',
      type: 'feishu',
      url: 'https://open.feishu.local/hook/test',
      enabled: true,
      minSeverity: 'warning',
    })

    const baseSample = (ts: number, temp: number): NodeMetricSample => ({
      nodeId: 'gpu-worker-1',
      ts,
      uptimeSec: 1000,
      cpu: { usagePercent: 20, cores: 8, loadAvg1m: 1, loadAvg5m: 1, loadAvg15m: 1 },
      memory: { totalBytes: 16e9, usedBytes: 4e9, freeBytes: 12e9, usagePercent: 25 },
      disks: [{ mount: '/', totalBytes: 100e9, usedBytes: 30e9, freeBytes: 70e9, usagePercent: 30 }],
      gpus: [{ index: 0, name: 'RTX 4090', vendor: 'nvidia', temperatureC: temp, utilizationPercent: 90 }],
      probes: [],
    })

    // First breach at t=1000 should wait for durationMs (10s)
    expect(engine.evaluateMetrics(baseSample(1000, 85))).toHaveLength(0)
    // Sustained breach at t=12000 should fire & notify
    const fired = engine.evaluateMetrics(baseSample(12000, 86))
    expect(fired.some((a) => a.ruleId === 'custom:gpu-hot')).toBe(true)

    // Test channel directly
    const testRes = await engine.testChannel(ch.id)
    expect(testRes.ok).toBe(true)
    expect(sent.length).toBeGreaterThanOrEqual(2)
    expect(sent[0]!.body).toHaveProperty('msg_type', 'text')

    // Verify DingTalk & WeCom payload formats
    const dt = formatNotificationPayload('dingtalk', fired[0]!, 'firing')
    expect(dt).toHaveProperty('msgtype', 'markdown')
    const wc = formatNotificationPayload('wecom', fired[0]!, 'resolved')
    expect(wc).toHaveProperty('msgtype', 'markdown')
  })

  it('persists and reloads rules, channels, and synthetic targets via statePath', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-state-test-'))
    const statePath = path.join(tmpDir, 'ops-state.json')
    try {
      const gw1 = new OpsGateway({ statePath })
      gw1.alerts.upsertRule({ id: 'r1', name: 'High Net', enabled: true, metric: 'net_tx_mbps', operator: '>', threshold: 500, severity: 'warning' })
      gw1.alerts.upsertChannel({ id: 'c1', name: 'Slack', type: 'slack', url: 'https://hooks.slack.local/123', enabled: true })
      gw1.synthetic.upsertTarget({ id: 's1', name: 'Web', type: 'http', target: 'https://example.local', enabled: true })
      gw1.saveState()

      const gw2 = new OpsGateway({ statePath })
      expect(gw2.alerts.listRules().map((r) => r.id)).toEqual(['r1'])
      expect(gw2.alerts.listChannels().map((c) => c.id)).toEqual(['c1'])
      expect(gw2.synthetic.listTargets().map((s) => s.id)).toEqual(['s1'])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
