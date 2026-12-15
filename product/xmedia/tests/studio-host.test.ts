// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { API_NAMES, TOOL_NAMES, isStudioProcessCommand, scanStudioProjects } from '../packages/host/studio/src/index.ts'
import studioPlugin from '../apps/web/src/plugins/studio.ts'

const LOOPBACK_BASE = `${'http'}://127.0.0.1:8120/`

describe('scanStudioProjects metadata scanner', () => {
  let root: string
  let prevEnv: string | undefined

  beforeEach(() => {
    prevEnv = process.env.XMEDIA_STUDIO_PROJECTS
    root = mkdtempSync(join(tmpdir(), 'xmedia-studio-proj-'))
    process.env.XMEDIA_STUDIO_PROJECTS = root
  })

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.XMEDIA_STUDIO_PROJECTS
    else process.env.XMEDIA_STUDIO_PROJECTS = prevEnv
    rmSync(root, { recursive: true, force: true })
  })

  it('scans valid projects sorted by mtime desc, computes scenes/duration, and tolerates malformed spec', () => {
    const p1 = join(root, 'alpha-demo')
    const p2 = join(root, 'beta launch')
    const p3 = join(root, 'broken-json')
    const hidden = join(root, '.hidden-dir')
    mkdirSync(p1)
    mkdirSync(p2)
    mkdirSync(p3)
    mkdirSync(hidden)

    const s1 = join(p1, 'spec.json')
    writeFileSync(s1, JSON.stringify({
      composition: { id: 'alpha', title: 'Alpha 产品片' },
      scenes: [{ duration: 2.5 }, { duration: 3.1 }],
    }))
    writeFileSync(join(p1, 'index.html'), '<html></html>')
    const tOld = new Date('2026-12-01T00:00:00Z')
    utimesSync(s1, tOld, tOld)
    utimesSync(p1, tOld, tOld)

    const s2 = join(p2, 'spec.json')
    writeFileSync(s2, JSON.stringify({
      composition: { id: 'beta' },
      scenes: [{ duration: 4 }, { duration: 1.5 }, { duration: 2 }],
    }))
    const tNew = new Date('2026-12-15T12:00:00Z')
    utimesSync(s2, tNew, tNew)
    utimesSync(p2, tNew, tNew)

    const s3 = join(p3, 'spec.json')
    writeFileSync(s3, '{ not valid json')
    const tMid = new Date('2026-12-10T00:00:00Z')
    utimesSync(s3, tMid, tMid)
    utimesSync(p3, tMid, tMid)

    writeFileSync(join(hidden, 'spec.json'), '{}')

    const res = scanStudioProjects(LOOPBACK_BASE, 10)
    expect(res.root).toBe(root)
    expect(res.total).toBe(3)
    expect(res.projects.map((p) => p.name)).toEqual(['beta launch', 'broken-json', 'alpha-demo'])

    expect(res.projects[0]).toMatchObject({
      name: 'beta launch',
      title: 'beta',
      scenes: 3,
      duration: 7.5,
      hasHtml: false,
      url: `${LOOPBACK_BASE}?project=beta%20launch`,
    })
    expect(res.projects[1]).toMatchObject({
      name: 'broken-json',
      title: 'broken-json',
      scenes: 0,
      duration: 0,
    })
    expect(res.projects[2]).toMatchObject({
      name: 'alpha-demo',
      title: 'Alpha 产品片',
      scenes: 2,
      duration: 5.6,
      hasHtml: true,
    })

    const limited = scanStudioProjects(LOOPBACK_BASE, 2)
    expect(limited.total).toBe(3)
    expect(limited.projects).toHaveLength(2)
  })

  it('exports all 7 control-plane API and tool names consistently', () => {
    expect(API_NAMES).toEqual([
      'xmedia.studio.state',
      'xmedia.studio.url',
      'xmedia.studio.start',
      'xmedia.studio.stop',
      'xmedia.studio.restart',
      'xmedia.studio.logs',
      'xmedia.studio.projects',
    ])
    expect(TOOL_NAMES).toEqual(API_NAMES)
  })
})

describe('isStudioProcessCommand port-reclaim guard', () => {
  const scriptPath = '/Users/dev/mediabase/product/xmedia/studio/tools/studio.py'

  it('matches genuine Xmedia Studio python commands', () => {
    expect(isStudioProcessCommand(
      `/opt/homebrew/Cellar/python@3.13/3.13.3_1/Frameworks/Python.framework/Versions/3.13/Resources/Python.app/Contents/MacOS/Python ${scriptPath} --serve --home --port 8120`,
      scriptPath,
    )).toBe(true)
    expect(isStudioProcessCommand(
      'python3 /tmp/other-root/product/xmedia/studio/tools/studio.py --serve --home --port 8120',
    )).toBe(true)
    expect(isStudioProcessCommand(
      '/usr/bin/python3.11 studio.py --serve --port 8120',
    )).toBe(true)
  })

  it('rejects non-Studio processes so they are never killed', () => {
    expect(isStudioProcessCommand('node /app/server.js --port 8120', scriptPath)).toBe(false)
    expect(isStudioProcessCommand('nginx: master process /opt/homebrew/bin/nginx', scriptPath)).toBe(false)
    expect(isStudioProcessCommand('python3 /app/other_server.py --serve --port 8120', scriptPath)).toBe(false)
    expect(isStudioProcessCommand('python3 studio.py --help')).toBe(false)
    expect(isStudioProcessCommand(`vim ${scriptPath}`, scriptPath)).toBe(false)
    expect(isStudioProcessCommand('', scriptPath)).toBe(false)
  })
})

describe('Studio web workbench plugin (apps/web/src/plugins/studio.ts)', () => {
  it('renders KPIs, llmSynced drift warning, projects, logs, inline embed toggle, and cleans up on unmount', async () => {
    const el = document.createElement('div')
    document.body.appendChild(el)

    let stateResponse: Record<string, unknown> = {
      running: true,
      pid: 43210,
      url: LOOPBACK_BASE,
      port: 8120,
      restarts: 1,
      uptimeMs: 125_000,
      manualStopped: false,
      bakeAvailable: true,
      llmModel: 'qwen-max',
      llmConfigured: true,
      llmSynced: false,
    }

    const calls: Array<{ method: string; params?: unknown }> = []
    const call = vi.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params })
      if (method === 'xmedia.studio.state') return stateResponse
      if (method === 'xmedia.studio.projects') {
        return {
          root: '/tmp/projects',
          total: 1,
          projects: [{
            name: 'launch-video',
            title: '产品发布会',
            scenes: 5,
            duration: 18.5,
            updatedAt: Date.now() - 120_000,
            hasHtml: true,
            url: `${LOOPBACK_BASE}?project=launch-video`,
          }],
        }
      }
      if (method === 'xmedia.studio.logs') {
        return { entries: [{ ts: Date.now(), line: '[host] studio started (pid=43210, port=8120)' }] }
      }
      if (method === 'xmedia.studio.stop') {
        stateResponse = { ...stateResponse, running: false, pid: null, manualStopped: true }
        return stateResponse
      }
      if (method === 'xmedia.studio.restart') {
        stateResponse = { ...stateResponse, running: true, llmSynced: true }
        return stateResponse
      }
      return stateResponse
    })

    studioPlugin.mount(el, { call } as never)
    await vi.waitFor(() => {
      expect(el.querySelector('#studio-kpi-status')?.textContent).toContain('运行中')
    })

    expect(el.querySelector('#studio-kpi-proc')?.textContent).toContain('PID 43210')
    expect(el.querySelector('#studio-kpi-bake')?.textContent).toContain('xmedia-bake 就绪')
    expect(el.querySelector('#studio-kpi-llm')?.textContent).toContain('qwen-max')
    expect((el.querySelector('#studio-llm-drift') as HTMLElement).style.display).toBe('flex')
    expect(el.querySelector('#studio-projects-list')?.textContent).toContain('产品发布会')
    expect(el.querySelector('#studio-logs')?.textContent).toContain('studio started')

    // Toggle inline embed
    const toggleBtn = el.querySelector<HTMLButtonElement>('#studio-embed-toggle')!
    toggleBtn.click()
    const frame = el.querySelector<HTMLIFrameElement>('#studio-embed-frame')!
    expect((el.querySelector('#studio-embed-wrap') as HTMLElement).style.display).toBe('block')
    expect(frame.src).toContain('127.0.0.1:8120')

    // Click apply LLM restart
    el.querySelector<HTMLButtonElement>('#studio-apply-llm')!.click()
    await vi.waitFor(() => {
      expect(calls.some((c) => c.method === 'xmedia.studio.restart')).toBe(true)
      expect((el.querySelector('#studio-llm-drift') as HTMLElement).style.display).toBe('none')
    })

    // Click stop
    el.querySelector<HTMLButtonElement>('#studio-stop')!.click()
    await vi.waitFor(() => {
      expect(calls.some((c) => c.method === 'xmedia.studio.stop')).toBe(true)
      expect(el.querySelector('#studio-kpi-status')?.textContent).toContain('已手动停止')
    })

    // Unmount cleans up iframe and timer without throwing
    studioPlugin.unmount?.(el)
    expect(frame.src).toBe('about:blank')
    el.remove()
  })
})
