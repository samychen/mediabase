// product/xmedia/examples/plugins/watermark-presets/index.mjs
//
// Official `xmedia-native` runtime plugin example (Cordis hot-reloadable).
// Demonstrates:
//   1. Registering control-plane RPC methods (`ctx.api.register`)
//   2. Registering AI Copilot & /mcp tools (`ctx.tools.register`)
//   3. Providing a Cordis service (`ctx.reflect.provide`)
//   4. Clean teardown on `plugins.unload` / `plugins.reload` (`ctx.effect`)

export const name = 'xmedia-watermark-presets'
export const inject = ['api', 'tools', 'log']

const BUILTIN_PRESETS = [
  {
    id: 'live-corner',
    title: '直播右上角角标',
    text: 'LIVE · xmedia',
    position: 'top-right',
    fontSize: 22,
    opacity: 0.85,
    boxColor: 'rgba(15, 23, 42, 0.55)',
  },
  {
    id: 'replay-badge',
    title: '录像回放标识',
    text: 'REPLAY · 录播回放',
    position: 'top-left',
    fontSize: 20,
    opacity: 0.8,
    boxColor: 'rgba(37, 99, 235, 0.6)',
  },
  {
    id: 'qa-timecode',
    title: '测试压测水印',
    text: 'INTERNAL QA · DO NOT DISTRIBUTE',
    position: 'bottom-right',
    fontSize: 18,
    opacity: 0.72,
    boxColor: 'rgba(220, 38, 38, 0.5)',
  },
]

export function apply(ctx, config = {}) {
  const log = ctx.log?.child ? ctx.log.child(name) : ctx.log
  const presets = new Map(BUILTIN_PRESETS.map((p) => [p.id, { ...p, builtin: true }]))
  const minBitrateKbps = typeof config.minBitrateKbps === 'number' ? config.minBitrateKbps : 300
  const minFps = typeof config.minFps === 'number' ? config.minFps : 15

  const service = {
    list: () => [...presets.values()],
    get: (id) => presets.get(String(id ?? '').trim()) ?? null,
    save: (input) => {
      const id = String(input?.id ?? '').trim()
      if (!id) throw new Error('preset id 不能为空')
      const next = {
        id,
        title: String(input.title ?? id).trim(),
        text: String(input.text ?? id).trim(),
        position: String(input.position ?? 'top-right'),
        fontSize: Number(input.fontSize ?? 20) || 20,
        opacity: Math.max(0.1, Math.min(1, Number(input.opacity ?? 0.85) || 0.85)),
        boxColor: String(input.boxColor ?? 'rgba(15, 23, 42, 0.55)'),
        builtin: false,
      }
      presets.set(id, next)
      return next
    },
    remove: (id) => {
      const key = String(id ?? '').trim()
      const existing = presets.get(key)
      if (!existing || existing.builtin) return false
      return presets.delete(key)
    },
    inspectStream: (sample = {}) => {
      const issues = []
      if (sample.online === false) issues.push('流服务或目标路径离线')
      if (typeof sample.bitrateKbps === 'number' && sample.bitrateKbps < minBitrateKbps) {
        issues.push(`码率偏低 (${sample.bitrateKbps} kbps < ${minBitrateKbps} kbps)`)
      }
      if (typeof sample.fps === 'number' && sample.fps < minFps) {
        issues.push(`帧率偏低 (${sample.fps} fps < ${minFps} fps)`)
      }
      if (typeof sample.droppedFrames === 'number' && sample.droppedFrames > 30) {
        issues.push(`丢帧过多 (${sample.droppedFrames} 帧)`)
      }
      const status = issues.length === 0 ? 'healthy' : 'alert'
      if (status === 'alert') {
        ctx.events?.emit?.('xmedia.alert', {
          source: name,
          path: sample.path ?? 'unknown',
          issues,
          ts: Date.now(),
        })
      }
      return {
        status,
        path: sample.path ?? 'unknown',
        issues,
        thresholds: { minBitrateKbps, minFps },
      }
    },
  }

  ctx.reflect?.provide?.('watermarkPresets', service)

  const disposers = []
  if (ctx.api?.register) {
    disposers.push(
      ctx.api.register({
        name: 'xmedia.watermark.presets.list',
        description: '列出所有内置与自定义水印预设',
        handler: () => ({ items: service.list() }),
      }),
      ctx.api.register({
        name: 'xmedia.watermark.presets.save',
        description: '新增或更新一个自定义水印预设',
        mutates: true,
        handler: (p) => ({ preset: service.save(p) }),
      }),
      ctx.api.register({
        name: 'xmedia.watermark.presets.delete',
        description: '删除自定义水印预设（内置预设不可删除）',
        mutates: true,
        handler: (p) => ({ deleted: service.remove(p?.id) }),
      }),
    )
  }

  if (ctx.tools?.register) {
    disposers.push(
      ctx.tools.register({
        name: 'xmedia.watermark.presets',
        description: '查看可用的快捷水印预设（含位置、字号、透明度与文字模板）',
        mutates: false,
        execute: () => ({ presets: service.list() }),
      }),
      ctx.tools.register({
        name: 'xmedia.watermark.applyPreset',
        description: '按预设 ID 生成可直接用于推流转码的水印参数（支持覆盖文案）',
        mutates: false,
        execute: (args = {}) => {
          const preset = service.get(args.id ?? 'live-corner')
          if (!preset) return { ok: false, error: `未知水印预设: ${String(args.id ?? '')}` }
          return {
            ok: true,
            presetId: preset.id,
            watermark: {
              text: typeof args.text === 'string' && args.text.trim() ? args.text.trim() : preset.text,
              position: preset.position,
              fontSize: preset.fontSize,
              opacity: preset.opacity,
              boxColor: preset.boxColor,
            },
          }
        },
      }),
      ctx.tools.register({
        name: 'xmedia.stream.alertCheck',
        description: '对推流指标（在线状态、码率、帧率、丢帧）执行异常巡检并触发告警事件',
        mutates: false,
        execute: (args = {}) => service.inspectStream(args),
      }),
    )
  }

  log?.info?.('xmedia-native 示例插件已挂载', { presets: presets.size })

  ctx.effect?.(() => () => {
    while (disposers.length > 0) {
      const dispose = disposers.pop()
      try { dispose?.() } catch { /* ignore */ }
    }
    log?.info?.('xmedia-native 示例插件已热卸载')
  })
}
