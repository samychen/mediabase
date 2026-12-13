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

describe('Native xmedia-kit ASR audio extraction routing & fallback', () => {
  it('routes FunAsrBridgeManager lifecycle and exposes engine field in status', async () => {
    const startedCalls: Array<{ input: string; opts: Record<string, unknown> }> = []
    const stoppedIds: string[] = []
    const fakeXmedia = {
      engineState: () => ({ running: true, pid: 7788 }),
      publishStart: async (input: string, opts?: Record<string, unknown>) => {
        startedCalls.push({ input, opts: opts ?? {} })
        return { jobId: String(opts?.jobId ?? 'asr-pcm-1'), running: true, done: false, ok: false, error: '' }
      },
      publishStop: async (opts?: { jobId?: string }) => {
        if (opts?.jobId) stoppedIds.push(opts.jobId)
        return { running: false, done: true, ok: true }
      },
      publishStatus: async () => ({ running: false, done: true, ok: true, error: '' }),
    }
    const bridge = new FunAsrBridgeManager(() => undefined, () => fakeXmedia)
    const initial = bridge.getStatus()
    expect(initial.running).toBe(false)
    expect(initial.engine).toBeNull()

    const afterStop = await bridge.stop()
    expect(afterStop.running).toBe(false)
    expect(stoppedIds).toHaveLength(0)
    expect(startedCalls).toHaveLength(0)
  })

  it('routes offline whisper WAV extraction through native xmedia-kit when running', async () => {
    const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { transcribeWithWhisperCli } = await import('../packages/host/mtx-bridge/src/asr-adapter.ts')

    const dir = mkdtempSync(join(tmpdir(), 'xmedia-whisper-stub-'))
    const stubBin = join(dir, 'fake-whisper.sh')
    writeFileSync(
      stubBin,
      '#!/bin/sh\nOUT=""\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = "-of" ]; then OUT="$2"; shift 2; else shift 1; fi\ndone\nprintf \'{"transcription":[{"offsets":{"from":1000,"to":3500},"text":"原生引擎抽音测试"}]}\' > "${OUT}.json"\n',
      'utf8',
    )
    chmodSync(stubBin, 0o755)

    const calls: Array<{ input: string; opts: Record<string, unknown> }> = []
    let statusPolls = 0
    const fakeXmedia = {
      engineState: () => ({ running: true, pid: 9001 }),
      publishStart: async (input: string, opts?: Record<string, unknown>) => {
        calls.push({ input, opts: opts ?? {} })
        return { jobId: String(opts?.jobId ?? 'asr-wav-1'), running: true, done: false, ok: false, error: '' }
      },
      publishStop: async () => ({ running: false, done: true, ok: true }),
      publishStatus: async () => {
        statusPolls += 1
        return { running: false, done: true, ok: true, error: '' }
      },
    }

    try {
      const res = await transcribeWithWhisperCli('/tmp/match.mp4', {
        modelPath: '/tmp/ggml-base.bin',
        binaryPath: stubBin,
        language: 'zh',
        xmedia: fakeXmedia,
      })
      expect(res.engine).toBe('xmedia-kit')
      expect(res.cues).toEqual([{ startSec: 1, endSec: 3.5, text: '原生引擎抽音测试' }])
      expect(statusPolls).toBeGreaterThanOrEqual(1)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.input).toBe('/tmp/match.mp4')
      expect(calls[0]?.opts).toMatchObject({
        format: 'wav',
        videoCodec: 'none',
        audioCodec: 'pcm_s16le',
        realtime: false,
        audioExtract: true,
        audioSampleRate: 16000,
        audioChannels: 1,
        pcmStream: false,
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

