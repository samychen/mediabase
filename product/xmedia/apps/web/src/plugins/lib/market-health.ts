// market-health.ts — Pure fault-isolation diagnostics, tool/package conflict detection & load latency tracking for Plugin Market.

export interface InstalledPluginBrief {
  id: string
  packageName: string
  version: string
  enabled: boolean
  adaptedTools?: string[]
  runtimeState?: string
}

export interface RuntimePluginBrief {
  id: string
  state: 'loaded' | 'unloaded' | 'error'
}

export interface PluginConflict {
  kind: 'tool-collision' | 'duplicate-package'
  subject: string
  plugins: string[]
  severity: 'warn' | 'crit'
}

export interface PluginLoadMetric {
  id: string
  lastAction: 'install' | 'toggle' | 'upgrade' | 'load' | 'reload' | 'unload'
  loadMs: number
  ok: boolean
  rolledBack: boolean
  rollbackReason?: string
  updatedAt: number
}

export interface RuntimeHealthSummary {
  totalInstalled: number
  enabledCount: number
  errorCount: number
  rolledBackCount: number
  conflictCount: number
  avgLoadMs: number | null
}

/**
 * Detect tool name collisions (multiple plugins registering the same MCP/AI tool)
 * and duplicate package registrations across installed plugins.
 */
export function detectDependencyConflicts(installed: InstalledPluginBrief[]): PluginConflict[] {
  const conflicts: PluginConflict[] = []
  const byTool = new Map<string, string[]>()
  const byPackage = new Map<string, string[]>()

  for (const p of installed) {
    const pkgKey = p.packageName.trim().toLowerCase()
    if (pkgKey) {
      const list = byPackage.get(pkgKey) ?? []
      list.push(p.id)
      byPackage.set(pkgKey, list)
    }
    if (!p.enabled) continue
    for (const rawTool of p.adaptedTools ?? []) {
      const tool = rawTool.trim()
      if (!tool) continue
      const list = byTool.get(tool) ?? []
      if (!list.includes(p.id)) list.push(p.id)
      byTool.set(tool, list)
    }
  }

  for (const [pkg, ids] of byPackage.entries()) {
    if (ids.length > 1) {
      conflicts.push({
        kind: 'duplicate-package',
        subject: pkg,
        plugins: ids,
        severity: 'warn',
      })
    }
  }

  for (const [tool, ids] of byTool.entries()) {
    if (ids.length > 1) {
      conflicts.push({
        kind: 'tool-collision',
        subject: tool,
        plugins: ids,
        severity: 'crit',
      })
    }
  }

  return conflicts.sort((a, b) => (a.severity === b.severity ? a.subject.localeCompare(b.subject) : a.severity === 'crit' ? -1 : 1))
}

/**
 * Immutably upsert a plugin load/reload/toggle/upgrade latency & fault-isolation record.
 */
export function recordPluginMetric(
  map: Map<string, PluginLoadMetric>,
  entry: Omit<PluginLoadMetric, 'updatedAt'> & { updatedAt?: number },
): PluginLoadMetric {
  const normalized: PluginLoadMetric = {
    ...entry,
    loadMs: Math.max(0, Math.round(entry.loadMs)),
    updatedAt: entry.updatedAt ?? Date.now(),
  }
  map.set(normalized.id, normalized)
  return normalized
}

/**
 * Aggregate overall runtime fault-isolation & latency health metrics.
 */
export function summarizePluginHealth(
  installed: InstalledPluginBrief[],
  runtimePlugins: RuntimePluginBrief[],
  metrics: Map<string, PluginLoadMetric>,
  conflicts: PluginConflict[],
): RuntimeHealthSummary {
  const enabledCount = installed.filter((p) => p.enabled).length
  const errorIds = new Set<string>()
  for (const r of runtimePlugins) {
    if (r.state === 'error') errorIds.add(r.id)
  }
  for (const p of installed) {
    if (p.runtimeState === 'error') errorIds.add(p.id)
  }
  let rolledBackCount = 0
  let totalLoadMs = 0
  let latencySamples = 0
  for (const m of metrics.values()) {
    if (m.rolledBack) {
      rolledBackCount += 1
      errorIds.add(m.id)
    }
    if (Number.isFinite(m.loadMs) && m.loadMs >= 0) {
      totalLoadMs += m.loadMs
      latencySamples += 1
    }
  }
  return {
    totalInstalled: installed.length,
    enabledCount,
    errorCount: errorIds.size,
    rolledBackCount,
    conflictCount: conflicts.length,
    avgLoadMs: latencySamples > 0 ? Math.round(totalLoadMs / latencySamples) : null,
  }
}

export function fmtLatencyMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—'
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`
  return `${Math.round(ms)}ms`
}
