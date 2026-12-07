import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isOpenCodeFreeModel,
  parseModelsApiPayload,
  parseOpenCodeCliOutput,
  parseWorkBuddyModelsJson,
  scanAllModels,
  scanWorkBuddyModels,
} from '../../../packages/host/agent/src/scanner.js'
import {
  buildClaudeMcpConfig,
  buildCliArgs,
  buildOpenCodeMcpConfig,
  parseCliScheme,
  parseStreamJsonLine,
} from '../../../packages/host/agent/src/cli-backend.js'

describe('agent model scanner (WorkBuddy + OpenCode free)', () => {
  it('parses WorkBuddy models.json and never exposes apiKey secrets', () => {
    const raw = JSON.stringify({
      models: [
        {
          id: 'hunyuan-turbos-latest',
          name: '混元 TurboS',
          vendor: 'tencent',
          url: 'https://example.invalid/v1/chat/completions',
          apiKey: 'SUPER_SECRET_DO_NOT_EXPOSE',
        },
        {
          id: 'hunyuan-lite',
          name: '混元 Lite',
          vendor: 'tencent',
          url: 'https://example.invalid/v1',
        },
      ],
    })
    const items = parseWorkBuddyModelsJson(raw, '~/.workbuddy-ai/models.json')
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: 'hunyuan-turbos-latest',
      name: '混元 TurboS',
      provider: 'workbuddy',
      vendor: 'tencent',
      baseUrl: 'https://example.invalid/v1',
    })
    expect(JSON.stringify(items)).not.toContain('SUPER_SECRET_DO_NOT_EXPOSE')
    expect(items[1]?.free).toBe(true)
  })

  it('scans WorkBuddy and CodeBuddy catalogs from home directory with dedup', async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), 'xmedia-wb-scan-'))
    try {
      await mkdir(join(fakeHome, '.workbuddy-ai'), { recursive: true })
      await mkdir(join(fakeHome, '.codebuddy'), { recursive: true })
      await writeFile(
        join(fakeHome, '.workbuddy-ai', 'models.json'),
        JSON.stringify({ models: [{ id: 'wb-alpha', name: 'WB Alpha' }, { id: 'shared-m', name: 'Shared 1' }] }),
        'utf8',
      )
      await writeFile(
        join(fakeHome, '.codebuddy', 'models.json'),
        JSON.stringify({ availableModels: [{ id: 'shared-m', name: 'Shared 2' }, { id: 'cb-beta', name: 'CB Beta' }] }),
        'utf8',
      )

      const res = await scanWorkBuddyModels(fakeHome, false)
      expect(res.models.map((m) => m.id)).toEqual(['wb-alpha', 'shared-m', 'cb-beta'])
      expect(res.sources).toEqual(['~/.workbuddy-ai/models.json', '~/.codebuddy/models.json'])

      const withBuiltin = await scanWorkBuddyModels(fakeHome, true)
      expect(withBuiltin.models.some((m) => m.id === 'hy4-flash' && m.badge === '限免' && m.rate === '0.00x')).toBe(true)
      expect(withBuiltin.models.some((m) => m.id === 'wb-alpha')).toBe(true)
    } finally {
      await rm(fakeHome, { recursive: true, force: true })
    }
  })

  it('filters OpenCode free models from CLI stdout and /models payload', () => {
    const cli = [
      'opencode/big-pickle',
      'opencode/deepseek-v4.1-flash-free',
      'opencode/claude-sonnet-4-5',
      'opencode/minimax-m2.5-free',
      'opencode/gpt-5-nano',
    ].join('\n')
    const fromCli = parseOpenCodeCliOutput(cli)
    expect(fromCli.map((m) => m.id)).toEqual([
      'big-pickle',
      'deepseek-v4.1-flash-free',
      'minimax-m2.5-free',
      'gpt-5-nano',
    ])

    const apiPayload = {
      data: [
        { id: 'opencode/mimo-v2.6-flash-free', owned_by: 'opencode' },
        { id: 'opencode/zero-cost-model', cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
        { id: 'opencode/paid-pro', cost: { text: { input: { price: 3 }, output: { price: 15 } } } },
      ],
    }
    const fromApi = parseModelsApiPayload(apiPayload, 'opencode', 'opencode-api', 'https://opencode.ai/inference/v1', true)
    expect(fromApi.map((m) => m.id)).toEqual(['mimo-v2.6-flash-free', 'zero-cost-model'])
    expect(isOpenCodeFreeModel('opencode/paid-pro')).toBe(false)
  })

  it('returns curated OpenCode free fallback when offline and CLI is absent', async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), 'xmedia-offline-scan-'))
    try {
      const res = await scanAllModels({ homeDir: fakeHome, skipNetwork: true, skipCli: true })
      expect(res.workbuddy.length).toBeGreaterThanOrEqual(9)
      expect(res.workbuddy.find((m) => m.id === 'hy4-flash')).toMatchObject({ badge: '限免', rate: '0.00x', free: true })
      expect(res.opencode.length).toBeGreaterThanOrEqual(5)
      expect(res.opencode.every((m) => m.free === true)).toBe(true)
      expect(res.sources).toContain('opencode-builtin')
    } finally {
      await rm(fakeHome, { recursive: true, force: true })
    }
  })

  it('builds codebuddy/claude CLI args and parses stream-json events', () => {
    expect(parseCliScheme('cli://codebuddy')).toBe('codebuddy')
    expect(parseCliScheme('cli://claude')).toBe('claude')
    expect(parseCliScheme('https://opencode.ai/inference/v1')).toBeNull()

    const mcpUrl = 'http://example.invalid/mcp'
    expect(buildCliArgs('codebuddy', 'hi', 'hy4-flash', mcpUrl)).toEqual([
      '-p', '--output-format', 'stream-json', '--permission-mode', 'acceptEdits', '--mcp-config', buildClaudeMcpConfig(mcpUrl), '--model', 'hy4-flash', 'hi',
    ])
    expect(buildCliArgs('claude', 'hi', 'claude-sonnet-4-5', mcpUrl)).toContain('--allowedTools')
    expect(buildCliArgs('opencode', 'hi', 'hy4-flash-free', mcpUrl)).toEqual([
      '--standalone', 'run', '--format', 'json', '--archived', '--auto', '--model', 'opencode/hy4-flash-free', 'hi',
    ])
    expect(JSON.parse(buildOpenCodeMcpConfig(mcpUrl))).toMatchObject({
      mcp: { xmedia: { type: 'remote', url: mcpUrl, enabled: true, oauth: false } },
    })

    const assistantEv = parseStreamJsonLine(JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'hello' }, { type: 'tool_use', name: 'Bash' }] },
    }))
    expect(assistantEv).toMatchObject({ parsed: true, texts: ['hello'], tools: ['Bash'] })

    const resultEv = parseStreamJsonLine(JSON.stringify({ type: 'result', result: 'done', is_error: false }))
    expect(resultEv).toMatchObject({ parsed: true, result: 'done', isError: false })
  })
})
