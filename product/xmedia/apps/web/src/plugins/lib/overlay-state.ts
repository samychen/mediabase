// Pure state & URL helpers for live transparent overlay packaging (OGraf / SPX-GC).

export type OverlayMode = 'builtin-ograf' | 'external-url'
export type OverlayTheme = 'esports-neon' | 'minimal-dark'

export interface OverlayConfig {
  enabled: boolean
  mode: OverlayMode
  externalUrl: string
  theme: OverlayTheme
  matchTitle: string
  stageLabel: string
  bestOf: string
  blueTeam: string
  blueTag: string
  bluePlayer: string
  blueScore: number
  redTeam: string
  redTag: string
  redPlayer: string
  redScore: number
  visible: boolean
}

export const DEFAULT_OVERLAY_CONFIG: OverlayConfig = {
  enabled: false,
  mode: 'builtin-ograf',
  externalUrl: '',
  theme: 'esports-neon',
  matchTitle: 'XMEDIA PRO LEAGUE',
  stageLabel: 'GRAND FINALS',
  bestOf: 'BO5',
  blueTeam: 'AZURE DRAGONS',
  blueTag: 'AZR',
  bluePlayer: 'KAIRO',
  blueScore: 0,
  redTeam: 'CRIMSON TITANS',
  redTag: 'CRM',
  redPlayer: 'VEXEN',
  redScore: 0,
  visible: true,
}

export function normalizeOverlayConfig(raw?: Partial<OverlayConfig> | null): OverlayConfig {
  const base = DEFAULT_OVERLAY_CONFIG
  if (!raw || typeof raw !== 'object') return { ...base }
  const str = (v: unknown, fb: string): string => typeof v === 'string' ? v : fb
  const num = (v: unknown, fb: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : fb
  return {
    enabled: raw.enabled === true,
    mode: raw.mode === 'external-url' ? 'external-url' : 'builtin-ograf',
    externalUrl: str(raw.externalUrl, base.externalUrl),
    theme: raw.theme === 'minimal-dark' ? 'minimal-dark' : 'esports-neon',
    matchTitle: str(raw.matchTitle, base.matchTitle),
    stageLabel: str(raw.stageLabel, base.stageLabel),
    bestOf: str(raw.bestOf, base.bestOf),
    blueTeam: str(raw.blueTeam, base.blueTeam),
    blueTag: str(raw.blueTag, base.blueTag),
    bluePlayer: str(raw.bluePlayer, base.bluePlayer),
    blueScore: num(raw.blueScore, base.blueScore),
    redTeam: str(raw.redTeam, base.redTeam),
    redTag: str(raw.redTag, base.redTag),
    redPlayer: str(raw.redPlayer, base.redPlayer),
    redScore: num(raw.redScore, base.redScore),
    visible: raw.visible !== false,
  }
}

export function adjustOverlayScore(cfg: OverlayConfig, side: 'blue' | 'red', delta: number): OverlayConfig {
  if (side === 'blue') {
    return { ...cfg, blueScore: Math.max(0, cfg.blueScore + delta) }
  }
  return { ...cfg, redScore: Math.max(0, cfg.redScore + delta) }
}

export function swapOverlaySides(cfg: OverlayConfig): OverlayConfig {
  return {
    ...cfg,
    blueTeam: cfg.redTeam,
    blueTag: cfg.redTag,
    bluePlayer: cfg.redPlayer,
    blueScore: cfg.redScore,
    redTeam: cfg.blueTeam,
    redTag: cfg.blueTag,
    redPlayer: cfg.bluePlayer,
    redScore: cfg.blueScore,
  }
}

export function resetOverlayScores(cfg: OverlayConfig): OverlayConfig {
  return { ...cfg, blueScore: 0, redScore: 0 }
}

export function resolveOverlayUrl(cfg: OverlayConfig, origin: string): string {
  if (cfg.mode === 'external-url') {
    return cfg.externalUrl.trim()
  }
  const cleanOrigin = origin.replace(/\/+$/, '')
  return `${cleanOrigin}/api/overlay/ograf-host`
}

export function buildOverlayDataPayload(cfg: OverlayConfig): Record<string, unknown> {
  return {
    matchTitle: cfg.matchTitle,
    stageLabel: cfg.stageLabel,
    bestOf: cfg.bestOf,
    blueTeam: cfg.blueTeam,
    blueTag: cfg.blueTag,
    bluePlayer: cfg.bluePlayer,
    blueScore: cfg.blueScore,
    redTeam: cfg.redTeam,
    redTag: cfg.redTag,
    redPlayer: cfg.redPlayer,
    redScore: cfg.redScore,
    visible: cfg.visible,
    theme: cfg.theme,
  }
}
