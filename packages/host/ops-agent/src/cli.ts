#!/usr/bin/env node
// @mediabase/ops-agent CLI entrypoint — run as a lightweight standalone node daemon,
// or generate/install Linux systemd / macOS launchd service manifests.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  OpsAgent,
  renderEnvTemplate,
  renderLaunchdPlist,
  renderSystemdUnit,
  writeServiceFiles,
} from './index.js'

const argv = process.argv.slice(2)

function getFlagValue(flag: string): string | undefined {
  const idx = argv.indexOf(flag)
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1]
  return undefined
}

const host = getFlagValue('--server-host') || process.env['OPS_SERVER_HOST'] || '127.0.0.1'
const port = Number(getFlagValue('--server-port') || process.env['OPS_SERVER_PORT'] || 9443)
const defaultEntry = path.resolve(fileURLToPath(import.meta.url))
const agentEntry = getFlagValue('--agent-entry') || defaultEntry
const nodeBin = getFlagValue('--node-bin') || process.execPath
const serviceName = getFlagValue('--service-name') || 'mediabase-ops-agent'

if (argv.includes('--help') || argv.includes('-h')) {
  console.log(`Mediabase Ops Agent

Usage:
  ops-agent                               Run daemon connecting to OPS_SERVER_HOST:OPS_SERVER_PORT
  ops-agent --print-systemd               Print Linux systemd unit file to stdout
  ops-agent --print-launchd               Print macOS launchd plist to stdout
  ops-agent --print-env                   Print environment config template to stdout
  ops-agent --install-service <dir>       Write systemd/launchd service + env template into <dir>

Options:
  --service-name <name>                   Service identifier (default: mediabase-ops-agent)
  --node-bin <path>                       Node.js binary path
  --agent-entry <path>                    Agent script/bundle path
  --server-host <host>                    Gateway host (default: 127.0.0.1)
  --server-port <port>                    Gateway port (default: 9443)
`)
  process.exit(0)
}

if (argv.includes('--print-systemd')) {
  process.stdout.write(renderSystemdUnit({ serviceName, nodeBin, agentEntry, serverHost: host, serverPort: port }))
  process.exit(0)
}

if (argv.includes('--print-launchd')) {
  process.stdout.write(renderLaunchdPlist({ serviceName, nodeBin, agentEntry, serverHost: host, serverPort: port }))
  process.exit(0)
}

if (argv.includes('--print-env')) {
  process.stdout.write(renderEnvTemplate({ serverHost: host, serverPort: port }))
  process.exit(0)
}

const installDir = getFlagValue('--install-service')
if (installDir) {
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux'
  const written = writeServiceFiles(path.resolve(installDir), platform, {
    serviceName,
    nodeBin,
    agentEntry,
    serverHost: host,
    serverPort: port,
  })
  console.log(`[ops-agent] wrote ${platform} service manifest: ${written.unitPath}`)
  console.log(`[ops-agent] wrote env template: ${written.envPath}`)
  process.exit(0)
}

const token = process.env['OPS_TOKEN']
const nodeId = process.env['OPS_NODE_ID']
const useTls = process.env['OPS_TLS'] === '1' || process.env['OPS_TLS'] === 'true'

const agent = new OpsAgent({
  host,
  port,
  ...(nodeId ? { nodeId } : {}),
  ...(token ? { token } : {}),
  metrics: {
    enabled: process.env['OPS_METRICS'] !== '0',
    intervalMs: Number(process.env['OPS_METRICS_INTERVAL_MS'] || 5000),
  },
  tls: {
    enabled: useTls,
    ...(process.env['OPS_TLS_CA'] ? { caPath: process.env['OPS_TLS_CA'] } : {}),
    ...(process.env['OPS_TLS_CERT'] ? { certPath: process.env['OPS_TLS_CERT'] } : {}),
    ...(process.env['OPS_TLS_KEY'] ? { keyPath: process.env['OPS_TLS_KEY'] } : {}),
    rejectUnauthorized: process.env['OPS_TLS_INSECURE'] !== '1',
  },
})

agent.on('connected', ({ sessionId }: { sessionId: string }) => {
  console.log(`[ops-agent] connected as ${agent.id} (session=${sessionId}) -> ${useTls ? 'tls' : 'tcp'}://${host}:${port}`)
})
agent.on('disconnected', () => {
  console.warn('[ops-agent] disconnected from ops-core')
})
agent.on('reconnecting', ({ attempt, delayMs }: { attempt: number; delayMs: number }) => {
  console.warn(`[ops-agent] reconnecting (attempt=${attempt}, delay=${delayMs}ms)...`)
})
agent.on('auth-error', (err: Error) => {
  console.error(`[ops-agent] authentication failed: ${err.message}`)
  process.exitCode = 1
  void agent.stop()
})
agent.on('error', (err: Error) => {
  console.error(`[ops-agent] transport error: ${err.message}`)
})

const shutdown = () => {
  void agent.stop().then(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

agent.start()
