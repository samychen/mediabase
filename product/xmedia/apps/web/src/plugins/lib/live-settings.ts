// live-settings.ts — Drawer settings panels (transcode, watermark, auth, record, retry) for Live Studio.
import { escHtml } from './agent-md.js'
import {
  ABR_LADDERS,
  BUILTIN_PRESETS,
  WATERMARK_POSITIONS,
  fmtBitrate,
  fmtResolution,
  type LiveConfig,
} from './live-config.js'

export function renderPresetDetail(c: LiveConfig): string {
  const preset = BUILTIN_PRESETS.find((p) => p.id === c.selectedPreset) ?? BUILTIN_PRESETS[2]!
  if (preset.id === 'passthrough') return '<span style="color:var(--xm-accent)">直通模式：不转码，原封不动转发。要求源已为标准编码（H.264 + AAC，关键帧间隔规律）。</span>'
  if (preset.id === 'audio-only') return '<span style="color:var(--xm-accent)">纯音频模式：仅转码音频为 AAC，视频轨丢弃。适合电台/播客直播。</span>'
  return `
    <strong>${preset.name}</strong> · ${preset.desc}
    <br>编码器: <code>${preset.videoCodec}</code> / <code>${preset.audioCodec}</code> · 码率: <code>${fmtBitrate(preset.videoBitrate)}</code> / <code>${fmtBitrate(preset.audioBitrate)}</code>
    <br>分辨率: <code>${fmtResolution(preset.width, preset.height)}</code> · 帧率: <code>${preset.fps}fps</code> · GOP: <code>${preset.gop}</code> · Profile: <code>${preset.profile}</code>
    <br>FFmpeg preset: <code>veryfast</code> · tune: <code>zerolatency</code>
  `
}

export function renderABRDetail(c: LiveConfig): string {
  const ladder = ABR_LADDERS[c.abrLadder] ?? ABR_LADDERS['live-standard']!
  const presets = ladder.presets.length ? ladder.presets : c.customPresets
  if (presets.length === 0) return '<span style="color:var(--xm-danger)">未选择任何预设，请至少勾选一个</span>'
  const rows = presets.map((pid) => {
    const p = BUILTIN_PRESETS.find((x) => x.id === pid)
    return p ? `<tr><td>${p.name}</td><td>${fmtBitrate(p.videoBitrate)}</td><td>${fmtResolution(p.width, p.height)}</td><td>${p.fps}fps</td><td>${p.gop}</td><td>${p.profile}</td></tr>` : ''
  }).join('')
  const totalKbps = presets.reduce((sum, pid) => sum + (BUILTIN_PRESETS.find((p) => p.id === pid)?.videoBitrate ?? 0), 0)
  return `
    <strong>${ladder.name}</strong> · 共 ${presets.length} 档 · ${ladder.desc}
    <table class="jobs" style="margin-top:8px;font-size:11px">
      <thead><tr><th>预设</th><th>视频码率</th><th>分辨率</th><th>帧率</th><th>GOP</th><th>Profile</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    总估算出流带宽: <strong>${fmtBitrate(totalKbps)}</strong> (不含音频/开销)
  `
}

export function renderPresetMode(c: LiveConfig): string {
  return `
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
      <span class="label">选择预设</span>
      <select id="preset-select" class="btn" style="min-width:200px;padding:6px 12px">
        ${BUILTIN_PRESETS.map((p) => `<option value="${p.id}" ${p.id === c.selectedPreset ? 'selected' : ''}>${p.name} ${p.id !== 'passthrough' && p.id !== 'audio-only' ? `(${fmtBitrate(p.videoBitrate)} / ${fmtResolution(p.width, p.height)} @ ${p.fps}fps)` : ''}</option>`).join('')}
      </select>
    </div>
    <div id="preset-detail" style="margin-top:8px;padding:10px;background:var(--xm-panel-soft);border-radius:8px;font-size:12px;font-family:var(--xm-mono)">
      ${renderPresetDetail(c)}
    </div>
    <p class="hint">「直通」不转码直接转发；「纯音频」仅转码音频轨。其余预设均为重新编码，保证规律关键帧。如需调整参数，请切换到「完全自定义」模式。</p>
  `
}

export function renderABRMode(c: LiveConfig): string {
  const ladder = ABR_LADDERS[c.abrLadder] ?? ABR_LADDERS['live-standard']!
  const presets = ladder.presets.length ? ladder.presets : c.customPresets
  return `
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
      <span class="label">阶梯预设</span>
      <select id="abr-ladder" class="btn" style="min-width:200px;padding:6px 12px">
        ${Object.entries(ABR_LADDERS).map(([k, v]) => `<option value="${k}" ${k === c.abrLadder ? 'selected' : ''}>${v.name}</option>`).join('')}
      </select>
    </div>
    <div id="abr-custom-row" style="display:${c.abrLadder === 'custom' ? '' : 'none'};margin-bottom:8px">
      <span class="label">自定义勾选预设：</span>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-left:60px">
        ${BUILTIN_PRESETS.filter((p) => !['passthrough', 'audio-only'].includes(p.id)).map((p) => `
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer">
            <input type="checkbox" class="abr-preset-check" data-preset="${p.id}" ${presets.includes(p.id) ? 'checked' : ''}>
            ${p.name} (${fmtBitrate(p.videoBitrate)}/${fmtResolution(p.width, p.height)})
          </label>
        `).join('')}
      </div>
    </div>
    <div id="abr-detail" style="padding:10px;background:var(--xm-panel-soft);border-radius:8px;font-size:12px;font-family:var(--xm-mono)">
      ${renderABRDetail(c)}
    </div>
    <p class="hint">ABR 模式下，「开播」会并发启动 ${presets.length} 个编码任务，分别推向 <code>${escHtml(c.path || 'live-xxx')}_1080p</code> / <code>_720p</code> 等子路径。播放端通过 hls.js 支持自适应码率切换。</p>
  `
}

export function renderCustomMode(c: LiveConfig): string {
  const cu = c.custom
  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-bottom:8px">
      <div><label class="label">视频编码器</label><select id="vcodec" class="btn" style="width:100%"><option value="libx264" ${cu.videoCodec === 'libx264' ? 'selected' : ''}>libx264 (CPU)</option><option value="h264_nvenc" ${cu.videoCodec === 'h264_nvenc' ? 'selected' : ''}>h264_nvenc (NVIDIA 硬编)</option><option value="hevc_nvenc" ${cu.videoCodec === 'hevc_nvenc' ? 'selected' : ''}>hevc_nvenc (NVIDIA HEVC 硬编)</option><option value="h264_vaapi" ${cu.videoCodec === 'h264_vaapi' ? 'selected' : ''}>h264_vaapi (Linux VAAPI)</option><option value="hevc_vaapi" ${cu.videoCodec === 'hevc_vaapi' ? 'selected' : ''}>hevc_vaapi (Linux VAAPI HEVC)</option><option value="h264_qsv" ${cu.videoCodec === 'h264_qsv' ? 'selected' : ''}>h264_qsv (Intel QSV)</option><option value="hevc_qsv" ${cu.videoCodec === 'hevc_qsv' ? 'selected' : ''}>hevc_qsv (Intel QSV HEVC)</option><option value="h264_videotoolbox" ${cu.videoCodec === 'h264_videotoolbox' ? 'selected' : ''}>h264_videotoolbox (macOS 硬编)</option><option value="hevc" ${cu.videoCodec === 'hevc' ? 'selected' : ''}>hevc (HEVC 硬编优先)</option><option value="h264_amf" ${cu.videoCodec === 'h264_amf' ? 'selected' : ''}>h264_amf (AMD)</option><option value="libx265" ${cu.videoCodec === 'libx265' ? 'selected' : ''}>libx265 (HEVC CPU)</option><option value="copy" ${cu.videoCodec === 'copy' ? 'selected' : ''}>copy (直通)</option></select></div>
      <div><label class="label">音频编码器</label><select id="acodec" class="btn" style="width:100%"><option value="aac" ${cu.audioCodec === 'aac' ? 'selected' : ''}>aac</option><option value="libmp3lame" ${cu.audioCodec === 'libmp3lame' ? 'selected' : ''}>mp3</option><option value="copy" ${cu.audioCodec === 'copy' ? 'selected' : ''}>copy</option><option value="none" ${cu.audioCodec === 'none' ? 'selected' : ''}>无音频</option></select></div>
      <div><label class="label">视频码率</label><input id="vbitrate" type="number" class="grow" min="0" max="50000" step="100" value="${cu.videoBitrate}" placeholder="Kbps, 0=VBR"></div>
      <div><label class="label">音频码率</label><input id="abitrate" type="number" class="grow" min="0" max="512" step="8" value="${cu.audioBitrate}" placeholder="Kbps"></div>
      <div><label class="label">宽度</label><input id="width" type="number" class="grow" min="0" max="7680" step="2" value="${cu.width}"></div>
      <div><label class="label">高度</label><input id="height" type="number" class="grow" min="0" max="4320" step="2" value="${cu.height}"></div>
      <div><label class="label">帧率</label><input id="fps" type="number" class="grow" min="1" max="120" step="1" value="${cu.fps}"></div>
      <div><label class="label">GOP 大小</label><input id="gop" type="number" class="grow" min="0" max="500" step="1" value="${cu.gop}" placeholder="0=自动(2*fps)"></div>
      <div><label class="label">H.264 Profile</label><select id="profile" class="btn" style="width:100%"><option value="baseline" ${cu.profile === 'baseline' ? 'selected' : ''}>baseline（实时推流固定值）</option><option value="main" ${cu.profile === 'main' ? 'selected' : ''}>main（仅离线转码生效）</option><option value="high" ${cu.profile === 'high' ? 'selected' : ''}>high（仅离线转码生效）</option></select></div>
      <div><label class="label">FFmpeg preset</label><select id="ffmpeg-preset" class="btn" style="width:100%"><option value="ultrafast" ${cu.preset === 'ultrafast' ? 'selected' : ''}>ultrafast</option><option value="superfast" ${cu.preset === 'superfast' ? 'selected' : ''}>superfast</option><option value="veryfast" ${cu.preset === 'veryfast' ? 'selected' : ''}>veryfast</option><option value="faster" ${cu.preset === 'faster' ? 'selected' : ''}>faster</option><option value="fast" ${cu.preset === 'fast' ? 'selected' : ''}>fast</option><option value="medium" ${cu.preset === 'medium' ? 'selected' : ''}>medium</option></select></div>
      <div><label class="label">FFmpeg tune</label><select id="ffmpeg-tune" class="btn" style="width:100%"><option value="zerolatency" ${cu.tune === 'zerolatency' ? 'selected' : ''}>zerolatency</option><option value="fastdecode" ${cu.tune === 'fastdecode' ? 'selected' : ''}>fastdecode</option><option value="film" ${cu.tune === 'film' ? 'selected' : ''}>film</option><option value="animation" ${cu.tune === 'animation' ? 'selected' : ''}>animation</option><option value="" ${cu.tune === '' ? 'selected' : ''}>无</option></select></div>
    </div>
    <p class="hint">完全自定义模式：所有参数直接透传给 FFmpeg。建议保持 <code>zerolatency</code> tune 以获得最低延迟。</p>
  `
}

export function renderTranscodePanel(el: HTMLElement, c: LiveConfig): void {
  const panel = el.querySelector<HTMLElement>('#transcode-panel')
  if (!panel) return
  const mode = c.transcodeMode
  panel.innerHTML = `
    <div class="row" style="margin-bottom:12px;gap:16px;align-items:center;flex-wrap:wrap">
      <span class="label">转码模式</span>
      <select id="transcode-mode" class="btn" style="padding:6px 12px;min-width:160px">
        <option value="preset" ${mode === 'preset' ? 'selected' : ''}>单预设</option>
        <option value="abr" ${mode === 'abr' ? 'selected' : ''}>ABR 多码率阶梯</option>
        <option value="custom" ${mode === 'custom' ? 'selected' : ''}>完全自定义</option>
      </select>
      <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer" title="同步生成 360p H.264 伴生代理流 (<path>_proxy)，用于多画面墙低开销监看">
        <input id="auto-proxy" type="checkbox" ${c.autoProxy ? 'checked' : ''}>
        <span>伴生代理流 (<code>_proxy</code> 360p)</span>
      </label>
    </div>
    <div id="mode-preset" style="display:${mode === 'preset' ? '' : 'none'}">${renderPresetMode(c)}</div>
    <div id="mode-abr" style="display:${mode === 'abr' ? '' : 'none'}">${renderABRMode(c)}</div>
    <div id="mode-custom" style="display:${mode === 'custom' ? '' : 'none'}">${renderCustomMode(c)}</div>
  `
}

export function renderWatermarkPanel(el: HTMLElement, c: LiveConfig): void {
  const host = el.querySelector<HTMLElement>('#watermark-panel')
  if (!host) return
  const wm = c.watermark
  host.innerHTML = `
    <div class="row" style="gap:12px;align-items:center;margin-bottom:8px">
      <span class="label">启用水印</span>
      <input id="wm-enabled" type="checkbox" ${wm.enabled ? 'checked' : ''}>
      <span class="label">类型</span>
      <select id="wm-type" class="btn" style="min-width:140px"><option value="image" ${wm.type === 'image' ? 'selected' : ''}>图片水印</option><option value="text" ${wm.type === 'text' ? 'selected' : ''}>文字水印（支持中文）</option></select>
    </div>
    <div id="wm-panel" style="display:${wm.enabled ? '' : 'none'}">
      <div id="wm-image-row" style="display:${wm.type === 'image' ? '' : 'none'}">
        <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">图片 URL</span><input id="wm-image" class="grow" placeholder="https://example.com/logo.png" value="${escHtml(wm.imageUrl)}"></div>
      </div>
      <div id="wm-text-row" style="display:${wm.type === 'text' ? '' : 'none'}">
        <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">文字内容</span><input id="wm-text" class="grow" value="${escHtml(wm.text)}"></div>
        <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">字号</span><input id="wm-fontsize" type="number" min="8" max="200" value="${wm.fontSize}" style="width:80px"><span class="label">颜色</span><input id="wm-color" type="color" value="${escHtml(wm.fontColor)}" style="width:40px;height:32px;border-radius:6px"></div>
      </div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">透明度</span><input id="wm-opacity" type="range" min="0" max="1" step="0.05" value="${wm.opacity}" style="flex:1 1 200px"><span id="wm-opacity-val" class="label">${(wm.opacity * 100).toFixed(0)}%</span></div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">位置</span><select id="wm-position" class="btn" style="min-width:140px">${WATERMARK_POSITIONS.map((p) => `<option value="${p.value}" ${p.value === wm.position ? 'selected' : ''}>${p.label}</option>`).join('')}</select><span class="label">边距</span><input id="wm-margin" type="number" min="0" max="100" value="${wm.margin}" style="width:80px">px</div>
    </div>
    <p class="hint">图片水印推荐透明 PNG/WebP；文字水印自动渲染为透明抗锯齿 PNG 后通过 <code>overlay</code> 叠加（支持中文与透明度）。</p>
  `
  const opacityEl = el.querySelector<HTMLInputElement>('#wm-opacity')
  const opacityVal = el.querySelector('#wm-opacity-val')
  if (opacityEl && opacityVal) {
    opacityEl.addEventListener('input', () => {
      opacityVal.textContent = (parseFloat(opacityEl.value) * 100).toFixed(0) + '%'
    })
  }
}

export function renderAuthPanel(el: HTMLElement, c: LiveConfig): void {
  const host = el.querySelector<HTMLElement>('#auth-panel')
  if (!host) return
  const auth = c.auth
  host.innerHTML = `
    <div class="row" style="gap:12px;align-items:center;margin-bottom:8px">
      <span class="label">启用鉴权</span>
      <input id="auth-enabled" type="checkbox" ${auth.enabled ? 'checked' : ''}>
    </div>
    <div id="auth-panel-inner" style="display:${auth.enabled ? '' : 'none'}">
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">Token</span><input id="auth-token" class="grow" placeholder="留空则不校验 Token" value="${escHtml(auth.token)}"><span class="label">过期(秒)</span><input id="auth-expire" type="number" min="60" max="86400" value="${auth.tokenExpire}" style="width:100px"></div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">Referer 白名单</span><input id="auth-referer" class="grow" placeholder="每行一个域名" value="${escHtml(auth.refererWhitelist)}"></div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">IP 白名单</span><input id="auth-ip-white" class="grow" placeholder="每行一个 CIDR" value="${escHtml(auth.ipWhitelist)}"></div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="label">IP 黑名单</span><input id="auth-ip-black" class="grow" placeholder="每行一个 CIDR" value="${escHtml(auth.ipBlacklist)}"></div>
    </div>
  `
}

export function renderRecordPanel(el: HTMLElement, c: LiveConfig): void {
  const host = el.querySelector<HTMLElement>('#record-panel')
  if (!host) return
  const rec = c.record
  host.innerHTML = `
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:center">
      <span class="label">启用录制</span>
      <input id="rec-enabled" type="checkbox" ${rec.enabled ? 'checked' : ''}>
      <span class="label">格式</span>
      <select id="rec-format" class="btn" style="min-width:120px"><option value="fmp4" ${rec.format === 'fmp4' ? 'selected' : ''}>fMP4 (推荐，可Seek)</option><option value="mp4" ${rec.format === 'mp4' ? 'selected' : ''}>MP4</option><option value="flv" ${rec.format === 'flv' ? 'selected' : ''}>FLV</option><option value="hls" ${rec.format === 'hls' ? 'selected' : ''}>HLS</option></select>
      <span class="label">分段时长</span><input id="rec-seg" type="number" min="2" max="600" value="${rec.segmentDuration}" style="width:80px">秒
      <span class="label">最大时长</span><input id="rec-max" type="number" min="0" max="86400" value="${rec.maxDuration}" style="width:80px">秒 (0=不限)
    </div>
    <div class="row" style="gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px;padding-top:10px;border-top:1px solid var(--xm-border,#222632)">
      <label class="row" for="rec-backup-enabled" style="gap:6px;align-items:center;cursor:pointer">
        <input id="rec-backup-enabled" type="checkbox" aria-label="一源多目标冗余备份" ${rec.backupEnabled ? 'checked' : ''}>
        <span class="label">一源多目标冗余备份</span>
      </label>
      <input id="rec-backup-out" class="grow" aria-label="冗余备份输出地址" value="${escHtml(rec.backupOut ?? '')}" placeholder="本地 MP4 路径（如 /tmp/pgm-backup.mp4）或备用 RTMP URL" style="min-width:260px;font-family:var(--xm-mono)">
      <span class="hint" style="margin:0">合成模式零额外编码开销；备份失败不中断主路</span>
    </div>
  `
}

export function renderRetryPanel(el: HTMLElement, c: LiveConfig): void {
  const host = el.querySelector<HTMLElement>('#retry-panel')
  if (!host) return
  const retry = c.retry
  host.innerHTML = `
    <div class="row" style="gap:12px;align-items:center;margin-bottom:10px">
      <label class="row" style="gap:6px;align-items:center;cursor:pointer">
        <span class="label">启用自动重试</span>
        <input id="retry-enabled" type="checkbox" ${retry.enabled ? 'checked' : ''}>
      </label>
    </div>
    <div style="display:grid;grid-template-columns:minmax(140px,1fr) minmax(140px,1fr) minmax(240px,2fr);gap:12px;align-items:end">
      <div style="display:flex;flex-direction:column;gap:4px">
        <label class="label" for="retry-max">最大重试次数</label>
        <input id="retry-max" type="number" min="0" max="10" value="${retry.maxRetries}" style="width:100%">
      </div>
      <div style="display:flex;flex-direction:column;gap:4px">
        <label class="label" for="retry-interval">重试间隔（秒）</label>
        <input id="retry-interval" type="number" min="1" max="300" value="${retry.retryInterval}" style="width:100%">
      </div>
      <div style="display:flex;flex-direction:column;gap:4px">
        <label class="label" for="retry-webhook">告警 Webhook</label>
        <input id="retry-webhook" placeholder="https://..." value="${escHtml(retry.alertWebhook)}" style="width:100%">
      </div>
    </div>
  `
}
