#!/usr/bin/env node
/**
 * xMedia Documentation Static Site Builder
 * Compiles structured Markdown chapters under product/xmedia/docs/manual/*.md
 * into a self-contained, zero-server, VitePress/Mintlify-grade interactive HTML portal
 * at product/xmedia/docs/xmedia-product-guide.html.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MANUAL_DIR = path.resolve(__dirname, '../docs/manual')
const OUTPUT_HTML = path.resolve(__dirname, '../docs/xmedia-product-guide.html')

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[`*_~()[\]{}<>.,:!?/\\'"|]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
}

function stripMarkdown(md) {
  return md
    .replace(/:::[\s\S]*?:::/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/[|:-]{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/)
  if (!match) return { meta: {}, body: raw }
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx === -1) continue
    const k = line.slice(0, idx).trim()
    const v = line.slice(idx + 1).trim()
    meta[k] = k === 'order' ? Number(v) : v
  }
  return { meta, body: match[2].trim() }
}

function renderInline(text) {
  let s = escapeHtml(text)
  // inline code
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
  // bold + italic
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
  // bold
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  // italic
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>')
  // links
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
  return s
}

/* ===========================
 * Crisp Vector SVG Diagrams
 * =========================== */
const DIAGRAMS = {
  'signal-flow': `
<figure class="doc-diagram">
  <div class="diagram-head">
    <span class="diagram-tag">架构图 · Architecture</span>
    <span class="diagram-title">xMedia 端到端音视频信号流与双轨代理机制</span>
  </div>
  <svg viewBox="0 0 920 340" class="diagram-svg" role="img" aria-label="xMedia 端到端音视频信号流架构图">
    <defs>
      <marker id="arr-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#3b82f6"/>
      </marker>
      <marker id="arr-amber" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b"/>
      </marker>
      <marker id="arr-green" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981"/>
      </marker>
    </defs>
    <!-- Column 1: Sources -->
    <rect x="16" y="24" width="168" height="292" rx="12" fill="var(--svg-panel)" stroke="var(--svg-border)"/>
    <text x="100" y="48" text-anchor="middle" class="svg-col-title">① 多协议采集接入</text>
    <rect x="30" y="64" width="140" height="46" rx="8" fill="var(--svg-card)" stroke="#3b82f6" stroke-width="1.2"/>
    <text x="100" y="84" text-anchor="middle" class="svg-node-t">RTMP / OBS 推流</text>
    <text x="100" y="100" text-anchor="middle" class="svg-node-s">端口 :1935 · cam1/2</text>

    <rect x="30" y="122" width="140" height="46" rx="8" fill="var(--svg-card)" stroke="#3b82f6" stroke-width="1.2"/>
    <text x="100" y="142" text-anchor="middle" class="svg-node-t">远程 SRT 抗丢包</text>
    <text x="100" y="158" text-anchor="middle" class="svg-node-s">端口 :8890 · 异地机位</text>

    <rect x="30" y="180" width="140" height="46" rx="8" fill="var(--svg-card)" stroke="#3b82f6" stroke-width="1.2"/>
    <text x="100" y="200" text-anchor="middle" class="svg-node-t">本地文件 / 4K 转码</text>
    <text x="100" y="216" text-anchor="middle" class="svg-node-s">live 面板 · autoProxy</text>

    <rect x="30" y="238" width="140" height="46" rx="8" fill="var(--svg-card)" stroke="#8b5cf6" stroke-width="1.2"/>
    <text x="100" y="258" text-anchor="middle" class="svg-node-t">Live CG / HTML 烘焙</text>
    <text x="100" y="274" text-anchor="middle" class="svg-node-s">Alpha 透明比分牌/字幕</text>

    <!-- Arrows 1 -> 2 -->
    <line x1="184" y1="87" x2="226" y2="120" stroke="#3b82f6" stroke-width="2" marker-end="url(#arr-blue)"/>
    <line x1="184" y1="145" x2="226" y2="155" stroke="#3b82f6" stroke-width="2" marker-end="url(#arr-blue)"/>
    <line x1="184" y1="203" x2="226" y2="190" stroke="#3b82f6" stroke-width="2" marker-end="url(#arr-blue)"/>
    <line x1="184" y1="261" x2="226" y2="230" stroke="#3b82f6" stroke-width="1.6" stroke-dasharray="4 3" marker-end="url(#arr-blue)"/>

    <!-- Column 2: MediaMTX Hub -->
    <rect x="232" y="24" width="186" height="292" rx="12" fill="var(--svg-hub)" stroke="#3b82f6" stroke-width="1.8"/>
    <text x="325" y="50" text-anchor="middle" class="svg-col-title" fill="#3b82f6">② MediaMTX 信号枢纽</text>
    <text x="325" y="68" text-anchor="middle" class="svg-node-s">API :9997 · 监控 :9998</text>

    <rect x="248" y="84" width="154" height="50" rx="8" fill="var(--svg-card)" stroke="#10b981"/>
    <text x="325" y="105" text-anchor="middle" class="svg-node-t">原画路径 (4K/1080p)</text>
    <text x="325" y="122" text-anchor="middle" class="svg-node-s">cam1..4 · pgm · pgm-replay</text>

    <rect x="248" y="148" width="154" height="50" rx="8" fill="var(--svg-card)" stroke="#f59e0b"/>
    <text x="325" y="169" text-anchor="middle" class="svg-node-t">伴生代理流 (_proxy)</text>
    <text x="325" y="186" text-anchor="middle" class="svg-node-s">WHEP :8889 亚秒监看</text>

    <rect x="248" y="212" width="154" height="50" rx="8" fill="var(--svg-card)" stroke="#6366f1"/>
    <text x="325" y="233" text-anchor="middle" class="svg-node-t">fMP4 环形分段录像</text>
    <text x="325" y="250" text-anchor="middle" class="svg-node-s">回放服务 :9996 · 5m/段</text>

    <text x="325" y="294" text-anchor="middle" class="svg-badge-text">HLS 回退 :8888 (1s 切片)</text>

    <!-- Arrows 2 -> 3 -->
    <line x1="418" y1="108" x2="464" y2="85" stroke="#10b981" stroke-width="2" marker-end="url(#arr-green)"/>
    <line x1="418" y1="172" x2="464" y2="105" stroke="#f59e0b" stroke-width="2" stroke-dasharray="4 3" marker-end="url(#arr-amber)"/>
    <line x1="418" y1="236" x2="464" y2="178" stroke="#3b82f6" stroke-width="2" marker-end="url(#arr-blue)"/>
    <line x1="418" y1="246" x2="464" y2="262" stroke="#3b82f6" stroke-width="2" marker-end="url(#arr-blue)"/>

    <!-- Column 3: Production Workbenches -->
    <rect x="470" y="24" width="204" height="292" rx="12" fill="var(--svg-panel)" stroke="var(--svg-border)"/>
    <text x="572" y="48" text-anchor="middle" class="svg-col-title">③ 实时制播工作台</text>

    <rect x="486" y="64" width="172" height="68" rx="8" fill="var(--svg-card)" stroke="#ef4444" stroke-width="1.3"/>
    <text x="572" y="86" text-anchor="middle" class="svg-node-t">导播与调音台 (mixer)</text>
    <text x="572" y="103" text-anchor="middle" class="svg-node-s">PVW 绿 / PGM 红 · CUT/AUTO</text>
    <text x="572" y="119" text-anchor="middle" class="svg-node-s">EBU R128 响度 · OBS 联动</text>

    <rect x="486" y="146" width="172" height="68" rx="8" fill="var(--svg-card)" stroke="#f59e0b" stroke-width="1.3"/>
    <text x="572" y="168" text-anchor="middle" class="svg-node-t">慢动作回放台 (replay)</text>
    <text x="572" y="185" text-anchor="middle" class="svg-node-s">R 键 -10s · 1–4 绝对时间码</text>
    <text x="572" y="201" text-anchor="middle" class="svg-node-s">推播至 pgm-replay</text>

    <rect x="486" y="228" width="172" height="68" rx="8" fill="var(--svg-card)" stroke="#10b981" stroke-width="1.3"/>
    <text x="572" y="250" text-anchor="middle" class="svg-node-t">录像检索 &amp; 媒资库</text>
    <text x="572" y="267" text-anchor="middle" class="svg-node-s">1/4/9 窗墙钟同步 · I/O 打点</text>
    <text x="572" y="283" text-anchor="middle" class="svg-node-s">9:16 竖屏 / 无损快剪导出</text>

    <!-- Arrows 3 -> 4 -->
    <line x1="674" y1="98" x2="716" y2="98" stroke="#10b981" stroke-width="2" marker-end="url(#arr-green)"/>
    <line x1="674" y1="180" x2="716" y2="180" stroke="#f59e0b" stroke-width="2" marker-end="url(#arr-amber)"/>
    <line x1="674" y1="262" x2="716" y2="262" stroke="#3b82f6" stroke-width="2" marker-end="url(#arr-blue)"/>

    <!-- Column 4: Safe Delivery -->
    <rect x="722" y="24" width="182" height="292" rx="12" fill="var(--svg-panel)" stroke="var(--svg-border)"/>
    <text x="813" y="48" text-anchor="middle" class="svg-col-title">④ 安全播出与分发</text>

    <rect x="736" y="68" width="154" height="58" rx="8" fill="var(--svg-card)" stroke="#ef4444"/>
    <text x="813" y="90" text-anchor="middle" class="svg-node-t">节目安全延时播出</text>
    <text x="813" y="108" text-anchor="middle" class="svg-node-s">15s – 5min 防事故缓冲</text>

    <rect x="736" y="150" width="154" height="58" rx="8" fill="var(--svg-card)" stroke="#10b981"/>
    <text x="813" y="172" text-anchor="middle" class="svg-node-t">多平台直播分发</text>
    <text x="813" y="190" text-anchor="middle" class="svg-node-s">抖音 / 视频号 / B站 / SRT</text>

    <rect x="736" y="232" width="154" height="58" rx="8" fill="var(--svg-card)" stroke="#3b82f6"/>
    <text x="813" y="254" text-anchor="middle" class="svg-node-t">母带归档 &amp; 短视频</text>
    <text x="813" y="272" text-anchor="middle" class="svg-node-s">MP4 / SRT 字幕 / 编目包</text>
  </svg>
</figure>`,

  'quickstart-workbench': `
<figure class="doc-diagram">
  <div class="diagram-head">
    <span class="diagram-tag">界面导览 · UI Overview</span>
    <span class="diagram-title">xMedia 工作台全景导航与左下角双状态灯位置示意</span>
  </div>
  <svg viewBox="0 0 920 310" class="diagram-svg" role="img" aria-label="xMedia 工作台全景导航示意">
    <rect x="12" y="12" width="896" height="286" rx="12" fill="#0f172a" stroke="#334155"/>
    <!-- Left Rail -->
    <rect x="20" y="20" width="196" height="270" rx="8" fill="#111827" stroke="#1e293b"/>
    <text x="34" y="44" fill="#f8fafc" font-size="13" font-weight="700">xMedia Studio Host</text>
    <rect x="30" y="56" width="176" height="28" rx="6" fill="#1d4ed8"/>
    <text x="42" y="74" fill="#ffffff" font-size="11.5" font-weight="600">▶ 直播与推流台 (4 模块)</text>
    <text x="42" y="102" fill="#94a3b8" font-size="11.5">⏱ 慢动作回放台 (Replay)</text>
    <text x="42" y="126" fill="#94a3b8" font-size="11.5">🖥 录像检索与剪辑 (2 模块)</text>
    <text x="42" y="150" fill="#94a3b8" font-size="11.5">✏ 创作工坊 (3 模块)</text>
    <text x="42" y="174" fill="#94a3b8" font-size="11.5">⚙ 系统与扩展 (2 模块)</text>
    <!-- Bottom Status Lights -->
    <rect x="28" y="220" width="180" height="60" rx="6" fill="#0b1220" stroke="#10b981" stroke-width="1.4"/>
    <circle cx="42" cy="240" r="5" fill="#10b981"/>
    <text x="54" y="244" fill="#d1fae5" font-size="11">引擎运行中 · pid 4821</text>
    <circle cx="42" cy="264" r="5" fill="#10b981"/>
    <text x="54" y="268" fill="#d1fae5" font-size="11">流服务在线 · pid 4835</text>

    <!-- Main Area -->
    <rect x="228" y="20" width="670" height="44" rx="8" fill="#1e293b"/>
    <text x="244" y="46" fill="#e2e8f0" font-size="12" font-weight="600">当前面板：实时转码推流 (live)</text>
    <rect x="716" y="28" width="168" height="28" rx="6" fill="#312e81" stroke="#6366f1"/>
    <text x="800" y="46" text-anchor="middle" fill="#e0e7ff" font-size="11.5" font-weight="600">✨ AI Copilot 抽屉 (⌘K)</text>

    <rect x="228" y="76" width="440" height="214" rx="8" fill="#020617" stroke="#334155"/>
    <text x="448" y="175" text-anchor="middle" fill="#64748b" font-size="13">WHEP 亚秒级实时画面监看区 (约 300ms 延迟)</text>
    <rect x="244" y="90" width="96" height="22" rx="4" fill="#dc2626"/>
    <text x="292" y="105" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">● LIVE 1080p</text>

    <rect x="680" y="76" width="218" height="214" rx="8" fill="#111827" stroke="#334155"/>
    <text x="696" y="102" fill="#f8fafc" font-size="12" font-weight="700">一键预设 &amp; 推流控制</text>
    <rect x="694" y="116" width="190" height="26" rx="5" fill="#1e293b"/>
    <text x="706" y="133" fill="#cbd5e1" font-size="11">🚀 直播流畅 (720p)</text>
    <rect x="694" y="148" width="190" height="26" rx="5" fill="#1d4ed8"/>
    <text x="706" y="165" fill="#fff" font-size="11" font-weight="600">🎬 高清录制 (1080p) ✓</text>
    <rect x="694" y="180" width="190" height="26" rx="5" fill="#1e293b"/>
    <text x="706" y="197" fill="#cbd5e1" font-size="11">✨ 4K 超清 (2160p HEVC)</text>
    <rect x="694" y="228" width="190" height="34" rx="6" fill="#10b981"/>
    <text x="789" y="249" text-anchor="middle" fill="#052e16" font-size="12" font-weight="700">▶ 开播</text>

    <!-- Numbered Pins -->
    <g class="pin"><circle cx="204" cy="252" r="12" fill="#f97316"/><text x="204" y="256" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">1</text></g>
    <g class="pin"><circle cx="204" cy="70" r="12" fill="#f97316"/><text x="204" y="74" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">2</text></g>
    <g class="pin"><circle cx="694" cy="161" r="12" fill="#f97316"/><text x="694" y="165" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">3</text></g>
    <g class="pin"><circle cx="694" cy="245" r="12" fill="#f97316"/><text x="694" y="249" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">4</text></g>
    <g class="pin"><circle cx="716" cy="42" r="12" fill="#f97316"/><text x="716" y="46" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">5</text></g>
  </svg>
  <figcaption class="diagram-caption">
    <span><b>①</b> 左下角核对“引擎运行中 + 流服务在线”双绿灯</span>
    <span><b>②</b> 左侧按岗位切换 5 大工作台</span>
    <span><b>③</b> 一键选定画质预设</span>
    <span><b>④</b> 点击「▶ 开播」启动推流</span>
    <span><b>⑤</b> 随时按 <code>⌘K</code> 唤出 AI Copilot 排障</span>
  </figcaption>
</figure>`,

  'live-anatomy': `
<figure class="doc-diagram">
  <div class="diagram-head">
    <span class="diagram-tag">界面解剖 · Live Panel</span>
    <span class="diagram-title">实时转码推流（live）核心操作区与底部五大功能页签</span>
  </div>
  <svg viewBox="0 0 920 300" class="diagram-svg" role="img" aria-label="实时转码推流面板解剖图">
    <rect x="12" y="12" width="896" height="276" rx="12" fill="#0f172a" stroke="#334155"/>
    <!-- Top bar -->
    <rect x="24" y="24" width="872" height="44" rx="8" fill="#1e293b"/>
    <rect x="34" y="32" width="88" height="28" rx="5" fill="#334155"/>
    <text x="78" y="50" text-anchor="middle" fill="#f8fafc" font-size="11">📁 选文件</text>
    <rect x="132" y="32" width="280" height="28" rx="5" fill="#0f172a" stroke="#475569"/>
    <text x="144" y="50" fill="#94a3b8" font-size="11">输入路径：live · demo_1080p.mp4</text>
    <rect x="424" y="32" width="86" height="28" rx="5" fill="#10b981"/>
    <text x="467" y="50" text-anchor="middle" fill="#052e16" font-size="11.5" font-weight="700">▶ 开播</text>
    <rect x="518" y="32" width="78" height="28" rx="5" fill="#334155"/>
    <text x="557" y="50" text-anchor="middle" fill="#e2e8f0" font-size="11">■ 停播</text>
    <rect x="604" y="32" width="90" height="28" rx="5" fill="#1e3a8a" stroke="#3b82f6"/>
    <text x="649" y="50" text-anchor="middle" fill="#bfdbfe" font-size="11">HLS 回退</text>
    <rect x="702" y="32" width="110" height="28" rx="5" fill="#4c1d95" stroke="#8b5cf6"/>
    <text x="757" y="50" text-anchor="middle" fill="#ede9fe" font-size="11">🔍 AI 看图诊断</text>
    <rect x="820" y="32" width="66" height="28" rx="5" fill="#334155"/>
    <text x="853" y="50" text-anchor="middle" fill="#cbd5e1" font-size="11">⚙ 高级</text>

    <!-- Presets Bar -->
    <rect x="24" y="78" width="872" height="40" rx="8" fill="#111827" stroke="#1e293b"/>
    <rect x="36" y="85" width="150" height="26" rx="5" fill="#1e293b"/>
    <text x="111" y="102" text-anchor="middle" fill="#cbd5e1" font-size="11">🚀 直播流畅 (720p)</text>
    <rect x="196" y="85" width="160" height="26" rx="5" fill="#1e293b"/>
    <text x="276" y="102" text-anchor="middle" fill="#cbd5e1" font-size="11">🎬 高清录制 (1080p)</text>
    <rect x="366" y="85" width="198" height="26" rx="5" fill="#b45309" stroke="#f59e0b"/>
    <text x="465" y="102" text-anchor="middle" fill="#fef3c7" font-size="11" font-weight="700">✨ 4K 超清 (HEVC + 自动代理)</text>
    <rect x="574" y="85" width="150" height="26" rx="5" fill="#1e293b"/>
    <text x="649" y="102" text-anchor="middle" fill="#cbd5e1" font-size="11">🔁 循环压测 (480p)</text>

    <!-- Player & Metrics -->
    <rect x="24" y="128" width="540" height="106" rx="8" fill="#020617" stroke="#334155"/>
    <text x="294" y="185" text-anchor="middle" fill="#64748b" font-size="12.5">实时画面预览区 · 支持 WHEP 超低延迟 / HLS 一键兜底</text>
    <rect x="576" y="128" width="320" height="106" rx="8" fill="#111827" stroke="#334155"/>
    <text x="592" y="152" fill="#e2e8f0" font-size="11.5" font-weight="600">多协议分发地址一键复制</text>
    <text x="592" y="176" fill="#38bdf8" font-size="10.5">• WHEP: http://localhost:8889/live/whep</text>
    <text x="592" y="196" fill="#34d399" font-size="10.5">• SRT 推流: srt://localhost:8890?streamid=...</text>
    <text x="592" y="216" fill="#fbbf24" font-size="10.5">• 代理流: live_proxy (供导播墙流畅监看)</text>

    <!-- Bottom 5 tabs -->
    <rect x="24" y="242" width="872" height="34" rx="6" fill="#1e293b"/>
    <rect x="30" y="246" width="110" height="26" rx="4" fill="#2563eb"/>
    <text x="85" y="263" text-anchor="middle" fill="#fff" font-size="11" font-weight="600">📺 直播画面</text>
    <text x="210" y="263" text-anchor="middle" fill="#94a3b8" font-size="11">📊 监控大盘 (10m/30m)</text>
    <text x="360" y="263" text-anchor="middle" fill="#94a3b8" font-size="11">🔗 推流地址</text>
    <text x="480" y="263" text-anchor="middle" fill="#94a3b8" font-size="11">💡 排查 · 问 AI 诊断</text>
    <text x="630" y="263" text-anchor="middle" fill="#94a3b8" font-size="11">📹 录制管理</text>

    <g class="pin"><circle cx="78" cy="24" r="11" fill="#f97316"/><text x="78" y="28" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">1</text></g>
    <g class="pin"><circle cx="465" cy="82" r="11" fill="#f97316"/><text x="465" y="86" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">2</text></g>
    <g class="pin"><circle cx="757" cy="24" r="11" fill="#f97316"/><text x="757" y="28" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">3</text></g>
    <g class="pin"><circle cx="290" cy="244" r="11" fill="#f97316"/><text x="290" y="248" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">4</text></g>
  </svg>
  <figcaption class="diagram-caption">
    <span><b>①</b> 选源并命名路径后点击开播</span>
    <span><b>②</b> 4K 超清预设自动派生 <code>_proxy</code> 伴生代理流</span>
    <span><b>③</b> 画面异常可点 HLS 回退或 AI 看图诊断</span>
    <span><b>④</b> 底部 5 页签一站式覆盖监看、码率、地址、排障与录制</span>
  </figcaption>
</figure>`,

  'mixer-anatomy': `
<figure class="doc-diagram">
  <div class="diagram-head">
    <span class="diagram-tag">界面解剖 · Mixer Switcher</span>
    <span class="diagram-title">多机位导播台：绿框 PVW 预监 · 红框 PGM 播出 · 4 机位信号矩阵</span>
  </div>
  <svg viewBox="0 0 920 340" class="diagram-svg" role="img" aria-label="多机位导播台界面解剖图">
    <rect x="12" y="12" width="896" height="316" rx="12" fill="#0f172a" stroke="#334155"/>
    <!-- Top Tabs -->
    <rect x="24" y="22" width="872" height="36" rx="7" fill="#1e293b"/>
    <rect x="30" y="26" width="130" height="28" rx="5" fill="#2563eb"/>
    <text x="95" y="44" text-anchor="middle" fill="#fff" font-size="11" font-weight="600">🎬 导播切换台</text>
    <text x="246" y="44" text-anchor="middle" fill="#94a3b8" font-size="11">🎚 音频调音台 &amp; LUFS</text>
    <text x="398" y="44" text-anchor="middle" fill="#94a3b8" font-size="11">🔗 OBS 联动 &amp; 输出</text>
    <rect x="640" y="26" width="166" height="28" rx="5" fill="#b45309" stroke="#f59e0b"/>
    <text x="723" y="44" text-anchor="middle" fill="#fef3c7" font-size="11" font-weight="700">⚡ 切入慢动作 (pgm-replay)</text>
    <rect x="814" y="26" width="76" height="28" rx="5" fill="#334155"/>
    <text x="852" y="44" text-anchor="middle" fill="#e2e8f0" font-size="11">↻ 刷新源</text>

    <!-- PVW & PGM -->
    <rect x="24" y="68" width="368" height="132" rx="8" fill="#020617" stroke="#10b981" stroke-width="2.6"/>
    <rect x="34" y="78" width="118" height="22" rx="4" fill="#059669"/>
    <text x="93" y="93" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">PVW 预监 · cam2</text>
    <text x="208" y="146" text-anchor="middle" fill="#6ee7b7" font-size="12.5">下一镜头后台确认区（观众不可见）</text>

    <!-- Center Transition Controls -->
    <rect x="404" y="68" width="112" height="132" rx="8" fill="#111827" stroke="#334155"/>
    <rect x="414" y="80" width="92" height="36" rx="6" fill="#dc2626"/>
    <text x="460" y="102" text-anchor="middle" fill="#fff" font-size="12" font-weight="700">⚡ CUT 硬切</text>
    <rect x="414" y="124" width="92" height="36" rx="6" fill="#2563eb"/>
    <text x="460" y="146" text-anchor="middle" fill="#fff" font-size="12" font-weight="700">▶ AUTO</text>
    <text x="460" y="182" text-anchor="middle" fill="#94a3b8" font-size="10">FADE 500ms</text>

    <rect x="528" y="68" width="368" height="132" rx="8" fill="#020617" stroke="#ef4444" stroke-width="2.6"/>
    <rect x="538" y="78" width="128" height="22" rx="4" fill="#dc2626"/>
    <text x="602" y="93" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">● PGM 播出 · cam1</text>
    <text x="712" y="146" text-anchor="middle" fill="#fca5a5" font-size="12.5">前台主输出画面（正在直播给观众）</text>

    <!-- 4-Cam Signal Matrix -->
    <text x="28" y="220" fill="#cbd5e1" font-size="11.5" font-weight="600">多机位信号矩阵（单击进 PVW · 双击直接切 PGM）</text>
    <rect x="24" y="228" width="208" height="86" rx="7" fill="#111827" stroke="#ef4444" stroke-width="2"/>
    <text x="36" y="248" fill="#fca5a5" font-size="11" font-weight="700">cam1 · 主机位全景 [PGM]</text>
    <rect x="36" y="256" width="84" height="18" rx="4" fill="#78350f"/>
    <text x="78" y="269" text-anchor="middle" fill="#fde68a" font-size="9.5">代理流预监</text>
    <text x="36" y="302" fill="#94a3b8" font-size="10">[设 PVW]  [切 PGM]</text>

    <rect x="245" y="228" width="208" height="86" rx="7" fill="#111827" stroke="#10b981" stroke-width="2"/>
    <text x="257" y="248" fill="#6ee7b7" font-size="11" font-weight="700">cam2 · 嘉宾特写 [PVW]</text>
    <text x="257" y="274" fill="#64748b" font-size="10">1080p · WHEP 320ms</text>
    <text x="257" y="302" fill="#94a3b8" font-size="10">[设 PVW]  [切 PGM]</text>

    <rect x="466" y="228" width="208" height="86" rx="7" fill="#111827" stroke="#334155"/>
    <text x="478" y="248" fill="#e2e8f0" font-size="11" font-weight="600">cam3 · 侧翼游机</text>
    <text x="478" y="274" fill="#64748b" font-size="10">SRT 回传 · 6.2 Mbps</text>
    <text x="478" y="302" fill="#94a3b8" font-size="10">[设 PVW]  [切 PGM]</text>

    <rect x="687" y="228" width="208" height="86" rx="7" fill="#111827" stroke="#f59e0b" stroke-dasharray="4 3"/>
    <text x="699" y="248" fill="#fde68a" font-size="11" font-weight="600">pgm-replay · 慢动作通道</text>
    <text x="699" y="274" fill="#64748b" font-size="10">回放台就绪时一键切入</text>
    <text x="699" y="302" fill="#94a3b8" font-size="10">[设 PVW]  [切 PGM]</text>

    <g class="pin"><circle cx="24" cy="72" r="11" fill="#f97316"/><text x="24" y="76" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">1</text></g>
    <g class="pin"><circle cx="460" cy="68" r="11" fill="#f97316"/><text x="460" y="72" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">2</text></g>
    <g class="pin"><circle cx="896" cy="72" r="11" fill="#f97316"/><text x="896" y="76" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">3</text></g>
    <g class="pin"><circle cx="245" cy="228" r="11" fill="#f97316"/><text x="245" y="232" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">4</text></g>
  </svg>
  <figcaption class="diagram-caption">
    <span><b>①</b> 绿框 PVW 确认下一镜头</span>
    <span><b>②</b> CUT 硬切或 AUTO 柔和过渡</span>
    <span><b>③</b> 红框 PGM 为观众正在看到的画面</span>
    <span><b>④</b> 矩阵单击进 PVW、双击直切 PGM，4K 机位自动显示“代理流预监”</span>
  </figcaption>
</figure>`,

  'replay-anatomy': `
<figure class="doc-diagram">
  <div class="diagram-head">
    <span class="diagram-tag">界面解剖 · SimplyLive Replay</span>
    <span class="diagram-title">双操作员慢动作回放台：绝对时间码切角 · R 键回溯 · 播单推播 pgm-replay</span>
  </div>
  <svg viewBox="0 0 920 320" class="diagram-svg" role="img" aria-label="慢动作回放台界面解剖图">
    <rect x="12" y="12" width="896" height="296" rx="12" fill="#0f172a" stroke="#334155"/>
    <!-- Role Bar -->
    <rect x="24" y="22" width="872" height="36" rx="7" fill="#1e293b"/>
    <rect x="30" y="26" width="168" height="28" rx="5" fill="#2563eb"/>
    <text x="114" y="44" text-anchor="middle" fill="#fff" font-size="11" font-weight="600">🎛️ 操作员 A · 播出控制</text>
    <rect x="206" y="26" width="164" height="28" rx="5" fill="#334155"/>
    <text x="288" y="44" text-anchor="middle" fill="#cbd5e1" font-size="11">✂️ 操作员 B · 剪辑编排</text>
    <rect x="708" y="26" width="180" height="28" rx="5" fill="#dc2626"/>
    <text x="798" y="44" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">📡 播单推入 pgm-replay</text>

    <!-- Left Replay Player -->
    <rect x="24" y="68" width="560" height="144" rx="8" fill="#020617" stroke="#f59e0b" stroke-width="1.8"/>
    <rect x="34" y="78" width="146" height="22" rx="4" fill="#b45309"/>
    <text x="107" y="93" text-anchor="middle" fill="#fef3c7" font-size="10.5" font-weight="700">0.50× 慢放 · cam2 篮下</text>
    <text x="304" y="142" text-anchor="middle" fill="#fcd34d" font-size="13">绝对时间码 20:18:42.14 · 按 1–4 无缝切机位</text>
    <!-- Transport bar -->
    <rect x="34" y="176" width="540" height="28" rx="5" fill="#111827"/>
    <text x="48" y="194" fill="#fbbf24" font-size="10.5" font-weight="700">⏮ -10s (R)</text>
    <text x="128" y="194" fill="#e2e8f0" font-size="10.5">设入点 (I)</text>
    <text x="198" y="194" fill="#e2e8f0" font-size="10.5">设出点 (O)</text>
    <text x="272" y="194" fill="#38bdf8" font-size="10.5">0% · 25% · [50%] · 75% · 100%</text>
    <text x="478" y="194" fill="#34d399" font-size="10.5" font-weight="700">⚡ 对齐实时</text>

    <!-- Right Shared Playlist -->
    <rect x="596" y="68" width="300" height="228" rx="8" fill="#111827" stroke="#334155"/>
    <text x="610" y="92" fill="#f8fafc" font-size="12" font-weight="700">双操作员协同播单 (Shared Playlist)</text>
    <rect x="610" y="104" width="272" height="38" rx="6" fill="#1e293b" stroke="#10b981"/>
    <text x="622" y="121" fill="#6ee7b7" font-size="11" font-weight="600">#1 蓝鹰 7 号快攻扣篮 · 0.5× (8.2s)</text>
    <text x="622" y="136" fill="#94a3b8" font-size="9.5">cam2 → DISSOLVE · 正在播出</text>
    <rect x="610" y="150" width="272" height="38" rx="6" fill="#1e293b"/>
    <text x="622" y="167" fill="#e2e8f0" font-size="11">#2 篮下视角慢放复核 · 0.25× (5.5s)</text>
    <text x="622" y="182" fill="#94a3b8" font-size="9.5">cam3 · 待播 (Enter / ▶ 播单联播)</text>
    <rect x="610" y="204" width="130" height="28" rx="5" fill="#10b981"/>
    <text x="675" y="222" text-anchor="middle" fill="#052e16" font-size="11" font-weight="700">▶ 播单联播</text>
    <rect x="748" y="204" width="134" height="28" rx="5" fill="#334155"/>
    <text x="815" y="222" text-anchor="middle" fill="#e2e8f0" font-size="11">⚡ 热插下一条</text>
    <text x="610" y="262" fill="#94a3b8" font-size="10.5">导出预设：无损 / 1080p / 4K / 竖屏 9:16</text>

    <!-- Bottom 4-cam angle matrix -->
    <rect x="24" y="222" width="132" height="74" rx="6" fill="#111827" stroke="#334155"/>
    <text x="90" y="262" text-anchor="middle" fill="#cbd5e1" font-size="11">键 [1] 全景机位</text>
    <rect x="166" y="222" width="132" height="74" rx="6" fill="#111827" stroke="#f59e0b" stroke-width="2"/>
    <text x="232" y="262" text-anchor="middle" fill="#fde68a" font-size="11" font-weight="700">键 [2] 篮下特写 ✓</text>
    <rect x="308" y="222" width="132" height="74" rx="6" fill="#111827" stroke="#334155"/>
    <text x="374" y="262" text-anchor="middle" fill="#cbd5e1" font-size="11">键 [3] 底线慢镜</text>
    <rect x="450" y="222" width="134" height="74" rx="6" fill="#111827" stroke="#334155"/>
    <text x="517" y="262" text-anchor="middle" fill="#cbd5e1" font-size="11">键 [4] 教练席</text>

    <g class="pin"><circle cx="114" cy="24" r="11" fill="#f97316"/><text x="114" y="28" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">1</text></g>
    <g class="pin"><circle cx="84" cy="190" r="11" fill="#f97316"/><text x="84" y="194" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">2</text></g>
    <g class="pin"><circle cx="232" cy="224" r="11" fill="#f97316"/><text x="232" y="228" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">3</text></g>
    <g class="pin"><circle cx="798" cy="24" r="11" fill="#f97316"/><text x="798" y="28" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="700">4</text></g>
  </svg>
  <figcaption class="diagram-caption">
    <span><b>①</b> 操作员 A 管播出、操作员 B 管编排</span>
    <span><b>②</b> 进球后按 <code>R</code> 回溯 10 秒并用 <code>I/O</code> 框选片段</span>
    <span><b>③</b> 按 <code>1–4</code> 同步切换最佳机位角度</span>
    <span><b>④</b> 推入 <code>pgm-replay</code> 供导播台一键切上主屏</span>
  </figcaption>
</figure>`,

  'livecg-anatomy': `
<figure class="doc-diagram">
  <div class="diagram-head">
    <span class="diagram-tag">界面解剖 · Live CG</span>
    <span class="diagram-title">直播图文包装（Live CG）：透明棋盘格预览 · 一键加分 · JSON/WS 实时驱动</span>
  </div>
  <svg viewBox="0 0 920 280" class="diagram-svg" role="img" aria-label="直播图文包装界面解剖图">
    <defs>
      <pattern id="checker" width="16" height="16" patternUnits="userSpaceOnUse">
        <rect width="8" height="8" fill="#1e293b"/>
        <rect x="8" width="8" height="8" fill="#0f172a"/>
        <rect y="8" width="8" height="8" fill="#0f172a"/>
        <rect x="8" y="8" width="8" height="8" fill="#1e293b"/>
      </pattern>
    </defs>
    <rect x="12" y="12" width="896" height="256" rx="12" fill="#0f172a" stroke="#334155"/>
    <!-- Left Transparent Canvas -->
    <rect x="24" y="24" width="520" height="232" rx="8" fill="url(#checker)" stroke="#475569"/>
    <text x="40" y="46" fill="#94a3b8" font-size="10.5">Alpha 透明预览画布（棋盘格 = 透明区域，完整透出下层直播视频）</text>
    <!-- Scoreboard overlay -->
    <rect x="52" y="68" width="320" height="44" rx="8" fill="#0f172a" stroke="#3b82f6" stroke-width="1.6"/>
    <rect x="52" y="68" width="106" height="44" rx="8" fill="#1d4ed8"/>
    <text x="105" y="95" text-anchor="middle" fill="#fff" font-size="13" font-weight="700">蓝鹰队</text>
    <text x="192" y="96" text-anchor="middle" fill="#fbbf24" font-size="18" font-weight="800">2 : 1</text>
    <rect x="234" y="68" width="106" height="44" rx="8" fill="#dc2626"/>
    <text x="287" y="95" text-anchor="middle" fill="#fff" font-size="13" font-weight="700">红狮队</text>
    <text x="355" y="95" text-anchor="middle" fill="#94a3b8" font-size="10.5">68'</text>

    <!-- Lower-third preview -->
    <rect x="52" y="178" width="286" height="54" rx="6" fill="#111827" stroke="#10b981"/>
    <rect x="52" y="178" width="6" height="54" rx="2" fill="#10b981"/>
    <text x="70" y="201" fill="#f8fafc" font-size="13" font-weight="700">张伟 · 现场首席技术解说</text>
    <text x="70" y="220" fill="#94a3b8" font-size="10.5">Lower-Third 嘉宾信息条 · 10% 标题安全区</text>

    <!-- Right Controls -->
    <rect x="558" y="24" width="338" height="232" rx="8" fill="#111827" stroke="#334155"/>
    <text x="574" y="48" fill="#f8fafc" font-size="12" font-weight="700">快捷导播控制 · 比分牌 / 嘉宾条 / 倒计时 / 滚动字幕</text>
    <rect x="574" y="60" width="70" height="28" rx="5" fill="#1d4ed8"/>
    <text x="609" y="78" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">主队 +1</text>
    <rect x="652" y="60" width="70" height="28" rx="5" fill="#334155"/>
    <text x="687" y="78" text-anchor="middle" fill="#e2e8f0" font-size="11">主队 -1</text>
    <rect x="730" y="60" width="70" height="28" rx="5" fill="#dc2626"/>
    <text x="765" y="78" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">客队 +1</text>
    <rect x="808" y="60" width="74" height="28" rx="5" fill="#334155"/>
    <text x="845" y="78" text-anchor="middle" fill="#e2e8f0" font-size="11">↺ 归零</text>

    <rect x="574" y="100" width="308" height="86" rx="6" fill="#020617" stroke="#334155"/>
    <text x="586" y="120" fill="#38bdf8" font-size="10.5" font-family="monospace">{ "homeName": "蓝鹰队", "homeScore": 2,</text>
    <text x="586" y="138" fill="#38bdf8" font-size="10.5" font-family="monospace">  "awayName": "红狮队", "awayScore": 1 }</text>
    <text x="586" y="168" fill="#94a3b8" font-size="10">支持 ⚡ 应用 JSON 与 WebSocket 外部实时数据源</text>

    <rect x="574" y="200" width="150" height="36" rx="6" fill="#10b981"/>
    <text x="649" y="222" text-anchor="middle" fill="#052e16" font-size="11" font-weight="700">📡 推送至直播流叠加</text>
    <rect x="732" y="200" width="150" height="36" rx="6" fill="#334155"/>
    <text x="807" y="222" text-anchor="middle" fill="#f8fafc" font-size="11">⬇ 导出透明 HTML</text>
  </svg>
</figure>`,

  'player-mam-anatomy': `
<figure class="doc-diagram">
  <div class="diagram-head">
    <span class="diagram-tag">界面解剖 · Player &amp; MAM</span>
    <span class="diagram-title">1/4/9 窗墙钟同步检索台与一键导出抖音/视频号 9:16 竖屏工作流</span>
  </div>
  <svg viewBox="0 0 920 270" class="diagram-svg" role="img" aria-label="多窗录像检索与竖屏导出工作流">
    <rect x="12" y="12" width="896" height="246" rx="12" fill="#0f172a" stroke="#334155"/>
    <!-- Left 4-window sync grid -->
    <rect x="24" y="24" width="440" height="170" rx="8" fill="#111827" stroke="#334155"/>
    <rect x="34" y="34" width="204" height="70" rx="5" fill="#020617" stroke="#3b82f6"/>
    <text x="136" y="72" text-anchor="middle" fill="#93c5fd" font-size="11">窗 1 · cam1 (20:15:30)</text>
    <rect x="248" y="34" width="204" height="70" rx="5" fill="#020617" stroke="#3b82f6"/>
    <text x="350" y="72" text-anchor="middle" fill="#93c5fd" font-size="11">窗 2 · cam2 (20:15:30)</text>
    <rect x="34" y="114" width="204" height="70" rx="5" fill="#020617" stroke="#3b82f6"/>
    <text x="136" y="152" text-anchor="middle" fill="#93c5fd" font-size="11">窗 3 · cam3 (20:15:30)</text>
    <rect x="248" y="114" width="204" height="70" rx="5" fill="#020617" stroke="#3b82f6"/>
    <text x="350" y="152" text-anchor="middle" fill="#93c5fd" font-size="11">窗 4 · pgm (20:15:30)</text>

    <!-- Timeline bar -->
    <rect x="24" y="204" width="440" height="40" rx="6" fill="#1e293b"/>
    <rect x="110" y="216" width="140" height="16" rx="3" fill="#f59e0b" fill-opacity="0.45" stroke="#f59e0b"/>
    <text x="38" y="228" fill="#e2e8f0" font-size="10.5">墙钟同步</text>
    <text x="180" y="228" text-anchor="middle" fill="#fef3c7" font-size="10" font-weight="700">[ I 精彩片段 O ]</text>
    <text x="360" y="228" fill="#94a3b8" font-size="10.5">⏮ -1帧 / +1帧 ⏭</text>

    <!-- Arrow -->
    <line x1="472" y1="135" x2="520" y2="135" stroke="#10b981" stroke-width="2.5"/>
    <polygon points="520,129 532,135 520,141" fill="#10b981"/>

    <!-- Right Export & MAM -->
    <rect x="540" y="24" width="356" height="220" rx="8" fill="#111827" stroke="#10b981" stroke-width="1.4"/>
    <text x="558" y="50" fill="#f8fafc" font-size="12.5" font-weight="700">四档一键导出 &amp; MAM 媒资编目</text>
    <rect x="558" y="64" width="154" height="44" rx="6" fill="#1e293b"/>
    <text x="570" y="83" fill="#e2e8f0" font-size="11" font-weight="600">⚡ lossless 无损快剪</text>
    <text x="570" y="99" fill="#94a3b8" font-size="9.5">流直切 · 零画质损失</text>

    <rect x="724" y="64" width="154" height="44" rx="6" fill="#1e293b"/>
    <text x="736" y="83" fill="#e2e8f0" font-size="11" font-weight="600">🎬 archive_1080p / 4K</text>
    <text x="736" y="99" fill="#94a3b8" font-size="9.5">标准 MP4 / HEVC 归档</text>

    <rect x="558" y="120" width="320" height="50" rx="6" fill="#064e3b" stroke="#10b981"/>
    <text x="572" y="142" fill="#d1fae5" font-size="11.5" font-weight="700">📱 social_9x16 竖屏裁切 (1080×1920)</text>
    <text x="572" y="160" fill="#a7f3d0" font-size="10">自动竖屏构图 · 抖音 / 视频号 / 小红书 30 秒直发</text>

    <text x="558" y="200" fill="#fbbf24" font-size="11">★★★★★ 星级评分 · #精彩瞬间 标签 · JSON 编目导入导出</text>
    <text x="558" y="224" fill="#38bdf8" font-size="11">⚡ 支持在 MAM 中一键「推入慢动作列表」反哺中场回放</text>
  </svg>
</figure>`,

  'delay-architecture': `
<figure class="doc-diagram">
  <div class="diagram-head">
    <span class="diagram-tag">安全防线 · Program Delay</span>
    <span class="diagram-title">节目延时播出（15s–5min）防播出事故缓冲机制</span>
  </div>
  <svg viewBox="0 0 920 180" class="diagram-svg" role="img" aria-label="节目延时播出缓冲机制示意图">
    <rect x="12" y="12" width="896" height="156" rx="12" fill="var(--svg-panel)" stroke="var(--svg-border)"/>
    <rect x="30" y="54" width="166" height="72" rx="8" fill="var(--svg-card)" stroke="#3b82f6" stroke-width="1.5"/>
    <text x="113" y="84" text-anchor="middle" class="svg-node-t">导播主输出 (pgm)</text>
    <text x="113" y="104" text-anchor="middle" class="svg-node-s">T = 0s · 现场实时画面</text>

    <line x1="196" y1="90" x2="246" y2="90" stroke="#3b82f6" stroke-width="2"/>
    <polygon points="246,85 256,90 246,95" fill="#3b82f6"/>

    <rect x="260" y="38" width="330" height="104" rx="10" fill="var(--svg-hub)" stroke="#f59e0b" stroke-width="2"/>
    <text x="425" y="64" text-anchor="middle" class="svg-node-t" fill="#f59e0b">⏱ 安全延时环形缓冲池 (Program Delay)</text>
    <text x="425" y="86" text-anchor="middle" class="svg-node-s">可选档位：15s · 30s (推荐) · 60s · 120s · 5min</text>
    <rect x="288" y="100" width="274" height="28" rx="5" fill="#7f1d1d" stroke="#ef4444"/>
    <text x="425" y="118" text-anchor="middle" fill="#fecaca" font-size="10.5" font-weight="700">🛡 值班监看安全窗：突发口误/违规可提前切断或切垫片</text>

    <line x1="590" y1="90" x2="640" y2="90" stroke="#10b981" stroke-width="2"/>
    <polygon points="640,85 650,90 640,95" fill="#10b981"/>

    <rect x="654" y="54" width="232" height="72" rx="8" fill="var(--svg-card)" stroke="#10b981" stroke-width="1.5"/>
    <text x="770" y="84" text-anchor="middle" class="svg-node-t">延时输出流 (pgm-safe)</text>
    <text x="770" y="104" text-anchor="middle" class="svg-node-s">T + 30s · 安全推向公网直播平台</text>
  </svg>
</figure>`
}

const CALCULATOR_HTML = `
<div class="doc-widget calc-widget" data-widget="bandwidth-storage">
  <div class="widget-head">
    <span class="widget-badge">交互工具</span>
    <h4>上行带宽与录像存储空间计算器</h4>
  </div>
  <div class="calc-grid">
    <label class="calc-field">
      <span>接入机位数量：<strong id="calc-cams-val">4</strong> 路</span>
      <input type="range" id="calc-cams" min="1" max="12" step="1" value="4">
    </label>
    <label class="calc-field">
      <span>单机位平均码率：<strong id="calc-br-val">8</strong> Mbps</span>
      <input type="range" id="calc-br" min="2" max="50" step="1" value="8">
    </label>
    <label class="calc-field">
      <span>预计直播时长：<strong id="calc-hrs-val">3</strong> 小时</span>
      <input type="range" id="calc-hrs" min="0.5" max="12" step="0.5" value="3">
    </label>
    <div class="calc-toggles">
      <label><input type="checkbox" id="calc-iso" checked> 开启多机位同录 (ISO)</label>
      <label><input type="checkbox" id="calc-pgm" checked> 同步录制 PGM 主输出</label>
      <label><input type="checkbox" id="calc-proxy"> 开启 4K 伴生代理流 (+2.5 Mbps/路)</label>
      <label><input type="checkbox" id="calc-dual"> 双平台并发外网推流</label>
    </div>
  </div>
  <div class="calc-results">
    <div class="calc-stat">
      <span class="calc-label">推荐外网上行带宽 (含 1.5× 冗余)</span>
      <strong class="calc-num" id="calc-out-bw">12.0 Mbps</strong>
    </div>
    <div class="calc-stat">
      <span class="calc-label">预计录像总存储空间</span>
      <strong class="calc-num" id="calc-out-gb">54.0 GB</strong>
    </div>
    <div class="calc-stat">
      <span class="calc-label">持续磁盘写入速率</span>
      <strong class="calc-num" id="calc-out-io">5.0 MB/s</strong>
    </div>
    <div class="calc-stat">
      <span class="calc-label">存储介质建议</span>
      <strong class="calc-num calc-advice" id="calc-out-disk">NVMe SSD（余量 ≥ 108 GB）</strong>
    </div>
  </div>
</div>`

/* ===========================
 * Markdown Compiler
 * =========================== */
function renderMarkdown(md, chapterId) {
  const lines = md.split(/\r?\n/)
  const html = []
  const headings = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Blank line
    if (!line.trim()) {
      i++
      continue
    }

    // Custom container :::type title
    const containerMatch = line.match(/^:::([a-z]+)(?:\s+(.*))?$/)
    if (containerMatch) {
      const type = containerMatch[1]
      const arg = (containerMatch[2] || '').trim()
      const inner = []
      i++
      while (i < lines.length && !/^:::\s*$/.test(lines[i])) {
        inner.push(lines[i])
        i++
      }
      i++ // skip closing :::

      if (type === 'diagram') {
        html.push(DIAGRAMS[arg] || `<div class="callout callout-info">Diagram not found: ${escapeHtml(arg)}</div>`)
        continue
      }
      if (type === 'calculator') {
        html.push(CALCULATOR_HTML)
        continue
      }
      if (type === 'checklist') {
        const items = inner
          .map(l => l.trim())
          .filter(l => l.startsWith('- '))
          .map((l, idx) => {
            const text = renderInline(l.slice(2))
            const key = `${arg}-${idx}`
            return `<label class="chk-item"><input type="checkbox" data-chk-key="${escapeHtml(key)}"><span>${text}</span></label>`
          })
        html.push(`
<div class="doc-widget checklist-widget" data-checklist="${escapeHtml(arg)}">
  <div class="widget-head">
    <span class="widget-badge">交互核查单</span>
    <span class="chk-progress">已完成 <b class="chk-done">0</b> / ${items.length} 项</span>
    <button type="button" class="chk-reset" data-reset="${escapeHtml(arg)}">重置勾选</button>
  </div>
  <div class="chk-bar"><div class="chk-bar-fill" style="width:0%"></div></div>
  <div class="chk-list">${items.join('')}</div>
</div>`)
        continue
      }
      if (type === 'tabs') {
        const tabs = []
        let curTab = null
        for (const l of inner) {
          const tm = l.match(/^@tab\s+(.*)$/)
          if (tm) {
            curTab = { label: tm[1].trim(), lines: [] }
            tabs.push(curTab)
          } else if (curTab) {
            curTab.lines.push(l)
          }
        }
        const buttons = tabs
          .map((t, idx) => `<button type="button" class="tab-btn${idx === 0 ? ' active' : ''}" data-tab-idx="${idx}">${escapeHtml(t.label)}</button>`)
          .join('')
        const panels = tabs
          .map((t, idx) => `<div class="tab-panel${idx === 0 ? ' active' : ''}" data-tab-idx="${idx}">${renderMarkdown(t.lines.join('\n'), chapterId).html}</div>`)
          .join('')
        html.push(`<div class="doc-tabs"><div class="tab-bar">${buttons}</div><div class="tab-panels">${panels}</div></div>`)
        continue
      }

      // Admonition callout (tip / info / warning / danger / sop)
      const labelMap = {
        tip: '实用技巧',
        info: '补充说明',
        warning: '注意事项',
        danger: '安全警示',
        sop: '标准作业步骤 (SOP)'
      }
      const titleText = arg || labelMap[type] || '提示'
      const bodyRendered = renderMarkdown(inner.join('\n'), chapterId).html
      html.push(`<div class="callout callout-${escapeHtml(type)}"><div class="callout-title">${escapeHtml(titleText)}</div><div class="callout-body">${bodyRendered}</div></div>`)
      continue
    }

    // Fenced code block
    const fenceMatch = line.match(/^```(\w*)$/)
    if (fenceMatch) {
      const lang = fenceMatch[1] || 'text'
      const codeLines = []
      i++
      while (i < lines.length && !/^```/.test(lines[i])) {
        codeLines.push(lines[i])
        i++
      }
      i++ // closing ```
      const rawCode = codeLines.join('\n')
      html.push(`<div class="code-block"><div class="code-head"><span class="code-lang">${escapeHtml(lang)}</span><button type="button" class="copy-btn">复制</button></div><pre><code class="lang-${escapeHtml(lang)}">${escapeHtml(rawCode)}</code></pre></div>`)
      continue
    }

    // Headings
    const hMatch = line.match(/^(#{1,4})\s+(.*)$/)
    if (hMatch) {
      const level = hMatch[1].length
      const rawTitle = hMatch[2].trim()
      const anchor = `${chapterId}--${slugify(rawTitle)}`
      if (level === 2 || level === 3) {
        headings.push({ level, text: rawTitle.replace(/`([^`]+)`/g, '$1'), id: anchor })
      }
      if (level === 1) {
        html.push(`<h1 class="doc-h1">${renderInline(rawTitle)}</h1>`)
      } else {
        html.push(`<h${level} id="${escapeHtml(anchor)}" class="doc-h${level}">${renderInline(rawTitle)}<a class="h-anchor" href="#${escapeHtml(chapterId)}/${escapeHtml(anchor)}" aria-label="复制锚点">#</a></h${level}>`)
      }
      i++
      continue
    }

    // Markdown Table
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\|?[\s:-]+\|/.test(lines[i + 1].trim())) {
      const splitRow = r =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map(c => c.trim())
      const headerCells = splitRow(line)
      const alignCells = splitRow(lines[i + 1]).map(c => {
        if (c.startsWith(':') && c.endsWith(':')) return 'center'
        if (c.endsWith(':')) return 'right'
        return 'left'
      })
      i += 2
      const bodyRows = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        bodyRows.push(splitRow(lines[i]))
        i++
      }
      const thead = `<thead><tr>${headerCells
        .map((c, idx) => `<th style="text-align:${alignCells[idx] || 'left'}">${renderInline(c)}</th>`)
        .join('')}</tr></thead>`
      const tbody = `<tbody>${bodyRows
        .map(
          r =>
            `<tr>${r
              .map((c, idx) => `<td style="text-align:${alignCells[idx] || 'left'}">${renderInline(c)}</td>`)
              .join('')}</tr>`
        )
        .join('')}</tbody>`
      html.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`)
      continue
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*[-*]\s+/, '')
        items.push(`<li>${renderInline(content)}</li>`)
        i++
      }
      html.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*\d+\.\s+/, '')
        items.push(`<li>${renderInline(content)}</li>`)
        i++
      }
      html.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    // Standalone screenshot image: ![alt](images/xxx.png)
    const imgMatch = line.trim().match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/)
    if (imgMatch) {
      const src = imgMatch[2].replace(/^\.?\/?images\//, 'manual/images/')
      html.push(`<figure class="doc-shot"><img src="${escapeHtml(src)}" alt="${escapeHtml(imgMatch[1])}" loading="lazy"></figure>`)
      i++
      continue
    }

    // Stray container closer at top level: skip instead of stalling
    if (/^:::\s*$/.test(line.trim())) {
      i++
      continue
    }

    // Paragraph
    const pLines = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|```|:::|\||[-*]\s|\d+\.\s|!\[)/.test(lines[i].trim())
    ) {
      pLines.push(lines[i].trim())
      i++
    }
    if (!pLines.length) {
      i++
      continue
    }
    html.push(`<p>${renderInline(pLines.join(' '))}</p>`)
  }

  return { html: html.join('\n'), headings }
}

/* ===========================
 * Load Chapters & Build Index
 * =========================== */
const files = fs
  .readdirSync(MANUAL_DIR)
  .filter(f => f.endsWith('.md'))
  .sort()

const chapters = files.map(file => {
  const raw = fs.readFileSync(path.join(MANUAL_DIR, file), 'utf8')
  const { meta, body } = parseFrontmatter(raw)
  const id = meta.id || file.replace(/\.md$/, '')
  const { html, headings } = renderMarkdown(body, id)
  return {
    id,
    title: meta.title || id,
    part: meta.part || '产品文档',
    order: meta.order || 99,
    badge: meta.badge || '',
    readTime: meta.readTime || '5 分钟',
    summary: meta.summary || '',
    html,
    headings,
    plainText: stripMarkdown(body)
  }
})

chapters.sort((a, b) => a.order - b.order)

// Group by Part
const parts = []
const partMap = new Map()
for (const ch of chapters) {
  if (!partMap.has(ch.part)) {
    const group = { name: ch.part, items: [] }
    partMap.set(ch.part, group)
    parts.push(group)
  }
  partMap.get(ch.part).items.push(ch)
}

// Build search index payload
const searchIndex = chapters.map(ch => ({
  id: ch.id,
  title: ch.title,
  part: ch.part,
  badge: ch.badge,
  summary: ch.summary,
  headings: ch.headings,
  text: ch.plainText
}))

// Build sidebar HTML
const sidebarHtml = parts
  .map(
    (p, pIdx) => `
  <div class="nav-part" data-part="${pIdx}">
    <button type="button" class="nav-part-title" aria-expanded="true">
      <span>${escapeHtml(p.name)}</span>
      <svg class="chev" viewBox="0 0 16 16" width="14" height="14"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
    </button>
    <div class="nav-part-items">
      ${p.items
        .map(
          ch => `
      <a href="#${escapeHtml(ch.id)}" class="nav-link" data-chapter="${escapeHtml(ch.id)}">
        <span class="nav-num">${String(ch.order).padStart(2, '0')}</span>
        <span class="nav-label">${escapeHtml(ch.title)}</span>
      </a>`
        )
        .join('')}
    </div>
  </div>`
  )
  .join('\n')

// Build chapters HTML articles
const articlesHtml = chapters
  .map((ch, idx) => {
    const prev = idx > 0 ? chapters[idx - 1] : null
    const next = idx < chapters.length - 1 ? chapters[idx + 1] : null
    return `
<article class="doc-chapter" id="chapter-${escapeHtml(ch.id)}" data-chapter="${escapeHtml(ch.id)}" ${idx === 0 ? '' : 'hidden'}>
  <div class="chapter-meta">
    <span class="crumb">${escapeHtml(ch.part)}</span>
    <div class="meta-pills">
      ${ch.badge ? `<span class="meta-badge">${escapeHtml(ch.badge)}</span>` : ''}
      <span class="meta-time">预计阅读 ${escapeHtml(ch.readTime)}</span>
    </div>
  </div>
  ${ch.summary ? `<p class="chapter-lead">${escapeHtml(ch.summary)}</p>` : ''}
  <div class="doc-prose">
    ${ch.html}
  </div>
  <nav class="pager" aria-label="章节翻页">
    ${
      prev
        ? `<a class="pager-card pager-prev" href="#${escapeHtml(prev.id)}" data-goto="${escapeHtml(prev.id)}">
            <span class="pager-dir">← 上一章</span>
            <strong>${String(prev.order).padStart(2, '0')} · ${escapeHtml(prev.title)}</strong>
          </a>`
        : '<div></div>'
    }
    ${
      next
        ? `<a class="pager-card pager-next" href="#${escapeHtml(next.id)}" data-goto="${escapeHtml(next.id)}">
            <span class="pager-dir">下一章 →</span>
            <strong>${String(next.order).padStart(2, '0')} · ${escapeHtml(next.title)}</strong>
          </a>`
        : '<div></div>'
    }
  </nav>
</article>`
  })
  .join('\n')

const fullHtml = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>xMedia 产品手册 · 一体化直播与赛事制播平台官方文档</title>
<style>
:root {
  --bg: #ffffff;
  --bg-soft: #f8fafc;
  --bg-mute: #f1f5f9;
  --bg-elev: #ffffff;
  --text: #0f172a;
  --text-2: #475569;
  --text-3: #64748b;
  --border: #e2e8f0;
  --border-soft: #f1f5f9;
  --brand: #2563eb;
  --brand-soft: rgba(37, 99, 235, 0.09);
  --brand-hover: #1d4ed8;
  --code-bg: #0f172a;
  --code-text: #e2e8f0;
  --inline-code-bg: #f1f5f9;
  --inline-code-text: #be123c;
  --svg-panel: #f8fafc;
  --svg-hub: #eff6ff;
  --svg-card: #ffffff;
  --svg-border: #cbd5e1;
  --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.05);
  --shadow-lg: 0 20px 50px rgba(15, 23, 42, 0.18);
  --header-h: 58px;
  --sidebar-w: 276px;
  --toc-w: 224px;
}

html[data-theme="dark"] {
  --bg: #0b1120;
  --bg-soft: #0f172a;
  --bg-mute: #1e293b;
  --bg-elev: #111827;
  --text: #f1f5f9;
  --text-2: #cbd5e1;
  --text-3: #94a3b8;
  --border: #1e293b;
  --border-soft: #162033;
  --brand: #60a5fa;
  --brand-soft: rgba(96, 165, 250, 0.14);
  --brand-hover: #93c5fd;
  --code-bg: #020617;
  --code-text: #e2e8f0;
  --inline-code-bg: #1e293b;
  --inline-code-text: #fda4af;
  --svg-panel: #111827;
  --svg-hub: #172554;
  --svg-card: #0f172a;
  --svg-border: #334155;
  --shadow-lg: 0 20px 60px rgba(0, 0, 0, 0.55);
}

* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Inter", "Segoe UI", sans-serif;
  font-size: 15px;
  line-height: 1.75;
  -webkit-font-smoothing: antialiased;
}

/* Header */
.topbar {
  position: fixed;
  inset: 0 0 auto 0;
  height: var(--header-h);
  z-index: 40;
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 20px;
  gap: 16px;
}
.brand-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  text-decoration: none;
  color: var(--text);
  font-weight: 700;
  font-size: 15.5px;
  white-space: nowrap;
}
.brand-logo {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: linear-gradient(135deg, #2563eb, #7c3aed);
  color: #fff;
  display: grid;
  place-items: center;
  font-size: 14px;
  font-weight: 800;
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.35);
}
.brand-ver {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 99px;
  background: var(--brand-soft);
  color: var(--brand);
}
.search-trigger {
  flex: 1;
  max-width: 420px;
  height: 36px;
  border: 1px solid var(--border);
  background: var(--bg-soft);
  color: var(--text-3);
  border-radius: 9px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
  font-size: 13.5px;
  transition: border-color .15s, background .15s;
}
.search-trigger:hover { border-color: var(--brand); color: var(--text); }
.search-trigger kbd {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--text-2);
}
.top-actions { display: flex; align-items: center; gap: 8px; }
.icon-btn {
  height: 34px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-soft);
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.icon-btn:hover { border-color: var(--brand); color: var(--text); }
.menu-btn { display: none; }

/* Layout */
.layout {
  display: flex;
  padding-top: var(--header-h);
  min-height: 100vh;
}
.sidebar {
  position: fixed;
  top: var(--header-h);
  bottom: 0;
  left: 0;
  width: var(--sidebar-w);
  overflow-y: auto;
  border-right: 1px solid var(--border);
  background: var(--bg-soft);
  padding: 16px 12px 32px;
  z-index: 30;
}
.nav-part { margin-bottom: 14px; }
.nav-part-title {
  width: 100%;
  background: none;
  border: none;
  color: var(--text-3);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  cursor: pointer;
  text-align: left;
}
.nav-part-title:hover { color: var(--text); }
.nav-part-title .chev { transition: transform .15s; }
.nav-part.collapsed .chev { transform: rotate(-90deg); }
.nav-part.collapsed .nav-part-items { display: none; }
.nav-link {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 10px;
  margin: 2px 0;
  border-radius: 7px;
  text-decoration: none;
  color: var(--text-2);
  font-size: 13.5px;
  line-height: 1.4;
  transition: background .12s, color .12s;
}
.nav-link:hover { background: var(--bg-mute); color: var(--text); }
.nav-link.active {
  background: var(--brand-soft);
  color: var(--brand);
  font-weight: 600;
}
.nav-num {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  opacity: 0.65;
  margin-top: 2px;
}

/* Main Content */
.main {
  margin-left: var(--sidebar-w);
  margin-right: var(--toc-w);
  flex: 1;
  min-width: 0;
  padding: 32px 44px 72px;
}
.doc-chapter { max-width: 820px; margin: 0 auto; }
.chapter-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.crumb { font-size: 12.5px; font-weight: 600; color: var(--brand); }
.meta-pills { display: flex; align-items: center; gap: 8px; }
.meta-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 99px;
  background: var(--brand-soft);
  color: var(--brand);
}
.meta-time { font-size: 12px; color: var(--text-3); }
.chapter-lead {
  font-size: 15.5px;
  color: var(--text-2);
  margin: 0 0 24px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
}

/* Prose */
.doc-h1 {
  font-size: 30px;
  line-height: 1.25;
  letter-spacing: -0.02em;
  margin: 0 0 12px;
}
.doc-h2 {
  font-size: 21px;
  line-height: 1.35;
  margin: 36px 0 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-soft);
  scroll-margin-top: 76px;
}
.doc-h3 {
  font-size: 16.5px;
  line-height: 1.4;
  margin: 24px 0 10px;
  scroll-margin-top: 76px;
}
.h-anchor {
  margin-left: 8px;
  color: var(--brand);
  text-decoration: none;
  opacity: 0;
  font-weight: 400;
}
.doc-h2:hover .h-anchor, .doc-h3:hover .h-anchor { opacity: 0.7; }
.doc-prose p { margin: 0 0 14px; color: var(--text); }
.doc-prose ul, .doc-prose ol { margin: 0 0 16px; padding-left: 22px; }
.doc-prose li { margin: 6px 0; }
.doc-prose code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
  font-size: 0.88em;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--inline-code-bg);
  color: var(--inline-code-text);
}
.doc-prose a { color: var(--brand); text-decoration: none; }
.doc-prose a:hover { text-decoration: underline; }

/* Tables */
.table-wrap {
  overflow-x: auto;
  margin: 16px 0 22px;
  border: 1px solid var(--border);
  border-radius: 10px;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
}
th {
  background: var(--bg-soft);
  color: var(--text);
  font-weight: 600;
  padding: 10px 13px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
td {
  padding: 10px 13px;
  border-bottom: 1px solid var(--border-soft);
  color: var(--text-2);
  vertical-align: top;
}
tr:last-child td { border-bottom: none; }
tbody tr:hover { background: color-mix(in srgb, var(--brand-soft) 35%, transparent); }

/* Callouts */
.callout {
  margin: 18px 0 22px;
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--border);
  border-left-width: 4px;
  background: var(--bg-soft);
}
.callout-title { font-weight: 700; font-size: 13.5px; margin-bottom: 6px; }
.callout-body > :last-child { margin-bottom: 0; }
.callout-tip { border-left-color: #10b981; background: color-mix(in srgb, #10b981 7%, var(--bg-soft)); }
.callout-tip .callout-title { color: #059669; }
.callout-info { border-left-color: #3b82f6; background: color-mix(in srgb, #3b82f6 7%, var(--bg-soft)); }
.callout-info .callout-title { color: #2563eb; }
.callout-warning { border-left-color: #f59e0b; background: color-mix(in srgb, #f59e0b 9%, var(--bg-soft)); }
.callout-warning .callout-title { color: #d97706; }
.callout-danger { border-left-color: #ef4444; background: color-mix(in srgb, #ef4444 8%, var(--bg-soft)); }
.callout-danger .callout-title { color: #dc2626; }
.callout-sop { border-left-color: #8b5cf6; background: color-mix(in srgb, #8b5cf6 8%, var(--bg-soft)); }
.callout-sop .callout-title { color: #7c3aed; }

/* Real UI screenshots */
.doc-shot {
  margin: 14px 0 20px;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid #1e293b;
  background: var(--bg-soft);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18);
}
.doc-shot img {
  display: block;
  width: 100%;
  height: auto;
}

/* Code Blocks */
.code-block {
  margin: 14px 0 20px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid #1e293b;
  background: var(--code-bg);
}
.code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 14px;
  background: #1e293b;
  font-size: 11.5px;
  color: #94a3b8;
}
.copy-btn {
  background: #334155;
  color: #f8fafc;
  border: none;
  border-radius: 5px;
  padding: 3px 10px;
  font-size: 11.5px;
  cursor: pointer;
}
.copy-btn:hover { background: #2563eb; }
.code-block pre {
  margin: 0;
  padding: 14px 16px;
  overflow-x: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
  font-size: 13px;
  line-height: 1.6;
  color: var(--code-text);
}
.code-block pre code { background: none; color: inherit; padding: 0; }

/* Tabs */
.doc-tabs {
  margin: 16px 0 22px;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  background: var(--bg-soft);
}
.tab-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 8px 10px 0;
  border-bottom: 1px solid var(--border);
  background: var(--bg-mute);
}
.tab-btn {
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  padding: 7px 12px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-2);
  cursor: pointer;
}
.tab-btn.active {
  color: var(--brand);
  border-bottom-color: var(--brand);
  font-weight: 600;
}
.tab-panel { display: none; padding: 14px 16px; }
.tab-panel.active { display: block; }
.tab-panel > :last-child { margin-bottom: 0; }

/* Diagrams */
.doc-diagram {
  margin: 20px 0 24px;
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
  background: var(--bg-soft);
  box-shadow: var(--shadow-sm);
}
.diagram-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-mute);
}
.diagram-tag {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 5px;
  background: var(--brand-soft);
  color: var(--brand);
}
.diagram-title { font-size: 13px; font-weight: 600; color: var(--text); }
.diagram-svg { display: block; width: 100%; height: auto; }
.svg-col-title { font-size: 12.5px; font-weight: 700; fill: var(--text); }
.svg-node-t { font-size: 12px; font-weight: 700; fill: var(--text); }
.svg-node-s { font-size: 10.5px; fill: var(--text-3); }
.svg-badge-text { font-size: 10.5px; font-weight: 600; fill: #3b82f6; }
.diagram-caption {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  padding: 10px 14px;
  font-size: 12.5px;
  color: var(--text-2);
  border-top: 1px solid var(--border);
}

/* Interactive Widgets */
.doc-widget {
  margin: 20px 0 24px;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px 18px;
  background: var(--bg-soft);
}
.widget-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}
.widget-head h4 { margin: 0; font-size: 15px; }
.widget-badge {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 5px;
  background: #10b98122;
  color: #059669;
}
.chk-progress { font-size: 13px; color: var(--text-2); }
.chk-reset {
  margin-left: auto;
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--text-2);
  border-radius: 6px;
  padding: 3px 10px;
  font-size: 12px;
  cursor: pointer;
}
.chk-bar {
  height: 6px;
  border-radius: 99px;
  background: var(--bg-mute);
  overflow: hidden;
  margin-bottom: 12px;
}
.chk-bar-fill { height: 100%; background: linear-gradient(90deg, #2563eb, #10b981); transition: width .2s; }
.chk-list { display: flex; flex-direction: column; gap: 8px; }
.chk-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--bg);
  border: 1px solid var(--border-soft);
  cursor: pointer;
  font-size: 13.5px;
}
.chk-item input { margin-top: 4px; accent-color: var(--brand); }
.chk-item input:checked + span { text-decoration: line-through; opacity: 0.62; }

/* Calculator */
.calc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; margin-bottom: 16px; }
.calc-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--text-2); }
.calc-field input[type="range"] { width: 100%; accent-color: var(--brand); }
.calc-toggles { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 10px 18px; font-size: 13px; color: var(--text-2); }
.calc-toggles label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
.calc-results { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
.calc-stat {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.calc-label { font-size: 11.5px; color: var(--text-3); }
.calc-num { font-size: 18px; color: var(--brand); }
.calc-advice { font-size: 13.5px; color: #059669; }

/* Pager */
.pager {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin-top: 44px;
  padding-top: 22px;
  border-top: 1px solid var(--border);
}
.pager-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: 10px;
  text-decoration: none;
  color: var(--text);
  transition: border-color .15s, background .15s;
}
.pager-card:hover { border-color: var(--brand); background: var(--bg-soft); }
.pager-next { text-align: right; }
.pager-dir { font-size: 12px; color: var(--text-3); }

/* Right TOC */
.toc {
  position: fixed;
  top: var(--header-h);
  bottom: 0;
  right: 0;
  width: var(--toc-w);
  padding: 24px 16px;
  overflow-y: auto;
  border-left: 1px solid var(--border-soft);
}
.toc-title { font-size: 11.5px; font-weight: 700; color: var(--text-3); margin-bottom: 10px; text-transform: uppercase; }
.toc-list { list-style: none; padding: 0; margin: 0; }
.toc-list li { margin: 4px 0; }
.toc-list a {
  display: block;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--text-3);
  text-decoration: none;
  padding: 3px 0 3px 10px;
  border-left: 2px solid transparent;
}
.toc-list a.l3 { padding-left: 20px; font-size: 12px; }
.toc-list a:hover { color: var(--text); }
.toc-list a.active { color: var(--brand); border-left-color: var(--brand); font-weight: 600; }

/* Search Modal */
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(15, 23, 42, 0.55);
  backdrop-filter: blur(4px);
  display: none;
  align-items: flex-start;
  justify-content: center;
  padding-top: 10vh;
}
.modal-backdrop.open { display: flex; }
.search-modal {
  width: min(640px, 92vw);
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}
.search-input-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
}
.search-input-wrap input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 15px;
}
.search-results {
  max-height: 56vh;
  overflow-y: auto;
  padding: 8px;
}
.sr-item {
  display: block;
  padding: 10px 12px;
  border-radius: 8px;
  text-decoration: none;
  color: var(--text);
  cursor: pointer;
}
.sr-item:hover, .sr-item.active { background: var(--brand-soft); }
.sr-title { font-weight: 600; font-size: 14px; }
.sr-meta { font-size: 11.5px; color: var(--brand); margin-bottom: 2px; }
.sr-snip { font-size: 12.5px; color: var(--text-3); margin-top: 2px; }
.sr-snip mark, .sr-title mark { background: #fde04766; color: inherit; border-radius: 3px; padding: 0 2px; }
.search-foot {
  padding: 8px 14px;
  border-top: 1px solid var(--border);
  font-size: 11.5px;
  color: var(--text-3);
  display: flex;
  justify-content: space-between;
}

/* Responsive */
@media (max-width: 1180px) {
  .toc { display: none; }
  .main { margin-right: 0; padding: 28px 28px 64px; }
}
@media (max-width: 860px) {
  .menu-btn { display: inline-flex; }
  .sidebar { transform: translateX(-100%); transition: transform .2s; }
  .sidebar.open { transform: translateX(0); box-shadow: var(--shadow-lg); }
  .main { margin-left: 0; padding: 22px 16px 56px; }
  .pager { grid-template-columns: 1fr; }
}

/* Print / PDF Export */
@media print {
  .topbar, .sidebar, .toc, .pager, .copy-btn, .chk-reset { display: none !important; }
  .layout { display: block; padding-top: 0; }
  .main { margin: 0; padding: 0; }
  .doc-chapter[hidden] { display: block !important; page-break-before: always; }
  .doc-chapter { max-width: none; }
  body { background: #fff; color: #000; font-size: 11.5pt; }
}
</style>
</head>
<body>

<header class="topbar">
  <div style="display:flex;align-items:center;gap:8px;">
    <button type="button" class="icon-btn menu-btn" id="btn-menu">☰ 目录</button>
    <a class="brand-wrap" href="#01-overview" data-goto="01-overview">
      <span class="brand-logo">X</span>
      <span>xMedia 产品手册</span>
      <span class="brand-ver">v2.0 · 完整版</span>
    </a>
  </div>
  <button type="button" class="search-trigger" id="btn-search">
    <span>🔍 搜索功能、快捷键、端口或报错…</span>
    <kbd>⌘K</kbd>
  </button>
  <div class="top-actions">
    <button type="button" class="icon-btn" id="btn-theme" title="切换浅色/深色模式">🌙 深色</button>
    <button type="button" class="icon-btn" id="btn-print" title="打印或导出全册 PDF">🖨 导出 PDF</button>
  </div>
</header>

<div class="layout">
  <aside class="sidebar" id="sidebar" aria-label="手册章节导航">
    ${sidebarHtml}
  </aside>

  <main class="main" id="main">
    ${articlesHtml}
  </main>

  <aside class="toc" aria-label="本页目录">
    <div class="toc-title">本页目录</div>
    <ul class="toc-list" id="toc-list"></ul>
  </aside>
</div>

<div class="modal-backdrop" id="search-modal" role="dialog" aria-modal="true" aria-label="全文搜索">
  <div class="search-modal">
    <div class="search-input-wrap">
      <span>🔍</span>
      <input type="text" id="search-input" placeholder="输入关键词，例如：4K 代理流、pgm-replay、8890、黑屏、AFV…" autocomplete="off">
      <button type="button" class="icon-btn" id="search-close">Esc</button>
    </div>
    <div class="search-results" id="search-results"></div>
    <div class="search-foot">
      <span>支持多关键词空格分词检索（覆盖全部 12 章正文、表格与快捷键）</span>
      <span>↑↓ 选择 · Enter 跳转</span>
    </div>
  </div>
</div>

<script>
const DOC_INDEX = ${JSON.stringify(searchIndex)};

(() => {
  const sidebar = document.getElementById('sidebar');
  const tocList = document.getElementById('toc-list');
  const chapters = Array.from(document.querySelectorAll('.doc-chapter'));
  const navLinks = Array.from(document.querySelectorAll('.nav-link'));
  let activeChapterId = DOC_INDEX[0]?.id || '01-overview';
  let scrollObserver = null;

  function showChapter(id, anchorId, syncHash) {
    const target = chapters.find(c => c.dataset.chapter === id) || chapters[0];
    if (!target) return;
    activeChapterId = target.dataset.chapter;
    chapters.forEach(c => {
      const active = (c === target);
      c.hidden = !active;
      c.style.display = active ? 'block' : 'none';
    });
    navLinks.forEach(a => { a.classList.toggle('active', a.dataset.chapter === activeChapterId); });
    sidebar.classList.remove('open');
    renderToc(activeChapterId);
    if (syncHash) {
      const nextHash = '#' + activeChapterId + (anchorId ? '/' + anchorId : '');
      try { history.replaceState(null, '', nextHash); } catch {}
    }
    if (anchorId) {
      const el = document.getElementById(anchorId);
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    }
    try { window.scrollTo(0, 0); } catch {}
  }

  function renderToc(chapterId) {
    const meta = DOC_INDEX.find(x => x.id === chapterId);
    if (!meta || !meta.headings.length) {
      tocList.innerHTML = '<li style="font-size:12px;color:var(--text-3)">本章无子标题</li>';
      return;
    }
    tocList.innerHTML = meta.headings
      .map(h => \`<li><a href="#\${chapterId}/\${h.id}" class="l\${h.level}" data-ch="\${chapterId}" data-toc-id="\${h.id}">\${h.text}</a></li>\`)
      .join('');
    if (scrollObserver) { scrollObserver.disconnect(); scrollObserver = null; }
    if (typeof IntersectionObserver !== 'undefined') {
      const tocLinks = Array.from(tocList.querySelectorAll('a'));
      scrollObserver = new IntersectionObserver(entries => {
        for (const e of entries) {
          if (e.isIntersecting) {
            tocLinks.forEach(a => a.classList.toggle('active', a.dataset.tocId === e.target.id));
          }
        }
      }, { rootMargin: '-70px 0px -70% 0px' });
      meta.headings.forEach(h => {
        const el = document.getElementById(h.id);
        if (el) scrollObserver.observe(el);
      });
    }
  }

  function navigateFromHash(rawHash) {
    const raw = String(rawHash || '').replace(/^#/, '');
    if (!raw) { showChapter(DOC_INDEX[0].id, '', false); return; }
    const parts = raw.split('/');
    showChapter(parts[0], parts[1] || '', false);
  }

  // Direct click delegation so sidebar, pager, brand, TOC, and search links work everywhere
  document.addEventListener('click', e => {
    const link = e.target.closest('a.nav-link, a.pager-card, a.brand-wrap, .toc-list a, a.h-anchor, a.sr-item');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    if (!href.startsWith('#')) return;
    e.preventDefault();
    const raw = href.slice(1);
    const parts = raw.split('/');
    showChapter(parts[0], parts[1] || '', true);
    if (link.classList.contains('sr-item')) closeSearch();
  });

  window.addEventListener('hashchange', () => navigateFromHash(location.hash));
  navigateFromHash(location.hash);

  // Collapsible sidebar parts
  document.querySelectorAll('.nav-part-title').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = btn.closest('.nav-part');
      const collapsed = p.classList.toggle('collapsed');
      btn.setAttribute('aria-expanded', String(!collapsed));
    });
  });

  // Mobile menu
  document.getElementById('btn-menu').addEventListener('click', () => sidebar.classList.toggle('open'));

  // Theme toggle
  const btnTheme = document.getElementById('btn-theme');
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    btnTheme.textContent = t === 'dark' ? '☀️ 浅色' : '🌙 深色';
    try { localStorage.setItem('xmedia-docs-theme', t); } catch {}
  }
  try {
    const saved = localStorage.getItem('xmedia-docs-theme');
    if (saved === 'dark' || saved === 'light') applyTheme(saved);
  } catch {}
  btnTheme.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  // Print / Export PDF
  document.getElementById('btn-print').addEventListener('click', () => window.print());

  // Tabs
  document.querySelectorAll('.doc-tabs').forEach(group => {
    const btns = group.querySelectorAll('.tab-btn');
    const panels = group.querySelectorAll('.tab-panel');
    btns.forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = btn.dataset.tabIdx;
        btns.forEach(b => b.classList.toggle('active', b.dataset.tabIdx === idx));
        panels.forEach(p => p.classList.toggle('active', p.dataset.tabIdx === idx));
      });
    });
  });

  // Copy code buttons
  document.querySelectorAll('.copy-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const code = btn.closest('.code-block')?.querySelector('code')?.textContent || '';
      try {
        await navigator.clipboard.writeText(code);
        btn.textContent = '✓ 已复制';
        setTimeout(() => { btn.textContent = '复制'; }, 1500);
      } catch {
        btn.textContent = '请手动复制';
      }
    });
  });

  // Interactive Checklists with localStorage persistence
  document.querySelectorAll('.checklist-widget').forEach(w => {
    const id = w.dataset.checklist;
    const boxes = Array.from(w.querySelectorAll('input[type="checkbox"]'));
    const doneEl = w.querySelector('.chk-done');
    const fillEl = w.querySelector('.chk-bar-fill');
    const storeKey = 'xmedia-docs-chk-' + id;

    function sync() {
      const done = boxes.filter(b => b.checked).length;
      doneEl.textContent = String(done);
      fillEl.style.width = (boxes.length ? Math.round((done / boxes.length) * 100) : 0) + '%';
      try { localStorage.setItem(storeKey, JSON.stringify(boxes.map(b => b.checked))); } catch {}
    }
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey) || '[]');
      boxes.forEach((b, idx) => { if (saved[idx]) b.checked = true; });
    } catch {}
    sync();
    boxes.forEach(b => b.addEventListener('change', sync));
    w.querySelector('.chk-reset')?.addEventListener('click', () => {
      boxes.forEach(b => { b.checked = false; });
      sync();
    });
  });

  // Interactive Bandwidth & Storage Calculator
  const calcEl = document.querySelector('.calc-widget');
  if (calcEl) {
    const cams = document.getElementById('calc-cams');
    const br = document.getElementById('calc-br');
    const hrs = document.getElementById('calc-hrs');
    const iso = document.getElementById('calc-iso');
    const pgm = document.getElementById('calc-pgm');
    const proxy = document.getElementById('calc-proxy');
    const dual = document.getElementById('calc-dual');

    function recompute() {
      const c = Number(cams.value);
      const b = Number(br.value);
      const h = Number(hrs.value);
      document.getElementById('calc-cams-val').textContent = String(c);
      document.getElementById('calc-br-val').textContent = String(b);
      document.getElementById('calc-hrs-val').textContent = String(h);

      const outStreams = dual.checked ? 2 : 1;
      const outBw = b * outStreams * 1.5;

      const recStreams = (iso.checked ? c : 0) + (pgm.checked ? 1 : 0);
      const proxyMbps = proxy.checked ? c * 2.5 : 0;
      const totalRecMbps = recStreams * b + proxyMbps;
      const totalGB = (totalRecMbps * 3600 * h) / 8 / 1024;
      const ioMBs = totalRecMbps / 8;

      document.getElementById('calc-out-bw').textContent = outBw.toFixed(1) + ' Mbps';
      document.getElementById('calc-out-gb').textContent = totalGB.toFixed(1) + ' GB';
      document.getElementById('calc-out-io').textContent = ioMBs.toFixed(1) + ' MB/s';

      const advise = ioMBs > 40 || c >= 4
        ? \`NVMe SSD（余量 ≥ \${Math.ceil(totalGB * 2)} GB）\`
        : \`SATA / NVMe SSD（余量 ≥ \${Math.max(50, Math.ceil(totalGB * 2))} GB）\`;
      document.getElementById('calc-out-disk').textContent = advise;
    }
    [cams, br, hrs, iso, pgm, proxy, dual].forEach(el => el.addEventListener('input', recompute));
    recompute();
  }

  // Global Cmd+K / Ctrl+K Full-Text Search
  const modal = document.getElementById('search-modal');
  const sInput = document.getElementById('search-input');
  const sResults = document.getElementById('search-results');
  let flatHits = [];
  let selIdx = 0;

  function openSearch() {
    modal.classList.add('open');
    sInput.value = '';
    runSearch('');
    setTimeout(() => sInput.focus(), 20);
  }
  function closeSearch() { modal.classList.remove('open'); }

  function highlight(text, terms) {
    let out = text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    for (const t of terms) {
      if (!t) continue;
      const re = new RegExp('(' + t.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&') + ')', 'gi');
      out = out.replace(re, '<mark>$1</mark>');
    }
    return out;
  }

  function runSearch(q) {
    const terms = q.trim().toLowerCase().split(/\\s+/).filter(Boolean);
    flatHits = [];
    if (!terms.length) {
      flatHits = DOC_INDEX.slice(0, 8).map(ch => ({
        chId: ch.id, anchor: '', meta: ch.part, title: ch.title, snip: ch.summary
      }));
    } else {
      for (const ch of DOC_INDEX) {
        const hay = (ch.title + ' ' + ch.summary + ' ' + ch.text).toLowerCase();
        if (!terms.every(t => hay.includes(t))) continue;
        // Prefer matching heading if found
        let matchedHeading = ch.headings.find(h => terms.some(t => h.text.toLowerCase().includes(t)));
        const idxPos = ch.text.toLowerCase().indexOf(terms[0]);
        const start = Math.max(0, idxPos - 32);
        const snip = idxPos >= 0 ? (start > 0 ? '…' : '') + ch.text.slice(start, start + 115) + '…' : ch.summary;
        flatHits.push({
          chId: ch.id,
          anchor: matchedHeading ? matchedHeading.id : '',
          meta: ch.part + (matchedHeading ? ' · ' + matchedHeading.text : ''),
          title: ch.title,
          snip
        });
      }
    }
    selIdx = 0;
    if (!flatHits.length) {
      sResults.innerHTML = '<div style="padding:24px;text-align:center;color:var(--text-3)">未找到匹配结果，请尝试更简短的关键词（如 4K、SRT、CUT、黑屏）</div>';
      return;
    }
    sResults.innerHTML = flatHits
      .map((h, i) => \`<a class="sr-item\${i===0?' active':''}" data-idx="\${i}" href="#\${h.chId}\${h.anchor?'/'+h.anchor:''}">
        <div class="sr-meta">\${highlight(h.meta, terms)}</div>
        <div class="sr-title">\${highlight(h.title, terms)}</div>
        <div class="sr-snip">\${highlight(h.snip, terms)}</div>
      </a>\`)
      .join('');
    sResults.querySelectorAll('.sr-item').forEach(el => {
      el.addEventListener('click', () => closeSearch());
    });
  }

  document.getElementById('btn-search').addEventListener('click', openSearch);
  document.getElementById('search-close').addEventListener('click', closeSearch);
  modal.addEventListener('click', e => { if (e.target === modal) closeSearch(); });
  sInput.addEventListener('input', () => runSearch(sInput.value));

  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      modal.classList.contains('open') ? closeSearch() : openSearch();
      return;
    }
    if (!modal.classList.contains('open')) return;
    if (e.key === 'Escape') { closeSearch(); return; }
    const items = sResults.querySelectorAll('.sr-item');
    if (!items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      selIdx = (selIdx + 1) % items.length;
      items.forEach((el, i) => el.classList.toggle('active', i === selIdx));
      items[selIdx].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selIdx = (selIdx - 1 + items.length) % items.length;
      items.forEach((el, i) => el.classList.toggle('active', i === selIdx));
      items[selIdx].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      items[selIdx].click();
    }
  });
})();
</script>
</body>
</html>
`

fs.writeFileSync(OUTPUT_HTML, fullHtml, 'utf8')
console.log(`Built xMedia product manual: ${OUTPUT_HTML}`)
console.log(`Chapters: ${chapters.length}, Total size: ${(Buffer.byteLength(fullHtml, 'utf8') / 1024).toFixed(1)} KB`)
