#!/usr/bin/env node
// product/xmedia/apps/cli/src/ops-agent.ts — XMedia ops-agent daemon entrypoint.
//
// Extends @mediabase/ops-agent with XMedia-specific telemetry probes:
//   - xmedia-media: MediaMTX /v3/paths/list liveness, active streams, readers,
//     and hardware video encoder capabilities (VideoToolbox / NVENC / VAAPI / QSV)
//   - xmedia-procs: live process count, CPU%, and RSS memory for xmedia-bridge,
//     mediamtx, ffmpeg, xmedia-composer, and xmedia-bake
// Also registers guarded remote terminal & port-forwarding channels and supports
// generating macOS launchd / Linux systemd service manifests.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createFsChannelHandler,
  createLogsChannelHandler,
  createOtaChannelHandler,
  createPortForwardChannelHandler,
  createProcessProbe,
  createTerminalChannelHandler,
  OpsAgent,
  renderEnvTemplate,
  renderLaunchdPlist,
  renderSystemdUnit,
  writeServiceFiles,
  type OpsMetricProbe,
} from '@mediabase/ops-agent'
import { createXmediaMediaProbe } from '@xmedia/host-engine'

const argv = process.argv.slice(2)

function getFlagValue(flag: string): string | undefined {
  const idx = argv.indexOf(flag)
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1]
  return undefined
}

const host = getFlagValue('--server-host') || process.env['OPS_SERVER_HOST'] || '127.0.0.1'
const port = Number(getFlagValue('--server-port') || process.env['OPS_SERVER_PORT'] || 9443)
const mtxApiBase = getFlagValue('--mtx-api') || process.env['XMEDIA_MTX_API_BASE'] || process.env['XMEDIA_SERVER_URL'] || 'http://127.0.0.1:9997'
const defaultEntry = path.resolve(fileURLToPath(import.meta.url))
const agentEntry = getFlagValue('--agent-entry') || defaultEntry
const nodeBin = getFlagValue('--node-bin') || process.execPath
const serviceName = getFlagValue('--service-name') || 'xmedia-ops-agent'
const launchdLabel = getFlagValue('--launchd-label') || `com.xmedia.${serviceName}`
const token = getFlagValue('--token') || process.env['OPS_TOKEN']
const nodeId = getFlagValue('--node-id') || process.env['OPS_NODE_ID']

if (argv.includes('--help') || argv.includes('-h')) {
  console.log(`XMedia Ops Agent (with xmedia-bridge / MediaMTX / HWAccel probes)

Usage:
  xmedia-ops-agent                               Run daemon connecting to OPS_SERVER_HOST:OPS_SERVER_PORT
  xmedia-ops-agent --print-systemd               Print Linux systemd unit file to stdout
  xmedia-ops-agent --print-launchd               Print macOS launchd plist to stdout
  xmedia-ops-agent --print-env                   Print environment config template to stdout
  xmedia-ops-agent --install-service <dir>       Write systemd/launchd service + env template into <dir>

Options:
  --service-name <name>                          Service identifier (default: xmedia-ops-agent)
  --launchd-label <label>                        macOS launchd label (default: com.xmedia.xmedia-ops-agent)
  --node-bin <path>                              Node.js binary path
  --agent-entry <path>                           Bundled agent script path (e.g. build/xmedia-ops-agent.cjs)
  --server-host <host>                           Gateway host (default: 127.0.0.1)
  --server-port <port>                           Gateway port (default: 9443)
  --mtx-api <url>                                MediaMTX HTTP API base URL (default: http://127.0.0.1:9997)
  --node-id <id>                                 Node identifier (or OPS_NODE_ID)
  --token <secret>                               Shared auth token (or OPS_TOKEN)
`)
  process.exit(0)
}

const serviceOpts = {
  serviceName,
  description: 'XMedia Ops Agent Daemon (xmedia-bridge & MediaMTX telemetry)',
  launchdLabel,
  nodeBin,
  agentEntry,
  serverHost: host,
  serverPort: port,
  envFile: '/etc/xmedia/ops-agent.env',
  logDir: '/tmp/xmedia-ops-agent',
  extraEnv: {
    XMEDIA_MTX_API_BASE: mtxApiBase,
  },
  ...(nodeId ? { nodeId } : {}),
  ...(token ? { token } : {}),
}

if (argv.includes('--print-systemd')) {
  process.stdout.write(renderSystemdUnit(serviceOpts))
  process.exit(0)
}

if (argv.includes('--print-launchd')) {
  process.stdout.write(renderLaunchdPlist(serviceOpts))
  process.exit(0)
}

if (argv.includes('--print-env')) {
  process.stdout.write(renderEnvTemplate(serviceOpts))
  process.exit(0)
}

const installDir = getFlagValue('--install-service')
if (installDir) {
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux'
  const written = writeServiceFiles(path.resolve(installDir), platform, serviceOpts)
  console.log(`[xmedia-ops-agent] wrote ${platform} service manifest: ${written.unitPath}`)
  console.log(`[xmedia-ops-agent] wrote env template: ${written.envPath}`)
  process.exit(0)
}

const rawMediaProbe = createXmediaMediaProbe({
  name: 'xmedia-media',
  mtxApiBase,
  requireHwAccel: process.env['XMEDIA_OPS_REQUIRE_HWACCEL'] === '1',
})

const xmediaMediaProbe: OpsMetricProbe = {
  name: rawMediaProbe.name,
  async collect() {
    const reading = await rawMediaProbe.collect()
    if (!reading.ok) {
      throw new Error(reading.error ?? 'xmedia-media probe unhealthy')
    }
    return reading.metrics
  },
}

const xmediaProcProbe = createProcessProbe('xmedia-procs', [
  'xmedia-bridge',
  'mediamtx',
  'ffmpeg',
  'xmedia-composer',
  'xmedia-bake',
])

const useTls = process.env['OPS_TLS'] === '1' || process.env['OPS_TLS'] === 'true'

const agent = new OpsAgent({
  host,
  port,
  labels: { product: 'xmedia' },
  capabilities: ['heartbeat', 'mux', 'metrics', 'terminal', 'portfwd', 'logs', 'fs', 'ota', 'xmedia-media', 'xmedia-procs'],
  ...(nodeId ? { nodeId } : {}),
  ...(token ? { token } : {}),
  metrics: {
    enabled: process.env['OPS_METRICS'] !== '0',
    intervalMs: Number(process.env['OPS_METRICS_INTERVAL_MS'] || 5000),
    probes: [xmediaMediaProbe, xmediaProcProbe],
  },
  tls: {
    enabled: useTls,
    ...(process.env['OPS_TLS_CA'] ? { caPath: process.env['OPS_TLS_CA'] } : {}),
    ...(process.env['OPS_TLS_CERT'] ? { certPath: process.env['OPS_TLS_CERT'] } : {}),
    ...(process.env['OPS_TLS_KEY'] ? { keyPath: process.env['OPS_TLS_KEY'] } : {}),
    rejectUnauthorized: process.env['OPS_TLS_INSECURE'] !== '1',
  },
})

agent.registerChannelHandler('terminal', createTerminalChannelHandler())
agent.registerChannelHandler('portfwd', createPortForwardChannelHandler())
agent.registerChannelHandler('logs', createLogsChannelHandler())
agent.registerChannelHandler('fs', createFsChannelHandler())
agent.registerChannelHandler('ota', createOtaChannelHandler())

agent.on('connected', ({ sessionId }: { sessionId: string }) => {
  console.log(
    `[xmedia-ops-agent] connected as ${agent.id} (session=${sessionId}) -> ${useTls ? 'tls' : 'tcp'}://${host}:${port} (mtx=${mtxApiBase})`,
  )
})
agent.on('disconnected', () => {
  console.warn('[xmedia-ops-agent] disconnected from ops-core')
})
agent.on('reconnecting', ({ attempt, delayMs }: { attempt: number; delayMs: number }) => {
  console.warn(`[xmedia-ops-agent] reconnecting (attempt=${attempt}, delay=${delayMs}ms)...`)
})
agent.on('auth-error', (err: Error) => {
  console.error(`[xmedia-ops-agent] authentication failed: ${err.message}`)
  process.exitCode = 1
  void agent.stop()
})
agent.on('error', (err: Error) => {
  console.error(`[xmedia-ops-agent] transport error: ${err.message}`)
})

const shutdown = () => {
  void agent.stop().then(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

agent.start()
