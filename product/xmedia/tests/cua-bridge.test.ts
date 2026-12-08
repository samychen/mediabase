import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CuaDriverBridge, classifyCuaMutates } from '../../../packages/host/plugins/src/cua-bridge.ts'
import { redactImagesForModel } from '../../../packages/host/agent/src/index.ts'
import type { RegistryService, RegistryTool } from '../../../packages/base/protocol/src/index.ts'
import { extractStepImages, sanitizeStepResultForDisplay } from '../apps/web/src/plugins/lib/step-media.ts'

function createMockRegistry(): { registry: RegistryService; map: Map<string, RegistryTool> } {
  const map = new Map<string, RegistryTool>()
  const registry: RegistryService = {
    register(tool: RegistryTool) {
      map.set(tool.name, tool)
      return () => { map.delete(tool.name) }
    },
    list() {
      return [...map.values()].map((t) => ({
        name: t.name,
        description: t.description,
        ...(t.mutates !== undefined ? { mutates: t.mutates } : {}),
      }))
    },
    has(name: string) {
      return map.has(name)
    },
    async run(name: string, args?: Record<string, unknown>) {
      const t = map.get(name)
      if (!t) throw new Error(`missing tool ${name}`)
      return t.execute(args ?? {})
    },
  }
  return { registry, map }
}

const silentLog = { info() {}, warn() {}, error() {}, debug() {} }

const FAKE_MCP_SERVER_SCRIPT = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} } } }) + '\\n');
  } else if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          { name: 'list_apps', description: 'List running apps' },
          { name: 'screenshot', description: 'Capture desktop screenshot' },
          { name: 'click_element', description: 'Click a UI element' },
          { name: 'crash_now', description: 'Simulate unexpected crash' }
        ]
      }
    }) + '\\n');
  } else if (req.method === 'tools/call') {
    if (req.params.name === 'crash_now') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: 'bye' }] } }) + '\\n');
      setTimeout(() => process.exit(1), 20);
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: 'ok:' + req.params.name + ':' + JSON.stringify(req.params.arguments) }] }
    }) + '\\n');
  }
});
`

describe('CuaDriverBridge', () => {
  it('classifies read-only vs mutating Cua Driver tools accurately', () => {
    expect(classifyCuaMutates('list_apps')).toBe(false)
    expect(classifyCuaMutates('screenshot')).toBe(false)
    expect(classifyCuaMutates('get_accessibility_tree')).toBe(false)
    expect(classifyCuaMutates('click')).toBe(true)
    expect(classifyCuaMutates('type_text')).toBe(true)
    expect(classifyCuaMutates('launch_app')).toBe(true)
  })

  it('connects to a stdio MCP server, registers cua.* tools, executes calls, and disconnects cleanly', async () => {
    const { registry, map } = createMockRegistry()
    const bridge = new CuaDriverBridge(registry, silentLog)

    const st = await bridge.connect({
      binary: process.execPath,
      args: ['-e', FAKE_MCP_SERVER_SCRIPT],
    })
    expect(st.connected).toBe(true)
    expect(st.tools.map((t) => t.name)).toEqual(['cua.list_apps', 'cua.screenshot', 'cua.click_element', 'cua.crash_now'])
    expect(map.get('cua.list_apps')?.mutates).toBe(false)
    expect(map.get('cua.screenshot')?.mutates).toBe(false)
    expect(map.get('cua.click_element')?.mutates).toBe(true)

    const res = await registry.run('cua.list_apps', { all: true }) as { content: Array<{ text: string }> }
    expect(res.content[0]?.text).toBe('ok:list_apps:{"all":true}')

    expect(bridge.disconnect()).toBe(true)
    expect(bridge.status().connected).toBe(false)
    expect(map.size).toBe(0)
  })

  it('persists autoConnect/autoReconnect config and auto-reconnects after unexpected crash', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xmedia-cua-test-'))
    const configFile = join(dir, 'cua-bridge.json')
    try {
      const { registry, map } = createMockRegistry()
      const bridge = new CuaDriverBridge(registry, silentLog, {
        configFile,
        reconnectBaseDelayMs: 60,
        maxReconnectAttempts: 2,
      })

      bridge.setConfig({ autoConnect: true, autoReconnect: true })
      const bridgeReloaded = new CuaDriverBridge(registry, silentLog, { configFile })
      expect(bridgeReloaded.getConfig()).toEqual({ autoConnect: true, autoReconnect: true })

      await bridge.connect({
        binary: process.execPath,
        args: ['-e', FAKE_MCP_SERVER_SCRIPT],
      })
      const firstPid = bridge.status().pid
      expect(firstPid).toBeTruthy()

      // Trigger unexpected child crash and verify exponential-backoff reconnect
      await registry.run('cua.crash_now', {})
      await new Promise((r) => setTimeout(r, 380))

      const stAfter = bridge.status()
      expect(stAfter.connected).toBe(true)
      expect(stAfter.pid).toBeTruthy()
      expect(stAfter.pid).not.toBe(firstPid)
      expect(map.has('cua.screenshot')).toBe(true)

      bridge.disconnect()
      expect(bridge.status().connected).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('extracts inline screenshot previews and redacts bulky base64 payloads for display and LLM', () => {
    const fakePngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='.repeat(12)
    const mcpResult = {
      content: [
        { type: 'image', mimeType: 'image/png', data: fakePngB64 },
        { type: 'text', text: 'Captured 1920x1080' },
      ],
    }

    const imgs = extractStepImages(mcpResult)
    expect(imgs).toHaveLength(1)
    expect(imgs[0]?.mimeType).toBe('image/png')
    expect(imgs[0]?.src.startsWith('data:image/png;base64,')).toBe(true)

    const displaySanitized = sanitizeStepResultForDisplay(mcpResult) as { content: Array<{ data?: string; text?: string }> }
    expect(displaySanitized.content[0]?.data).toMatch(/^\[image\/png · \d+KB\]$/)
    expect(displaySanitized.content[1]?.text).toBe('Captured 1920x1080')

    const modelRedacted = redactImagesForModel(mcpResult) as { content: Array<{ data?: string; text?: string }> }
    expect(modelRedacted.content[0]?.data).toContain('base64 omitted')
    expect(modelRedacted.content[1]?.text).toBe('Captured 1920x1080')
  })
})
