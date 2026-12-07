// Host-side persistent store for agent long-term memories and multi-session
// conversation threads. Files live under `<appPaths.home>/`:
//   - agent-memory.json  (cross-session facts, preferences, troubleshooting notes)
//   - agent-threads.json (multi-session conversation history across browsers)

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentMemoryItem, AgentThreadMessage, AgentThreadRecord } from '@mediabase/protocol'

const MAX_MEMORIES = 100
const MAX_THREADS = 50
const MAX_MESSAGES_PER_THREAD = 120

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

async function readJsonFile<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(file, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

async function writeJsonFile(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(data, null, 2), 'utf8')
}

export class AgentStore {
  readonly memoryFile: string
  readonly threadsFile: string

  private memories: AgentMemoryItem[] = []
  private memoriesLoaded = false
  private threads: AgentThreadRecord[] = []
  private threadsLoaded = false

  constructor(baseDir: string) {
    this.memoryFile = join(baseDir, 'agent-memory.json')
    this.threadsFile = join(baseDir, 'agent-threads.json')
  }

  // ---- Long-term Memory -----------------------------------------------------

  private async loadMemories(): Promise<void> {
    if (this.memoriesLoaded) return
    this.memoriesLoaded = true
    const data = await readJsonFile<unknown>(this.memoryFile, [])
    this.memories = Array.isArray(data)
      ? (data as AgentMemoryItem[]).filter((m) => typeof m?.id === 'string' && typeof m?.content === 'string')
      : []
  }

  async listMemories(query?: string): Promise<AgentMemoryItem[]> {
    await this.loadMemories()
    const q = (query ?? '').trim().toLowerCase()
    const sorted = [...this.memories].sort((a, b) => b.updatedAt - a.updatedAt)
    if (!q) return sorted
    return sorted.filter((m) =>
      m.content.toLowerCase().includes(q)
      || (m.category ?? '').toLowerCase().includes(q)
      || (m.tags ?? []).some((t) => t.toLowerCase().includes(q)),
    )
  }

  async addMemory(o: { content: string; category?: string; tags?: string[] }): Promise<AgentMemoryItem> {
    await this.loadMemories()
    const content = o.content.trim()
    const now = Date.now()
    const existingIdx = this.memories.findIndex((m) => m.content.trim().toLowerCase() === content.toLowerCase())
    let item: AgentMemoryItem
    let next: AgentMemoryItem[]
    if (existingIdx >= 0) {
      const prev = this.memories[existingIdx]!
      const nextCat = o.category !== undefined ? o.category.trim() : (prev.category ?? '')
      const nextTags = o.tags !== undefined ? o.tags.filter(Boolean) : (prev.tags ?? [])
      item = {
        id: prev.id,
        content,
        createdAt: prev.createdAt,
        updatedAt: now,
        ...(nextCat ? { category: nextCat } : {}),
        ...(nextTags.length > 0 ? { tags: nextTags } : {}),
      }
      next = [item, ...this.memories.filter((_, i) => i !== existingIdx)]
    } else {
      item = {
        id: makeId('mem'),
        content,
        ...(o.category?.trim() ? { category: o.category.trim() } : {}),
        ...(o.tags && o.tags.length > 0 ? { tags: o.tags.filter(Boolean) } : {}),
        createdAt: now,
        updatedAt: now,
      }
      next = [item, ...this.memories].slice(0, MAX_MEMORIES)
    }
    await writeJsonFile(this.memoryFile, next)
    this.memories = next
    return item
  }

  async deleteMemory(id: string): Promise<boolean> {
    await this.loadMemories()
    const next = this.memories.filter((m) => m.id !== id)
    if (next.length === this.memories.length) return false
    await writeJsonFile(this.memoryFile, next)
    this.memories = next
    return true
  }

  /** Format up to `limit` memories as a concise prompt block for system context. */
  async formatMemoryBlock(limit = 30): Promise<string> {
    const items = (await this.listMemories()).slice(0, limit)
    if (items.length === 0) return ''
    const lines = items.map((m) => {
      const cat = m.category ? `[${m.category}] ` : ''
      return `- (${m.id}) ${cat}${m.content}`
    })
    return `\n\n[Long-Term Memory]\n${lines.join('\n')}`
  }

  // ---- Multi-Session Threads ------------------------------------------------

  private async loadThreads(): Promise<void> {
    if (this.threadsLoaded) return
    this.threadsLoaded = true
    const data = await readJsonFile<unknown>(this.threadsFile, [])
    this.threads = Array.isArray(data)
      ? (data as AgentThreadRecord[]).filter((t) => typeof t?.id === 'string' && Array.isArray(t?.messages))
      : []
  }

  async listThreads(query?: string): Promise<AgentThreadRecord[]> {
    await this.loadThreads()
    const q = (query ?? '').trim().toLowerCase()
    const sorted = [...this.threads].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    if (!q) return sorted
    return sorted.filter((t) =>
      (t.title ?? '').toLowerCase().includes(q)
      || t.messages.some((m) => typeof m.content === 'string' && m.content.toLowerCase().includes(q)),
    )
  }

  async saveThread(thread: AgentThreadRecord): Promise<AgentThreadRecord> {
    await this.loadThreads()
    const messages: AgentThreadMessage[] = (thread.messages ?? [])
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-MAX_MESSAGES_PER_THREAD)
    const record: AgentThreadRecord = {
      id: thread.id,
      title: (thread.title || '新对话').slice(0, 80),
      updatedAt: typeof thread.updatedAt === 'number' ? thread.updatedAt : Date.now(),
      messages,
    }
    const next = [record, ...this.threads.filter((t) => t.id !== record.id)]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_THREADS)
    await writeJsonFile(this.threadsFile, next)
    this.threads = next
    return record
  }

  async deleteThread(id: string): Promise<boolean> {
    await this.loadThreads()
    const next = this.threads.filter((t) => t.id !== id)
    if (next.length === this.threads.length) return false
    await writeJsonFile(this.threadsFile, next)
    this.threads = next
    return true
  }
}
