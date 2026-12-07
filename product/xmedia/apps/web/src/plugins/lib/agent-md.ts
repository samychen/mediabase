// agent-md.ts — lightweight XSS-safe Markdown renderer for AI Agent messages.

export function escHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function renderMarkdown(raw: string): string {
  const blocks: string[] = []
  const withTokens = raw.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, lang: string, code: string) => {
    const idx = blocks.length
    const tag = lang ? `<div style="font-size:10px;color:var(--xm-faint);margin-bottom:4px">${escHtml(lang)}</div>` : ''
    blocks.push(`<pre style="margin:8px 0;padding:10px 12px;background:#f4f6fa;border:1px solid var(--xm-border);border-radius:8px;overflow:auto">${tag}<code>${escHtml(code.replace(/\n$/, ''))}</code></pre>`)
    return `@@CODE${idx}@@`
  })

  const inline = (line: string): string => line
    .replace(/`([^`]+)`/g, '<code style="padding:1px 5px;background:#eef2f8;border-radius:4px;font-family:var(--xm-mono);font-size:12px">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')

  const lines = escHtml(withTokens).split('\n')
  const out: string[] = []
  let inList = false

  for (const line of lines) {
    const codeMatch = /^@@CODE(\d+)@@$/.exec(line.trim())
    if (codeMatch) {
      if (inList) { out.push('</ul>'); inList = false }
      out.push(blocks[Number(codeMatch[1])] ?? '')
      continue
    }
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line)
    if (hMatch) {
      if (inList) { out.push('</ul>'); inList = false }
      const size = hMatch[1]!.length === 1 ? '16px' : hMatch[1]!.length === 2 ? '14.5px' : '13.5px'
      out.push(`<div style="font-weight:700;font-size:${size};margin:10px 0 4px">${inline(hMatch[2]!)}</div>`)
      continue
    }
    const liMatch = /^\s*[-*•]\s+(.+)$/.exec(line)
    if (liMatch) {
      if (!inList) { out.push('<ul style="margin:4px 0 6px;padding-left:18px">'); inList = true }
      out.push(`<li style="margin:2px 0">${inline(liMatch[1]!)}</li>`)
      continue
    }
    if (inList) { out.push('</ul>'); inList = false }
    if (line.trim() === '') out.push('<div style="height:6px"></div>')
    else out.push(`<div>${inline(line)}</div>`)
  }
  if (inList) out.push('</ul>')
  return out.join('').replace(/@@CODE(\d+)@@/g, (_m, i: string) => blocks[Number(i)] ?? '')
}
