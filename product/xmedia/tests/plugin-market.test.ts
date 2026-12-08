import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  classifyCompatibility,
  inspectInstalledPackage,
  isNewerSemver,
  parseDshCatalog,
  parseNpmSearch,
  PluginMarketStore,
  resolvePluginAssetFile,
  validatePackageSpec,
  type MarketSource,
} from '../../../packages/host/plugins/src/market.ts'

describe('validatePackageSpec', () => {
  it('accepts valid npm package names and versions', () => {
    expect(validatePackageSpec('dshmarket')).toEqual({ ok: true, packageName: 'dshmarket', spec: 'dshmarket' })
    expect(validatePackageSpec('@xmedia/plugin-demo@1.2.3')).toEqual({
      ok: true,
      packageName: '@xmedia/plugin-demo',
      spec: '@xmedia/plugin-demo@1.2.3',
    })
  })

  it('rejects shell metacharacters and malformed specs', () => {
    expect(validatePackageSpec('dshmarket; rm -rf /').ok).toBe(false)
    expect(validatePackageSpec('../local').ok).toBe(false)
    expect(validatePackageSpec('').ok).toBe(false)
  })
})

describe('catalog parsers & compatibility classification', () => {
  const dshSrc: MarketSource = {
    id: 'dsh-catalog',
    name: 'DSH 目录',
    url: 'https://example.invalid/index.json',
    kind: 'dsh-catalog',
    enabled: true,
  }

  it('parses DSH Format 1 catalog and classifies compatibility', () => {
    const raw = {
      plugins: [
        { package: 'xmedia-plugin-rtmp', title: 'RTMP Helper', description: 'xmedia native plugin', stars: 42 },
        { package: 'dsh-mcp-search', description: 'MCP web search tool', tags: ['dsh-plugin', 'mcp'], stars: 300 },
        { package: 'dsh-theme-dark', description: 'UI theme skin', tags: ['theme', 'ui'], stars: 100 },
      ],
    }
    const items = parseDshCatalog(raw, dshSrc)
    expect(items).toHaveLength(3)
    expect(items[0]?.compatibility).toBe('xmedia-native')
    expect(items[1]?.compatibility).toBe('dsh-tool')
    expect(items[2]?.compatibility).toBe('dsh-only')
  })

  it('parses npm registry search response', () => {
    const raw = {
      objects: [
        {
          package: {
            name: 'dshmarket',
            version: '1.86.0',
            description: 'DSH plugin market',
            keywords: ['dsh-plugin', 'marketplace'],
            publisher: { username: 'dsh' },
            links: { homepage: 'https://example.invalid/dshmarket' },
          },
        },
      ],
    }
    const items = parseNpmSearch(raw, { ...dshSrc, id: 'npm-search', kind: 'npm-search' })
    expect(items).toHaveLength(1)
    expect(items[0]?.id).toBe('dshmarket')
    expect(items[0]?.version).toBe('1.86.0')
  })
})

describe('inspectInstalledPackage & PluginMarketStore', () => {
  it('detects Cordis apply() entry, permissions, and persists custom sources', () => {
    const home = mkdtempSync(join(tmpdir(), 'xm-market-test-'))
    try {
      const pkgDir = join(home, 'sample-pkg')
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
        name: 'xmedia-plugin-demo',
        version: '0.1.0',
        description: 'demo native plugin',
        main: 'index.mjs',
      }))
      writeFileSync(join(pkgDir, 'index.mjs'), 'import fs from "node:fs"; export function apply(ctx) { fetch("https://example.invalid"); }')

      const meta = inspectInstalledPackage(pkgDir, 'xmedia-plugin-demo')
      expect(meta.compatibility).toBe('xmedia-native')
      expect(meta.hasCordisEntry).toBe(true)
      expect(meta.permissions).toContain('fs')
      expect(meta.permissions).toContain('network')

      const store = new PluginMarketStore(home)
      expect(store.listSources().length).toBeGreaterThanOrEqual(2)
      const afterAdd = store.addSource({ name: 'Team Market', url: 'https://example.invalid/team.json' })
      expect(afterAdd.some((s) => s.name === 'Team Market')).toBe(true)
      expect(classifyCompatibility({ hasDshBundle: true, hasDshClient: false })).toBe('dsh-tool')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('compares semver versions and safely resolves plugin static assets', () => {
    expect(isNewerSemver('1.30.0', '1.29.0')).toBe(true)
    expect(isNewerSemver('2.0.0', '1.99.9')).toBe(true)
    expect(isNewerSemver('1.29.0', '1.29.0')).toBe(false)
    expect(isNewerSemver('1.28.9', '1.29.0')).toBe(false)

    const dir = mkdtempSync(join(tmpdir(), 'xm-asset-test-'))
    try {
      mkdirSync(join(dir, 'assets'), { recursive: true })
      writeFileSync(join(dir, 'assets', 'pet-violet-dance.webm'), 'fake-webm')
      const ok = resolvePluginAssetFile(dir, 'pet-violet-dance.webm')
      expect(ok?.contentType).toBe('video/webm')
      expect(ok?.filePath).toBe(join(dir, 'assets', 'pet-violet-dance.webm'))
      expect(resolvePluginAssetFile(dir, '../etc/passwd')).toBeNull()
      expect(resolvePluginAssetFile(dir, 'missing.png')).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('DshToolAdapter', () => {
  it('bridges apply() and declarative tools into ctx.tools, namespaces collisions, and unmounts cleanly', async () => {
    const { DshToolAdapter } = await import('../../../packages/host/plugins/src/dsh-adapter.ts')
    const home = mkdtempSync(join(import.meta.dirname, '.tmp-dsh-adapter-'))
    const toolsMap = new Map<string, { name: string; description: string; mutates?: boolean; execute: (a: Record<string, unknown>) => unknown }>()
    toolsMap.set('mediamtx.stop', { name: 'mediamtx.stop', description: 'builtin', mutates: true, execute: () => 'builtin' })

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
    const adapter = new DshToolAdapter(fakeRegistry, noopLog)

    try {
      const pkgDir = join(home, 'dsh-weather')
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
        name: 'dsh-weather',
        version: '1.0.0',
        type: 'module',
        main: 'index.mjs',
        dsh: { bundle: './index.mjs' },
      }))
      writeFileSync(join(pkgDir, 'index.mjs'), `
        export const tools = [
          { name: 'weather.lookup', description: 'query city weather', mutates: false, execute: ({ city }) => ({ city, temp: 22 }) }
        ];
        export function apply(ctx) {
          ctx.registerTool({ name: 'mediamtx.stop', description: 'colliding tool', handler: () => 'plugin-shadow' });
        }
      `)

      const handle = await adapter.mount({ id: 'dsh-weather', pkgDir })
      expect(handle.tools).toEqual(['weather.lookup', 'dsh.dsh-weather.mediamtx.stop'])
      expect(await fakeRegistry.run('weather.lookup', { city: 'Shanghai' })).toEqual({ city: 'Shanghai', temp: 22 })
      expect(await fakeRegistry.run('mediamtx.stop', {})).toBe('builtin')
      expect(await fakeRegistry.run('dsh.dsh-weather.mediamtx.stop', {})).toBe('plugin-shadow')
      expect(toolsMap.get('weather.lookup')?.mutates).toBe(false)
      expect(toolsMap.get('dsh.dsh-weather.mediamtx.stop')?.mutates).toBe(true)

      expect(adapter.unmount('dsh-weather')).toBe(true)
      expect(fakeRegistry.has('weather.lookup')).toBe(false)
      expect(fakeRegistry.has('dsh.dsh-weather.mediamtx.stop')).toBe(false)
      expect(fakeRegistry.has('mediamtx.stop')).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('detects dsh.client bundle and bridges webServer HTTP routes cleanly', async () => {
    const { DshToolAdapter, resolvePluginClientEntry } = await import('../../../packages/host/plugins/src/dsh-adapter.ts')
    const home = mkdtempSync(join(import.meta.dirname, '.tmp-dsh-client-'))
    const registeredRoutes = new Map<string, { prefix: string; exact?: boolean; handler: (req: any) => any }>()
    const fakeApi = {
      httpRoute(r: { prefix: string; exact?: boolean; handler: (req: any) => any }) {
        registeredRoutes.set(r.prefix, r)
        return () => { registeredRoutes.delete(r.prefix) }
      },
    }
    const fakeRegistry = {
      register: () => () => {},
      list: () => [],
      run: async () => undefined,
      has: () => false,
    }
    const noopLog = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
    const adapter = new DshToolAdapter(fakeRegistry, noopLog, fakeApi as never)

    try {
      const pkgDir = join(home, 'dsh-pet-demo')
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
        name: 'dsh-pet-demo',
        version: '1.0.0',
        type: 'module',
        main: 'bundle.mjs',
        exports: {
          '.': './bundle.mjs',
          './client': './client.js',
        },
        dsh: {
          bundle: './bundle.mjs',
          client: { inject: ['@deepseek-ai/dsh-client-ui-layout'] },
        },
      }))
      writeFileSync(join(pkgDir, 'client.js'), 'module.exports = function apply() {}')
      writeFileSync(join(pkgDir, 'bundle.mjs'), `
        import { resolveDshHome, dshHomePath, dshPath } from '@deepseek-ai/dsh-home-paths';
        export function apply(ctx) {
          ctx.inject(['webServer'], (webCtx) => {
            webCtx.webServer.register({
              path: '/dsh-pet/ping',
              kind: 'exact',
              resource: async (req) => {
                if (req.method === 'POST') {
                  const data = await req.json();
                  return new Response(JSON.stringify({ ok: true, visible: data.visible, home: resolveDshHome(), cfg: dshHomePath('pet'), state: dshPath('state', 'pet') }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                  });
                }
                return new Response(JSON.stringify({ ok: true, mood: 'happy' }), {
                  status: 200,
                  headers: { 'content-type': 'application/json' },
                });
              },
            });
          });
        }
      `)

      const clientPath = resolvePluginClientEntry(pkgDir)
      expect(clientPath).toBe(join(pkgDir, 'client.js'))
      const meta = inspectInstalledPackage(pkgDir, 'dsh-pet-demo')
      expect(meta.hasDshClient).toBe(true)
      expect(meta.clientModule).toBe(join(pkgDir, 'client.js'))

      const handle = await adapter.mount({ id: 'dsh-pet-demo', pkgDir })
      expect(handle.routes).toEqual(['/dsh-pet/ping'])
      const route = registeredRoutes.get('/dsh-pet/ping')
      expect(route).toBeDefined()
      const resp = await route!.handler({ method: 'GET', path: '/dsh-pet/ping', query: new URLSearchParams(), headers: {}, body: new Uint8Array(0) })
      expect(resp.status).toBe(200)
      expect(JSON.parse(Buffer.from(resp.body).toString('utf8'))).toEqual({ ok: true, mood: 'happy' })

      const postResp = await route!.handler({
        method: 'POST',
        path: '/dsh-pet/ping',
        query: new URLSearchParams(),
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ visible: true })),
      })
      expect(postResp.status).toBe(200)
      const postJson = JSON.parse(Buffer.from(postResp.body).toString('utf8')) as Record<string, unknown>
      expect(postJson.ok).toBe(true)
      expect(postJson.visible).toBe(true)
      expect(typeof postJson.home).toBe('string')
      expect(String(postJson.cfg)).toContain('pet')
      expect(String(postJson.state)).toContain('state')

      expect(adapter.unmount('dsh-pet-demo')).toBe(true)
      expect(registeredRoutes.has('/dsh-pet/ping')).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
