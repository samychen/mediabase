import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deriveOutputPath, diagnoseLiveError } from '../apps/web/src/plugins/lib/live-diagnose.ts'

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
