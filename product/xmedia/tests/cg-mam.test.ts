import { describe, expect, it } from 'vitest'
import {
  CG_TEMPLATES,
  applyCgJsonPatch,
  buildCgOverlayCommand,
  buildLiveCgUrlCommand,
  createDefaultCgState,
  formatCountdown,
  renderCgTemplateHtml,
} from '../apps/web/src/plugins/lib/live-cg-core.ts'
import {
  buildClipExportParams,
  buildMamReplayPayload,
  buildSyntheticWaveform,
  buildVerticalCropFilter,
  collectMamTags,
  deriveAspectExportPath,
  downsampleWaveform,
  filterMamClips,
  mapAspectToClipPreset,
  parseTagInput,
  type MamClip,
} from '../apps/web/src/plugins/lib/mam-core.ts'

describe('Live CG data-driven templates & HTML5 renderer', () => {
  it('provides 4 broadcast templates and applies validated JSON/WS patches cleanly', () => {
    expect(CG_TEMPLATES.map((t) => t.id)).toEqual([
      'scoreboard',
      'player-card',
      'countdown',
      'ticker',
    ])
    const base = createDefaultCgState()
    const patched = applyCgJsonPatch(
      base,
      'scoreboard',
      JSON.stringify({ homeScore: 95, awayScore: 91, period: 'OT1' }),
    )
    expect(patched.ok).toBe(true)
    expect(patched.state.scoreboard.homeScore).toBe(95)
    expect(patched.state.scoreboard.awayScore).toBe(91)
    expect(patched.state.scoreboard.period).toBe('OT1')

    // Envelope-style WS feed switching template and visibility
    const wsPatch = applyCgJsonPatch(patched.state, 'scoreboard', {
      template: 'countdown',
      visible: false,
      data: { remainingSec: 45, title: '下半场即将开始' },
    })
    expect(wsPatch.ok).toBe(true)
    expect(wsPatch.state.activeTemplate).toBe('countdown')
    expect(wsPatch.state.visible).toBe(false)
    expect(wsPatch.state.countdown.remainingSec).toBe(45)

    // Invalid JSON returns ok: false without corrupting state
    const bad = applyCgJsonPatch(base, 'scoreboard', '{not-json')
    expect(bad.ok).toBe(false)
    expect(bad.state).toEqual(base)
  })

  it('formats countdowns, builds overlay RPC payloads, and renders transparent HTML5 document', () => {
    expect(formatCountdown(0)).toBe('00:00')
    expect(formatCountdown(125)).toBe('02:05')
    expect(formatCountdown(3661)).toBe('01:01:01')

    const st = createDefaultCgState()
    const cmd = buildCgOverlayCommand(st)
    expect(cmd.command).toBe('data')
    expect(cmd.payload).toMatchObject({
      matchTitle: 'XMEDIA CHAMPIONSHIP',
      blueTeam: 'SHANGHAI DRAGONS',
      blueScore: 88,
      redTeam: 'BEIJING TIGERS',
      redScore: 84,
      visible: true,
    })
    expect(buildLiveCgUrlCommand('https://xmedia.local/')).toEqual({
      command: 'url',
      payload: { url: 'https://xmedia.local/api/overlay/livecg' },
    })
    expect(buildLiveCgUrlCommand('https://xmedia.local/', 7)).toEqual({
      command: 'url',
      payload: { url: 'https://xmedia.local/api/overlay/livecg?v=7' },
    })

    const html = renderCgTemplateHtml(st)
    expect(html).toContain('background: transparent')
    expect(html).toContain('xmedia-cg-update')
    expect(html).toContain('SHANGHAI DRAGONS')
  })
})

describe('MAM clip library filtering, waveform & 9:16 vertical export', () => {
  const sampleClips: MamClip[] = [
    {
      id: 'c1',
      title: '绝杀三分回放',
      path: '/clips/buzzer-beater.mp4',
      sourceStream: 'cam1',
      startSec: 12,
      endSec: 27,
      durationSec: 15,
      createdAt: '2026-12-12T10:00:00Z',
      tags: ['精彩瞬间', '三分', '决赛'],
      rating: 5,
      notes: '慢动作 0.5x',
    },
    {
      id: 'c2',
      title: '中场采访花絮',
      path: '/clips/halftime.mov',
      sourceStream: 'cam2',
      startSec: 0,
      endSec: 42,
      durationSec: 42,
      createdAt: '2026-12-12T11:00:00Z',
      tags: ['采访', '决赛'],
      rating: 3,
      notes: '教练点评',
    },
  ]

  it('filters by query, tag, rating and aggregates sorted tag counts', () => {
    expect(filterMamClips(sampleClips, { query: '三分' }).map((c) => c.id)).toEqual(['c1'])
    expect(filterMamClips(sampleClips, { tag: '决赛', sortBy: 'duration' }).map((c) => c.id)).toEqual(['c2', 'c1'])
    expect(filterMamClips(sampleClips, { minRating: 4 }).map((c) => c.id)).toEqual(['c1'])
    expect(collectMamTags(sampleClips)[0]).toEqual({ tag: '决赛', count: 2 })
    expect(parseTagInput('进球, 精彩瞬间  进球，慢动作')).toEqual(['进球', '精彩瞬间', '慢动作'])
  })

  it('generates FFmpeg 9:16 / 1:1 smart-crop filters and clip trim export params', () => {
    expect(deriveAspectExportPath('/clips/goal.mov', '9:16')).toBe('/clips/goal.9x16.mp4')
    expect(deriveAspectExportPath('/clips/goal.mp4', '1:1')).toBe('/clips/goal.1x1.mp4')

    const vf916 = buildVerticalCropFilter('9:16', 0.25)
    expect(vf916).toContain('crop=ih*9/16:ih:(iw-ih*9/16)*0.250:0')
    expect(vf916).toContain('scale=1080:1920')

    const vf11 = buildVerticalCropFilter('1:1', 0.5)
    expect(vf11).toContain('crop=min(iw\\,ih):min(iw\\,ih)')

    expect(mapAspectToClipPreset('9:16')).toBe('social_9x16')
    expect(mapAspectToClipPreset('16:9', true)).toBe('lossless')
    expect(mapAspectToClipPreset('16:9', false, true)).toBe('archive_4k')
    expect(mapAspectToClipPreset('1:1')).toBe('archive_1080p')

    const params4k = buildClipExportParams(sampleClips[0]!, {
      aspect: '16:9',
      uhd4k: true,
      inSec: 12,
      outSec: 20,
    })
    expect(params4k).toMatchObject({
      preset: 'archive_4k',
      startSec: 12,
      durationSec: 8,
    })

    const params = buildClipExportParams(sampleClips[0]!, {
      aspect: '9:16',
      focusX: 0.6,
      inSec: 14,
      outSec: 24,
    })
    expect(params).toMatchObject({
      inputs: ['/clips/buzzer-beater.mp4'],
      output: '/clips/buzzer-beater.9x16.mp4',
      preset: 'social_9x16',
      startSec: 14,
      durationSec: 10,
    })

    const replay = buildMamReplayPayload(sampleClips[0]!, 14, 24, 0.5)
    expect(replay).toMatchObject({
      title: '绝杀三分回放',
      path: 'cam1',
      startMs: 14000,
      durationSec: 10,
      speed: 0.5,
      addedBy: 'MAM',
    })
  })

  it('downsamples PCM waveforms and builds deterministic fallback envelopes', () => {
    const samples = Array.from({ length: 160 }, (_, i) => (i < 80 ? 0.5 : 1.0))
    const bins = downsampleWaveform(samples, 16)
    expect(bins).toHaveLength(16)
    expect(bins[0]).toBeCloseTo(0.5, 2)
    expect(bins[15]).toBeCloseTo(1.0, 2)

    const synthA = buildSyntheticWaveform('clip-1', 32)
    const synthB = buildSyntheticWaveform('clip-1', 32)
    expect(synthA).toEqual(synthB)
    expect(synthA).toHaveLength(32)
  })
})
