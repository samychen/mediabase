// Host-side offline open-source ASR adapter for whisper.cpp CLI and FunASR WebSocket.
// Builds standardized offline CLI invocations, probes installed binaries, and executes
// offline FFmpeg 16kHz PCM extraction + whisper-cli transcription without external npm deps.

import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type OfflineAsrEngine = 'whisper.cpp' | 'funasr'

export interface WhisperCliOptions {
  binaryPath?: string
  modelPath: string
  language?: string
  threads?: number
  outputFormat?: 'srt' | 'vtt' | 'json'
  outputPrefix?: string
}

export interface FunAsrServerConfig {
  wsUrl: string
  mode: '2pass' | 'online' | 'offline'
  chunkSize: [number, number, number]
  itn: boolean
}

export interface TranscribedCue {
  startSec: number
  endSec: number
  text: string
}

export interface AsrCapabilities {
  ffmpegBinary: string | null
  whisperBinary: string | null
  defaultFunAsrWsUrl: string
}

export const DEFAULT_FUNASR_CONFIG: FunAsrServerConfig = {
  wsUrl: 'ws://127.0.0.1:10095',
  mode: '2pass',
  chunkSize: [5, 10, 5],
  itn: true,
}

function findFirstExisting(candidates: readonly string[]): string | null {
  for (const c of candidates) {
    if (c && existsSync(c)) return c
  }
  return null
}

export function probeAsrCapabilities(): AsrCapabilities {
  const ffmpegBinary = findFirstExisting([
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg',
  ])
  const whisperBinary = findFirstExisting([
    process.env.WHISPER_CLI_BIN ?? '',
    '/opt/homebrew/bin/whisper-cli',
    '/usr/local/bin/whisper-cli',
    '/usr/bin/whisper-cli',
    '/opt/homebrew/bin/whisper-cpp',
  ])
  return {
    ffmpegBinary,
    whisperBinary,
    defaultFunAsrWsUrl: process.env.FUNASR_WS_URL || DEFAULT_FUNASR_CONFIG.wsUrl,
  }
}

/**
 * Builds deterministic CLI arguments for offline `whisper.cpp` (`whisper-cli`)
 * so the host engine can transcribe recorded MediaMTX segments into SRT/VTT/JSON.
 */
export function buildWhisperCliArgs(
  inputAudioPath: string,
  opts: WhisperCliOptions,
): { command: string; args: string[] } {
  const command = (opts.binaryPath ?? 'whisper-cli').trim() || 'whisper-cli'
  const args: string[] = ['-m', opts.modelPath, '-f', inputAudioPath]
  if (opts.language) args.push('-l', opts.language)
  if (typeof opts.threads === 'number' && opts.threads > 0) {
    args.push('-t', String(Math.floor(opts.threads)))
  }
  const fmt = opts.outputFormat ?? 'json'
  if (fmt === 'srt') args.push('-osrt')
  else if (fmt === 'vtt') args.push('-ovtt')
  else args.push('-oj')
  if (opts.outputPrefix) args.push('-of', opts.outputPrefix)
  return { command, args }
}

/**
 * Builds the standard FFmpeg command arguments to extract 16 kHz mono PCM WAV
 * required by both whisper.cpp and FunASR offline models.
 */
export function buildAsrAudioExtractArgs(
  inputMediaPath: string,
  outputWavPath: string,
): string[] {
  return [
    '-y',
    '-i',
    inputMediaPath,
    '-vn',
    '-acodec',
    'pcm_s16le',
    '-ar',
    '16000',
    '-ac',
    '1',
    outputWavPath,
  ]
}

/**
 * Parses `whisper-cli -oj` JSON output (`transcription: [{ offsets: { from, to }, text }]`
 * or `segments: [{ start, end, text }]`) into normalized cues.
 */
export function parseWhisperCliJson(raw: unknown): TranscribedCue[] {
  if (!raw || typeof raw !== 'object') return []
  const rec = raw as {
    transcription?: Array<{
      offsets?: { from?: number; to?: number }
      text?: string
    }>
    segments?: Array<{ start?: number; end?: number; text?: string }>
  }
  if (Array.isArray(rec.transcription)) {
    const out: TranscribedCue[] = []
    for (const seg of rec.transcription) {
      const text = (seg.text ?? '').trim()
      if (!text) continue
      const fromMs = Number(seg.offsets?.from ?? 0)
      const toMs = Number(seg.offsets?.to ?? fromMs + 2000)
      out.push({
        startSec: Number((Math.max(0, fromMs) / 1000).toFixed(2)),
        endSec: Number((Math.max(fromMs + 200, toMs) / 1000).toFixed(2)),
        text,
      })
    }
    return out
  }
  if (Array.isArray(rec.segments)) {
    const out: TranscribedCue[] = []
    for (const seg of rec.segments) {
      const text = (seg.text ?? '').trim()
      if (!text) continue
      const startSec = Math.max(0, Number(seg.start) || 0)
      const endSec = Math.max(startSec + 0.2, Number(seg.end) || startSec + 2)
      out.push({
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        text,
      })
    }
    return out
  }
  return []
}

function runExecFile(cmd: string, args: string[], timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message || err).trim().slice(0, 400)
        reject(new Error(`${cmd} failed: ${detail}`))
        return
      }
      resolve(String(stdout))
    })
  })
}

/**
 * Extracts 16 kHz mono WAV from `inputMediaPath` via FFmpeg and runs local
 * `whisper-cli` offline transcription, returning normalized timestamped cues.
 */
export async function transcribeWithWhisperCli(
  inputMediaPath: string,
  opts: WhisperCliOptions,
): Promise<{ cues: TranscribedCue[]; elapsedMs: number }> {
  const startedAt = Date.now()
  const caps = probeAsrCapabilities()
  const ffmpegBin = caps.ffmpegBinary ?? 'ffmpeg'
  const whisperBin = (opts.binaryPath ?? '').trim() || caps.whisperBinary || 'whisper-cli'
  const workDir = await mkdtemp(join(tmpdir(), 'xmedia-asr-'))
  try {
    const wavPath = join(workDir, 'audio-16k.wav')
    const outPrefix = join(workDir, 'transcript')
    await runExecFile(ffmpegBin, buildAsrAudioExtractArgs(inputMediaPath, wavPath))
    const { command, args } = buildWhisperCliArgs(wavPath, {
      ...opts,
      binaryPath: whisperBin,
      outputFormat: 'json',
      outputPrefix: outPrefix,
    })
    await runExecFile(command, args)
    const jsonText = await readFile(`${outPrefix}.json`, 'utf8')
    const cues = parseWhisperCliJson(JSON.parse(jsonText))
    return { cues, elapsedMs: Date.now() - startedAt }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
