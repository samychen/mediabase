import { describe, expect, it } from 'vitest'
import {
  OBS_OP,
  buildObsIdentify,
  buildObsRequest,
  buildVisionFilterComplex,
  buildXfadeFilter,
  createInitialMixerState,
  cutDirectlyToProgram,
  cutToReplay,
  parseObsMessage,
  resolveCompositeInputs,
  returnFromReplay,
  selectPreview,
  syncMixerSources,
  takePreviewToProgram,
} from '../apps/web/src/plugins/lib/mixer-core.ts'
import { buildVisionCompositeArgs } from '../packages/host/mtx-bridge/src/vision-composite.ts'
import {
  classifyLoudnessZone,
  computeMomentaryLufs,
  computeRmsDb,
  computeTruePeakDbtp,
  createDefaultAudioStrips,
  formatDb,
  formatLufs,
  gainDbToLinear,
  resolveEffectiveChannelGain,
} from '../apps/web/src/plugins/lib/audio-lufs.ts'

describe('vision mixer state, FFmpeg filter_complex & OBS v5 protocol', () => {
  it('switches PVW/PGM cleanly and supports one-click slow-mo replay cut and return', () => {
    let st = createInitialMixerState([
      { name: 'cam1', ready: true, readers: 2 },
      { name: 'cam2', ready: true, readers: 0 },
      { name: 'pgm-replay', ready: true, readers: 1 },
    ])
    expect(st.pgmPath).toBe('cam1')
    expect(st.pvwPath).toBe('cam2')

    st = takePreviewToProgram(st)
    expect(st.pgmPath).toBe('cam2')
    expect(st.pvwPath).toBe('cam1')

    st = cutToReplay(st, 'pgm-replay')
    expect(st.inReplay).toBe(true)
    expect(st.pgmPath).toBe('pgm-replay')
    expect(st.prevPgmPath).toBe('cam2')

    st = returnFromReplay(st)
    expect(st.inReplay).toBe(false)
    expect(st.pgmPath).toBe('cam2')

    st = selectPreview(st, 'cam1')
    expect(st.pvwPath).toBe('cam1')

    st = cutDirectlyToProgram(st, 'cam1')
    expect(st.pgmPath).toBe('cam1')

    st = syncMixerSources(st, [
      { name: 'cam1', ready: true, readers: 3 },
      { name: 'cam3', ready: true, readers: 0 },
    ])
    expect(st.pgmPath).toBe('cam1')
    expect(st.sources.map((s) => s.path)).toEqual(['cam1', 'cam3'])
  })

  it('builds valid FFmpeg filter_complex graphs for single, PiP, split-2, quad-4 and xfade', () => {
    expect(buildVisionFilterComplex('single', 1920, 1080)).toContain('scale=1920:1080')
    expect(buildVisionFilterComplex('pip-br', 1920, 1080)).toContain('overlay=W-w-28:H-h-28')
    expect(buildVisionFilterComplex('pip-tl', 1280, 720, { marginPx: 16 })).toContain('overlay=16:16')
    expect(buildVisionFilterComplex('split-2', 1920, 1080)).toContain('hstack=inputs=2[vout]')
    expect(buildVisionFilterComplex('quad-4', 1920, 1080)).toContain('xstack=inputs=4')
    expect(buildXfadeFilter('dissolve', 0.5, 1.2)).toContain(
      'xfade=transition=dissolve:duration=0.50:offset=1.20',
    )

    const multi = createInitialMixerState([
      { name: 'cam1', ready: true, readers: 0 },
      { name: 'cam2', ready: true, readers: 0 },
      { name: 'cam3', ready: true, readers: 0 },
      { name: 'cam4', ready: true, readers: 0 },
    ])
    expect(resolveCompositeInputs({ ...multi, layout: 'single' })).toEqual(['cam1'])
    expect(resolveCompositeInputs({ ...multi, layout: 'pip-br' })).toEqual(['cam1', 'cam2'])
    expect(resolveCompositeInputs({ ...multi, layout: 'quad-4' })).toEqual(['cam1', 'cam2', 'cam3', 'cam4'])

    const ffArgs = buildVisionCompositeArgs({
      inputUrls: ['rtsp://127.0.0.1:8554/cam1', 'rtsp://127.0.0.1:8554/cam2'],
      filterComplex: buildVisionFilterComplex('pip-br', 1920, 1080),
      rtmpUrl: 'rtmp://127.0.0.1:1935/pgm-live',
      fps: 30,
      videoBitrateKbps: 4500,
    })
    expect(ffArgs.filter((a) => a === '-i')).toHaveLength(2)
    expect(ffArgs).toContain('-rtsp_transport')
    expect(ffArgs).toContain('[vout]')
    expect(ffArgs).toContain('-an')
    expect(ffArgs[ffArgs.length - 1]).toBe('rtmp://127.0.0.1:1935/pgm-live')

    const ffArgsWithAudio = buildVisionCompositeArgs({
      inputUrls: ['rtsp://127.0.0.1:8554/cam1'],
      filterComplex: buildVisionFilterComplex('single', 1920, 1080),
      rtmpUrl: 'rtmp://127.0.0.1:1935/pgm-live',
      includeAudio: true,
    })
    expect(ffArgsWithAudio).toContain('0:a?')
    expect(ffArgsWithAudio).toContain('aac')
    expect(ffArgsWithAudio).not.toContain('-an')
  })

  it('encodes and parses OBS WebSocket v5 envelopes safely', () => {
    const idEnv = buildObsIdentify('auth-token')
    expect(idEnv.op).toBe(OBS_OP.Identify)
    expect(idEnv.d.authentication).toBe('auth-token')

    const req = buildObsRequest('SetCurrentPreviewScene', { sceneName: 'CAM1' }, 'r1')
    expect(req.op).toBe(OBS_OP.Request)
    expect(parseObsMessage(JSON.stringify(req))?.d.requestType).toBe('SetCurrentPreviewScene')
    expect(parseObsMessage('invalid-json')).toBeNull()
  })
})

describe('broadcast audio mixer & EBU R128 LUFS DSP helpers', () => {
  it('computes RMS, LUFS loudness, True Peak dBTP, and classifies EBU R128 zones', () => {
    const fullScaleSine = Array.from({ length: 480 }, (_, i) => Math.sin((2 * Math.PI * i) / 48))
    const quietSine = fullScaleSine.map((v) => v * 0.05)

    const loudLufs = computeMomentaryLufs(fullScaleSine, fullScaleSine)
    const quietLufs = computeMomentaryLufs(quietSine, quietSine)
    expect(loudLufs).toBeGreaterThan(-5)
    expect(quietLufs).toBeLessThan(-20)
    expect(computeRmsDb(fullScaleSine)).toBeCloseTo(-3.01, 1)

    const peak = computeTruePeakDbtp(fullScaleSine)
    expect(peak).toBeGreaterThan(-0.5)
    expect(classifyLoudnessZone(-23, -3, 'ebu-r128')).toBe('ok')
    expect(classifyLoudnessZone(-20, -2, 'ebu-r128')).toBe('hot')
    expect(classifyLoudnessZone(-23, -0.2, 'ebu-r128')).toBe('clip')
    expect(classifyLoudnessZone(-40, -18, 'ebu-r128')).toBe('quiet')
    expect(classifyLoudnessZone(-14, -2, 'streaming')).toBe('ok')

    expect(formatDb(-60)).toBe('-∞ dB')
    expect(formatDb(3.5)).toBe('+3.5 dB')
    expect(formatLufs(-80)).toBe('-∞ LUFS')
    expect(formatLufs(-23.1)).toBe('-23.1 LUFS')
  })

  it('resolves Mute, Solo, and AFV (Audio-Follow-Video) effective channel gain', () => {
    const strips = createDefaultAudioStrips(['cam1', 'cam2', 'pgm-replay'])
    expect(resolveEffectiveChannelGain(strips[0]!, strips, 'cam1')).toBeCloseTo(gainDbToLinear(0), 5)
    expect(resolveEffectiveChannelGain(strips[1]!, strips, 'cam1')).toBe(0)
    expect(resolveEffectiveChannelGain(strips[2]!, strips, 'cam1')).toBeCloseTo(1, 5)

    strips[1]!.solo = true
    expect(resolveEffectiveChannelGain(strips[0]!, strips, 'cam1')).toBe(0)
    expect(resolveEffectiveChannelGain(strips[1]!, strips, 'cam2')).toBeCloseTo(1, 5)

    strips[1]!.muted = true
    expect(resolveEffectiveChannelGain(strips[1]!, strips, 'cam2')).toBe(0)
  })
})
