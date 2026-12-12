// Host-side offline open-source ASR adapter for whisper.cpp CLI and FunASR WebSocket.
// Builds standardized offline CLI invocations and protocol configs without external npm deps.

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

export const DEFAULT_FUNASR_CONFIG: FunAsrServerConfig = {
  wsUrl: 'ws://127.0.0.1:10095',
  mode: '2pass',
  chunkSize: [5, 10, 5],
  itn: true,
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
