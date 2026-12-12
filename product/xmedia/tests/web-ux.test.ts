import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deriveOutputPath, diagnoseLiveError } from '../apps/web/src/plugins/lib/live-diagnose.ts'
import { resolveCanvasColor } from '../apps/web/src/plugins/lib/mini-chart.ts'
import {
  buildRollbackPatch,
  configDiffEntries,
  filterConfigGroups,
  groupConfig,
  pushConfigSnapshot,
  seedDraft,
} from '../apps/web/src/plugins/lib/conf.ts'
import {
  BAKE_PRESETS,
  TRANSCODE_PRESETS,
  filterPublishJobs,
  formatDurationSec,
  getJobPhase,
  summarizePublishJobs,
  type PublishJobLike,
} from '../apps/web/src/plugins/lib/monitor-helpers.ts'
import { fmtTimecode } from '../apps/web/src/plugins/lib/sync-math.ts'
import { BitrateTracker, evaluatePathHealth } from '../apps/web/src/plugins/lib/stream-health.ts'

describe('live error diagnosis & one-click fixes', () => {
  it('translates SourceOpenFailed into MediaMTX restart action', () => {
    const diag = diagnoseLiveError('SourceOpenFailed: connection refused on 127.0.0.1:1935')
    expect(diag).not.toBeNull()
    expect(diag?.summary).toContain('SourceOpenFailed')
    expect(diag?.actions.map((a) => a.id)).toContain('restart-mtx')
  })

  it('translates no stream / playback ended into loop + retry actions', () => {
    const diag = diagnoseLiveError('WHEP 无可用流/失败：no stream is available')
    expect(diag).not.toBeNull()
    expect(diag?.actions.map((a) => a.id)).toEqual(['enable-loop-go', 'retry-go'])
  })

  it('omits enable-loop action when loop is already enabled or auto-republish stopped', () => {
    const withLoop = diagnoseLiveError('WHEP 无可用流/失败：推流已结束（片源播完）', { loopEnabled: true })
    expect(withLoop?.actions.map((a) => a.id)).toEqual(['retry-go'])

    const stopped = diagnoseLiveError('片源过短或推流在首帧接通前已结束，已停止自动重推。', { loopEnabled: true })
    expect(stopped?.summary).toContain('已停止自动循环重推')
    expect(stopped?.actions.map((a) => a.id)).toEqual(['retry-go'])
  })

  it('translates codec / WHEP errors into HLS fallback action', () => {
    const diag = diagnoseLiveError('WHEP SDP failed: codecs not supported')
    expect(diag).not.toBeNull()
    expect(diag?.actions.map((a) => a.id)).toContain('switch-hls')
  })

  it('translates black screen / frame timeout into HLS + AI vision diagnose', () => {
    const diag = diagnoseLiveError('已连接但迟迟未出现画面（>12s）')
    expect(diag).not.toBeNull()
    expect(diag?.actions.map((a) => a.id)).toEqual(['switch-hls', 'ai-vision'])
  })

  it('returns null for empty or unrecognized messages', () => {
    expect(diagnoseLiveError('')).toBeNull()
    expect(diagnoseLiveError('未知业务提示')).toBeNull()
  })
})

describe('deriveOutputPath helper', () => {
  it('derives transcoded mp4 path for local video files', () => {
    expect(deriveOutputPath('/Users/demo/clip.mov')).toBe('/Users/demo/clip.transcoded.mp4')
    expect(deriveOutputPath('/Users/demo/page.html', '.mp4')).toBe('/Users/demo/page.mp4')
  })

  it('returns empty string for network stream URLs or blank input', () => {
    expect(deriveOutputPath('rtsp://cam.local/live')).toBe('')
    expect(deriveOutputPath('https://example.com/live.m3u8')).toBe('')
    expect(deriveOutputPath('   ')).toBe('')
  })
})

describe('resolveCanvasColor helper (dark/light theme canvas fix)', () => {
  it('resolves CSS custom properties via lookup callback', () => {
    const tokens: Record<string, string> = {
      '--xm-accent': '#60a5fa',
      '--xm-ok': '#34d399',
    }
    const lookup = (name: string) => tokens[name] ?? ''
    expect(resolveCanvasColor('var(--xm-accent)', lookup)).toBe('#60a5fa')
    expect(resolveCanvasColor('var(--xm-ok)', lookup)).toBe('#34d399')
  })

  it('uses inline fallback or default fallback when CSS var is missing', () => {
    const emptyLookup = () => ''
    expect(resolveCanvasColor('var(--xm-missing, #f59e0b)', emptyLookup)).toBe('#f59e0b')
    expect(resolveCanvasColor('var(--xm-missing)', emptyLookup, '#ef4444')).toBe('#ef4444')
  })

  it('passes through literal hex/rgb colors unchanged', () => {
    expect(resolveCanvasColor('#06b6d4')).toBe('#06b6d4')
    expect(resolveCanvasColor('rgb(16, 185, 129)')).toBe('rgb(16, 185, 129)')
    expect(resolveCanvasColor('   ', undefined, '#123456')).toBe('#123456')
  })
})

describe('filterConfigGroups helper', () => {
  const sampleGroups = groupConfig({
    rtspAddress: ':8554',
    rtspEncryption: 'no',
    webrtcAddress: ':8889',
    recordPath: './recordings/%path',
    logLevel: 'info',
  })

  it('returns all groups when query is blank', () => {
    expect(filterConfigGroups(sampleGroups, '   ')).toEqual(sampleGroups)
  })

  it('matches by group name or specific key name case-insensitively', () => {
    const byGroup = filterConfigGroups(sampleGroups, 'RTSP')
    expect(byGroup).toHaveLength(1)
    expect(byGroup[0]?.group).toBe('rtsp')
    expect(byGroup[0]?.fields).toHaveLength(2)

    const byKey = filterConfigGroups(sampleGroups, 'Encryption')
    expect(byKey).toHaveLength(1)
    expect(byKey[0]?.fields.map((f) => f.key)).toEqual(['rtspEncryption'])
  })

  it('returns empty array when nothing matches', () => {
    expect(filterConfigGroups(sampleGroups, 'nonexistent_key_xyz')).toEqual([])
  })
})

describe('workbench coverage for all manifest plugins', () => {
  it('maps every manifest plugin id into one of the 4 core workbenches in main.ts', () => {
    const webDir = resolve(import.meta.dirname, '../apps/web')
    const manifest = JSON.parse(readFileSync(resolve(webDir, 'public/plugins/manifest.json'), 'utf8')) as { plugins: string[] }
    const mainSrc = readFileSync(resolve(webDir, 'src/main.ts'), 'utf8')

    const panelIds: string[] = []
    for (const file of manifest.plugins) {
      const tsName = file.replace(/\.js$/, '.ts')
      const src = readFileSync(resolve(webDir, 'src/plugins', tsName), 'utf8')
      const m = src.match(/const\s+plugin\s*:\s*UiPanelDef\s*=\s*\{[\s\S]*?\bid\s*:\s*'([^']+)'/)
      expect(m?.[1], `plugin id should exist in ${tsName}`).toBeTruthy()
      panelIds.push(m![1]!)
    }

    for (const id of panelIds) {
      expect(mainSrc, `main.ts WORKBENCHES must include panel id '${id}'`).toContain(`'${id}'`)
    }
  })
})

describe('monitor workbench presets & job pool helpers', () => {
  const jobs: PublishJobLike[] = [
    { jobId: 'j1', running: true, paused: false, progress: 42, elapsedMs: 3200 },
    { jobId: 'j2', running: true, paused: true, progress: 65, elapsedMs: 5100 },
    { jobId: 'j3', done: true, ok: true, progress: 100, elapsedMs: 12450 },
    { jobId: 'j4', done: true, ok: false, error: 'cancelled by user', progress: 20, elapsedMs: 900 },
    { jobId: 'j5', done: true, ok: false, error: 'encoder failed', progress: 15, elapsedMs: 1100 },
  ]

  it('classifies job phases and summarizes pool counts accurately', () => {
    expect(jobs.map(getJobPhase)).toEqual(['run', 'pause', 'done', 'cancel', 'fail'])
    expect(summarizePublishJobs(jobs)).toEqual({
      total: 5,
      running: 1,
      paused: 1,
      done: 1,
      cancelled: 1,
      failed: 1,
    })
  })

  it('filters jobs by active, done, and fail buckets', () => {
    expect(filterPublishJobs(jobs, 'all')).toHaveLength(5)
    expect(filterPublishJobs(jobs, 'active').map((j) => j.jobId)).toEqual(['j1', 'j2'])
    expect(filterPublishJobs(jobs, 'done').map((j) => j.jobId)).toEqual(['j3'])
    expect(filterPublishJobs(jobs, 'fail').map((j) => j.jobId)).toEqual(['j4', 'j5'])
  })

  it('provides non-empty transcode and bake presets and safe duration formatting', () => {
    expect(TRANSCODE_PRESETS.length).toBeGreaterThanOrEqual(4)
    expect(BAKE_PRESETS.length).toBeGreaterThanOrEqual(3)
    expect(formatDurationSec(1234)).toBe('1.2s')
    expect(formatDurationSec(undefined)).toBe('0.0s')
    expect(formatDurationSec(-50)).toBe('0.0s')
  })
})

describe('shared media-slot helpers', () => {
  it('formats SMPTE-style timecode accurately at 25fps and custom fps', () => {
    expect(fmtTimecode(0)).toBe('00:00:00.00')
    expect(fmtTimecode(65.2)).toBe('00:01:05.05')
    expect(fmtTimecode(3661.5, 30)).toBe('01:01:01.15')
    expect(fmtTimecode(-10)).toBe('00:00:00.00')
  })
})

describe('stream health & bitrate jitter tracker', () => {
  it('evaluates idle, ok, warn, and crit health states from jitter and drops', () => {
    const tracker = new BitrateTracker(4)
    expect(evaluatePathHealth({ ready: false }, tracker.stats('cam1')).level).toBe('idle')

    tracker.push('cam1', 4_000_000)
    tracker.push('cam1', 4_100_000)
    const ok = evaluatePathHealth({ ready: true, inboundBps: 4_100_000, tracksCount: 2 }, tracker.stats('cam1'))
    expect(ok.level).toBe('ok')
    expect(ok.jitterPct).toBeLessThan(10)

    tracker.push('cam1', 5_200_000)
    const warn = evaluatePathHealth({ ready: true, inboundBps: 5_200_000 }, tracker.stats('cam1'))
    expect(warn.level).toBe('warn')

    const crit = evaluatePathHealth({ ready: true, inboundBps: 5_200_000, droppedFrames: 8 }, tracker.stats('cam1'))
    expect(crit.level).toBe('crit')
  })
})

describe('config diff preview & rollback snapshots', () => {
  it('computes sorted diff entries and exact inverse rollback patch', () => {
    const orig = { rtspAddress: ':8554', metrics: false, readTimeout: '10s', nested: { a: 1 } }
    const draft = seedDraft(orig)
    draft.rtspAddress = ':8555'
    draft.metrics = true

    const entries = configDiffEntries(orig, draft)
    expect(entries).toEqual([
      { key: 'metrics', before: false, after: true },
      { key: 'rtspAddress', before: ':8554', after: ':8555' },
    ])

    const rollback = buildRollbackPatch(orig, { metrics: true, rtspAddress: ':8555' })
    expect(rollback).toEqual({ metrics: false, rtspAddress: ':8554' })

    const h1 = pushConfigSnapshot([], { id: 's1', savedAt: '2026-12-12T00:00:00Z', changedKeys: ['metrics'], rollbackPatch: rollback }, 2)
    const h2 = pushConfigSnapshot(h1, { id: 's2', savedAt: '2026-12-12T00:01:00Z', changedKeys: ['rtspAddress'], rollbackPatch: rollback }, 2)
    const h3 = pushConfigSnapshot(h2, { id: 's3', savedAt: '2026-12-12T00:02:00Z', changedKeys: ['readTimeout'], rollbackPatch: rollback }, 2)
    expect(h3.map((s) => s.id)).toEqual(['s3', 's2'])
  })
})
