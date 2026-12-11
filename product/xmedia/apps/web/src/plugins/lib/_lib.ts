// 插件公共小工具 —— 各视图插件可 `import { … } from './lib/_lib.js'`。

export const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export const shortPath = (p: string): string =>
  (p.length > 34 ? '…' + p.slice(-33) : p)

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = n
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit] ?? 'B'}`
}

export function shortId(id: string): string {
  return id.length > 10 ? `${id.slice(0, 8)}…` : id
}

export function tracksSummary(tracks: Array<{ type: string; codec: string }> | undefined | null): string {
  if (!Array.isArray(tracks) || tracks.length === 0) return '—'
  return tracks.map((tr) => (tr.type && tr.type !== '?' ? `${tr.type}:${tr.codec}` : tr.codec)).join(' ')
}

const pad = (n: number): string => String(n).padStart(2, '0')

export function fmtDay(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function fmtClock(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function fmtDur(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.round(seconds)
  if (total < 60) return `${total}s`
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

export function entryDurationMs(entry: { durationSeconds?: number } | null | undefined): number {
  return typeof entry?.durationSeconds === 'number' && Number.isFinite(entry.durationSeconds) && entry.durationSeconds > 0
    ? entry.durationSeconds * 1000
    : 0
}
