// live-monitor.ts — Real-time telemetry charts (bitrate, fps, drops, WHEP/HLS latency, viewers) for Live Studio.
import type { HlsHandle } from './hls.js'
import { fmtBitrate, type LiveConfig, type PublishStatus } from './live-config.js'
import { MiniChart } from './mini-chart.js'
import type { XMediaContext } from '../../types.ts'

export interface LiveMonitorDeps {
  el: HTMLElement
  call: XMediaContext['call']
  getConfig: () => LiveConfig
  getWhep: () => { pc?: RTCPeerConnection } | null
  getHlsHandle: () => HlsHandle | null
  activeView?: (() => string | null) | undefined
}

export interface LiveMonitor {
  initCharts: () => void
  updateCharts: (status: PublishStatus | null) => void
  resetStats: () => void
  resizeAllCharts: () => void
}

export function createLiveMonitor(deps: LiveMonitorDeps): LiveMonitor {
  const { el, call, getConfig, getWhep, getHlsHandle, activeView } = deps

  let charts: Record<string, MiniChart> = {}
  let monLast: { in: number; out: number } | null = null
  let monTs = 0
  let monPath = ''
  let monBusy = false
  let fpsFrames = 0
  let lastDropFrames: number | null = null
  let visibleDroppedFrames = 0
  let lastJbDelay = 0
  let lastJbCount = 0

  const initCharts = (): void => {
    const wrap = el.querySelector<HTMLElement>('#charts')
    if (!wrap) return
    wrap.innerHTML = `
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">推流码率</div><canvas id="chart-vbitrate" style="width:100%;height:80px"></canvas><div class="label" id="chart-vbitrate-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">出向码率</div><canvas id="chart-abitrate" style="width:100%;height:80px"></canvas><div class="label" id="chart-abitrate-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">播放帧率（实测）</div><canvas id="chart-fps" style="width:100%;height:80px"></canvas><div class="label" id="chart-fps-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">解码丢帧</div><canvas id="chart-drop" style="width:100%;height:80px"></canvas><div class="label" id="chart-drop-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">传输/播放延迟（实测）</div><canvas id="chart-latency" style="width:100%;height:80px"></canvas><div class="label" id="chart-latency-val" style="margin-top:4px">—</div></div>
      <div class="panel" style="padding:12px"><div class="label" style="margin-bottom:6px">观看者数</div><canvas id="chart-viewers" style="width:100%;height:80px"></canvas><div class="label" id="chart-viewers-val" style="margin-top:4px">—</div></div>
    `
    const c = (id: string): HTMLCanvasElement => el.querySelector<HTMLCanvasElement>('#' + id)!
    charts = {
      vbitrate: new MiniChart(c('chart-vbitrate'), { color: 'var(--xm-accent)', formatValue: fmtBitrate }),
      abitrate: new MiniChart(c('chart-abitrate'), { color: '#06b6d4', formatValue: fmtBitrate }),
      fps: new MiniChart(c('chart-fps'), { color: 'var(--xm-ok)' }),
      drop: new MiniChart(c('chart-drop'), { color: 'var(--xm-danger)' }),
      latency: new MiniChart(c('chart-latency'), { color: 'var(--xm-warn)' }),
      viewers: new MiniChart(c('chart-viewers'), { color: '#a855f7' }),
    }
  }

  const resetStats = (): void => {
    lastJbDelay = 0
    lastJbCount = 0
    lastDropFrames = null
    visibleDroppedFrames = 0
    monLast = null
    monTs = 0
    fpsFrames = 0
  }

  const resizeAllCharts = (): void => {
    for (const ch of Object.values(charts)) ch.resize()
  }

  const ensureFpsMeter = (video: HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }): void => {
    if (video.dataset.fpsMeter === '1' || !video.requestVideoFrameCallback) return
    video.dataset.fpsMeter = '1'
    const tick = (): void => {
      fpsFrames++
      video.requestVideoFrameCallback?.(tick)
    }
    video.requestVideoFrameCallback(tick)
  }

  const isVideoInViewport = (video: HTMLVideoElement): boolean => {
    if (document.visibilityState !== 'visible') return false
    if (activeView && activeView() !== 'live') return false
    const rect = video.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    return rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth
  }

  const updateCharts = (status: PublishStatus | null): void => {
    if (!getConfig().monitor.enabled || !status || monBusy) return
    const path = status.viewers?.path
    if (!path) return
    if (monPath !== path) {
      monPath = path
      resetStats()
    }
    monBusy = true
    void (async () => {
      try {
        const stats = await call<{ online?: boolean; inboundBytes?: number; outboundBytes?: number; readerCount?: number; inboundFramesInError?: number }>('xmedia.media.stats', { path })
        const val = (id: string, text: string): void => { const n = el.querySelector('#' + id); if (n) n.textContent = text }
        const now = Date.now()
        const dt = monTs > 0 ? (now - monTs) / 1000 : 0
        monTs = now
        if (!stats || !stats.online) {
          monLast = null
          val('chart-vbitrate-val', '流未在线')
          val('chart-abitrate-val', '—')
          return
        }
        const inBytes = stats.inboundBytes ?? 0
        const outBytes = stats.outboundBytes ?? 0
        const inboundErr = stats.inboundFramesInError ?? 0
        if (monLast && dt >= 0.5 && inBytes >= monLast.in && outBytes >= monLast.out) {
          const kbpsIn = Math.max(0, Math.round((inBytes - monLast.in) * 8 / dt / 1000))
          const kbpsOut = Math.max(0, Math.round((outBytes - monLast.out) * 8 / dt / 1000))
          charts.vbitrate?.push(kbpsIn)
          val('chart-vbitrate-val', fmtBitrate(kbpsIn) + '（视频+音频）')
          charts.abitrate?.push(kbpsOut)
          val('chart-abitrate-val', fmtBitrate(kbpsOut))
          charts.viewers?.push(stats.readerCount ?? 0)
          val('chart-viewers-val', String(stats.readerCount ?? 0))
        }
        monLast = { in: inBytes, out: outBytes }

        const video = el.querySelector<HTMLVideoElement>('#video')
        if (video) {
          ensureFpsMeter(video)
          const videoVisible = isVideoInViewport(video)
          if (dt >= 0.5 && videoVisible && !video.paused && !video.ended && video.readyState >= 2) {
            const fps = fpsFrames / dt
            fpsFrames = 0
            charts.fps?.push(fps)
            val('chart-fps-val', fps.toFixed(1) + ' fps')
          } else {
            fpsFrames = 0
          }
          if (typeof video.getVideoPlaybackQuality === 'function') {
            const q = video.getVideoPlaybackQuality()
            const rawDropped = q.droppedVideoFrames
            const rawDelta = lastDropFrames !== null && rawDropped >= lastDropFrames ? rawDropped - lastDropFrames : 0
            lastDropFrames = rawDropped
            const visibleDelta = videoVisible ? rawDelta : 0
            visibleDroppedFrames += visibleDelta
            charts.drop?.push(visibleDelta)
            val(
              'chart-drop-val',
              videoVisible
                ? `本周期 ${visibleDelta} 帧 · 可见累计 ${visibleDroppedFrames} · 入流错帧 ${inboundErr}`
                : `画面隐藏中（暂停计丢帧）· 入流错帧 ${inboundErr}`,
            )
          }
        } else {
          val('chart-fps-val', '未观看')
          val('chart-drop-val', `未观看 · 入流错帧 ${inboundErr}`)
        }

        const whep = getWhep()
        const hlsHandle = getHlsHandle()
        if (whep?.pc && typeof whep.pc.getStats === 'function') {
          try {
            const report = await whep.pc.getStats()
            let rttMs: number | null = null
            let jbMs: number | null = null
            let jitterMs: number | null = null
            report.forEach((stat: Record<string, unknown>) => {
              if (stat.type === 'candidate-pair' && (stat.state === 'succeeded' || stat.nominated === true)) {
                const rtt = Number(stat.currentRoundTripTime)
                if (Number.isFinite(rtt) && rtt >= 0) rttMs = Math.round(rtt * 1000)
              }
              if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
                const jbd = Number(stat.jitterBufferDelay)
                const jbc = Number(stat.jitterBufferEmittedCount)
                if (Number.isFinite(jbd) && Number.isFinite(jbc) && jbc > 0) {
                  const dDelay = jbd - lastJbDelay
                  const dCount = jbc - lastJbCount
                  if (dCount > 0 && dDelay >= 0) jbMs = (dDelay / dCount) * 1000
                  else jbMs = (jbd / jbc) * 1000
                  lastJbDelay = jbd
                  lastJbCount = jbc
                }
                const jit = Number(stat.jitter)
                if (Number.isFinite(jit) && jit >= 0) jitterMs = Math.round(jit * 1000)
              }
            })
            if (rttMs !== null || jbMs !== null) {
              const oneWay = rttMs !== null ? rttMs / 2 : 0
              const totalMs = Math.max(0, Math.round(oneWay + (jbMs ?? 0)))
              charts.latency?.push(totalMs)
              const parts = [
                ...(rttMs !== null ? [`RTT ${rttMs}ms`] : []),
                ...(jbMs !== null ? [`缓冲 ${Math.round(jbMs)}ms`] : []),
                ...(jitterMs !== null && jbMs === null ? [`抖动 ${jitterMs}ms`] : []),
              ]
              val('chart-latency-val', `${totalMs} ms（WHEP · ${parts.join(' / ')}）`)
            } else {
              val('chart-latency-val', 'WHEP 建连采样中…')
            }
          } catch {
            val('chart-latency-val', 'WHEP 统计暂不可用')
          }
        } else if (hlsHandle?.getLatencyMs) {
          const ms = hlsHandle.getLatencyMs()
          if (ms !== null) {
            charts.latency?.push(ms)
            val('chart-latency-val', `${ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms + ' ms'}（HLS 直播缓冲）`)
          } else {
            val('chart-latency-val', 'HLS 缓冲采样中…')
          }
        } else {
          val('chart-latency-val', '未观看')
        }
      } catch { /* ignore */ } finally {
        monBusy = false
      }
    })()
  }

  return { initCharts, updateCharts, resetStats, resizeAllCharts }
}
