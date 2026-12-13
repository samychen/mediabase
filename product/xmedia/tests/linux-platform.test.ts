import { describe, expect, it } from 'vitest'
import {
  detectHwAccelFromProbe,
  parseFfmpegEncoders,
  selectOptimalVideoCodec,
} from '../packages/host/engine/src/hwaccel.js'
import { TRANSCODE_PRESETS } from '../apps/web/src/plugins/lib/monitor-helpers.js'
import { renderCustomMode } from '../apps/web/src/plugins/lib/live-settings.js'
import { DEFAULT_CONFIG } from '../apps/web/src/plugins/lib/live-config.js'

describe('Linux platform & NVENC hardware acceleration', () => {
  it('parses hardware encoders from ffmpeg -encoders output', () => {
    const sample = `
 Encoders:
 V..... libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10
 V....D h264_nvenc           NVIDIA NVENC H.264 encoder
 V....D hevc_nvenc           NVIDIA NVENC hevc encoder
 V....D h264_vaapi           H.264/AVC (VAAPI)
 V....D h264_qsv             H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (Intel Quick Sync Video acceleration)
 A..... aac                  AAC (Advanced Audio Coding)
`
    expect(parseFfmpegEncoders(sample)).toEqual([
      'h264_nvenc',
      'hevc_nvenc',
      'h264_vaapi',
      'h264_qsv',
    ])
  })

  it('prefers NVIDIA NVENC over QSV/VAAPI on Linux when GPU and encoders are present', () => {
    const caps = detectHwAccelFromProbe({
      platform: 'linux',
      arch: 'x64',
      ffmpegEncoders: ['h264_nvenc', 'hevc_nvenc', 'h264_qsv', 'h264_vaapi'],
      hasNvidiaDevice: true,
      nvidiaGpuName: 'NVIDIA RTX 4090',
      vaapiDevice: '/dev/dri/renderD128',
      env: {},
    })
    expect(caps.vendor).toBe('nvidia')
    expect(caps.nvenc).toBe(true)
    expect(caps.cuda).toBe(true)
    expect(caps.preferredH264).toBe('h264_nvenc')
    expect(caps.preferredHevc).toBe('hevc_nvenc')
    expect(caps.nvidiaGpu).toBe('NVIDIA RTX 4090')
  })

  it('honors XMEDIA_HW_ENCODER=vaapi on Linux even when NVENC is available', () => {
    const caps = detectHwAccelFromProbe({
      platform: 'linux',
      arch: 'x64',
      ffmpegEncoders: ['h264_nvenc', 'h264_vaapi', 'hevc_vaapi'],
      hasNvidiaDevice: true,
      vaapiDevice: '/dev/dri/renderD128',
      env: { XMEDIA_HW_ENCODER: 'vaapi' },
    })
    expect(caps.vendor).toBe('vaapi')
    expect(caps.vaapi).toBe(true)
    expect(caps.preferredH264).toBe('h264_vaapi')
    expect(caps.preferredHevc).toBe('hevc_vaapi')
  })

  it('falls back to Intel QSV and then VAAPI on Linux without NVIDIA GPU', () => {
    const qsvCaps = detectHwAccelFromProbe({
      platform: 'linux',
      arch: 'x64',
      ffmpegEncoders: ['h264_qsv', 'hevc_qsv', 'h264_vaapi'],
      hasNvidiaDevice: false,
      vaapiDevice: '/dev/dri/renderD128',
      env: {},
    })
    expect(qsvCaps.vendor).toBe('intel')
    expect(qsvCaps.qsv).toBe(true)
    expect(qsvCaps.preferredH264).toBe('h264_qsv')

    const vaapiCaps = detectHwAccelFromProbe({
      platform: 'linux',
      arch: 'x64',
      ffmpegEncoders: ['h264_vaapi', 'hevc_vaapi'],
      hasNvidiaDevice: false,
      vaapiDevice: '/dev/dri/renderD128',
      env: {},
    })
    expect(vaapiCaps.vendor).toBe('vaapi')
    expect(vaapiCaps.vaapi).toBe(true)
    expect(vaapiCaps.preferredH264).toBe('h264_vaapi')
  })

  it('honors XMEDIA_FORCE_SW_ENCODE=1 and XMEDIA_HW_ENCODER=none', () => {
    const forcedSw = detectHwAccelFromProbe({
      platform: 'linux',
      arch: 'x64',
      ffmpegEncoders: ['h264_nvenc', 'hevc_nvenc'],
      hasNvidiaDevice: true,
      env: { XMEDIA_FORCE_SW_ENCODE: '1' },
    })
    expect(forcedSw.vendor).toBe('none')
    expect(forcedSw.nvenc).toBe(false)
    expect(forcedSw.forceSoftware).toBe(true)
    expect(forcedSw.preferredH264).toBe('libx264')
    expect(forcedSw.preferredHevc).toBe('libx265')

    const disabledHw = detectHwAccelFromProbe({
      platform: 'linux',
      arch: 'x64',
      ffmpegEncoders: ['h264_nvenc'],
      hasNvidiaDevice: true,
      env: { XMEDIA_HW_ENCODER: 'none' },
    })
    expect(disabledHw.vendor).toBe('none')
    expect(disabledHw.preferredH264).toBe('libx264')
  })

  it('falls back to software on headless Linux with no GPU devices', () => {
    const caps = detectHwAccelFromProbe({
      platform: 'linux',
      arch: 'x64',
      ffmpegEncoders: ['h264_nvenc', 'h264_vaapi'],
      hasNvidiaDevice: false,
      vaapiDevice: null,
      env: {},
    })
    expect(caps.vendor).toBe('none')
    expect(caps.nvenc).toBe(false)
    expect(caps.vaapi).toBe(false)
    expect(caps.preferredH264).toBe('libx264')
  })

  it('detects Apple VideoToolbox on macOS', () => {
    const caps = detectHwAccelFromProbe({
      platform: 'darwin',
      arch: 'arm64',
      ffmpegEncoders: ['h264_videotoolbox', 'hevc_videotoolbox'],
      env: {},
    })
    expect(caps.vendor).toBe('apple')
    expect(caps.videotoolbox).toBe(true)
    expect(caps.preferredH264).toBe('h264_videotoolbox')
    expect(caps.preferredHevc).toBe('hevc_videotoolbox')
  })

  it('selects optimal video codec respecting explicit override, env, and detected HW', () => {
    const nvCaps = detectHwAccelFromProbe({
      platform: 'linux',
      arch: 'x64',
      ffmpegEncoders: ['h264_nvenc', 'hevc_nvenc'],
      hasNvidiaDevice: true,
      env: {},
    })
    expect(selectOptimalVideoCodec(nvCaps, undefined, {})).toBe('h264_nvenc')
    expect(selectOptimalVideoCodec(nvCaps, 'auto', {})).toBe('h264_nvenc')
    expect(selectOptimalVideoCodec(nvCaps, 'hevc_nvenc', {})).toBe('hevc_nvenc')
    expect(selectOptimalVideoCodec(nvCaps, undefined, { XMEDIA_LIVE_VCODEC: 'libx264' })).toBe('libx264')
  })

  it('exposes NVIDIA NVENC and Linux VAAPI presets in Web UI', () => {
    const ids = TRANSCODE_PRESETS.map((p) => p.id)
    expect(ids).toContain('nvenc-h264')
    expect(ids).toContain('nvenc-hevc')
    expect(ids).toContain('vaapi-h264')
    expect(TRANSCODE_PRESETS.find((p) => p.id === 'nvenc-h264')?.videoCodec).toBe('h264_nvenc')
    expect(TRANSCODE_PRESETS.find((p) => p.id === 'nvenc-hevc')?.videoCodec).toBe('hevc_nvenc')
    expect(TRANSCODE_PRESETS.find((p) => p.id === 'vaapi-h264')?.videoCodec).toBe('h264_vaapi')

    const customHtml = renderCustomMode(DEFAULT_CONFIG)
    expect(customHtml).toContain('value="h264_nvenc"')
    expect(customHtml).toContain('value="hevc_nvenc"')
    expect(customHtml).toContain('value="h264_vaapi"')
    expect(customHtml).toContain('value="hevc_vaapi"')
    expect(customHtml).toContain('value="hevc_qsv"')
  })
})
