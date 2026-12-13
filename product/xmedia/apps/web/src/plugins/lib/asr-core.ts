// Pure Live ASR subtitle formatting (SRT / WebVTT), open-source FunASR & whisper.cpp
// protocol parsers, and AI Auto-Highlights detector (keyword + audio energy peak).

export type AsrProvider = 'funasr-ws' | 'whisper-http' | 'web-speech'

export interface SubtitleCue {
  id: string
  startSec: number
  endSec: number
  text: string
  provider: AsrProvider
  isFinal: boolean
  confidence?: number
  speaker?: string
}

export interface HighlightRule {
  keywords: string[]
  audioPeakDbfsThreshold: number // e.g., -8 dBFS
  preRollSec: number
  postRollSec: number
  cooldownSec: number
  replaySpeed: number
}

export interface HighlightCandidate {
  id: string
  trigger: 'keyword' | 'audio-peak' | 'combined'
  matchedKeyword?: string
  peakDbfs?: number
  eventSec: number
  startSec: number
  endSec: number
  label: string
  transcriptSnippet: string
  pushedToReplay: boolean
}

export const DEFAULT_HIGHLIGHT_RULE: HighlightRule = {
  keywords: [
    '进球',
    '三分',
    '绝杀',
    '扣篮',
    '扑救',
    '破门',
    '得分',
    '反超',
    '精彩',
    'goal',
    'score',
    'clutch',
    'highlight',
  ],
  audioPeakDbfsThreshold: -8,
  preRollSec: 6,
  postRollSec: 4,
  cooldownSec: 8,
  replaySpeed: 0.5,
}

// ── SRT & WebVTT standard subtitle generators ──────────────────────────────

function splitTimestamp(totalSec: number): { hh: string; mm: string; ss: string; ms: string } {
  const safe = Math.max(0, Number.isFinite(totalSec) ? totalSec : 0)
  const totalMs = Math.round(safe * 1000)
  const ms = totalMs % 1000
  const totalWholeSec = Math.floor(totalMs / 1000)
  const ss = totalWholeSec % 60
  const mm = Math.floor(totalWholeSec / 60) % 60
  const hh = Math.floor(totalWholeSec / 3600)
  const p2 = (n: number) => String(n).padStart(2, '0')
  const p3 = (n: number) => String(n).padStart(3, '0')
  return { hh: p2(hh), mm: p2(mm), ss: p2(ss), ms: p3(ms) }
}

export function formatSrtTimestamp(sec: number): string {
  const { hh, mm, ss, ms } = splitTimestamp(sec)
  return `${hh}:${mm}:${ss},${ms}`
}

export function formatVttTimestamp(sec: number): string {
  const { hh, mm, ss, ms } = splitTimestamp(sec)
  return `${hh}:${mm}:${ss}.${ms}`
}

export function exportSubtitlesSrt(cues: readonly SubtitleCue[]): string {
  const finals = cues.filter((c) => c.text.trim().length > 0)
  return finals
    .map((c, idx) => {
      const end = Math.max(c.startSec + 0.5, c.endSec)
      const prefix = c.speaker ? `[${c.speaker}] ` : ''
      return `${idx + 1}\n${formatSrtTimestamp(c.startSec)} --> ${formatSrtTimestamp(end)}\n${prefix}${c.text.trim()}\n`
    })
    .join('\n')
}

export function exportSubtitlesVtt(cues: readonly SubtitleCue[]): string {
  const finals = cues.filter((c) => c.text.trim().length > 0)
  const body = finals
    .map((c) => {
      const end = Math.max(c.startSec + 0.5, c.endSec)
      const prefix = c.speaker ? `<v ${c.speaker}>` : ''
      return `${formatVttTimestamp(c.startSec)} --> ${formatVttTimestamp(end)}\n${prefix}${c.text.trim()}\n`
    })
    .join('\n')
  return body ? `WEBVTT\n\n${body}` : 'WEBVTT\n'
}

// ── Open-source FunASR & whisper.cpp protocol helpers ──────────────────────

export interface FunAsrStartConfig {
  wavName?: string
  mode?: '2pass' | 'online' | 'offline'
  chunkSize?: [number, number, number]
  hotwords?: Record<string, number>
}

export function buildFunAsrStartMessage(cfg: FunAsrStartConfig = {}): Record<string, unknown> {
  const msg: Record<string, unknown> = {
    mode: cfg.mode ?? '2pass',
    chunk_size: cfg.chunkSize ?? [5, 10, 5],
    wav_name: cfg.wavName ?? 'xmedia-live',
    is_speaking: true,
    wav_format: 'pcm',
    itn: true,
  }
  if (cfg.hotwords && Object.keys(cfg.hotwords).length > 0) {
    msg['hotwords'] = JSON.stringify(cfg.hotwords)
  }
  return msg
}

export function parseFunAsrMessage(raw: string, offsetSec = 0): SubtitleCue | null {
  try {
    const obj = JSON.parse(raw) as {
      text?: string
      mode?: string
      is_final?: boolean
      stamp_sents?: Array<{ start?: number; end?: number; text_seg?: string }>
    }
    const text = (obj.text ?? '').trim()
    if (!text) return null
    let startSec = offsetSec
    let endSec = offsetSec + 2.5
    if (Array.isArray(obj.stamp_sents) && obj.stamp_sents.length > 0) {
      const first = obj.stamp_sents[0]
      const last = obj.stamp_sents[obj.stamp_sents.length - 1]
      if (typeof first?.start === 'number') startSec = offsetSec + first.start / 1000
      if (typeof last?.end === 'number') endSec = offsetSec + last.end / 1000
    }
    return {
      id: `funasr-${Date.now()}-${Math.round(startSec * 10)}`,
      startSec: Number(startSec.toFixed(2)),
      endSec: Number(Math.max(startSec + 0.5, endSec).toFixed(2)),
      text,
      provider: 'funasr-ws',
      isFinal: Boolean(obj.is_final || obj.mode === '2pass-offline'),
    }
  } catch {
    return null
  }
}

export function parseWhisperCppResponse(
  payload: unknown,
  offsetSec = 0,
): SubtitleCue[] {
  if (!payload || typeof payload !== 'object') return []
  const rec = payload as {
    text?: string
    segments?: Array<{ start?: number; end?: number; text?: string }>
  }
  if (Array.isArray(rec.segments) && rec.segments.length > 0) {
    return rec.segments
      .map((seg, i): SubtitleCue | null => {
        const text = (seg.text ?? '').trim()
        if (!text) return null
        const startSec = offsetSec + (Number(seg.start) || 0)
        const endSec = offsetSec + (Number(seg.end) || startSec + 2)
        return {
          id: `whisper-${Date.now()}-${i}`,
          startSec: Number(startSec.toFixed(2)),
          endSec: Number(Math.max(startSec + 0.5, endSec).toFixed(2)),
          text,
          provider: 'whisper-http',
          isFinal: true,
        }
      })
      .filter((x): x is SubtitleCue => x !== null)
  }
  const text = (rec.text ?? '').trim()
  if (!text) return []
  return [
    {
      id: `whisper-${Date.now()}`,
      startSec: Number(offsetSec.toFixed(2)),
      endSec: Number((offsetSec + 3).toFixed(2)),
      text,
      provider: 'whisper-http',
      isFinal: true,
    },
  ]
}

// ── AI Auto-Highlights Detector (Keywords + Audio Energy Peak) ─────────────

function isInCooldown(
  eventSec: number,
  existing: readonly HighlightCandidate[],
  cooldownSec: number,
): boolean {
  return existing.some((h) => Math.abs(eventSec - h.eventSec) < cooldownSec)
}

export function matchHighlightKeyword(text: string, keywords: readonly string[]): string | null {
  const lower = text.toLowerCase()
  for (const raw of keywords) {
    const kw = raw.trim()
    if (!kw) continue
    if (lower.includes(kw.toLowerCase())) return kw
  }
  return null
}

export function detectHighlightFromCue(
  cue: SubtitleCue,
  rule: HighlightRule,
  existing: readonly HighlightCandidate[],
  audioPeakDbfs?: number,
): HighlightCandidate | null {
  const kw = matchHighlightKeyword(cue.text, rule.keywords)
  if (!kw) return null
  const eventSec = cue.startSec
  if (isInCooldown(eventSec, existing, rule.cooldownSec)) return null

  const peakHit =
    typeof audioPeakDbfs === 'number' &&
    Number.isFinite(audioPeakDbfs) &&
    audioPeakDbfs >= rule.audioPeakDbfsThreshold
  const startSec = Number(Math.max(0, eventSec - rule.preRollSec).toFixed(2))
  const endSec = Number((eventSec + rule.postRollSec).toFixed(2))

  return {
    id: `hl-${Date.now()}-${Math.round(eventSec * 10)}`,
    trigger: peakHit ? 'combined' : 'keyword',
    matchedKeyword: kw,
    ...(typeof audioPeakDbfs === 'number' ? { peakDbfs: Number(audioPeakDbfs.toFixed(1)) } : {}),
    eventSec,
    startSec,
    endSec,
    label: peakHit ? `🔥 高能命中「${kw}」` : `🎯 关键词「${kw}」`,
    transcriptSnippet: cue.text.slice(0, 80),
    pushedToReplay: false,
  }
}

export function detectHighlightFromAudioPeak(
  peakDbfs: number,
  nowSec: number,
  rule: HighlightRule,
  existing: readonly HighlightCandidate[],
): HighlightCandidate | null {
  if (!Number.isFinite(peakDbfs) || peakDbfs < rule.audioPeakDbfsThreshold) return null
  if (isInCooldown(nowSec, existing, rule.cooldownSec)) return null

  const startSec = Number(Math.max(0, nowSec - rule.preRollSec).toFixed(2))
  const endSec = Number((nowSec + rule.postRollSec).toFixed(2))
  return {
    id: `hl-peak-${Date.now()}-${Math.round(nowSec * 10)}`,
    trigger: 'audio-peak',
    peakDbfs: Number(peakDbfs.toFixed(1)),
    eventSec: Number(nowSec.toFixed(2)),
    startSec,
    endSec,
    label: `🔊 音频能量峰值 (${peakDbfs.toFixed(1)} dBFS)`,
    transcriptSnippet: '现场欢呼 / 解说音量激增',
    pushedToReplay: false,
  }
}

export function buildReplayPlaylistPayload(
  candidate: HighlightCandidate,
  sourcePath: string,
  replaySpeed = 0.5,
): Record<string, unknown> {
  const startMs = Math.max(0, Math.round(candidate.startSec * 1000))
  const durationSec = Math.max(1, Number((candidate.endSec - candidate.startSec).toFixed(2)))
  return {
    title: candidate.label,
    path: sourcePath || 'cam1',
    startMs,
    durationSec,
    speed: replaySpeed,
    tag: candidate.matchedKeyword ? `AI:${candidate.matchedKeyword}` : 'AI高光',
    addedBy: 'AI-ASR',
  }
}
