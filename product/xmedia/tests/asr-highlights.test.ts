import { describe, expect, it } from 'vitest'
import {
  FunAsrBridgeManager,
  buildAsrAudioExtractArgs,
  buildFunAsrPcmPipeArgs,
  buildWhisperCliArgs,
  parseWhisperCliJson,
} from '../packages/host/mtx-bridge/src/asr-adapter.ts'
import { resolveFfmpegBinary } from '../packages/host/mtx-bridge/src/ffmpeg-proc.ts'
import {
  DEFAULT_HIGHLIGHT_RULE,
  buildFunAsrStartMessage,
  buildReplayPlaylistPayload,
  detectHighlightFromAudioPeak,
  detectHighlightFromCue,
  exportSubtitlesSrt,
  exportSubtitlesVtt,
  formatSrtTimestamp,
  formatVttTimestamp,
  parseFunAsrMessage,
  parseWhisperCppResponse,
  type SubtitleCue,
} from '../apps/web/src/plugins/lib/asr-core.ts'

describe('Live ASR subtitle formatting (SRT / WebVTT) & FunASR / whisper.cpp parsers', () => {
  it('formats standard SRT and WebVTT timestamps and documents accurately', () => {
    expect(formatSrtTimestamp(65.432)).toBe('00:01:05,432')
    expect(formatVttTimestamp(3661.05)).toBe('01:01:01.050')

    const cues: SubtitleCue[] = [
      { id: '1', startSec: 1.2, endSec: 4.5, text: '欢迎来到总决赛现场', provider: 'funasr-ws', isFinal: true },
      { id: '2', startSec: 10, endSec: 13.5, text: '压哨三分命中！', speaker: '解说A', provider: 'whisper-http', isFinal: true },
    ]
    const srt = exportSubtitlesSrt(cues)
    expect(srt).toContain('1\n00:00:01,200 --> 00:00:04,500\n欢迎来到总决赛现场')
    expect(srt).toContain('2\n00:00:10,000 --> 00:00:13,500\n[解说A] 压哨三分命中！')

    const vtt = exportSubtitlesVtt(cues)
    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true)
    expect(vtt).toContain('00:00:10.000 --> 00:00:13.500\n<v 解说A>压哨三分命中！')
  })

  it('builds FunASR 2pass start payloads and parses FunASR & whisper.cpp responses', () => {
    const start = buildFunAsrStartMessage({ wavName: 'cam1', hotwords: { 绝杀: 20 } })
    expect(start.mode).toBe('2pass')
    expect(start.wav_name).toBe('cam1')
    expect(String(start.hotwords)).toContain('绝杀')

    const funCue = parseFunAsrMessage(
      JSON.stringify({
        text: '漂亮！直接破门得分！',
        mode: '2pass-offline',
        is_final: true,
        stamp_sents: [{ start: 1000, end: 3200, text_seg: '漂亮' }],
      }),
      20,
    )
    expect(funCue?.startSec).toBe(21)
    expect(funCue?.endSec).toBe(23.2)
    expect(funCue?.isFinal).toBe(true)

    const whisperCues = parseWhisperCppResponse(
      { segments: [{ start: 0.5, end: 2.8, text: 'What a clutch goal!' }] },
      100,
    )
    expect(whisperCues).toHaveLength(1)
    expect(whisperCues[0]?.startSec).toBe(100.5)
    expect(whisperCues[0]?.text).toBe('What a clutch goal!')
  })

  it('builds offline whisper.cpp CLI, 16kHz PCM extraction args, and parses whisper-cli JSON', () => {
    const cli = buildWhisperCliArgs('/tmp/seg.wav', {
      modelPath: '/models/ggml-base.bin',
      language: 'zh',
      threads: 4,
      outputFormat: 'srt',
      outputPrefix: '/tmp/seg',
    })
    expect(cli.command).toBe('whisper-cli')
    expect(cli.args).toEqual([
      '-m', '/models/ggml-base.bin',
      '-f', '/tmp/seg.wav',
      '-l', 'zh',
      '-t', '4',
      '-osrt',
      '-of', '/tmp/seg',
    ])

    const ff = buildAsrAudioExtractArgs('/tmp/in.mp4', '/tmp/out.wav')
    expect(ff).toContain('pcm_s16le')
    expect(ff).toContain('16000')

    const pcmPipe = buildFunAsrPcmPipeArgs('rtsp://127.0.0.1:8554/cam1')
    expect(pcmPipe).toContain('-rtsp_transport')
    expect(pcmPipe).toContain('tcp')
    expect(pcmPipe).toContain('s16le')
    expect(pcmPipe).toContain('16000')
    expect(pcmPipe[pcmPipe.length - 1]).toBe('pipe:1')

    const bridge = new FunAsrBridgeManager(() => undefined)
    expect(bridge.getStatus().running).toBe(false)
    expect(resolveFfmpegBinary()).toBeTruthy()

    const parsed = parseWhisperCliJson({
      transcription: [
        { offsets: { from: 1500, to: 4250 }, text: '  绝杀命中！ ' },
        { offsets: { from: 5000, to: 6000 }, text: '   ' },
      ],
    })
    expect(parsed).toEqual([{ startSec: 1.5, endSec: 4.25, text: '绝杀命中！' }])
  })
})

describe('AI Auto-Highlights detector & slow-mo replay playlist payload', () => {
  it('detects keyword, combined keyword+peak, and standalone audio peak highlights with cooldown', () => {
    const cue1: SubtitleCue = {
      id: 'c1',
      startSec: 50,
      endSec: 53,
      text: '太精彩了，压哨绝杀！',
      provider: 'funasr-ws',
      isFinal: true,
    }
    const hl1 = detectHighlightFromCue(cue1, DEFAULT_HIGHLIGHT_RULE, [], -5.2)
    expect(hl1).not.toBeNull()
    expect(hl1?.trigger).toBe('combined')
    expect(hl1?.startSec).toBe(44)
    expect(hl1?.endSec).toBe(54)

    const cueTooClose: SubtitleCue = { ...cue1, id: 'c2', startSec: 54 }
    expect(detectHighlightFromCue(cueTooClose, DEFAULT_HIGHLIGHT_RULE, [hl1!])).toBeNull()

    const hlPeak = detectHighlightFromAudioPeak(-4.5, 70, DEFAULT_HIGHLIGHT_RULE, [hl1!])
    expect(hlPeak?.trigger).toBe('audio-peak')
    expect(hlPeak?.startSec).toBe(64)
    expect(hlPeak?.endSec).toBe(74)

    expect(detectHighlightFromAudioPeak(-18, 90, DEFAULT_HIGHLIGHT_RULE, [hl1!])).toBeNull()

    const payload = buildReplayPlaylistPayload(hl1!, 'cam2', 0.5)
    expect(payload).toMatchObject({
      path: 'cam2',
      startMs: 44000,
      durationSec: 10,
      speed: 0.5,
      addedBy: 'AI-ASR',
    })
  })
})
