import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COMPOSE_VERBS, VERB } from '../packages/host/engine/src/protocol.ts'
import {
  DEFAULT_ESPORTS_OVERLAY_DATA,
  OVERLAY_TEMPLATES,
  mergeEsportsOverlayData,
  renderOgrafHostHtml,
} from '../packages/host/engine/src/overlay-templates.ts'
import {
  DEFAULT_OVERLAY_CONFIG,
  adjustOverlayScore,
  buildOverlayDataPayload,
  normalizeOverlayConfig,
  resetOverlayScores,
  resolveOverlayUrl,
  swapOverlaySides,
} from '../apps/web/src/plugins/lib/overlay-state.ts'

describe('compose protocol & EBU OGraf v1 live overlay', () => {
  it('registers compose.* verbs in contract.json while keeping protocolVersion 1', () => {
    const contractPath = resolve(import.meta.dirname, '../protocol/contract.json')
    const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as {
      protocolVersion: number
      verbs: Record<string, { request: string[]; response: string[] }>
    }
    expect(contract.protocolVersion).toBe(1)
    expect(COMPOSE_VERBS).toEqual({
      START: VERB.COMPOSE_START,
      OVERLAY: VERB.COMPOSE_OVERLAY,
      STATUS: VERB.COMPOSE_STATUS,
      STOP: VERB.COMPOSE_STOP,
    })
    expect(contract.verbs['compose.start']?.request).toEqual([
      'jobId', 'input', 'overlayUrl', 'output', 'format', 'optionsJson',
    ])
    expect(contract.verbs['compose.overlay']?.request).toEqual([
      'jobId', 'command', 'payloadJson',
    ])
    expect(contract.verbs['compose.status']?.request).toEqual(['jobId'])
    expect(contract.verbs['compose.stop']?.request).toEqual(['jobId'])
  })

  it('renders transparent OGraf host HTML with hollow viewport and escapes inline JSON', () => {
    expect(OVERLAY_TEMPLATES.length).toBeGreaterThan(0)
    expect(OVERLAY_TEMPLATES[0]?.standard).toBe('ograf-v1')

    const merged = mergeEsportsOverlayData(DEFAULT_ESPORTS_OVERLAY_DATA, {
      blueScore: 2,
      redScore: -3,
      bluePlayer: 'PLAYER_A',
      visible: false,
      theme: 'minimal-dark',
    })
    expect(merged.blueScore).toBe(2)
    expect(merged.redScore).toBe(0)
    expect(merged.bluePlayer).toBe('PLAYER_A')
    expect(merged.visible).toBe(false)
    expect(merged.theme).toBe('minimal-dark')

    const html = renderOgrafHostHtml({
      initialData: {
        ...DEFAULT_ESPORTS_OVERLAY_DATA,
        blueTeam: '<ALPHA&BETA>',
      },
    })
    expect(html).toContain('background: transparent !important')
    expect(html).toContain('hollow-viewport')
    expect(html).toContain('async playAction()')
    expect(html).toContain('async updateAction(params)')
    expect(html).toContain('async stopAction()')
    expect(html).not.toContain('<ALPHA&BETA>')
    expect(html).toContain('\\u003cALPHA\\u0026BETA\\u003e')
  })

  it('manages overlay scores, side swaps, resets, and builtin/external URL resolution', () => {
    let cfg = normalizeOverlayConfig({
      enabled: true,
      blueTeam: 'ALPHA',
      blueTag: 'ALP',
      bluePlayer: 'P1',
      blueScore: 1,
      redTeam: 'OMEGA',
      redTag: 'OMG',
      redPlayer: 'P2',
      redScore: 0,
    })
    cfg = adjustOverlayScore(cfg, 'blue', 1)
    cfg = adjustOverlayScore(cfg, 'red', -5)
    expect(cfg.blueScore).toBe(2)
    expect(cfg.redScore).toBe(0)

    const swapped = swapOverlaySides(cfg)
    expect(swapped.blueTeam).toBe('OMEGA')
    expect(swapped.blueScore).toBe(0)
    expect(swapped.redTeam).toBe('ALPHA')
    expect(swapped.redScore).toBe(2)

    const reset = resetOverlayScores(swapped)
    expect(reset.blueScore).toBe(0)
    expect(reset.redScore).toBe(0)

    const builtin = resolveOverlayUrl(
      { ...DEFAULT_OVERLAY_CONFIG, mode: 'builtin-ograf' },
      'http://studio.local/',
    )
    expect(builtin).toBe('http://studio.local/api/overlay/ograf-host')

    const external = resolveOverlayUrl(
      { ...DEFAULT_OVERLAY_CONFIG, mode: 'external-url', externalUrl: '  /custom/overlay.html  ' },
      'http://studio.local',
    )
    expect(external).toBe('/custom/overlay.html')

    const payload = buildOverlayDataPayload(DEFAULT_OVERLAY_CONFIG)
    expect(payload.blueTeam).toBe(DEFAULT_OVERLAY_CONFIG.blueTeam)
    expect(payload.visible).toBe(true)
  })
})
