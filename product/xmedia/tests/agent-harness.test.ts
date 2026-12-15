// @mediabase/agent — mature harness capability tests (zero socket binding, runs in sandbox & CI).
// Covers: parallel read-only tool batching, older tool-result compaction, transient 429/503 retry,
// duplicate tool-call loop guard, and CLI backend idle-stall watchdog + abort escalation.

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { z } from '../../../packages/base/schema/src/index.ts'
import * as log from '../../../packages/base/log/src/index.ts'
import * as api from '../../../packages/host/api/src/index.ts'
import * as tools from '../../../packages/host/tools/src/index.ts'
import * as settings from '../../../packages/host/settings/src/index.ts'
import * as agent from '../../../packages/host/agent/src/index.ts'
import type { AgentService } from '../../../packages/base/protocol/src/index.ts'

const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })
const cleanupDirs: string[] = []

afterEach(() => {
  vi.unstubAllGlobals()
  while (cleanupDirs.length > 0) rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
})

interface ScriptedStep {
  status?: number
  message?: {
    role?: 'assistant'
    content?: string | null
    tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
  }
}

function stubFetchScript(steps: ScriptedStep[]): Array<{ body: Record<string, unknown> }> {
  const captured: Array<{ body: Record<string, unknown> }> = []
  const queue = [...steps]
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    captured.push({ body })
    const next = queue.length > 1 ? queue.shift()! : (queue[0] ?? { message: { role: 'assistant', content: 'ok' } })
    const status = next.status ?? 200
    if (status !== 200) {
      return new Response('upstream error', { status, headers: { 'content-type': 'text/plain' } })
    }
    return new Response(JSON.stringify({ choices: [{ message: next.message ?? { role: 'assistant', content: 'ok' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  return captured
}

async function createAgentFixture(): Promise<{ ctx: Context; agent: AgentService }> {
  const dir = mkdtempSync(join(tmpdir(), 'xmedia-harness-'))
  cleanupDirs.push(dir)
  const ctx = new Context()
  ctx.plugin(log, { level: 'error', sink: () => {} })
  await settle()
  ctx.plugin(api)
  await settle()
  ctx.plugin(tools)
  await settle()
  ctx.plugin(settings, { file: join(dir, 'settings.json') })
  await settle()
  ctx.plugin(agent, {
    baseUrl: 'http://mock.local/v1',
    apiKey: 'sk-mock',
    model: 'mock-model',
    stream: false,
  })
  await settle()
  return { ctx, agent: ctx.get('agent')! }
}

describe('xmedia agent mature harness capabilities', () => {
  it('runs multiple independent read-only tool calls in parallel while preserving order', async () => {
    const captured = stubFetchScript([
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'slow_a', arguments: '{"id":1}' } },
            { id: 'c2', type: 'function', function: { name: 'slow_b', arguments: '{"id":2}' } },
          ],
        },
      },
      { message: { role: 'assistant', content: 'both complete' } },
    ])
    const fx = await createAgentFixture()
    const concurrency = { active: 0, peak: 0 }
    try {
      for (const [toolName, label] of [['slow.a', 'A'], ['slow.b', 'B']] as const) {
        fx.ctx.tools.register({
          name: toolName,
          description: `slow read-only ${label}`,
          mutates: false,
          params: z.object({ id: z.number() }),
          execute: async () => {
            concurrency.active += 1
            concurrency.peak = Math.max(concurrency.peak, concurrency.active)
            await new Promise((r) => setTimeout(r, 50))
            concurrency.active -= 1
            return { label }
          },
        })
      }
      const res = await fx.agent.run({ prompt: '同时查询 A 和 B 的状态' })
      expect(res.ok).toBe(true)
      expect(res.answer).toBe('both complete')
      expect(concurrency.peak).toBe(2)
      expect(res.steps.map((s) => s.name)).toEqual(['slow_a', 'slow_b'])
      const round2Msgs = (captured[1]?.body.messages as Array<{ role: string; tool_call_id?: string }>) ?? []
      expect(round2Msgs.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(['c1', 'c2'])
    } finally {
      await fx.ctx.fiber.dispose()
    }
  })

  it('keeps mutating tool calls strictly sequential', async () => {
    stubFetchScript([
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'm1', type: 'function', function: { name: 'write_a', arguments: '{}' } },
            { id: 'm2', type: 'function', function: { name: 'write_b', arguments: '{}' } },
          ],
        },
      },
      { message: { role: 'assistant', content: 'writes done' } },
    ])
    const fx = await createAgentFixture()
    const concurrency = { active: 0, peak: 0 }
    try {
      for (const toolName of ['write.a', 'write.b']) {
        fx.ctx.tools.register({
          name: toolName,
          description: `mutating ${toolName}`,
          mutates: true,
          execute: async () => {
            concurrency.active += 1
            concurrency.peak = Math.max(concurrency.peak, concurrency.active)
            await new Promise((r) => setTimeout(r, 30))
            concurrency.active -= 1
            return { ok: true }
          },
        })
      }
      const res = await fx.agent.run({ prompt: '依次执行两个写操作' })
      expect(res.ok).toBe(true)
      expect(concurrency.peak).toBe(1)
    } finally {
      await fx.ctx.fiber.dispose()
    }
  })

  it('retries transient HTTP 503 and 429 responses and recovers cleanly', async () => {
    const captured = stubFetchScript([
      { status: 503 },
      { status: 429 },
      { message: { role: 'assistant', content: 'recovered after transient errors' } },
    ])
    const fx = await createAgentFixture()
    try {
      const res = await fx.agent.run({ prompt: '测试重试' })
      expect(res.ok).toBe(true)
      expect(res.answer).toBe('recovered after transient errors')
      expect(captured).toHaveLength(3)
    } finally {
      await fx.ctx.fiber.dispose()
    }
  })

  it('compacts older large tool payloads while preserving recent tool outputs', () => {
    const big = 'Z'.repeat(3000)
    const msgs = [
      { role: 'system' as const, content: 'sys' },
      { role: 'tool' as const, tool_call_id: 't1', content: big },
      { role: 'tool' as const, tool_call_id: 't2', content: big },
      { role: 'tool' as const, tool_call_id: 't3', content: big },
      { role: 'tool' as const, tool_call_id: 't4', content: big },
    ]
    agent.compactOlderToolResults(msgs, 2, 150)
    const compacted = JSON.parse(String(msgs[1]!.content)) as { compacted?: boolean; originalChars?: number; preview?: string }
    expect(compacted.compacted).toBe(true)
    expect(compacted.originalChars).toBe(3000)
    expect(compacted.preview?.length).toBe(150)
    expect(msgs[3]!.content).toBe(big)
    expect(msgs[4]!.content).toBe(big)
  })

  it('guards against repeated identical tool call doom loops', async () => {
    stubFetchScript([
      { message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'probe_once', arguments: '{"k":"v"}' } }] } },
      { message: { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'probe_once', arguments: '{"k":"v"}' } }] } },
      { message: { role: 'assistant', content: null, tool_calls: [{ id: 'c3', type: 'function', function: { name: 'probe_once', arguments: '{"k":"v"}' } }] } },
      { message: { role: 'assistant', content: 'broke out of loop' } },
    ])
    const fx = await createAgentFixture()
    let invocations = 0
    try {
      fx.ctx.tools.register({
        name: 'probe.once',
        description: 'repeatable read tool',
        mutates: false,
        params: z.object({ k: z.string() }),
        execute: () => {
          invocations += 1
          return { count: invocations }
        },
      })
      const res = await fx.agent.run({ prompt: '反复调用同一工具', maxSteps: 5 })
      expect(res.ok).toBe(true)
      expect(res.answer).toBe('broke out of loop')
      expect(invocations).toBe(2)
      expect(res.steps[2]?.error).toContain('重复调用')
    } finally {
      await fx.ctx.fiber.dispose()
    }
  })

  it('runCliBackend aborts hung subprocesses promptly via AbortSignal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xmedia-cli-test-'))
    cleanupDirs.push(dir)
    const fakeBin = join(dir, 'fake-cli.sh')
    writeFileSync(fakeBin, '#!/bin/sh\nsleep 30\n', 'utf8')
    chmodSync(fakeBin, 0o755)
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 120)
    const t0 = Date.now()
    const res = await agent.runCliBackend({
      cli: { id: 'opencode', name: 'Fake OpenCode', path: fakeBin },
      prompt: 'hi',
      signal: ac.signal,
      timeoutMs: 10_000,
    })
    expect(res.ok).toBe(false)
    expect(res.answer).toContain('已取消')
    expect(Date.now() - t0).toBeLessThan(3_000)
  })
})
