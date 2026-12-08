// vision.ts — Multimodal vision helpers for @mediabase/agent:
// detects vision-capable models, extracts inline screenshots/images from MCP/Cua
// tool results as OpenAI-compatible `image_url` parts, and provides graceful
// text-only fallback when an upstream endpoint rejects multimodal payloads.

export type VisionMode = 'auto' | 'on' | 'off'

export interface VisionImagePart {
  url: string
  mimeType: string
  bytesApprox: number
  label?: string
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } }

const VISION_MODEL_PATTERNS: RegExp[] = [
  /\bgpt-(?:4o|4\.1|4\.5|5)\b/i,
  /\bchatgpt-4o\b/i,
  /\bo[134](?:-|$)/i,
  /\bclaude-(?:3|4|sonnet|opus|haiku-4)/i,
  /\bgemini\b/i,
  /\bqwen[\w.-]*vl\b/i,
  /\bqvq\b/i,
  /\bglm-(?:4v|4\.5v|4\.6v|5(?:\.|$))/i,
  /\bkimi[\w.-]*vl\b/i,
  /\bhunyuan[\w.-]*vision\b/i,
  /\bhy4(?:-|$)/i,
  /\bstep-(?:1v|1o|2v|5)\b/i,
  /\bdeepseek-vl\b/i,
  /\binternvl\b/i,
  /\bminicpm-v\b/i,
  /\bpixtral\b/i,
  /\bllava\b/i,
  /\bllama-3\.2[\w.-]*vision\b/i,
  /\bllama-4\b/i,
  /\bgemma-3\b/i,
  /\bphi-[34][\w.-]*(?:vision|multimodal)\b/i,
  /\b(?:vision|multimodal)\b/i,
]

/** Heuristic check for models that natively accept OpenAI `image_url` content parts. */
export function supportsVisionModel(model: string): boolean {
  const m = model.trim()
  if (!m) return false
  return VISION_MODEL_PATTERNS.some((re) => re.test(m))
}

/** Resolve whether to attach `image_url` screenshots to LLM turns. */
export function shouldAttachVisionImages(model: string, mode?: VisionMode | boolean): boolean {
  if (mode === true || mode === 'on') return true
  if (mode === false || mode === 'off') return false
  return supportsVisionModel(model)
}

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i
const RAW_B64_RE = /^[A-Za-z0-9+/=\s]{64,}$/

function toVisionImage(raw: string, fallbackMime: string, maxBytes: number, label?: string): VisionImagePart | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const m = DATA_URL_RE.exec(trimmed)
  if (m) {
    const mimeType = m[1]!.toLowerCase()
    const cleanB64 = m[2]!.replace(/\s+/g, '')
    const bytesApprox = Math.floor((cleanB64.length * 3) / 4)
    if (bytesApprox > maxBytes) return null
    return {
      url: `data:${mimeType};base64,${cleanB64}`,
      mimeType,
      bytesApprox,
      ...(label ? { label } : {}),
    }
  }
  if (RAW_B64_RE.test(trimmed)) {
    const cleanB64 = trimmed.replace(/\s+/g, '')
    const bytesApprox = Math.floor((cleanB64.length * 3) / 4)
    if (bytesApprox > maxBytes) return null
    const mimeType = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(fallbackMime)
      ? fallbackMime.toLowerCase()
      : 'image/png'
    return {
      url: `data:${mimeType};base64,${cleanB64}`,
      mimeType,
      bytesApprox,
      ...(label ? { label } : {}),
    }
  }
  return null
}

/** Extract inline screenshots/images from a tool result for multimodal LLM observation. */
export function extractToolImagesForVision(
  result: unknown,
  opts: { maxImages?: number; maxBytes?: number } = {},
): VisionImagePart[] {
  const maxImages = opts.maxImages ?? 3
  const maxBytes = opts.maxBytes ?? 4 * 1024 * 1024
  const out: VisionImagePart[] = []
  const seen = new Set<string>()

  const push = (img: VisionImagePart | null): void => {
    if (!img || out.length >= maxImages) return
    const key = `${img.url.slice(0, 96)}:${img.url.length}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(img)
  }

  const walk = (node: unknown, depth: number): void => {
    if (out.length >= maxImages || depth > 8 || node === null || node === undefined) return
    if (typeof node === 'string') {
      if (node.startsWith('data:image/')) push(toVisionImage(node, 'image/png', maxBytes))
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>
      if (obj.type === 'image' && typeof obj.data === 'string') {
        const mime = typeof obj.mimeType === 'string' ? obj.mimeType : 'image/png'
        push(toVisionImage(obj.data, mime, maxBytes, 'mcp-image'))
        return
      }
      const mime = typeof obj.mimeType === 'string'
        ? obj.mimeType
        : (typeof obj.mime_type === 'string' ? obj.mime_type : 'image/png')
      for (const key of ['screenshot', 'image', 'image_base64', 'base64', 'dataUrl', 'data_url']) {
        const val = obj[key]
        if (typeof val === 'string') {
          push(toVisionImage(val, mime, maxBytes, key))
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

/** Build a follow-up user message attaching tool-captured screenshots via `image_url`. */
export function buildVisionObservationMessage(
  toolNames: string[],
  images: VisionImagePart[],
): { role: 'user'; content: ChatContentPart[] } {
  const uniqueTools = [...new Set(toolNames)]
  const text = `[工具截图观察] 工具 ${uniqueTools.join(', ')} 返回了 ${images.length} 张画面截图。请直接结合图像中的真实画面内容进行分析、排查或决定下一步操作。`
  return {
    role: 'user',
    content: [
      { type: 'text', text },
      ...images.map((img) => ({
        type: 'image_url' as const,
        image_url: { url: img.url, detail: 'auto' as const },
      })),
    ],
  }
}

/** Detect upstream HTTP errors indicating the chosen model/endpoint does not accept `image_url`. */
export function isVisionUnsupportedError(status: number, detail: string): boolean {
  if (status !== 400 && status !== 422) return false
  return /image_url|multimodal|vision|does not support image|image input|unknown variant\s+`?image|expected a string|content.*must be.*string/i.test(detail)
}

/** Downgrade multimodal messages to plain text for automatic text-only retry. */
export function stripVisionMessages<T extends { role: string; content: string | ChatContentPart[] | null }>(
  messages: T[],
): T[] {
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m
    const textParts = m.content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
    const imgCount = m.content.filter((p) => p.type === 'image_url').length
    const suffix = imgCount > 0 ? `\n[当前模型端点不支持 image_url，已自动降级为纯文本模式（省略 ${imgCount} 张截图）]` : ''
    return { ...m, content: `${textParts.join('\n')}${suffix}` }
  })
}
