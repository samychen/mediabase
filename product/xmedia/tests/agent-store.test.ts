import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentStore } from '../../../packages/host/agent/src/store.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function makeStore(): AgentStore {
  const dir = mkdtempSync(join(tmpdir(), 'xmedia-agent-store-'))
  dirs.push(dir)
  return new AgentStore(dir)
}

describe('AgentStore: host-persisted memory & threads', () => {
  it('persists, deduplicates, queries, formats, and deletes long-term memories across reloads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xmedia-agent-mem-'))
    dirs.push(dir)
    const store1 = new AgentStore(dir)

    const m1 = await store1.addMemory({ content: '默认使用 libx264 推流到 test2', category: 'preference' })
    const m2 = await store1.addMemory({ content: '测试环境为 macOS Safari', category: 'environment' })
    // Duplicate content updates timestamp without creating a duplicate entry
    const m1Dup = await store1.addMemory({ content: '默认使用 libx264 推流到 test2', category: 'preference' })
    expect(m1Dup.id).toBe(m1.id)

    // Reload from disk in a fresh AgentStore instance
    const store2 = new AgentStore(dir)
    const all = await store2.listMemories()
    expect(all).toHaveLength(2)
    expect(await store2.listMemories('Safari')).toHaveLength(1)

    const block = await store2.formatMemoryBlock(10)
    expect(block).toContain('[Long-Term Memory]')
    expect(block).toContain('libx264')
    expect(block).toContain('macOS Safari')

    expect(await store2.deleteMemory(m2.id)).toBe(true)
    expect(await store2.listMemories()).toHaveLength(1)
  })

  it('persists, searches, updates, and deletes multi-session threads', async () => {
    const store = makeStore()
    await store.saveThread({
      id: 'th-1',
      title: 'HLS 排查',
      updatedAt: 1000,
      messages: [
        { id: 'u1', role: 'user', content: 'Safari HLS 报错 media error 4', ts: 1000 },
        { id: 'a1', role: 'assistant', content: '建议开启 mpegts remux', mode: 'llm', ts: 1001 },
      ],
    })
    await store.saveThread({
      id: 'th-2',
      title: '录像回放',
      updatedAt: 2000,
      messages: [
        { id: 'u2', role: 'user', content: '查看录制列表', ts: 2000 },
      ],
    })

    const listed = await store.listThreads()
    expect(listed.map((t) => t.id)).toEqual(['th-2', 'th-1'])

    const hits = await store.listThreads('mpegts')
    expect(hits.map((t) => t.id)).toEqual(['th-1'])

    expect(await store.deleteThread('th-1')).toBe(true)
    expect((await store.listThreads()).map((t) => t.id)).toEqual(['th-2'])
  })
})
