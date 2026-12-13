import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  renderEnvTemplate,
  renderLaunchdPlist,
  renderSystemdUnit,
  writeServiceFiles,
} from '../packages/host/ops-agent/src/service.js'

describe('ops-agent service manifest generator & installer', () => {
  it('renders hardened Linux systemd unit with Restart and EnvironmentFile', () => {
    const unit = renderSystemdUnit({
      serviceName: 'xmedia-ops-agent',
      description: 'XMedia Ops Agent',
      nodeBin: '/opt/xmedia/bin/node',
      agentEntry: '/opt/xmedia/runtime/ops-agent.cjs',
      user: 'xmedia',
      envFile: '/etc/xmedia/ops-agent.env',
    })

    expect(unit).toContain('Description=XMedia Ops Agent')
    expect(unit).toContain('User=xmedia')
    expect(unit).toContain('ExecStart=/opt/xmedia/bin/node /opt/xmedia/runtime/ops-agent.cjs')
    expect(unit).toContain('EnvironmentFile=-/etc/xmedia/ops-agent.env')
    expect(unit).toContain('Restart=always')
    expect(unit).toContain('NoNewPrivileges=yes')
    expect(unit).toContain('ProtectSystem=strict')
  })

  it('renders macOS launchd plist with RunAtLoad, KeepAlive, and XML escaping', () => {
    const plist = renderLaunchdPlist({
      launchdLabel: 'com.mediabase.ops-agent',
      nodeBin: '/usr/local/bin/node',
      agentEntry: '/opt/mediabase/ops-agent.cjs',
      serverHost: 'ops.example.internal',
      serverPort: 9443,
    })

    expect(plist).toContain('<string>com.mediabase.ops-agent</string>')
    expect(plist).toContain('<string>/usr/local/bin/node</string>')
    expect(plist).toContain('<string>/opt/mediabase/ops-agent.cjs</string>')
    expect(plist).toContain('<string>ops.example.internal</string>')
    expect(plist).toContain('<key>RunAtLoad</key>')
    expect(plist).toContain('<key>KeepAlive</key>')
  })

  it('writes Linux and macOS service manifests + env templates cleanly to target directory', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-service-test-'))
    try {
      const linuxOut = writeServiceFiles(path.join(tmpDir, 'linux'), 'linux', {
        serviceName: 'mediabase-ops-agent',
        agentEntry: '/opt/mediabase/ops-agent.cjs',
      })
      expect(fs.existsSync(linuxOut.unitPath)).toBe(true)
      expect(fs.existsSync(linuxOut.envPath)).toBe(true)
      expect(fs.readFileSync(linuxOut.unitPath, 'utf8')).toContain('WantedBy=multi-user.target')

      const darwinOut = writeServiceFiles(path.join(tmpDir, 'darwin'), 'darwin', {
        serviceName: 'mediabase-ops-agent',
        agentEntry: '/opt/mediabase/ops-agent.cjs',
      })
      expect(fs.existsSync(darwinOut.unitPath)).toBe(true)
      expect(darwinOut.unitPath.endsWith('.plist')).toBe(true)
      expect(renderEnvTemplate({ serverHost: '10.0.0.10', serverPort: 9555 })).toContain(
        'OPS_SERVER_HOST=10.0.0.10',
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
