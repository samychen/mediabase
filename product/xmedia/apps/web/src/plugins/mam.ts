// 统一媒资剪辑库（MAM & Clip Library）：集中管理录像与导出片段，支持缩略图预览、真实音频波形定位、标签筛选与原生 clip.export 裁切导出。
import type { UiPanelDef, XMediaContext } from '../types.js'
import { escHtml } from './lib/agent-md.js'
import { fmtTimecode } from './lib/sync-math.js'
import { setVisibleInterval, type VisibleIntervalHandle } from './lib/visible-interval.js'
import {
  buildClipExportParams,
  buildMamReplayPayload,
  buildSyntheticWaveform,
  buildVerticalCropFilter,
  collectMamTags,
  deriveAspectExportPath,
  downsampleWaveform,
  filterMamClips,
  parseTagInput,
  type ClipAspect,
  type MamClip,
  type MamSortKey,
} from './lib/mam-core.js'

const STORAGE_MAM = 'xmedia:mam:clips:v1'

const MAM_STYLES = `
#view-mam .xm-mam-wrap { display:flex; flex-direction:column; gap:12px; }
#view-mam .xm-mam-head { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; }
#view-mam .xm-mam-bar { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
#view-mam .xm-mam-tags { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
#view-mam .xm-mam-tag { padding:4px 10px; border-radius:999px; font-size:11px; border:1px solid var(--xm-border); background:var(--xm-surface-2); color:var(--xm-text); cursor:pointer; }
#view-mam .xm-mam-tag.active { background:var(--xm-accent); border-color:var(--xm-accent); color:#fff; font-weight:600; }

#view-mam .xm-mam-layout { display:grid; grid-template-columns:1.15fr 1fr; gap:12px; align-items:start; }
@media (max-width: 1020px) { #view-mam .xm-mam-layout { grid-template-columns:1fr; } }

#view-mam .xm-mam-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(210px, 1fr)); gap:10px; }
#view-mam .xm-mam-card { border-radius:10px; border:1px solid var(--xm-border); background:var(--xm-surface-2); overflow:hidden; cursor:pointer; transition:border-color .15s; display:flex; flex-direction:column; }
#view-mam .xm-mam-card:hover, #view-mam .xm-mam-card.active { border-color:var(--xm-accent); box-shadow:0 0 0 1px rgba(59,130,246,.35); }
#view-mam .xm-mam-thumb { position:relative; aspect-ratio:16/9; background:#05070c; display:flex; align-items:center; justify-content:center; overflow:hidden; }
#view-mam .xm-mam-thumb video { width:100%; height:100%; object-fit:cover; }
#view-mam .xm-mam-dur { position:absolute; right:6px; bottom:6px; padding:2px 6px; border-radius:4px; background:rgba(0,0,0,.78); color:#fff; font-family:var(--xm-mono,monospace); font-size:10px; }
#view-mam .xm-mam-body { padding:8px 10px; display:flex; flex-direction:column; gap:5px; }
#view-mam .xm-mam-title { font-size:12px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
#view-mam .xm-mam-meta { font-size:11px; color:var(--xm-muted); display:flex; justify-content:space-between; }

#view-mam .xm-mam-player { width:100%; aspect-ratio:16/9; background:#05070c; border-radius:8px; display:block; }
#view-mam .xm-mam-wave { width:100%; height:64px; border-radius:8px; border:1px solid var(--xm-border); background:#0b101b; cursor:pointer; display:block; margin-top:8px; }
#view-mam .xm-mam-code { font-family:var(--xm-mono, monospace); font-size:11px; background:var(--xm-surface-2); border:1px solid var(--xm-border); border-radius:8px; padding:8px; word-break:break-all; margin-top:6px; }
`

function loadClips(): MamClip[] {
  try {
    const raw = localStorage.getItem(STORAGE_MAM)
    if (raw) {
      const parsed = JSON.parse(raw) as MamClip[]
      if (Array.isArray(parsed) && parsed.length > 0) return parsed
    }
  } catch { /* ignore */ }
  return [
    {
      id: 'demo-highlight-1',
      title: '示例 · 精彩慢动作高光片段',
      path: '/tmp/xmedia-clips/highlight-01.mp4',
      sourceStream: 'cam1',
      startSec: 0,
      endSec: 18,
      durationSec: 18,
      createdAt: new Date().toISOString(),
      tags: ['精彩瞬间', '慢动作', '9:16候选'],
      rating: 5,
      notes: '可通过上方「同步 MediaMTX 录像」自动载入真实录屏片段',
    },
  ]
}

const plugin: UiPanelDef = {
  id: 'mam',
  title: '媒资剪辑库',
  area: 'sidebar',
  group: '回放',
  order: 32,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/><rect x="16" y="15" width="5" height="6" rx="1"/></svg>',

  mount(el: HTMLElement, ctx: XMediaContext) {
    if (!document.getElementById('xm-mam-styles')) {
      const style = document.createElement('style')
      style.id = 'xm-mam-styles'
      style.textContent = MAM_STYLES
      document.head.appendChild(style)
    }

    let clips: MamClip[] = loadClips()
    let selectedId: string = clips[0]?.id ?? ''
    let query = ''
    let activeTag = ''
    let minRating = 0
    let sortBy: MamSortKey = 'newest'
    let exportAspect: ClipAspect = '9:16'
    let focusX = 0.5
    let trimIn = 0
    let trimOut = 18
    const waveformCache = new Map<string, number[]>()
    let exportPollTimer: VisibleIntervalHandle | null = null

    const saveClips = (): void => {
      try { localStorage.setItem(STORAGE_MAM, JSON.stringify(clips)) } catch { /* ignore */ }
    }

    el.innerHTML = `
      <div class="xm-mam-wrap">
        <div class="panel xm-mam-head">
          <div>
            <h2 style="margin:0 0 4px">统一媒资剪辑库（MAM & Clip Library）</h2>
            <div style="font-size:12px;color:var(--xm-muted)">集中管理录像与导出片段 · 音频波形定位 · 标签检索 · 原生 clip.export 竖屏/归档导出</div>
          </div>
          <div class="xm-mam-bar">
            <button type="button" id="mam-sync-rec">↻ 同步 MediaMTX 录像</button>
            <button type="button" id="mam-add-btn" class="secondary">📂 添加本地片段</button>
            <button type="button" id="mam-export-json" class="secondary">⬇ 导出编目</button>
            <button type="button" id="mam-import-json" class="secondary">⬆ 导入编目</button>
            <input type="file" id="mam-import-file" accept="application/json,.json" style="display:none" />
          </div>
        </div>

        <div class="panel">
          <div class="xm-mam-bar">
            <input id="mam-search" placeholder="搜索标题、路径、机位或标签…" style="flex:1;min-width:200px" />
            <select id="mam-rating-filter">
              <option value="0">全部评分</option>
              <option value="4">4★ 及以上精选</option>
              <option value="5">仅 5★ 高光</option>
            </select>
            <select id="mam-sort">
              <option value="newest">按时间最新</option>
              <option value="rating">按评分优先</option>
              <option value="duration">按时长优先</option>
            </select>
            <span id="mam-count" style="font-size:12px;color:var(--xm-muted)">0 个片段</span>
          </div>
          <div class="xm-mam-tags" id="mam-tag-bar"></div>
        </div>

        <div class="xm-mam-layout">
          <div class="xm-mam-grid" id="mam-grid"></div>

          <div class="panel" id="mam-inspector">
            <h3 style="margin:0 0 8px;font-size:14px" id="mam-ins-title">未选择片段</h3>
            <video id="mam-video" class="xm-mam-player" controls preload="metadata"></video>
            <canvas id="mam-wave" class="xm-mam-wave" width="520" height="64" title="点击波形快速定位"></canvas>
            <div class="xm-mam-bar" style="margin-top:8px;font-size:12px">
              <button type="button" id="mam-set-in" class="secondary">设入点 [In]</button>
              <button type="button" id="mam-set-out" class="secondary">设出点 [Out]</button>
              <span id="mam-trim-label" style="font-family:var(--xm-mono,monospace);color:var(--xm-muted)">00:00:00.00 - 00:00:18.00</span>
            </div>

            <div style="margin-top:10px;display:flex;flex-direction:column;gap:8px">
              <div class="xm-mam-bar">
                <input id="mam-edit-tags" placeholder="标签（逗号分隔，如 精彩瞬间, 三分）" style="flex:1" />
                <select id="mam-edit-rating" style="width:92px">
                  <option value="5">★★★★★</option>
                  <option value="4">★★★★☆</option>
                  <option value="3">★★★☆☆</option>
                  <option value="2">★★☆☆☆</option>
                  <option value="1">★☆☆☆☆</option>
                </select>
                <button type="button" id="mam-save-meta" class="secondary">保存标签</button>
                <button type="button" id="mam-del-clip" class="secondary" title="从媒资库移除该条索引">🗑 移除</button>
              </div>

              <div style="border-top:1px solid var(--xm-border);padding-top:10px">
                <div style="font-size:12px;font-weight:700;margin-bottom:6px">社媒竖屏 / 裁切导出（Host xmedia.clip.export）</div>
                <div class="xm-mam-bar">
                  <select id="mam-aspect">
                    <option value="9:16">9:16 竖屏 (social_9x16 · 1080×1920)</option>
                    <option value="1:1">1:1 方形 (archive_1080p · 1080×1080)</option>
                    <option value="16:9">16:9 横屏 (archive_1080p · 1920×1080)</option>
                    <option value="16:9-4k">16:9 4K HEVC (archive_4k · 3840×2160)</option>
                  </select>
                  <span style="font-size:11px;color:var(--xm-muted)">横向焦点</span>
                  <input id="mam-focus" type="range" min="0" max="1" step="0.05" value="0.5" style="width:110px" />
                  <span id="mam-focus-val" style="font-size:11px;font-family:var(--xm-mono,monospace)">50%</span>
                </div>
                <div class="xm-mam-bar" style="margin-top:8px">
                  <input id="mam-out-path" style="flex:1" placeholder="导出绝对路径" />
                  <button type="button" id="mam-export-btn">▶ 裁切导出</button>
                  <button type="button" id="mam-to-replay" class="secondary">⚡ 推入慢动作列表</button>
                </div>
                <div id="mam-vf-preview" class="xm-mam-code"></div>
                <div id="mam-export-status" style="margin-top:6px;font-size:11px;color:var(--xm-muted)">选择画面比例后，点击「裁切导出」调用 Host 引擎离线导出并提供下载链接。</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `

    const q = <T extends HTMLElement>(sel: string) => el.querySelector(sel) as T
    const videoEl = q<HTMLVideoElement>('#mam-video')
    const waveCanvas = q<HTMLCanvasElement>('#mam-wave')

    const currentClip = (): MamClip | undefined => clips.find((c) => c.id === selectedId) ?? clips[0]

    const decodeRealWaveform = async (clip: MamClip): Promise<void> => {
      if (!clip.previewUrl || waveformCache.has(clip.id)) return
      try {
        const resp = await fetch(clip.previewUrl)
        if (!resp.ok) return
        const buf = await resp.arrayBuffer()
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
        if (!Ctx) return
        const audioCtx = new Ctx()
        try {
          const decoded = await audioCtx.decodeAudioData(buf)
          const peaks = downsampleWaveform(decoded.getChannelData(0), 96)
          waveformCache.set(clip.id, peaks)
          if (currentClip()?.id === clip.id) drawWaveform(clip)
        } finally {
          void audioCtx.close()
        }
      } catch {
        // Fallback to deterministic synthetic preview when audio track is absent or cross-origin
      }
    }

    const drawWaveform = (clip: MamClip | undefined): void => {
      const ctx2d = waveCanvas.getContext('2d')
      if (!ctx2d) return
      const w = waveCanvas.width
      const h = waveCanvas.height
      ctx2d.clearRect(0, 0, w, h)
      ctx2d.fillStyle = '#0b101b'
      ctx2d.fillRect(0, 0, w, h)
      if (!clip) return

      const peaks = waveformCache.get(clip.id) ?? buildSyntheticWaveform(clip.id + clip.path, 96)
      const dur = Math.max(0.1, clip.durationSec)
      const inX = (Math.min(dur, trimIn) / dur) * w
      const outX = (Math.min(dur, trimOut) / dur) * w

      ctx2d.fillStyle = 'rgba(59, 130, 246, 0.16)'
      ctx2d.fillRect(inX, 0, Math.max(2, outX - inX), h)

      const barW = w / peaks.length
      for (let i = 0; i < peaks.length; i += 1) {
        const amp = peaks[i] ?? 0
        const bh = Math.max(4, amp * (h - 12))
        const x = i * barW
        const inside = x >= inX && x <= outX
        ctx2d.fillStyle = inside ? '#38bdf8' : '#475569'
        ctx2d.fillRect(x + 1, (h - bh) / 2, Math.max(1.5, barW - 2), bh)
      }

      const playX = (Math.min(dur, videoEl.currentTime || 0) / dur) * w
      ctx2d.fillStyle = '#ef4444'
      ctx2d.fillRect(playX, 0, 2, h)
    }

    const updateExportPreview = (clip: MamClip | undefined): void => {
      q<HTMLDivElement>('#mam-vf-preview').textContent = buildVerticalCropFilter(exportAspect, focusX)
      if (clip) {
        q<HTMLInputElement>('#mam-out-path').value = deriveAspectExportPath(clip.path, exportAspect)
      }
      q<HTMLElement>('#mam-trim-label').textContent = `${fmtTimecode(trimIn)} - ${fmtTimecode(trimOut)}`
    }

    const renderInspector = (): void => {
      const clip = currentClip()
      if (!clip) {
        q<HTMLElement>('#mam-ins-title').textContent = '未选择片段'
        drawWaveform(undefined)
        return
      }
      selectedId = clip.id
      trimIn = clip.startSec
      trimOut = clip.endSec > clip.startSec ? clip.endSec : clip.durationSec
      q<HTMLElement>('#mam-ins-title').textContent = `${clip.title} (${clip.sourceStream})`
      if (clip.previewUrl) {
        if (videoEl.src !== clip.previewUrl) videoEl.src = clip.previewUrl
        void decodeRealWaveform(clip)
      } else {
        videoEl.removeAttribute('src')
        videoEl.load()
      }
      q<HTMLInputElement>('#mam-edit-tags').value = clip.tags.join(', ')
      q<HTMLSelectElement>('#mam-edit-rating').value = String(clip.rating || 3)
      updateExportPreview(clip)
      drawWaveform(clip)
    }

    const renderList = (): void => {
      const tagStats = collectMamTags(clips)
      const tagBar = q<HTMLDivElement>('#mam-tag-bar')
      tagBar.innerHTML =
        `<button type="button" class="xm-mam-tag ${activeTag === '' ? 'active' : ''}" data-tag="">全部 (${clips.length})</button>` +
        tagStats
          .map(
            (t) =>
              `<button type="button" class="xm-mam-tag ${activeTag === t.tag ? 'active' : ''}" data-tag="${escHtml(t.tag)}">#${escHtml(t.tag)} (${t.count})</button>`,
          )
          .join('')
      tagBar.querySelectorAll<HTMLButtonElement>('[data-tag]').forEach((b) => {
        b.addEventListener('click', () => {
          activeTag = b.dataset.tag ?? ''
          renderList()
        })
      })

      const filtered = filterMamClips(clips, { query, tag: activeTag, minRating, sortBy })
      q<HTMLElement>('#mam-count').textContent = `${filtered.length} / ${clips.length} 个片段`
      const grid = q<HTMLDivElement>('#mam-grid')
      if (filtered.length === 0) {
        grid.innerHTML = '<div class="panel" style="font-size:12px;color:var(--xm-muted)">没有匹配筛选条件的媒资片段。</div>'
        return
      }
      grid.innerHTML = filtered
        .map(
          (c) => `
          <div class="xm-mam-card ${c.id === selectedId ? 'active' : ''}" data-id="${escHtml(c.id)}">
            <div class="xm-mam-thumb">
              ${c.previewUrl ? `<video src="${escHtml(c.previewUrl)}" preload="metadata" muted></video>` : '<span style="font-size:11px;color:#64748b">🎬 本地/录像片段</span>'}
              <span class="xm-mam-dur">${fmtTimecode(c.durationSec)}</span>
            </div>
            <div class="xm-mam-body">
              <div class="xm-mam-title" title="${escHtml(c.title)}">${escHtml(c.title)}</div>
              <div class="xm-mam-meta">
                <span>${escHtml(c.sourceStream)}</span>
                <span style="color:#f59e0b">${'★'.repeat(Math.max(0, Math.min(5, c.rating)))}</span>
              </div>
              <div style="font-size:10px;color:var(--xm-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                ${c.tags.map((t) => `#${escHtml(t)}`).join(' ') || '无标签'}
              </div>
            </div>
          </div>
        `,
        )
        .join('')

      grid.querySelectorAll<HTMLElement>('.xm-mam-card').forEach((card) => {
        card.addEventListener('click', () => {
          selectedId = card.dataset.id ?? ''
          renderList()
          renderInspector()
        })
      })
    }

    const syncRecordingsFromMtx = async (): Promise<void> => {
      const listRes = await ctx.call<{
        recordings?: Array<{ name?: string }>
      }>('mediamtx.recordings.list')
      if (listRes.error || !Array.isArray(listRes.recordings)) {
        q<HTMLElement>('#mam-export-status').textContent = 'MediaMTX 离线或暂无录像，保留当前本地剪辑库'
        return
      }
      const existing = new Set(clips.map((c) => c.id))
      let added = 0
      const pathNames = listRes.recordings
        .map((r) => r.name ?? '')
        .filter((n) => n.length > 0)

      await Promise.all(
        pathNames.map(async (name) => {
          const pbRes = await ctx.call<{
            entries?: Array<{ start?: string; duration?: number; url?: string }>
          }>('mediamtx.playback.list', { name })
          if (pbRes.error || !Array.isArray(pbRes.entries)) return
          for (const entry of pbRes.entries) {
            const startIso = entry.start ?? ''
            if (!startIso) continue
            const id = `mtx-${name}-${startIso}`
            if (existing.has(id)) continue
            existing.add(id)
            const dur = Math.max(1, Math.round(entry.duration ?? 30))
            clips.unshift({
              id,
              title: `${name} · ${startIso.slice(11, 19)}`,
              path: `/tmp/xmedia-clips/${name}-${startIso.replace(/[:.]/g, '-')}.mp4`,
              sourceStream: name,
              startSec: 0,
              endSec: dur,
              durationSec: dur,
              createdAt: startIso,
              tags: ['录像', name],
              rating: 3,
              notes: '来自 MediaMTX 录制回放索引',
              ...(entry.url ? { previewUrl: entry.url } : {}),
            })
            added += 1
          }
        }),
      )

      if (added > 0) {
        saveClips()
        selectedId = clips[0]!.id
      }
      q<HTMLElement>('#mam-export-status').textContent =
        added > 0 ? `已从 MediaMTX 同步 ${added} 条可播放录像片段` : '录像已是最新'
      renderList()
      renderInspector()
    }

    const stopExportPoll = (): void => {
      if (exportPollTimer) {
        exportPollTimer.dispose()
        exportPollTimer = null
      }
    }

    const pollClipExport = (jobId: string, outputLabel: string): void => {
      stopExportPoll()
      const statusEl = q<HTMLElement>('#mam-export-status')
      exportPollTimer = setVisibleInterval(() => {
        void (async () => {
          const st = await ctx.call<{
            running?: boolean
            done?: boolean
            ok?: boolean
            progress?: number
            url?: string
            error?: string
          }>('xmedia.clip.status', { jobId })
          if (st.error) {
            stopExportPoll()
            statusEl.textContent = `查询导出进度失败：${st.error.message ?? ''}`
            return
          }
          if (st.done && !st.running) {
            stopExportPoll()
            if (st.ok) {
              const dl = st.url
                ? ` · <a href="${escHtml(st.url)}" download style="color:var(--xm-accent)">⬇ 下载成片</a>`
                : ''
              statusEl.innerHTML = `✓ 导出完成 → ${escHtml(outputLabel)}${dl}`
            } else {
              statusEl.textContent = `导出失败：${st.error || '未知错误'}`
            }
          } else {
            const pct = Math.round((st.progress ?? 0) * 100)
            statusEl.textContent = `导出中… ${pct}% (${outputLabel})`
          }
        })()
      }, 1000)
    }

    // Event bindings
    q<HTMLInputElement>('#mam-search').addEventListener('input', (e) => {
      query = (e.target as HTMLInputElement).value
      renderList()
    })
    q<HTMLSelectElement>('#mam-rating-filter').addEventListener('change', (e) => {
      minRating = Number((e.target as HTMLSelectElement).value) || 0
      renderList()
    })
    q<HTMLSelectElement>('#mam-sort').addEventListener('change', (e) => {
      sortBy = (e.target as HTMLSelectElement).value as MamSortKey
      renderList()
    })
    q<HTMLButtonElement>('#mam-sync-rec').addEventListener('click', () => { void syncRecordingsFromMtx() })
    q<HTMLButtonElement>('#mam-add-btn').addEventListener('click', async () => {
      const statusEl = q<HTMLElement>('#mam-export-status')
      const res = await ctx.call<{ path?: string }>('xmedia.files.pick')
      if (res.error) {
        statusEl.textContent = `文件选择不可用：${res.error.message ?? '请检查 Host 桌面会话'}`
        return
      }
      const clean = (res.path ?? '').trim()
      if (!clean) return
      const base = clean.split('/').pop() ?? clean
      const clip: MamClip = {
        id: `local-${Date.now()}`,
        title: base,
        path: clean,
        sourceStream: 'local',
        startSec: 0,
        endSec: 30,
        durationSec: 30,
        createdAt: new Date().toISOString(),
        tags: ['本地素材'],
        rating: 4,
        notes: '',
      }
      clips = [clip, ...clips]
      selectedId = clip.id
      saveClips()
      renderList()
      renderInspector()
      statusEl.textContent = `✓ 已登记本地片段：${base}`
    })

    waveCanvas.addEventListener('click', (ev) => {
      const clip = currentClip()
      if (!clip) return
      const rect = waveCanvas.getBoundingClientRect()
      const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
      const sec = ratio * Math.max(0.1, clip.durationSec)
      if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
        videoEl.currentTime = Math.min(videoEl.duration, sec)
      }
      drawWaveform(clip)
    })
    videoEl.addEventListener('loadedmetadata', () => {
      const clip = currentClip()
      if (!clip || !Number.isFinite(videoEl.duration) || videoEl.duration <= 0) return
      const realDur = Number(videoEl.duration.toFixed(2))
      if (Math.abs(clip.durationSec - realDur) > 0.5) {
        clip.durationSec = realDur
        if (clip.endSec > realDur || clip.endSec <= clip.startSec) {
          clip.endSec = realDur
          trimOut = realDur
        }
        saveClips()
        updateExportPreview(clip)
        renderList()
        drawWaveform(clip)
      }
    })
    videoEl.addEventListener('timeupdate', () => drawWaveform(currentClip()))

    const requireClip = (): MamClip | null => {
      const clip = currentClip()
      if (!clip) {
        q<HTMLElement>('#mam-export-status').textContent = '当前未选中片段，请先同步 MediaMTX 录像或添加本地片段'
        return null
      }
      return clip
    }

    q<HTMLButtonElement>('#mam-set-in').addEventListener('click', () => {
      const clip = requireClip()
      if (!clip) return
      trimIn = Math.max(0, Math.min(trimOut - 0.5, videoEl.currentTime || 0))
      clip.startSec = Number(trimIn.toFixed(2))
      saveClips()
      updateExportPreview(clip)
      drawWaveform(clip)
    })
    q<HTMLButtonElement>('#mam-set-out').addEventListener('click', () => {
      const clip = requireClip()
      if (!clip) return
      const cur = videoEl.currentTime || clip.durationSec
      trimOut = Math.max(trimIn + 0.5, cur)
      clip.endSec = Number(trimOut.toFixed(2))
      saveClips()
      updateExportPreview(clip)
      drawWaveform(clip)
    })

    q<HTMLButtonElement>('#mam-save-meta').addEventListener('click', () => {
      const clip = requireClip()
      if (!clip) return
      clip.tags = parseTagInput(q<HTMLInputElement>('#mam-edit-tags').value)
      clip.rating = Number(q<HTMLSelectElement>('#mam-edit-rating').value) || 3
      saveClips()
      renderList()
      q<HTMLElement>('#mam-export-status').textContent = '✓ 已保存标签与评分'
    })
    q<HTMLButtonElement>('#mam-del-clip').addEventListener('click', () => {
      const clip = requireClip()
      if (!clip) return
      clips = clips.filter((c) => c.id !== clip.id)
      selectedId = clips[0]?.id ?? ''
      saveClips()
      renderList()
      renderInspector()
      q<HTMLElement>('#mam-export-status').textContent = `已从媒资库移除「${clip.title}」`
    })
    q<HTMLButtonElement>('#mam-export-json').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(clips, null, 2)], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `xmedia-mam-catalog-${Date.now()}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      q<HTMLElement>('#mam-export-status').textContent = `✓ 已导出 ${clips.length} 条媒资编目 JSON`
    })
    const importFileInput = q<HTMLInputElement>('#mam-import-file')
    q<HTMLButtonElement>('#mam-import-json').addEventListener('click', () => importFileInput.click())
    importFileInput.addEventListener('change', async () => {
      const file = importFileInput.files?.[0]
      importFileInput.value = ''
      if (!file) return
      try {
        const parsed = JSON.parse(await file.text()) as unknown
        if (!Array.isArray(parsed)) throw new Error('JSON 根节点必须是数组')
        const existing = new Set(clips.map((c) => c.id))
        let imported = 0
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Partial<MamClip>
          if (typeof rec.id !== 'string' || typeof rec.path !== 'string' || existing.has(rec.id)) continue
          existing.add(rec.id)
          clips.unshift({
            id: rec.id,
            title: typeof rec.title === 'string' && rec.title ? rec.title : rec.path.split('/').pop() || rec.id,
            path: rec.path,
            sourceStream: typeof rec.sourceStream === 'string' ? rec.sourceStream : 'import',
            startSec: Number(rec.startSec) || 0,
            endSec: Number(rec.endSec) || Number(rec.durationSec) || 10,
            durationSec: Math.max(1, Number(rec.durationSec) || 10),
            createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : new Date().toISOString(),
            tags: Array.isArray(rec.tags) ? rec.tags.map(String).filter(Boolean) : [],
            rating: Math.max(0, Math.min(5, Math.round(Number(rec.rating) || 3))),
            notes: typeof rec.notes === 'string' ? rec.notes : '',
            ...(typeof rec.previewUrl === 'string' && rec.previewUrl ? { previewUrl: rec.previewUrl } : {}),
          })
          imported += 1
        }
        if (imported > 0) {
          saveClips()
          selectedId = clips[0]!.id
          renderList()
          renderInspector()
        }
        q<HTMLElement>('#mam-export-status').textContent = `✓ 已导入 ${imported} 条媒资编目记录`
      } catch (e) {
        q<HTMLElement>('#mam-export-status').textContent = `导入失败：${e instanceof Error ? e.message : String(e)}`
      }
    })

    let exportUhd4k = false
    q<HTMLSelectElement>('#mam-aspect').addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value
      exportUhd4k = val === '16:9-4k'
      exportAspect = (exportUhd4k ? '16:9' : val) as ClipAspect
      updateExportPreview(currentClip())
    })
    q<HTMLInputElement>('#mam-focus').addEventListener('input', (e) => {
      focusX = Number((e.target as HTMLInputElement).value)
      q<HTMLElement>('#mam-focus-val').textContent = `${Math.round(focusX * 100)}%`
      updateExportPreview(currentClip())
    })

    q<HTMLButtonElement>('#mam-export-btn').addEventListener('click', async () => {
      const clip = requireClip()
      if (!clip) return
      const outPath = q<HTMLInputElement>('#mam-out-path').value.trim()
      const params = buildClipExportParams(clip, {
        aspect: exportAspect,
        focusX,
        inSec: trimIn,
        outSec: trimOut,
        outputPath: outPath,
        uhd4k: exportUhd4k,
      })
      const statusEl = q<HTMLElement>('#mam-export-status')
      statusEl.textContent = `正在提交 ${exportAspect} (${String(params['preset'])}) 离线导出任务…`
      const res = await ctx.call<{ jobId?: string }>('xmedia.clip.export', params)
      ctx.show(res)
      if (res.error) {
        statusEl.textContent = `导出失败：${res.error.message ?? '请检查输入文件与原生引擎'}`
        return
      }
      const jobId = res.jobId ?? String(params['jobId'])
      statusEl.textContent = `✓ 已提交导出任务 (${jobId}) → ${String(params['output'])}`
      pollClipExport(jobId, String(params['output']))
    })

    q<HTMLButtonElement>('#mam-to-replay').addEventListener('click', async () => {
      const clip = requireClip()
      if (!clip) return
      const payload = buildMamReplayPayload(clip, trimIn, trimOut, 0.5)
      const res = await ctx.call('mediamtx.replay.playlist.add', payload)
      ctx.show(res)
      q<HTMLElement>('#mam-export-status').textContent = res.error
        ? `推入失败：${res.error.message ?? '慢动作通道未就绪'}`
        : `✓ 已将「${clip.title}」推入慢动作播单`
    })

    renderList()
    renderInspector()

    ;(el as HTMLElement & { __mamCleanup?: () => void }).__mamCleanup = () => {
      stopExportPoll()
    }
  },

  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __mamCleanup?: () => void }).__mamCleanup?.()
  },
}

export default plugin
