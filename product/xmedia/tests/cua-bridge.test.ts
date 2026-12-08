import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { CuaDriverBridge, classifyCuaMutates } from '../../../packages/host/plugins/src/cua-bridge.ts'

describe('CuaDriverBridge', () => {
  it('classifies read-only vs interactive Cua Driver tools correctly', () => {
    expect(classifyCuaMutates('list_apps')).toBe(false)
    expect(classifyCuaMutates('screenshot')).toBe(false)
    expect(classifyCuaMutates('get_tree')).toBe(false)
    expect(classifyCuaMutates('click')).toBe(true)
    expect(classifyCuaMutates('type_text')).toBe(true)
    expect(classifyCuaMutates('launch_app')).toBe(true)
  })

  it('connects to a stdio MCP server, registers cua.* tools, executes calls, and disconnects cleanly', async () => {
    const dir = mkdtempSync(join(import.meta.dirname, '.tmp-cua-bridge-'))
    const fakeBin = join(dir, 'fake-cua-driver.mjs')
    writeFileSync(fakeBin, `#!${process.execPath}
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'fake-cua', version: '0.1.0' } } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [
      { name: 'list_apps', description: 'List open desktop apps' },
      { name: 'click', description: 'Click an element in a background window' },
    ] } }) + '\\n');
  } else if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ echoed: msg.params }) }] } }) + '\\n');
  }
});
`)
    chmodSync(fakeBin, 0o755)

    const toolsMap = new Map<string, { name: string; description: string; mutates?: boolean; execute: (a: Record<string, unknown>) => unknown }>()
    const fakeRegistry = {
      register(t: { name: string; description: string; mutates?: boolean; execute: (a: Record<string, unknown>) => unknown }) {
        toolsMap.set(t.name, t)
        return () => { toolsMap.delete(t.name) }
      },
      list: () => [...toolsMap.values()].map((t) => ({ name: t.name, description: t.description, ...(t.mutates !== undefined ? { mutates: t.mutates } : {}) })),
      run: async (n: string, a: Record<string, unknown>) => toolsMap.get(n)?.execute(a),
      has: (n: string) => toolsMap.has(n),
    }
    const noopLog = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
    const bridge = new CuaDriverBridge(fakeRegistry, noopLog)

    try {
      const status = await bridge.connect({ binary: fakeBin, args: [] })
      expect(status.connected).toBe(true)
      expect(status.tools.map((t) => t.name)).toEqual(['cua.list_apps', 'cua.click'])
      expect(toolsMap.get('cua.list_apps')?.mutates).toBe(false)
      expect(toolsMap.get('cua.click')?.mutates).toBe(true)

      const res = (await fakeRegistry.run('cua.list_apps', { all: true })) as { content?: Array<{ text?: string }> }
      expect(res?.content?.[0]?.text).toContain('"name":"list_apps"')

      expect(bridge.disconnect()).toBe(true)
      expect(bridge.status().connected).toBe(false)
      expect(fakeRegistry.has('cua.list_apps')).toBe(false)
      expect(fakeRegistry.has('cua.click')).toBe(false)
    } finally {
      bridge.disconnect()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
