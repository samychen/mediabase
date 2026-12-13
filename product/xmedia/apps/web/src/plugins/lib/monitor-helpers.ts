export type JobPhase = 'run' | 'pause' | 'done' | 'cancel' | 'fail'
export type JobFilter = 'all' | 'active' | 'done' | 'fail'

export interface PublishJobLike {
  jobId: string
  input?: string
  output?: string
  running?: boolean
  paused?: boolean
  done?: boolean
  ok?: boolean
  error?: string
  progress: number
  elapsedMs: number
}

export interface TranscodePreset {
  id: string
  label: string
  hint: string
  videoCodec: string
  audioCodec: string
}

export interface BakePreset {
  id: string
  label: string
  width: number
  height: number
  fps: number
  seconds: number
}

export interface JobPoolSummary {
  total: number
  running: number
  paused: number
  done: number
  cancelled: number
  failed: number
}

export const TRANSCODE_PRESETS: readonly TranscodePreset[] = [
  { id: 'copy', label: '直通拷贝 (Copy)', hint: '无损封装，速度最快', videoCodec: '', audioCodec: '' },
  { id: 'h264-std', label: 'H.264 通用兼容', hint: 'libx264 + AAC', videoCodec: 'libx264', audioCodec: 'aac' },
  { id: 'nvenc-h264', label: 'NVIDIA 硬编 H.264', hint: 'h264_nvenc + AAC (Linux/Windows GPU)', videoCodec: 'h264_nvenc', audioCodec: 'aac' },
  { id: 'nvenc-hevc', label: 'NVIDIA 硬编 HEVC', hint: 'hevc_nvenc + AAC (Linux/Windows GPU)', videoCodec: 'hevc_nvenc', audioCodec: 'aac' },
  { id: 'vaapi-h264', label: 'Linux VAAPI H.264', hint: 'h264_vaapi + AAC (Intel/AMD GPU)', videoCodec: 'h264_vaapi', audioCodec: 'aac' },
  { id: 'vt-h264', label: 'macOS 硬编 H.264', hint: 'h264_videotoolbox + AAC', videoCodec: 'h264_videotoolbox', audioCodec: 'aac' },
  { id: 'vt-hevc', label: 'macOS 硬编 HEVC', hint: 'hevc_videotoolbox + AAC', videoCodec: 'hevc_videotoolbox', audioCodec: 'aac' },
  { id: 'aac-copy-v', label: '视频直通 + 音频转 AAC', hint: '解决音频编码不兼容', videoCodec: '', audioCodec: 'aac' },
]

export const BAKE_PRESETS: readonly BakePreset[] = [
  { id: '720p24', label: '720p · 24fps · 5s', width: 1280, height: 720, fps: 24, seconds: 5 },
  { id: '1080p30', label: '1080p · 30fps · 10s', width: 1920, height: 1080, fps: 30, seconds: 10 },
  { id: '1080p60', label: '1080p · 60fps · 5s', width: 1920, height: 1080, fps: 60, seconds: 5 },
  { id: '4k30', label: '4K UHD · 30fps · 5s', width: 3840, height: 2160, fps: 30, seconds: 5 },
  { id: 'portrait30', label: '竖屏 1080×1920 · 30fps', width: 1080, height: 1920, fps: 30, seconds: 10 },
]

export function getJobPhase(job: PublishJobLike): JobPhase {
  if (job.running) return job.paused ? 'pause' : 'run'
  if (job.done) {
    if (job.ok) return 'done'
    return /cancel/i.test(job.error ?? '') ? 'cancel' : 'fail'
  }
  return 'run'
}

export function summarizePublishJobs(jobs: readonly PublishJobLike[]): JobPoolSummary {
  const summary: JobPoolSummary = {
    total: jobs.length,
    running: 0,
    paused: 0,
    done: 0,
    cancelled: 0,
    failed: 0,
  }
  for (const job of jobs) {
    const phase = getJobPhase(job)
    if (phase === 'run') summary.running++
    else if (phase === 'pause') summary.paused++
    else if (phase === 'done') summary.done++
    else if (phase === 'cancel') summary.cancelled++
    else summary.failed++
  }
  return summary
}

export function filterPublishJobs<T extends PublishJobLike>(jobs: readonly T[], filter: JobFilter): T[] {
  if (filter === 'all') return [...jobs]
  return jobs.filter((job) => {
    const phase = getJobPhase(job)
    if (filter === 'active') return phase === 'run' || phase === 'pause'
    if (filter === 'done') return phase === 'done'
    return phase === 'fail' || phase === 'cancel'
  })
}

export function formatDurationSec(ms: number | undefined): string {
  const safe = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0
  return `${(safe / 1000).toFixed(1)}s`
}
