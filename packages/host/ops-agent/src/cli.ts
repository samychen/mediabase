#!/usr/bin/env node
// @mediabase/ops-agent CLI entrypoint — run as a lightweight standalone node daemon.

import { OpsAgent } from './index.js'

const host = process.env['OPS_SERVER_HOST'] || '127.0.0.1'
const port = Number(process.env['OPS_SERVER_PORT'] || 9443)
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
