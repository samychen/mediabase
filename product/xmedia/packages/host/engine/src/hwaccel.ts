// Cross-platform hardware video acceleration detection & codec selection.
// Supports macOS VideoToolbox and Linux NVIDIA NVENC / CUDA, Intel QSV, and VAAPI
// with transparent fallback to CPU software encoders (libx264 / libx265).

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

export type HwAccelVendor = 'apple' | 'nvidia' | 'intel' | 'vaapi' | 'amd' | 'none'

export interface HwAccelCapabilities {
  platform: NodeJS.Platform
  arch: string
  vendor: HwAccelVendor
  encoders: string[]
  preferredH264: string
  preferredHevc: string
  nvenc: boolean
  cuda: boolean
  vaapi: boolean
  qsv: boolean
  videotoolbox: boolean
  vaapiDevice: string | null
  nvidiaGpu: string | null
  forceSoftware: boolean
}

export interface HwAccelProbeInput {
  platform: NodeJS.Platform
  arch: string
  ffmpegEncoders: readonly string[]
  hasNvidiaDevice?: boolean | undefined
  nvidiaGpuName?: string | null | undefined
  vaapiDevice?: string | null | undefined
  env?: NodeJS.ProcessEnv | undefined
}

const KNOWN_HW_ENCODERS = [
  'h264_nvenc',
  'hevc_nvenc',
  'h264_vaapi',
  'hevc_vaapi',
  'h264_qsv',
  'hevc_qsv',
  'h264_amf',
  'hevc_amf',
  'h264_videotoolbox',
  'hevc_videotoolbox',
] as const

const KNOWN_HW_ENCODER_SET = new Set<string>(KNOWN_HW_ENCODERS)

/** Extracts known hardware H.264/HEVC encoder names from `ffmpeg -encoders` output. */
export function parseFfmpegEncoders(stdout: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*[VAS.][F.][S.][X.][B.][D.]\s+(\S+)/)
    const name = match?.[1]
    if (name && KNOWN_HW_ENCODER_SET.has(name) && !seen.has(name)) {
      seen.add(name)
      found.push(name)
    }
  }
  return found
}

/**
 * Pure, deterministic hardware-acceleration capability resolver.
 * Linux priority: NVIDIA NVENC -> Intel QSV -> VAAPI -> software (libx264/libx265),
 * honoring `XMEDIA_FORCE_SW_ENCODE=1` and `XMEDIA_HW_ENCODER=(nvenc|qsv|vaapi|none)`.
 */
export function detectHwAccelFromProbe(input: HwAccelProbeInput): HwAccelCapabilities {
  const env = input.env ?? {}
  const forceSoftware = env.XMEDIA_FORCE_SW_ENCODE === '1'
  const encoders = [...input.ffmpegEncoders]
  const hasEnc = (name: string): boolean => encoders.includes(name)
  const vaapiDevice = input.vaapiDevice ?? null
  const nvidiaGpu = input.nvidiaGpuName ?? null
  const hasNvidia = input.hasNvidiaDevice === true || nvidiaGpu !== null

  const base: HwAccelCapabilities = {
    platform: input.platform,
    arch: input.arch,
    vendor: 'none',
    encoders,
    preferredH264: 'libx264',
    preferredHevc: 'libx265',
    nvenc: false,
    cuda: false,
    vaapi: false,
    qsv: false,
    videotoolbox: false,
    vaapiDevice,
    nvidiaGpu,
    forceSoftware,
  }

  if (forceSoftware) return base

  if (input.platform === 'darwin') {
    const vtH264 = encoders.length === 0 || hasEnc('h264_videotoolbox')
    const vtHevc = encoders.length === 0 || hasEnc('hevc_videotoolbox')
    if (vtH264 || vtHevc) {
      return {
        ...base,
        vendor: 'apple',
        videotoolbox: true,
        preferredH264: vtH264 ? 'h264_videotoolbox' : 'libx264',
        preferredHevc: vtHevc ? 'hevc_videotoolbox' : 'libx265',
      }
    }
    return base
  }

  if (input.platform === 'linux') {
    const pref = (env.XMEDIA_HW_ENCODER ?? '').trim().toLowerCase()
    if (pref === 'none' || pref === 'sw') return base

    const nvencH264 = hasNvidia && (encoders.length === 0 || hasEnc('h264_nvenc'))
    const nvencHevc = hasNvidia && (encoders.length === 0 || hasEnc('hevc_nvenc'))
    const nvenc = nvencH264 || nvencHevc
    const qsvH264 = hasEnc('h264_qsv') && vaapiDevice !== null
    const qsvHevc = hasEnc('hevc_qsv') && vaapiDevice !== null
    const qsv = qsvH264 || qsvHevc
    const vaapiH264 = hasEnc('h264_vaapi') && vaapiDevice !== null
    const vaapiHevc = hasEnc('hevc_vaapi') && vaapiDevice !== null
    const vaapi = vaapiH264 || vaapiHevc

    const pickNvenc = (): HwAccelCapabilities => ({
      ...base,
      vendor: 'nvidia',
      nvenc: true,
      cuda: hasNvidia,
      vaapi,
      qsv,
      preferredH264: nvencH264 ? 'h264_nvenc' : 'libx264',
      preferredHevc: nvencHevc ? 'hevc_nvenc' : 'libx265',
    })
    const pickQsv = (): HwAccelCapabilities => ({
      ...base,
      vendor: 'intel',
      nvenc,
      cuda: hasNvidia,
      vaapi,
      qsv: true,
      preferredH264: qsvH264 ? 'h264_qsv' : 'libx264',
      preferredHevc: qsvHevc ? 'hevc_qsv' : 'libx265',
    })
    const pickVaapi = (): HwAccelCapabilities => ({
      ...base,
      vendor: 'vaapi',
      nvenc,
      cuda: hasNvidia,
      vaapi: true,
      qsv,
      preferredH264: vaapiH264 ? 'h264_vaapi' : 'libx264',
      preferredHevc: vaapiHevc ? 'hevc_vaapi' : 'libx265',
    })

    if (pref === 'nvenc') return nvenc ? pickNvenc() : { ...base, cuda: hasNvidia, vaapi, qsv }
    if (pref === 'qsv') return qsv ? pickQsv() : { ...base, nvenc, cuda: hasNvidia, vaapi }
    if (pref === 'vaapi') return vaapi ? pickVaapi() : { ...base, nvenc, cuda: hasNvidia, qsv }

    if (nvenc) return pickNvenc()
    if (qsv) return pickQsv()
    if (vaapi) return pickVaapi()
    return { ...base, cuda: hasNvidia }
  }

  return base
}

/** Resolves the optimal video codec given detected capabilities, explicit override, and env. */
export function selectOptimalVideoCodec(
  caps: HwAccelCapabilities,
  requested?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const req = (requested ?? '').trim()
  if (req !== '' && req !== 'auto') return req
  const envCodec = (env.XMEDIA_LIVE_VCODEC ?? '').trim()
  if (envCodec !== '' && envCodec !== 'auto') return envCodec
  if (caps.forceSoftware) return 'libx264'
  return caps.preferredH264
}

function probeFfmpegEncoders(): string[] {
  for (const bin of [process.env.FFMPEG_BIN, '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg', 'ffmpeg']) {
    if (!bin) continue
    try {
      const out = execFileSync(bin, ['-hide_banner', '-encoders'], {
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      return parseFfmpegEncoders(out)
    } catch { /* try next candidate */ }
  }
  return []
}

function detectLinuxVaapiDevice(env: NodeJS.ProcessEnv): string | null {
  const configured = (env.XMEDIA_VAAPI_DEVICE ?? '').trim()
  if (configured !== '' && existsSync(configured)) return configured
  for (const dev of ['/dev/dri/renderD128', '/dev/dri/renderD129']) {
    if (existsSync(dev)) return dev
  }
  return null
}

function detectLinuxNvidiaGpu(): { hasDevice: boolean; gpuName: string | null } {
  const hasDevice = existsSync('/dev/nvidia0') || existsSync('/dev/nvidiactl')
  if (!hasDevice) return { hasDevice: false, gpuName: null }
  try {
    const name = execFileSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], {
      encoding: 'utf8',
      timeout: 800,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).split(/\r?\n/)[0]?.trim()
    return { hasDevice: true, gpuName: name && name !== '' ? name : null }
  } catch {
    return { hasDevice: true, gpuName: null }
  }
}

let cachedCaps: HwAccelCapabilities | null = null

export function resetHwAccelCache(): void {
  cachedCaps = null
}

/** Probes and caches host hardware video acceleration capabilities. */
export function probeHwAccel(env: NodeJS.ProcessEnv = process.env): HwAccelCapabilities {
  if (cachedCaps !== null && env === process.env) return cachedCaps
  const platform = process.platform
  const arch = process.arch
  const ffmpegEncoders = probeFfmpegEncoders()
  let hasNvidiaDevice = false
  let nvidiaGpuName: string | null = null
  let vaapiDevice: string | null = null

  if (platform === 'linux') {
    const nv = detectLinuxNvidiaGpu()
    hasNvidiaDevice = nv.hasDevice
    nvidiaGpuName = nv.gpuName
    vaapiDevice = detectLinuxVaapiDevice(env)
  }

  const caps = detectHwAccelFromProbe({
    platform,
    arch,
    ffmpegEncoders,
    hasNvidiaDevice,
    nvidiaGpuName,
    vaapiDevice,
    env,
  })
  if (env === process.env) cachedCaps = caps
  return caps
}
