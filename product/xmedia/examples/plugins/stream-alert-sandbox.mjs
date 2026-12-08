// product/xmedia/examples/plugins/stream-alert-sandbox.mjs
//
// Process-isolated (`isolation: 'process'`) example plugin for xmedia.
// Runs in a confined child process via @mediabase/plugins + @mediabase/confine:
// no host object access, communicates exclusively via exported `api` & `ctx.events`.

export const name = 'xmedia-stream-alert-sandbox'

export const api = {
  evaluateStream(sample = {}) {
    const minBitrateKbps = typeof sample.minBitrateKbps === 'number' ? sample.minBitrateKbps : 500
    const minFps = typeof sample.minFps === 'number' ? sample.minFps : 20
    const alerts = []
    if (sample.online === false) alerts.push({ level: 'critical', code: 'OFFLINE', message: '推流已断开' })
    if (typeof sample.bitrateKbps === 'number' && sample.bitrateKbps < minBitrateKbps) {
      alerts.push({ level: 'warn', code: 'LOW_BITRATE', message: `码率 ${sample.bitrateKbps} kbps 低于阈值 ${minBitrateKbps} kbps` })
    }
    if (typeof sample.fps === 'number' && sample.fps < minFps) {
      alerts.push({ level: 'warn', code: 'LOW_FPS', message: `帧率 ${sample.fps} fps 低于阈值 ${minFps} fps` })
    }
    if (typeof sample.droppedFrames === 'number' && sample.droppedFrames > 30) {
      alerts.push({ level: 'warn', code: 'HIGH_DROP', message: `丢帧数过高 (${sample.droppedFrames})` })
    }
    return {
      path: String(sample.path ?? 'live'),
      healthy: alerts.length === 0,
      alerts,
    }
  },
  describe() {
    return 'xmedia 进程隔离推流异常巡检插件（仅通过 IPC API 与事件总线交互）'
  },
}

export function apply(ctx) {
  ctx.log?.info?.('xmedia 沙箱推流告警插件已启动', { instance: ctx.id })
  ctx.events?.emit?.('xmedia.alert.sandbox.ready', { id: ctx.id })
  ctx.effect?.(() => {
    ctx.log?.info?.('xmedia 沙箱推流告警插件已退出清理')
  })
}
