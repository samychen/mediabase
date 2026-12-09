export type LiveFixActionId =
  | 'restart-mtx'
  | 'enable-loop-go'
  | 'retry-go'
  | 'switch-hls'
  | 'ai-vision'

export interface LiveErrorDiagnosis {
  summary: string
  actions: Array<{ id: LiveFixActionId; label: string }>
}

/**
 * 将推流/播放底层报错翻译为人话原因与一键修复动作。
 */
export function diagnoseLiveError(
  raw: string,
  options?: { loopEnabled?: boolean },
): LiveErrorDiagnosis | null {
  if (!raw || typeof raw !== 'string') return null
  if (/SourceOpenFailed|connection refused|ECONNREFUSED|流服务未运行|流服务不可达|流服务启动失败/i.test(raw)) {
    return {
      summary: '原因：流媒体服务未就绪或输入源打不开（SourceOpenFailed）。',
      actions: [{ id: 'restart-mtx', label: '⚡ 拉起流服务并重推' }],
    }
  }
  if (/已停止自动重推|片源过短/i.test(raw)) {
    return {
      summary: '原因：片源过短或推流在首帧接通前已结束，已停止自动循环重推。',
      actions: [{ id: 'retry-go', label: '▶ 重新开播' }],
    }
  }
  if (/no stream|404|无可用流|播完|推流已结束/i.test(raw)) {
    const actions: Array<{ id: LiveFixActionId; label: string }> = options?.loopEnabled
      ? [{ id: 'retry-go', label: '▶ 重新开播' }]
      : [
          { id: 'enable-loop-go', label: '🔁 开启循环并重推' },
          { id: 'retry-go', label: '▶ 重新开播' },
        ]
    return {
      summary: '原因：当前流路径暂无数据（片源已播完或首帧未到达）。',
      actions,
    }
  }
  if (/codecs? not supported|WHEP|WebRTC|ICE|SDP/i.test(raw)) {
    return {
      summary: '原因：浏览器 WebRTC(WHEP) 编码协商或连接受阻。',
      actions: [{ id: 'switch-hls', label: '📺 切到 HLS 播放' }],
    }
  }
  if (/迟迟未出现画面|黑屏|>12s|timeout/i.test(raw)) {
    return {
      summary: '原因：流已建连但迟迟未出帧（可能是 UDP 受限或编码关键帧异常）。',
      actions: [
        { id: 'switch-hls', label: '📺 切到 HLS 播放' },
        { id: 'ai-vision', label: '🔍 AI 看图诊断' },
      ],
    }
  }
  return null
}

/**
 * 根据输入文件路径推导默认输出路径（如 /a/demo.mp4 -> /a/demo.transcoded.mp4）。
 */
export function deriveOutputPath(inputPath: string, suffix = '.transcoded.mp4'): string {
  const trimmed = inputPath.trim()
  if (!trimmed || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return ''
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const lastDot = trimmed.lastIndexOf('.')
  const base = lastDot > lastSlash ? trimmed.slice(0, lastDot) : trimmed
  return `${base}${suffix}`
}
