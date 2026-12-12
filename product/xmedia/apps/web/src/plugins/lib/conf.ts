// conf.ts — the pure half of the global-config panel (M3).

export type FieldKind = 'bool' | 'number' | 'string' | 'complex'

export interface ConfigField {
  key: string
  kind: FieldKind
  value: unknown
}

export interface ConfigGroup {
  group: string
  fields: ConfigField[]
}

export function fieldKind(value: unknown): FieldKind {
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'string' || value === null) return 'string'
  return 'complex'
}

const GROUP_RULES: Array<{ group: string; prefixes: string[] }> = [
  { group: 'rtsp', prefixes: ['rtsp'] },
  { group: 'rtmp', prefixes: ['rtmp'] },
  { group: 'hls', prefixes: ['hls'] },
  { group: 'webrtc', prefixes: ['webrtc'] },
  { group: 'srt', prefixes: ['srt'] },
  { group: 'mqtt', prefixes: ['mqtt'] },
  { group: 'record', prefixes: ['record'] },
  { group: 'auth', prefixes: ['auth'] },
  { group: 'servers', prefixes: ['api', 'metrics', 'playback', 'pprof'] },
  { group: 'paths', prefixes: ['path'] },
]

const GROUP_ORDER = ['general', 'servers', 'rtsp', 'rtmp', 'hls', 'webrtc', 'srt', 'mqtt', 'record', 'auth', 'paths', 'other']

function groupOf(key: string): string {
  const lower = key.toLowerCase()
  for (const rule of GROUP_RULES) {
    for (const prefix of rule.prefixes) {
      if (lower.startsWith(prefix)) return rule.group
    }
  }
  if (lower.startsWith('log') || lower.startsWith('session') || lower.startsWith('udp') || lower.startsWith('read')) return 'general'
  return 'other'
}

export function groupConfig(config: Record<string, unknown>): ConfigGroup[] {
  const buckets = new Map<string, ConfigField[]>()
  for (const key of Object.keys(config).sort()) {
    const group = groupOf(key)
    const field: ConfigField = { key, kind: fieldKind(config[key]), value: config[key] }
    const fields = buckets.get(group)
    if (fields === undefined) buckets.set(group, [field])
    else fields.push(field)
  }
  const known = GROUP_ORDER
    .filter((g) => buckets.has(g))
    .map((g) => ({ group: g, fields: buckets.get(g) ?? [] }))
  const extra = [...buckets.keys()]
    .filter((g) => !GROUP_ORDER.includes(g))
    .sort()
    .map((g) => ({ group: g, fields: buckets.get(g) ?? [] }))
  return [...known, ...extra]
}

export type ConfigDraft = Record<string, boolean | number | string>

export function seedDraft(config: Record<string, unknown>): ConfigDraft {
  const draft: ConfigDraft = {}
  for (const [key, value] of Object.entries(config)) {
    const kind = fieldKind(value)
    if (kind === 'bool') draft[key] = value as boolean
    else if (kind === 'number') draft[key] = value as number
    else if (kind === 'string') draft[key] = (value as string | null) ?? ''
  }
  return draft
}

export function configDiff(
  config: Record<string, unknown>,
  draft: ConfigDraft,
): Record<string, boolean | number | string> {
  const out: Record<string, boolean | number | string> = {}
  for (const [key, drafted] of Object.entries(draft)) {
    if (!(key in config)) continue
    const original = config[key]
    if (typeof drafted === 'boolean') {
      if (original !== drafted) out[key] = drafted
    } else if (typeof drafted === 'number') {
      if (typeof original !== 'number' || !Number.isFinite(drafted) || original !== drafted) {
        if (Number.isFinite(drafted)) out[key] = drafted
      }
    } else {
      const originalText = original === null ? '' : typeof original === 'string' ? original : null
      if (originalText === null) continue
      if (originalText !== drafted) out[key] = drafted
    }
  }
  return out
}

export function filterConfigGroups(groups: ConfigGroup[], query: string): ConfigGroup[] {
  const q = query.trim().toLowerCase()
  if (!q) return groups
  const matched: ConfigGroup[] = []
  for (const g of groups) {
    if (g.group.toLowerCase().includes(q)) {
      matched.push(g)
      continue
    }
    const fields = g.fields.filter((f) => f.key.toLowerCase().includes(q))
    if (fields.length > 0) matched.push({ group: g.group, fields })
  }
  return matched
}

export interface ConfigDiffEntry {
  key: string
  before: unknown
  after: boolean | number | string
}

export interface ConfigSnapshot {
  id: string
  savedAt: string
  changedKeys: string[]
  rollbackPatch: Record<string, boolean | number | string>
}

export function configDiffEntries(
  config: Record<string, unknown>,
  draft: ConfigDraft,
): ConfigDiffEntry[] {
  const diff = configDiff(config, draft)
  return Object.keys(diff)
    .sort()
    .map((key) => ({
      key,
      before: config[key],
      after: diff[key]!,
    }))
}

export function buildRollbackPatch(
  previousConfig: Record<string, unknown>,
  appliedDiff: Record<string, boolean | number | string>,
): Record<string, boolean | number | string> {
  const rollback: Record<string, boolean | number | string> = {}
  for (const key of Object.keys(appliedDiff)) {
    if (!(key in previousConfig)) continue
    const orig = previousConfig[key]
    if (typeof orig === 'boolean' || typeof orig === 'number' || typeof orig === 'string') {
      rollback[key] = orig
    } else if (orig === null) {
      rollback[key] = ''
    }
  }
  return rollback
}

export function pushConfigSnapshot(
  history: readonly ConfigSnapshot[],
  snapshot: ConfigSnapshot,
  maxItems = 10,
): ConfigSnapshot[] {
  const cap = Math.max(1, Math.floor(maxItems))
  return [snapshot, ...history].slice(0, cap)
}
