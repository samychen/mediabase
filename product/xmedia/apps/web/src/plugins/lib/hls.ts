// hls.ts — cross-browser HLS playback powered by hls.js (with native Safari fallback).
import Hls from 'hls.js'

export interface HlsHandle {
  kind: 'hls.js' | 'native'
  dispose: () => void
}

function canPlayNativeHls(): boolean {
  if (typeof document === 'undefined') return false
  const v = document.createElement('video')
  return v.canPlayType('application/vnd.apple.mpegurl') !== '' || v.canPlayType('audio/mpegurl') !== ''
}

export function isHlsSupported(): boolean {
  return Hls.isSupported() || canPlayNativeHls()
}

export function startHls(
  url: string,
  video: HTMLVideoElement,
  onError?: (detail: string) => void,
): HlsHandle | null {
  if (Hls.isSupported()) {
    const hls = new Hls({
      lowLatencyMode: true,
      enableWorker: true,
      backBufferLength: 30,
    })
    let mediaRecoveryAttempts = 0
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return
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
      dispose() {
        hls.destroy()
      },
    }
  }

  if (canPlayNativeHls()) {
    video.srcObject = null
    video.src = url
    video.play().catch(() => {})
    return {
      kind: 'native',
      dispose() {
        video.removeAttribute('src')
        video.load()
      },
    }
  }

  onError?.('当前浏览器不支持 HLS 播放')
  return null
}
