// step-media.ts — Pure helpers for extracting inline screenshot previews from MCP/Cua
// tool results, redacting large base64 payloads for trace display / storage, and defining
// shared Cua Driver desktop quick scenarios.

export interface StepImagePreview {
  src: string
  mimeType: string
  label?: string
}

export interface CuaQuickScenario {
  id: string
  label: string
  prompt: string
}

export const CUA_QUICK_SCENARIOS: CuaQuickScenario[] = [
  {
    id: 'screenshot',
    label: '📸 截屏并分析当前桌面',
    prompt: '请调用 Cua Driver 截图工具截取当前桌面画面，并简要说明屏幕上正在运行的关键应用与窗口状态（不要使用 shell/grep 搜索代码仓库）。',
  },
  {
    id: 'obs',
    label: '🎬 检查 OBS / 推流端窗口',
    prompt: '请调用 Cua Driver 桌面工具列出当前窗口，查找 OBS Studio 或推流软件并截屏检查其推流状态与画布（不要使用 shell/grep 搜索代码仓库）。',
  },
  {
    id: 'apps',
    label: '🪟 列出当前运行应用',
    prompt: '请直接调用 Cua Driver 只读工具（如 cua.list_apps / cua.get_windows）列出当前本机正在运行的桌面应用与窗口清单。',
  },
  {
    id: 'browser',
    label: '🌐 检查浏览器播放器状态',
    prompt: '请调用 Cua Driver 截图工具查看当前浏览器窗口，协助排查视频播放器是否有黑屏、卡顿或报错提示（不要使用 shell/grep 搜索代码仓库）。',
  },
]

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i
const RAW_B64_RE = /^[A-Za-z0-9+/=\s]{64,}$/

function toImageSrc(raw: string, fallbackMime = 'image/png'): StepImagePreview | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const m = DATA_URL_RE.exec(trimmed)
  if (m) {
    return { src: trimmed, mimeType: m[1]!.toLowerCase() }
  }
  if (RAW_B64_RE.test(trimmed)) {
    const clean = trimmed.replace(/\s+/g, '')
    const mime = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(fallbackMime) ? fallbackMime.toLowerCase() : 'image/png'
    return { src: `data:${mime};base64,${clean}`, mimeType: mime }
  }
  return null
}

/** Extract all inline screenshot / image previews from an arbitrary MCP or tool result. */
export function extractStepImages(result: unknown, maxImages = 6): StepImagePreview[] {
  const out: StepImagePreview[] = []
  const seen = new Set<string>()
  const push = (img: StepImagePreview | null, label?: string): void => {
    if (!img || out.length >= maxImages) return
    const key = img.src.slice(0, 128) + ':' + img.src.length
    if (seen.has(key)) return
    seen.add(key)
    out.push(label ? { ...img, label } : img)
  }

  const walk = (node: unknown, depth: number): void => {
    if (out.length >= maxImages || depth > 8 || node === null || node === undefined) return
    if (typeof node === 'string') {
      if (node.startsWith('data:image/')) push(toImageSrc(node))
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>
      // Standard MCP image content block: { type: 'image', data: '<b64>', mimeType: 'image/png' }
      if (obj.type === 'image' && typeof obj.data === 'string') {
        const mime = typeof obj.mimeType === 'string' ? obj.mimeType : 'image/png'
        push(toImageSrc(obj.data, mime))
        return
      }
      // Common desktop-tool object shapes
      const mime = typeof obj.mimeType === 'string'
        ? obj.mimeType
        : (typeof obj.mime_type === 'string' ? obj.mime_type : 'image/png')
      for (const key of ['screenshot', 'image', 'image_base64', 'base64', 'dataUrl', 'data_url']) {
        const val = obj[key]
        if (typeof val === 'string') {
          push(toImageSrc(val, mime), key)
        }
      }
      for (const [k, v] of Object.entries(obj)) {
        if (k === 'data' && obj.type === 'image') continue
        if (v && typeof v === 'object') walk(v, depth + 1)
      }
    }
  }

  walk(result, 0)
  return out
}

/** Replace bulky base64 image payloads with short summaries for JSON <pre> display or storage. */
export function sanitizeStepResultForDisplay(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value
  if (typeof value === 'string') {
    if (value.startsWith('data:image/') && value.length > 256) {
      const mime = value.slice(5, value.indexOf(';')) || 'image'
      return `[${mime} · ${Math.max(1, Math.round(value.length / 1024))}KB]`
    }
    return value
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeStepResultForDisplay(item, depth + 1))
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (obj.type === 'image' && typeof obj.data === 'string' && obj.data.length > 256) {
      const mime = typeof obj.mimeType === 'string' ? obj.mimeType : 'image/png'
      return { ...obj, data: `[${mime} · ${Math.max(1, Math.round(obj.data.length / 1024))}KB]` }
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(obj)) {
      if ((k === 'screenshot' || k === 'image' || k === 'image_base64' || k === 'base64' || k === 'dataUrl' || k === 'data_url') && typeof v === 'string' && v.length > 256) {
        out[k] = `[image · ${Math.max(1, Math.round(v.length / 1024))}KB]`
      } else {
        out[k] = sanitizeStepResultForDisplay(v, depth + 1)
      }
    }
    return out
  }
  return value
}
