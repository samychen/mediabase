// hls.ts — cross-browser HLS playback (native Safari HLS first with retry + lazy-loaded hls.js fallback).
import type HlsType from 'hls.js'

export interface HlsHandle {
  kind: 'hls.js' | 'native'
  getLatencyMs?: () => number | null
  dispose: () => void
}

let hlsCtorPromise: Promise<typeof HlsType> | null = null

function loadHlsCtor(): Promise<typeof HlsType> {
  if (!hlsCtorPromise) {
    hlsCtorPromise = import('hls.js').then((m) => m.default)
  }
  return hlsCtorPromise
}

function canPlayNativeHls(): boolean {
  if (typeof document === 'undefined') return false
  const v = document.createElement('video')
  return v.canPlayType('application/vnd.apple.mpegurl') !== '' || v.canPlayType('audio/mpegurl') !== ''
}

function canUseMseHls(): boolean {
  return typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function'
}

export function isHlsSupported(): boolean {
  return canPlayNativeHls() || canUseMseHls()
}

function attachHlsJs(
  url: string,
  video: HTMLVideoElement,
  onError: ((detail: string) => void) | undefined,
  lowLatencyMode: boolean,
): HlsHandle {
  let disposed = false
  let hls: HlsType | null = null

  video.srcObject = null
  video.removeAttribute('src')

  void loadHlsCtor()
    .then((Hls) => {
      if (disposed) return
      if (!Hls.isSupported()) {
        onError?.('当前浏览器不支持 hls.js 播放')
        return
      }
      const inst = new Hls({
        lowLatencyMode,
        enableWorker: true,
        backBufferLength: 30,
      })
      hls = inst
      let mediaRecoveryAttempts = 0
      let resetAttempts = 0
      inst.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return
        if (data.details === 'mediaSourceRequiresReset' && resetAttempts < 2) {
          resetAttempts += 1
          inst.detachMedia()
          inst.attachMedia(video)
          inst.startLoad()
          return
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          inst.startLoad()
          return
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
          mediaRecoveryAttempts += 1
          inst.recoverMediaError()
          return
        }
        onError?.(data.details ?? 'HLS 播放失败')
      })
      inst.loadSource(url)
      inst.attachMedia(video)
      video.play().catch(() => {})
    })
    .catch((err) => {
      if (!disposed) {
        onError?.(`加载 hls.js 失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    })

  return {
    kind: 'hls.js',
    getLatencyMs() {
      if (hls && typeof hls.latency === 'number' && Number.isFinite(hls.latency) && hls.latency >= 0) {
        return Math.round(hls.latency * 1000)
      }
      if (video.buffered.length > 0) {
        const end = video.buffered.end(video.buffered.length - 1)
        if (Number.isFinite(end)) return Math.max(0, Math.round((end - video.currentTime) * 1000))
      }
      return null
    },
    dispose() {
      disposed = true
      if (hls) {
        hls.destroy()
        hls = null
      }
    },
  }
}

export function startHls(
  url: string,
  video: HTMLVideoElement,
  onError?: (detail: string) => void,
): HlsHandle | null {
  // Prefer native HLS on Safari/iOS; retry briefly on cold-start 404 and fall
  // back to lazy-loaded hls.js (non-LL mode) if native playback still rejects the source.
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
      if (canUseMseHls()) {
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

  if (canUseMseHls()) {
    return attachHlsJs(url, video, onError, true)
  }

  onError?.('当前浏览器不支持 HLS 播放')
  return null
}
