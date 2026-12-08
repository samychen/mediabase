import { describe, expect, it } from 'vitest'
import {
  buildVisionObservationMessage,
  extractToolImagesForVision,
  isVisionUnsupportedError,
  shouldAttachVisionImages,
  stripVisionMessages,
  supportsVisionModel,
} from '../../../packages/host/agent/src/vision.ts'

const SAMPLE_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('vision model detection', () => {
  it('recognizes vision-capable model families and excludes text-only models', () => {
    expect(supportsVisionModel('gpt-4o-mini')).toBe(true)
    expect(supportsVisionModel('claude-sonnet-4-5')).toBe(true)
    expect(supportsVisionModel('gemini-2.5-pro')).toBe(true)
    expect(supportsVisionModel('qwen2.5-vl-72b-instruct')).toBe(true)
    expect(supportsVisionModel('glm-4.5v')).toBe(true)
    expect(supportsVisionModel('hy4-flash')).toBe(true)

    expect(supportsVisionModel('deepseek-chat')).toBe(false)
    expect(supportsVisionModel('deepseek-reasoner')).toBe(false)
    expect(supportsVisionModel('qwen2.5:14b')).toBe(false)
    expect(supportsVisionModel('')).toBe(false)
  })

  it('respects explicit on/off overrides over auto detection', () => {
    expect(shouldAttachVisionImages('deepseek-chat', 'auto')).toBe(false)
    expect(shouldAttachVisionImages('deepseek-chat', 'on')).toBe(true)
    expect(shouldAttachVisionImages('gpt-4o', 'off')).toBe(false)
    expect(shouldAttachVisionImages('gpt-4o', undefined)).toBe(true)
  })
})

describe('extractToolImagesForVision & multimodal message building', () => {
  it('extracts MCP image blocks and screenshot fields while deduplicating', () => {
    const result = {
      content: [
        { type: 'text', text: 'desktop screenshot' },
        { type: 'image', mimeType: 'image/png', data: SAMPLE_PNG_B64 },
      ],
      screenshot: `data:image/png;base64,${SAMPLE_PNG_B64}`,
    }
    const imgs = extractToolImagesForVision(result)
    expect(imgs).toHaveLength(1)
    expect(imgs[0]?.mimeType).toBe('image/png')
    expect(imgs[0]?.url).toBe(`data:image/png;base64,${SAMPLE_PNG_B64}`)

    const obs = buildVisionObservationMessage(['cua.get_desktop_state'], imgs)
    expect(obs.role).toBe('user')
    expect(obs.content).toHaveLength(2)
    expect(obs.content[1]).toEqual({
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${SAMPLE_PNG_B64}`, detail: 'auto' },
    })
  })

  it('detects unsupported vision errors and downgrades messages cleanly', () => {
    expect(isVisionUnsupportedError(400, 'invalid request: image_url is not supported')).toBe(true)
    expect(isVisionUnsupportedError(422, 'content must be a string')).toBe(true)
    expect(isVisionUnsupportedError(500, 'image_url error')).toBe(false)

    const imgs = extractToolImagesForVision({ screenshot: SAMPLE_PNG_B64 })
    const obs = buildVisionObservationMessage(['cua.screenshot'], imgs)
    const downgraded = stripVisionMessages([{ role: 'user', content: 'hi' }, obs])
    expect(downgraded[0]?.content).toBe('hi')
    expect(typeof downgraded[1]?.content).toBe('string')
    expect(String(downgraded[1]?.content)).toContain('自动降级为纯文本模式')
  })
})
