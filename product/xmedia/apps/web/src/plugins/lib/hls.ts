// hls.ts — cross-browser HLS playback (native Safari HLS first with retry + hls.js fallback).
import Hls from 'hls.js'

export interface HlsHandle {
  kind: 'hls.js' | 'native'
  getLatencyMs?: () => number | null
  dispose: () => void
}

function canPlayNativeHls(): boolean {
  if (typeof document === 'undefined') return false
  const v = document.createElement('video')
  return v.canPlayType('application/vnd.apple.mpegurl') !== '' || v.canPlayType('audio/mpegurl') !== ''
}

export function isHlsSupported(): boolean {
  return canPlayNativeHls() || Hls.isSupported()
}

function attachHlsJs(
  url: string,
  video: HTMLVideoElement,
  onError: ((detail: string) => void) | undefined,
  lowLatencyMode: boolean,
): HlsHandle {
  video.srcObject = null
  video.removeAttribute('src')
  const hls = new Hls({
    lowLatencyMode,
    enableWorker: true,
    backBufferLength: 30,
  })
  let mediaRecoveryAttempts = 0
  let resetAttempts = 0
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal) return
    if (data.details === 'mediaSourceRequiresReset' && resetAttempts < 2) {
      resetAttempts += 1
      hls.detachMedia()
      hls.attachMedia(video)
      hls.startLoad()
      return
    }
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
      hls.startLoad()
      return
    }
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
      mediaRecoveryAttempts += 1
      hls.recoverMediaError()
      return
    }
    onError?.(data.details ?? 'HLS 播放失败')
  })
  hls.loadSource(url)
  hls.attachMedia(video)
  video.play().catch(() => {})
  return {
    kind: 'hls.js',
    getLatencyMs() {
      if (typeof hls.latency === 'number' && Number.isFinite(hls.latency) && hls.latency >= 0) {
        return Math.round(hls.latency * 1000)
      }
      if (video.buffered.length > 0) {
        const end = video.buffered.end(video.buffered.length - 1)
        if (Number.isFinite(end)) return Math.max(0, Math.round((end - video.currentTime) * 1000))
      }
      return null
    },
    dispose() {
      hls.destroy()
    },
  }
}

export function startHls(
  url: string,
  video: HTMLVideoElement,
  onError?: (detail: string) => void,
): HlsHandle | null {
  // Prefer native HLS on Safari/iOS; retry briefly on cold-start 404 and fall
  // back to hls.js (non-LL mode) if native playback still rejects the source.
  if (canPlayNativeHls()) {
    let disposed = false
    let retries = 0
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let fallbackHandle: HlsHandle | null = null

    const clearTimer = (): void => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
    }

    const loadNative = (): void => {
      if (disposed) return
      video.srcObject = null
      video.src = url
      video.play().catch(() => {})
    }

    const handleNativeError = (): void => {
      if (disposed) return
      if (retries < 2) {
        retries += 1
        clearTimer()
        retryTimer = setTimeout(() => {
          retryTimer = null
          if (disposed) return
          video.removeAttribute('src')
          video.load()
          loadNative()
        }, 1000)
        return
      }
      video.removeEventListener('error', handleNativeError)
      if (Hls.isSupported()) {
        fallbackHandle = attachHlsJs(url, video, onError, false)
        return
      }
      const err = video.error
      const detail = err?.message || (err ? `media error ${err.code}` : '原生 HLS 播放失败')
      onError?.(detail)
    }

    video.addEventListener('error', handleNativeError)
    loadNative()

    return {
      kind: 'native',
      getLatencyMs() {
        if (fallbackHandle?.getLatencyMs) return fallbackHandle.getLatencyMs()
        if (video.buffered.length > 0) {
          const end = video.buffered.end(video.buffered.length - 1)
          if (Number.isFinite(end)) return Math.max(0, Math.round((end - video.currentTime) * 1000))
        }
        return null
      },
      dispose() {
        disposed = true
        clearTimer()
        video.removeEventListener('error', handleNativeError)
        if (fallbackHandle) {
          fallbackHandle.dispose()
          fallbackHandle = null
        } else {
          video.removeAttribute('src')
          video.load()
        }
      },
    }
  }

  if (Hls.isSupported()) {
    return attachHlsJs(url, video, onError, true)
  }

  onError?.('当前浏览器不支持 HLS 播放')
  return null
}
