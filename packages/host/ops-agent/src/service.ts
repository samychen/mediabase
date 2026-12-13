// @mediabase/ops-agent — cross-platform daemon service manifest generators
// (Linux systemd unit & macOS launchd plist) and safe file installer.

import fs from 'node:fs'
import path from 'node:path'

export interface OpsServiceOptions {
  /** Service identifier (default: 'mediabase-ops-agent'). */
  serviceName?: string
  /** Human-readable description. */
  description?: string
  /** Absolute path to the Node.js binary (default: '/usr/bin/node'). */
  nodeBin?: string
  /** Absolute path to ops-agent entrypoint (e.g. '/opt/mediabase/ops-agent.cjs'). */
  agentEntry: string
  /** Optional working directory (defaults to dirname of agentEntry). */
  workingDir?: string
  /** Optional system user for systemd User= directive. */
  user?: string
  /** Path to EnvironmentFile for systemd (default: '/etc/mediabase/ops-agent.env'). */
  envFile?: string
  /** Default gateway host for env template (default: '127.0.0.1'). */
  serverHost?: string
  /** Default gateway port for env template (default: 9443). */
  serverPort?: number
  /** Optional launchd label (default: 'com.mediabase.ops-agent'). */
  launchdLabel?: string
  /** Log directory for launchd stdout/stderr (default: '/tmp/mediabase-ops-agent'). */
  logDir?: string
  /** Optional node ID written into launchd plist / env template. */
  nodeId?: string
  /** Optional shared auth token written into launchd plist / env template. */
  token?: string
  /** Optional extra environment variables written into launchd plist / env template. */
  extraEnv?: Record<string, string>
}

export interface WrittenServiceFiles {
  platform: 'linux' | 'darwin'
  unitPath: string
  envPath: string
}

function xmlEscape(val: string): string {
  return val
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/**
 * Render a hardened Linux systemd unit file for @mediabase/ops-agent.
 */
export function renderSystemdUnit(options: OpsServiceOptions): string {
  const description = options.description ?? 'Mediabase Ops Agent Daemon'
  const nodeBin = options.nodeBin ?? '/usr/bin/node'
  const workingDir = options.workingDir ?? path.dirname(options.agentEntry)
  const envFile = options.envFile ?? '/etc/mediabase/ops-agent.env'

  const lines = [
    '[Unit]',
    `Description=${description}`,
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...(options.user ? [`User=${options.user}`] : []),
    `WorkingDirectory=${workingDir}`,
    `EnvironmentFile=-${envFile}`,
    `ExecStart=${nodeBin} ${options.agentEntry}`,
    'Restart=always',
    'RestartSec=5',
    'NoNewPrivileges=yes',
    'PrivateTmp=yes',
    'ProtectSystem=strict',
    'StandardOutput=journal',
    'StandardError=journal',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ]
  return lines.join('\n')
}

/**
 * Render a macOS launchd plist for @mediabase/ops-agent.
 */
export function renderLaunchdPlist(options: OpsServiceOptions): string {
  const label = options.launchdLabel ?? 'com.mediabase.ops-agent'
  const nodeBin = options.nodeBin ?? '/usr/local/bin/node'
  const workingDir = options.workingDir ?? path.dirname(options.agentEntry)
  const logDir = options.logDir ?? '/tmp/mediabase-ops-agent'
  const host = options.serverHost ?? '127.0.0.1'
  const port = String(options.serverPort ?? 9443)

  const envEntries: Array<[string, string]> = [
    ['OPS_SERVER_HOST', host],
    ['OPS_SERVER_PORT', port],
    ['OPS_METRICS', '1'],
    ...(options.nodeId ? [['OPS_NODE_ID', options.nodeId] as [string, string]] : []),
    ...(options.token ? [['OPS_TOKEN', options.token] as [string, string]] : []),
    ...Object.entries(options.extraEnv ?? {}),
  ]

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${xmlEscape(nodeBin)}</string>`,
    `    <string>${xmlEscape(options.agentEntry)}</string>`,
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${xmlEscape(workingDir)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...envEntries.flatMap(([k, v]) => [
      `    <key>${xmlEscape(k)}</key>`,
      `    <string>${xmlEscape(v)}</string>`,
    ]),
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(path.join(logDir, 'ops-agent.out.log'))}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(path.join(logDir, 'ops-agent.err.log'))}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

/**
 * Render an environment configuration template for @mediabase/ops-agent.
 */
export function renderEnvTemplate(
  options: Pick<OpsServiceOptions, 'serverHost' | 'serverPort' | 'nodeId' | 'token' | 'extraEnv'> = {},
): string {
  const host = options.serverHost ?? '127.0.0.1'
  const port = options.serverPort ?? 9443
  return [
    '# Mediabase Ops Agent configuration',
    `OPS_SERVER_HOST=${host}`,
    `OPS_SERVER_PORT=${port}`,
    options.nodeId ? `OPS_NODE_ID=${options.nodeId}` : '# OPS_NODE_ID=node-01',
    options.token ? `OPS_TOKEN=${options.token}` : '# OPS_TOKEN=replace-with-shared-token',
    '# OPS_TLS=1',
    '# OPS_TLS_CA=/etc/mediabase/certs/ca.pem',
    '# OPS_TLS_CERT=/etc/mediabase/certs/agent.pem',
    '# OPS_TLS_KEY=/etc/mediabase/certs/agent-key.pem',
    'OPS_METRICS=1',
    'OPS_METRICS_INTERVAL_MS=5000',
    ...Object.entries(options.extraEnv ?? {}).map(([k, v]) => `${k}=${v}`),
    '',
  ].join('\n')
}

/**
 * Write service unit/plist and env template into a target directory.
 */
export function writeServiceFiles(
  outputDir: string,
  platform: 'linux' | 'darwin',
  options: OpsServiceOptions,
): WrittenServiceFiles {
  fs.mkdirSync(outputDir, { recursive: true })
  const serviceName = options.serviceName ?? 'mediabase-ops-agent'
  const envPath = path.join(outputDir, `${serviceName}.env.example`)
  fs.writeFileSync(envPath, renderEnvTemplate(options), 'utf8')

  if (platform === 'linux') {
    const unitPath = path.join(outputDir, `${serviceName}.service`)
    fs.writeFileSync(unitPath, renderSystemdUnit(options), 'utf8')
    return { platform, unitPath, envPath }
  }

  const label = options.launchdLabel ?? `com.mediabase.${serviceName}`
  const unitPath = path.join(outputDir, `${label}.plist`)
  fs.writeFileSync(unitPath, renderLaunchdPlist({ ...options, launchdLabel: label }), 'utf8')
  return { platform, unitPath, envPath }
}
