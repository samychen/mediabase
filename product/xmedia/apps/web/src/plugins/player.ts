import { startWhep, nativeHlsSupported } from '../whep.js'
import { isHlsSupported, startHls } from './lib/hls.js'
import { MsePlayer, isSafariWebKit } from './lib/mse.js'
import { chainOffsetMs } from './lib/chain.js'
import { tuneWhepLowLatency } from './lib/media-slot.js'
import {
  chainSeconds,
  firstFreeSlot,
  locateInSlot,
  locateInChain,
  parseSyncPayload,
  syncRange,
  SYNC_MAX_SLOTS,
  type PlaybackEntry,
} from './lib/sync-math.js'
import { fmtClock, fmtDur } from './lib/_lib.js'
import {
  addClipMarker,
  attachPanZoom,
  isTypingTarget,
  loadClipMarkers,
  pushPlaybackToLive,
  removeClipMarker,
  runClipExportFlow,
  type ClipExportPreset,
  type PanZoomHandle,
} from './lib/replay-tools.js'
import type { UiPanelDef } from '../types.ts'

const SYNC_DEADBAND_S = 0.08
const HARD_SEEK_S = 1.5
const FRAME_STEP_MS = 40
const BUFFER_TIMEOUT_MS = 5000
const LIVE_CONNECT_RETRIES = 8
const LIVE_RETRY_MS = 1000

type WallLayout = 1 | 4 | 9

interface WallSlot {
  path: string
  entries: PlaybackEntry[]
  live?: boolean
  label?: string
  owned?: boolean
  jobId?: string
  viewers?: { whep?: string; hls?: string }
}

const plugin: UiPanelDef = {
  id: 'player',
  title: '录像检索与剪辑',
  area: 'sidebar',
  group: '媒体面',
  order: 30,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3z"/></svg>',

  mount(el, ctx) {
    const { call } = ctx
    el.innerHTML = `
      <header class="view-head">
        <h1>录像检索与剪辑台</h1>
        <p>统一支持 <strong>1 窗单路深度回放</strong> 与 <strong>4 / 9 窗多机位同步墙</strong>（录像链 rAF 主时钟 + 漂移吸附，支持混排外部实时流）。
          从「流服务控制台」点「从此播放」或「加入同步」，或直接拖放录像链到任意格；共用同一套 I/O 打点、集锦导出与推入 <code>pgm-replay</code> 播出链路。</p>
      </header>

      <div class="panel">
        <div class="panel-head">
          <h2>多窗检索与同步舞台</h2>
          <div class="row" style="gap:6px">
            <div class="xm-subtabs" style="margin:0;padding:2px" id="sy-layout-tabs" role="tablist" aria-label="画面分屏布局">
              <button type="button" class="xm-subtab active" data-layout-btn="1">1 窗单路</button>
              <button type="button" class="xm-subtab" data-layout-btn="4">4 窗同步</button>
              <button type="button" class="xm-subtab" data-layout-btn="9">9 窗矩阵</button>
            </div>
            <button id="sy-to-live" class="btn" type="button" title="返回实时转码推流画面">📺 返回实时画面</button>
            <button id="sy-vision-diag" class="cp-diag-btn" type="button" title="让 AI Copilot 截屏排查回放/同步墙异常">🔍 AI 看图诊断画面</button>
          </div>
        </div>

        <div class="row" style="margin-bottom: 10px">
          <span class="label" title="流直链如 https://…flv / https://…m3u8；编码器转推到 MediaMTX 后浏览器 WHEP 直连。只填路径名则直接加入已有 MediaMTX 路径">外部流</span>
          <input id="sy-ext-url" class="grow" placeholder="流直链（如 .flv/.m3u8）或已有 MediaMTX 路径名" style="font-family: var(--xm-mono)">
          <input id="sy-ext-path" size="12" placeholder="路径名(可选)">
          <button id="sy-ext-add" class="btn primary" type="button">接入到墙</button>
          <span id="sy-ext-msg" class="label"></span>
        </div>

        <div class="row" style="margin-bottom: 10px">
          <span class="label" title="顺序：各路从自己第 1 段一起播（默认）；墙钟：按真实录像时刻对齐">对齐</span>
          <select id="sy-align">
            <option value="chain" selected>顺序（从头一起播）</option>
            <option value="wall">墙钟（按录像时刻）</option>
          </select>
          <button id="sy-toggle" class="btn primary" type="button" disabled>播放</button>
          <button id="sy-step-back" class="btn" type="button" disabled title="逐帧后退 40ms（快捷键 ,）">⏮ -1帧</button>
          <button id="sy-step-fwd" class="btn" type="button" disabled title="逐帧前进 40ms（快捷键 .）">+1帧 ⏭</button>
          <select id="sy-rate" title="回放倍速">
            <option value="0.25">0.25×</option>
            <option value="0.5">0.5×</option>
            <option value="1" selected>1×</option>
            <option value="2">2×</option>
          </select>
          <input id="sy-scrub" type="range" step="250" min="0" max="1" disabled style="flex: 1 1 200px; min-width: 120px" aria-label="时间轴位置">
          <span id="sy-clock" class="label" style="font-family: var(--xm-mono)">—</span>
          <span id="sy-count" class="badge pause" title="已接入当前舞台的路数">已接入 0 路</span>
          <button id="sy-clear" class="btn" type="button" disabled>清空</button>
        </div>

        <div id="sy-grid" class="xm-sync-grid" data-layout="1"></div>
        <p class="hint" id="sy-empty">舞台为空 —— 从「流服务控制台」录像面板点「从此播放」/「加入同步」，或拖拽录像链到上方格子。</p>
        <p class="hint">任意画面支持滚轮缩放（1×–4×）、左键拖拽平移、双击复位；快捷键 <code>,</code>/<code>.</code> 逐帧，<code>I</code>/<code>O</code> 设入出点。</p>

        <div class="row" style="margin-top: 10px; gap: 6px; flex-wrap: wrap">
          <button id="sy-mark-in" class="btn" type="button" disabled title="将当前主时钟设为入点（快捷键 I）">[ 设入点 I</button>
          <button id="sy-mark-out" class="btn" type="button" disabled title="将当前主时钟设为出点（快捷键 O）">设出点 O ]</button>
          <span id="sy-mark-range" class="label" style="font-family: var(--xm-mono)">未设入出点</span>
          <select id="sy-mark-tag">
            <option value="精彩瞬间">精彩瞬间</option>
            <option value="慢放复核">慢放复核</option>
            <option value="切机备选">切机备选</option>
            <option value="待剪辑">待剪辑</option>
          </select>
          <input id="sy-mark-note" class="grow" placeholder="打点备注（可选）" style="min-width: 140px">
          <button id="sy-mark-save" class="btn primary" type="button" disabled>💾 保存打点片段</button>
          <select id="sy-export-preset" class="btn" title="剪辑导出预设模板">
            <option value="lossless">无损快剪 (lossless)</option>
            <option value="archive_1080p">1080p 归档 (archive_1080p)</option>
            <option value="archive_4k">4K HEVC 归档 (archive_4k)</option>
            <option value="social_9x16">竖屏 9:16 (social_9x16)</option>
          </select>
          <button id="sy-export-selected" class="btn" type="button">✂️ 导出选中 / 合成集锦</button>
        </div>
        <div id="sy-export-status" style="margin-top: 8px; display: flex; align-items: center; flex-wrap: wrap; gap: 6px"></div>
        <div id="sy-markers-list" style="margin-top: 8px"></div>
      </div>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!
    const grid = $id('sy-grid')

    let layout: WallLayout = 1
    let align: 'chain' | 'wall' = 'chain'
    const slots: Array<WallSlot | null> = Array.from({ length: SYNC_MAX_SLOTS }, () => null)
    let playing = false
    let playbackRate = 1
    let markInMs: number | null = null
    let markOutMs: number | null = null

    const videos: Array<HTMLVideoElement | null> = Array.from({ length: SYNC_MAX_SLOTS }, () => null)
    const panZooms: Array<PanZoomHandle | null> = Array.from({ length: SYNC_MAX_SLOTS }, () => null)
    const players: Array<MsePlayer | null> = Array.from({ length: SYNC_MAX_SLOTS }, () => null)
    const guards: Array<(() => void) | null> = Array.from({ length: SYNC_MAX_SLOTS }, () => null)
    const attached: number[] = Array.from({ length: SYNC_MAX_SLOTS }, () => -1)
    const posEls: Array<HTMLElement | null> = Array.from({ length: SYNC_MAX_SLOTS }, () => null)
    const badgeEls: Array<HTMLElement | null> = Array.from({ length: SYNC_MAX_SLOTS }, () => null)
    const playerState: Array<{ state: string; detail: string }> = Array.from({ length: SYNC_MAX_SLOTS }, () => ({ state: '', detail: '' }))
    const notes: string[] = Array.from({ length: SYNC_MAX_SLOTS }, () => '')
    const bufferingSince: number[] = Array.from({ length: SYNC_MAX_SLOTS }, () => 0)
    const bufferTimedOut: boolean[] = Array.from({ length: SYNC_MAX_SLOTS }, () => false)
    const liveHandles: Array<{ close: () => void } | null> = Array.from({ length: SYNC_MAX_SLOTS }, () => null)
    const liveSeq: number[] = Array.from({ length: SYNC_MAX_SLOTS }, () => 0)
    const liveRetry: number[] = Array.from({ length: SYNC_MAX_SLOTS }, () => 0)
    let timeMs = 0
    const scrub = $id<HTMLInputElement>('sy-scrub')
    const clock = $id('sy-clock')

    const setLayout = (next: WallLayout): void => {
      if (layout === next) return
      layout = next
      el.querySelectorAll<HTMLButtonElement>('button[data-layout-btn]').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.layoutBtn) === layout)
      })
      renderGrid()
      reflow()
    }

    const visibleSlots = (): WallSlot[] => slots.slice(0, layout).filter((s): s is WallSlot => s !== null)
    const range = (): { startMs: number; endMs: number; wall: boolean; liveOnly?: boolean } | null => {
      if (align === 'wall') {
        const w = syncRange(visibleSlots().filter((s) => s.live !== true), layout)
        if (w !== null) return { ...w, wall: true }
      } else {
        let longest = 0
        for (let i = 0; i < layout; i++) {
          const slot = slots[i]
          if (!slot || slot.live === true || slot.entries.length === 0) continue
          longest = Math.max(longest, chainSeconds(slot))
        }
        if (longest > 0) return { startMs: 0, endMs: longest * 1000, wall: false }
      }
      if (visibleSlots().some((s) => s.live === true)) {
        return { startMs: 0, endMs: 0, wall: false, liveOnly: true }
      }
      return null
    }

    const locate = (globalMs: number, slot: WallSlot) => align === 'wall'
      ? locateInSlot(globalMs, slot)
      : locateInChain(slot, globalMs / 1000)

    const paintBadge = (i: number): void => {
      const badge = badgeEls[i] ?? null
      if (badge === null) return
      const ps = playerState[i] ?? { state: '', detail: '' }
      const note = notes[i] ?? ''
      let text = ''
      if (note !== '') text = note
      else if (bufferTimedOut[i]) text = '缓冲超时'
      else if (ps.state === 'error') text = ps.detail || '错误'
      else if (ps.state === 'opening') text = '连接中'
      else if (ps.state === 'ended') text = '已结束'
      badge.textContent = text
      badge.style.display = text === '' ? 'none' : ''
    }

    const paintTransport = (globalMs: number): void => {
      scrub.value = String(globalMs)
      const r = range()
      if (r === null) {
        clock.textContent = '—'
        return
      }
      clock.textContent = r.liveOnly ? '● 实时'
        : r.wall
          ? `${fmtClock(new Date(globalMs).toISOString())} / ${fmtClock(new Date(r.endMs).toISOString())}`
          : `${fmtDur(globalMs / 1000)} / ${fmtDur(r.endMs / 1000)}`
    }

    const detachCell = (i: number): void => {
      liveSeq[i] = (liveSeq[i] ?? 0) + 1
      if ((liveRetry[i] ?? 0) !== 0) { clearTimeout(liveRetry[i]); liveRetry[i] = 0 }
      if (liveHandles[i] !== null) { liveHandles[i]?.close(); liveHandles[i] = null }
      players[i]?.dispose()
      players[i] = null
      guards[i]?.()
      guards[i] = null
      attached[i] = -1
      playerState[i] = { state: '', detail: '' }
      notes[i] = ''
      bufferingSince[i] = 0
      bufferTimedOut[i] = false
      const b = badgeEls[i] ?? null
      if (b !== null) b.style.display = 'none'
    }

    const attachCell = (i: number, slot: WallSlot, entryIndex: number): void => {
      const entry = slot.entries[entryIndex]
      const video = videos[i] ?? null
      if (entry === undefined || entry.url === '' || video === null) return
      detachCell(i)
      notes[i] = ''
      const player = new MsePlayer(video, (state, detail) => {
        playerState[i] = { state, detail: detail ?? '' }
        paintBadge(i)
      })
      players[i] = player
      attached[i] = entryIndex
      const guard = () => { if (!playing) video.pause() }
      video.addEventListener('playing', guard)
      guards[i] = () => video.removeEventListener('playing', guard)
      if (align === 'chain' && !isSafariWebKit()) {
        const urls = slot.entries.slice(entryIndex).map((e) => e.url).filter((u) => u !== '')
        void player.playChain(urls)
      } else {
        void player.play(entry.url)
      }
    }

    const attachLive = (i: number, slot: WallSlot): void => {
      detachCell(i)
      const video = videos[i] ?? null
      if (video === null) return
      const seq = liveSeq[i] ?? 0
      attached[i] = -2
      const state = (s: string, detail = ''): void => {
        if (seq !== liveSeq[i]) return
        playerState[i] = { state: s, detail }
        paintBadge(i)
      }
      state('opening')
      const getViewers = async (): Promise<{ whep?: string; hls?: string } | null> => {
        try {
          const v = await call<{ whep?: string; hls?: string }>('xmedia.publish.viewers', { path: slot.path })
          if (v && v.error === undefined) return v
        } catch { /* fallback */ }
        return slot.viewers ?? null
      }
      const later = (fn: () => void, ms: number): void => {
        if (seq !== liveSeq[i]) return
        liveRetry[i] = window.setTimeout(() => {
          liveRetry[i] = 0
          if (seq === liveSeq[i] && slots[i] === slot) fn()
        }, ms)
      }
      const connect = async (attempt: number): Promise<void> => {
        if (seq !== liveSeq[i] || slots[i] !== slot) return
        let viewers: { whep?: string; hls?: string } | null
        try {
          viewers = await getViewers()
        } catch (e) {
          viewers = null
          const msg = e instanceof Error ? e.message : String(e)
          state('opening', msg.slice(0, 80))
        }
        const url = viewers?.whep
        if (typeof url !== 'string' || url === '') {
          state('opening', '观看地址尚未就绪')
          if (attempt < LIVE_CONNECT_RETRIES) later(() => void connect(attempt + 1), LIVE_RETRY_MS)
          else state('error', '观看地址不可用')
          return
        }
        try {
          const handle = await startWhep(url, video, { audio: false })
          if (seq !== liveSeq[i] || slots[i] !== slot) { void handle.close(); return }
          tuneWhepLowLatency(handle.pc)
          liveHandles[i] = { close: () => { void handle.close() } }
          state('playing')
          if (playing) video.play().catch(() => {})
        } catch (e) {
          const detail = e instanceof Error ? e.message : String(e)
          const transient = /no stream|not found|HTTP 4\d\d|HTTP 503|failed to fetch/i.test(detail)
          if (transient && attempt < LIVE_CONNECT_RETRIES) {
            state('opening', detail)
            later(() => void connect(attempt + 1), LIVE_RETRY_MS)
            return
          }
          if (typeof viewers?.hls === 'string' && (isHlsSupported() || nativeHlsSupported())) {
            const hlsHandle = startHls(viewers.hls, video, (err) => state('error', err))
            if (hlsHandle !== null) {
              liveHandles[i] = { close: () => hlsHandle.dispose() }
              state('playing', hlsHandle.kind === 'hls.js' ? 'hls.js' : 'HLS')
              return
            }
          }
          state('error', detail)
        }
      }
      void connect(0)
    }

    const drive = (globalMs: number, run: boolean): void => {
      for (let i = 0; i < SYNC_MAX_SLOTS; i++) {
        const video = videos[i] ?? null
        const slot = i < layout ? (slots[i] ?? null) : null
        if (video === null || slot === null) continue
        if (slot.live === true) {
          if (attached[i] !== -2) attachLive(i, slot)
          if (run) { if (video.paused) video.play().catch(() => {}) }
          else if (!video.paused) video.pause()
          continue
        }
        const pos = locate(globalMs, slot)
        const posEl = posEls[i] ?? null
        if (pos === null) {
          notes[i] = '该时段无录像'
          playerState[i] = { state: '', detail: '' }
          paintBadge(i)
          if (!video.paused) video.pause()
          if (posEl !== null) posEl.textContent = ''
          continue
        }
        if (posEl !== null && slot.entries.length > 1) {
          posEl.textContent = ` · ${pos.entryIndex + 1}/${slot.entries.length}`
        }
        const curAttached = attached[i] ?? -1
        const singleWindow = isSafariWebKit()
        if (align === 'chain' && !singleWindow) {
          if (curAttached < 0 || pos.entryIndex < curAttached) {
            attachCell(i, slot, pos.entryIndex)
          }
        } else if (curAttached !== pos.entryIndex) {
          attachCell(i, slot, pos.entryIndex)
        }
        if (pos.rel === null) {
          notes[i] = align === 'chain' ? '本路已播完' : '录像间隙'
          paintBadge(i)
          if (video.playbackRate !== playbackRate) video.playbackRate = playbackRate
          if (!video.paused) video.pause()
          continue
        }
        notes[i] = ''
        const targetRel = (align === 'chain' && !singleWindow)
          ? Math.max(0, (globalMs - chainOffsetMs(slot.entries, attached[i] ?? 0)) / 1000)
          : pos.rel
        if (video.buffered.length > 0) {
          const drift = targetRel - video.currentTime
          const absDrift = Math.abs(drift)
          if (absDrift > HARD_SEEK_S || !run) {
            if (absDrift > SYNC_DEADBAND_S) {
              const bufStart = video.buffered.start(0)
              video.currentTime = targetRel < bufStart ? bufStart : targetRel
            }
            if (Math.abs(video.playbackRate - playbackRate) > 0.005) video.playbackRate = playbackRate
          } else if (absDrift > SYNC_DEADBAND_S) {
            const targetRate = Math.min(4, Math.max(0.1, Math.min(playbackRate * 1.08, Math.max(playbackRate * 0.92, playbackRate + drift * 0.25))))
            if (Math.abs(video.playbackRate - targetRate) > 0.01) video.playbackRate = targetRate
          } else if (Math.abs(video.playbackRate - playbackRate) > 0.005) {
            video.playbackRate = playbackRate
          }
        }
        if (run) {
          if (video.paused) video.play().catch(() => {})
          paintBadge(i)
        } else {
          if (Math.abs(video.playbackRate - playbackRate) > 0.005) video.playbackRate = playbackRate
          if (!video.paused) video.pause()
        }
      }
    }

    const renderGrid = (): void => {
      for (let i = 0; i < SYNC_MAX_SLOTS; i++) {
        detachCell(i)
        panZooms[i]?.dispose()
        panZooms[i] = null
        videos[i] = null
      }
      grid.dataset.layout = String(layout)
      grid.innerHTML = ''
      for (let i = 0; i < layout; i++) {
        const slot = slots[i] ?? null
        const cell = document.createElement('div')
        cell.style.cssText = 'position:relative; aspect-ratio:16/9; background:#000; border-radius:10px; display:grid; place-items:center; overflow:hidden'
        cell.addEventListener('dragover', (e) => e.preventDefault())
        cell.addEventListener('drop', (e) => {
          e.preventDefault()
          const raw = e.dataTransfer?.getData('text/plain') ?? ''
          const payload = parseSyncPayload(raw)
          if (payload !== null) assign(i, payload)
        })
        if (slot === null) {
          cell.innerHTML = `<span style="color: var(--xm-faint); font-size: 12px">${layout === 1 ? '从「流服务控制台」点「从此播放」或拖放录像链到这里' : '拖放录像链到这里'}</span>`
        } else {
          const video = document.createElement('video')
          video.muted = true
          video.playsInline = true
          video.style.cssText = 'width:100%; height:100%; object-fit:contain'
          cell.appendChild(video)
          videos[i] = video
          const zoomBadge = document.createElement('span')
          zoomBadge.className = 'badge pause'
          zoomBadge.style.cssText = 'position:absolute; top:6px; right:6px; display:none; pointer-events:none; z-index:2'
          cell.appendChild(zoomBadge)
          panZooms[i] = attachPanZoom(cell, video, (scale) => {
            if (scale > 1.02) {
              zoomBadge.textContent = `${scale.toFixed(1)}×`
              zoomBadge.style.display = ''
            } else {
              zoomBadge.style.display = 'none'
            }
          })
          const label = document.createElement('div')
          label.style.cssText = 'position:absolute; inset:auto 0 0 0; padding:4px 8px; font:11px var(--xm-mono); color:#fff; background:rgba(0,0,0,.55); display:flex; justify-content:space-between; z-index:2'
          label.innerHTML = slot.live === true
            ? `<span>● LIVE · ${slot.label ?? slot.path}<span></span></span><span style="color:var(--xm-faint)">✕</span>`
            : `<span>${slot.label ?? slot.path} · ${fmtClock(slot.entries[0]?.startIso ?? '')} · ${fmtDur(chainSeconds(slot))}<span></span></span><span style="color:var(--xm-faint)">✕</span>`
          posEls[i] = label.querySelector('span > span')
          const badge = document.createElement('span')
          badge.className = 'badge pause'
          badge.style.cssText = 'position:absolute; top:6px; left:6px; display:none; z-index:2'
          badgeEls[i] = badge
          cell.appendChild(badge)
          const remove = label.querySelector<HTMLElement>('span:last-child')
          if (remove) {
            remove.style.cursor = 'pointer'
            remove.addEventListener('click', () => assign(i, null))
          }
          cell.appendChild(label)
        }
        grid.appendChild(cell)
      }
      const active = visibleSlots()
      const occupied = active.length > 0
      const countEl = $id('sy-count')
      countEl.textContent = `已接入 ${active.length} 路`
      countEl.className = 'badge ' + (active.length >= 1 ? 'done' : 'pause')
      $id('sy-empty').style.display = occupied ? 'none' : ''
      $id<HTMLButtonElement>('sy-clear').disabled = !occupied
    }

    const reflow = (): void => {
      const r = range()
      const canSeek = r !== null && r.liveOnly !== true
      if (r === null) {
        timeMs = 0
        playing = false
        $id('sy-toggle').textContent = '播放'
        $id('sy-toggle').classList.add('primary')
        $id<HTMLButtonElement>('sy-toggle').disabled = true
        scrub.disabled = true
      } else {
        timeMs = Math.min(Math.max(timeMs, r.startMs), r.endMs)
        $id<HTMLButtonElement>('sy-toggle').disabled = false
        scrub.disabled = !canSeek
        scrub.min = String(r.startMs)
        scrub.max = String(r.endMs)
      }
      $id<HTMLButtonElement>('sy-step-back').disabled = !canSeek
      $id<HTMLButtonElement>('sy-step-fwd').disabled = !canSeek
      $id<HTMLButtonElement>('sy-mark-in').disabled = !canSeek
      $id<HTMLButtonElement>('sy-mark-out').disabled = !canSeek
      paintTransport(timeMs)
      drive(timeMs, playing)
    }

    const releaseLive = (i: number): void => {
      const old = slots[i]
      if (old?.live === true && old.owned === true && typeof old.jobId === 'string') {
        void call('xmedia.publish.stop', { jobId: old.jobId }).catch(() => {})
      }
    }

    const assign = (i: number, slot: WallSlot | null): void => {
      if (slots[i] !== slot) releaseLive(i)
      slots[i] = slot
      renderGrid()
      reflow()
    }

    let raf = 0
    let last = performance.now()
    const anyCellBuffering = (now: number): boolean => {
      let blocking = false
      for (let i = 0; i < layout; i++) {
        const slot = slots[i] ?? null
        const video = videos[i] ?? null
        const activeMse = slot !== null && slot.live !== true && video !== null && (attached[i] ?? -1) >= 0 && (notes[i] ?? '') === ''
        if (activeMse && video.readyState < 2 && !video.ended) {
          if ((bufferingSince[i] ?? 0) === 0) bufferingSince[i] = now
          if (now - (bufferingSince[i] ?? now) >= BUFFER_TIMEOUT_MS) {
            if (!bufferTimedOut[i]) {
              bufferTimedOut[i] = true
              paintBadge(i)
            }
          } else {
            blocking = true
          }
        } else {
          bufferingSince[i] = 0
          if (bufferTimedOut[i]) {
            bufferTimedOut[i] = false
            paintBadge(i)
          }
        }
      }
      return blocking
    }

    const loop = (now: number): void => {
      raf = requestAnimationFrame(loop)
      const dt = now - last
      last = now
      const r = range()
      if (r === null) { stopClock(); return }
      const advance = anyCellBuffering(now) ? 0 : dt * playbackRate
      let next = timeMs + advance
      if (r.liveOnly !== true && next >= r.endMs) {
        next = r.endMs
        playing = false
        $id('sy-toggle').textContent = '播放'
        $id('sy-toggle').classList.add('primary')
        cancelAnimationFrame(raf)
        raf = 0
      }
      timeMs = next
      drive(next, true)
      paintTransport(next)
    }

    const startClock = (): void => {
      if (raf === 0) {
        last = performance.now()
        raf = requestAnimationFrame(loop)
      }
    }
    const stopClock = (): void => {
      if (raf !== 0) {
        cancelAnimationFrame(raf)
        raf = 0
      }
    }

    const startPlayback = (): void => {
      const r = range()
      if (r === null) return
      if (timeMs >= r.endMs) {
        timeMs = r.startMs
        paintTransport(timeMs)
      }
      playing = true
      $id('sy-toggle').textContent = '暂停'
      $id('sy-toggle').classList.remove('primary')
      drive(timeMs, true)
      startClock()
    }

    const togglePlay = (): void => {
      const r = range()
      if (r === null) return
      if (playing) {
        playing = false
        stopClock()
        $id('sy-toggle').textContent = '播放'
        $id('sy-toggle').classList.add('primary')
        drive(timeMs, false)
        return
      }
      startPlayback()
    }

    $id('sy-layout-tabs').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-layout-btn]')
      if (!btn) return
      const v = Number(btn.dataset.layoutBtn)
      if (v === 1 || v === 4 || v === 9) setLayout(v)
    })

    $id('sy-toggle').addEventListener('click', togglePlay)
    scrub.addEventListener('input', () => {
      const v = Number(scrub.value)
      if (!Number.isFinite(v)) return
      timeMs = v
      drive(v, playing)
      paintTransport(v)
    })

    $id('sy-align').addEventListener('change', (e) => {
      align = (e.target as HTMLSelectElement).value === 'wall' ? 'wall' : 'chain'
      playing = false
      stopClock()
      $id('sy-toggle').textContent = '播放'
      $id('sy-toggle').classList.add('primary')
      for (let i = 0; i < SYNC_MAX_SLOTS; i++) detachCell(i)
      const r = range()
      timeMs = r === null ? 0 : r.startMs
      reflow()
    })

    $id('sy-clear').addEventListener('click', () => {
      playing = false
      stopClock()
      for (let i = 0; i < SYNC_MAX_SLOTS; i++) { releaseLive(i); slots[i] = null }
      renderGrid()
      reflow()
    })

    $id('sy-to-live').addEventListener('click', () => ctx.activate('live'))
    $id('sy-vision-diag').addEventListener('click', () => {
      const activeCount = visibleSlots().length
      ctx.askCopilot?.(`请用 Cua 截图查看当前「录像检索与剪辑台」画面，检查各格视频是否正常出帧、有无黑屏或缓冲超时：
- 当前已接入路数：${activeCount} 路（布局 ${layout} 窗，对齐模式：${align}）`, true)
    })

    const extMsg = (text: string, isError = false): void => {
      const node = $id('sy-ext-msg')
      node.textContent = text
      node.style.color = isError ? 'var(--xm-danger)' : ''
    }
    const extPath = (): string => `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    $id('sy-ext-add').addEventListener('click', async () => {
      const raw = $id<HTMLInputElement>('sy-ext-url').value.trim()
      if (raw === '') { extMsg('请填流直链或已有路径名', true); return }
      let free = firstFreeSlot(slots, layout)
      if (free < 0 && layout === 1) {
        setLayout(4)
        free = firstFreeSlot(slots, layout)
      }
      if (free < 0) { extMsg('墙已满：先点某格右上角的 ✕ 腾出位置或切换 9 窗', true); return }
      const btn = $id<HTMLButtonElement>('sy-ext-add')
      btn.disabled = true
      let slot: WallSlot
      try {
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
          const path = ($id<HTMLInputElement>('sy-ext-path').value.trim() || extPath())
            .replace(/[^A-Za-z0-9_\-./]/g, '-').slice(0, 120)
          const jobId = `extjob-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          const res = await call<{ viewers?: { whep?: string; hls?: string } }>('xmedia.publish.start', { input: raw, path, jobId })
          if (res && res.error) throw new Error(res.error.message ?? JSON.stringify(res.error))
          slot = { live: true, entries: [], path, label: path, owned: true, jobId, ...(res.viewers ? { viewers: res.viewers } : {}) }
          extMsg(`已接入 ${path} · 转推中`, false)
        } else {
          const path = raw.replace(/^\/+/, '').slice(0, 120)
          if (path === '') throw new Error('路径名无效')
          slot = { live: true, entries: [], path, label: path, owned: false }
          extMsg(`已加入已有路径 ${path}`, false)
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        extMsg(`接入失败：${msg.slice(0, 160)}`, true)
        btn.disabled = false
        return
      }
      btn.disabled = false
      $id<HTMLInputElement>('sy-ext-url').value = ''
      $id<HTMLInputElement>('sy-ext-path').value = ''
      assign(free, slot)
      if (!playing) startPlayback()
    })

    // ---- 跨插件事件接入（兼容单路 play-chain 与多路 sync-add） ----
    const offPlayerLayout = ctx.on<{ layout?: number }>('xmedia:player-layout', (p) => {
      if (p?.layout === 1 || p?.layout === 4 || p?.layout === 9) setLayout(p.layout)
    })

    const offPlayChain = ctx.on<{ path: string; entries: PlaybackEntry[]; index?: number; label?: string }>('xmedia:play-chain', ({ path, entries, index, label }) => {
      const valid = entries.filter((e) => e.url !== '')
      const sliced = index && index > 0 ? valid.slice(index) : valid
      if (layout !== 1) setLayout(1)
      timeMs = 0
      markInMs = null
      markOutMs = null
      paintMarkRange()
      assign(0, { path, entries: sliced, label: label ?? path })
      startPlayback()
    })

    const offSyncAdd = ctx.on<{ slot: WallSlot }>('xmedia:sync-add', ({ slot }) => {
      if (layout === 1 && slots[0] !== null) setLayout(4)
      const free = firstFreeSlot(slots, layout)
      assign(free >= 0 ? free : 0, slot)
    })

    $id('sy-rate').addEventListener('change', (e) => {
      const rate = Number((e.target as HTMLSelectElement).value)
      playbackRate = Number.isFinite(rate) && rate > 0 ? rate : 1
      drive(timeMs, playing)
    })

    const stepFrame = (deltaMs: number): void => {
      const r = range()
      if (r === null || r.liveOnly === true) return
      if (playing) {
        playing = false
        stopClock()
        $id('sy-toggle').textContent = '播放'
        $id('sy-toggle').classList.add('primary')
      }
      timeMs = Math.min(r.endMs, Math.max(r.startMs, timeMs + deltaMs))
      paintTransport(timeMs)
      drive(timeMs, false)
    }
    $id('sy-step-back').addEventListener('click', () => stepFrame(-FRAME_STEP_MS))
    $id('sy-step-fwd').addEventListener('click', () => stepFrame(FRAME_STEP_MS))

    const fmtMarkMs = (ms: number): string => {
      const r = range()
      return r?.wall ? fmtClock(new Date(ms).toISOString()) : fmtDur(ms / 1000)
    }

    const paintMarkRange = (): void => {
      const rangeEl = $id('sy-mark-range')
      const saveBtn = $id<HTMLButtonElement>('sy-mark-save')
      if (markInMs === null && markOutMs === null) {
        rangeEl.textContent = '未设入出点'
        saveBtn.disabled = true
        return
      }
      const inTxt = markInMs !== null ? fmtMarkMs(markInMs) : '—'
      const outTxt = markOutMs !== null ? fmtMarkMs(markOutMs) : '—'
      const valid = markInMs !== null && markOutMs !== null && markOutMs > markInMs
      rangeEl.textContent = `IN ${inTxt} → OUT ${outTxt}${valid ? ` (${fmtDur((markOutMs! - markInMs!) / 1000)})` : ''}`
      saveBtn.disabled = !valid
    }

    const syExportPreset = (): ClipExportPreset => {
      const v = $id<HTMLSelectElement>('sy-export-preset').value
      return v === 'archive_1080p' || v === 'archive_4k' || v === 'social_9x16' ? v : 'lossless'
    }
    $id('sy-export-selected').addEventListener('click', () => {
      const checkedIds = Array.from(el.querySelectorAll<HTMLInputElement>('input[data-sy-chk]:checked'))
        .map((c) => c.dataset.syChk)
        .filter((x): x is string => Boolean(x))
      const all = loadClipMarkers()
      const picked = checkedIds.length > 0 ? all.filter((m) => checkedIds.includes(m.id)) : all.slice(0, 1)
      void runClipExportFlow({
        call,
        markers: picked,
        preset: syExportPreset(),
        statusEl: $id('sy-export-status'),
        activate: ctx.activate,
      })
    })

    const renderMarkers = (): void => {
      const container = $id('sy-markers-list')
      const markers = loadClipMarkers()
      container.innerHTML = ''
      if (markers.length === 0) {
        container.innerHTML = '<p class="hint">暂无打点片段。播放时按 I / O 标记入出点并保存。</p>'
        return
      }
      const wrap = document.createElement('div')
      wrap.className = 'xm-table-wrap'
      const table = document.createElement('table')
      table.className = 'jobs'
      const thead = document.createElement('thead')
      thead.innerHTML = '<tr><th style="width:28px">选</th><th>路径</th><th>入点 → 出点</th><th>时长</th><th>标签 / 备注</th><th style="text-align:right">操作</th></tr>'
      table.appendChild(thead)
      const tbody = document.createElement('tbody')
      for (const mk of markers.slice(0, 30)) {
        const tr = document.createElement('tr')
        const tdChk = document.createElement('td')
        tdChk.style.padding = '4px'
        const chk = document.createElement('input')
        chk.type = 'checkbox'
        chk.dataset.syChk = mk.id
        tdChk.appendChild(chk)
        const tdPath = document.createElement('td')
        tdPath.style.cssText = 'padding:4px 6px; font-family:var(--xm-mono)'
        tdPath.textContent = mk.path
        const tdRange = document.createElement('td')
        tdRange.style.cssText = 'padding:4px 6px; font-family:var(--xm-mono)'
        tdRange.textContent = `${mk.startIso ? fmtClock(mk.startIso) : fmtDur(mk.startMs / 1000)} → ${fmtDur(mk.endMs / 1000)}`
        const tdDur = document.createElement('td')
        tdDur.style.cssText = 'padding:4px 6px; font-family:var(--xm-mono)'
        tdDur.textContent = fmtDur(mk.durationSec)
        const tdTag = document.createElement('td')
        tdTag.style.padding = '4px 6px'
        tdTag.textContent = mk.note ? `[${mk.tag}] ${mk.note}` : `[${mk.tag}]`
        const tdAct = document.createElement('td')
        tdAct.style.cssText = 'padding:4px 6px; text-align:right; white-space:nowrap'
        const jumpBtn = document.createElement('button')
        jumpBtn.className = 'btn'
        jumpBtn.textContent = '定位'
        jumpBtn.style.marginRight = '4px'
        jumpBtn.addEventListener('click', () => {
          const r = range()
          if (r === null || r.liveOnly === true) return
          timeMs = Math.min(r.endMs, Math.max(r.startMs, mk.startMs))
          paintTransport(timeMs)
          drive(timeMs, playing)
        })
        const expBtn = document.createElement('button')
        expBtn.className = 'btn'
        expBtn.textContent = '导出'
        expBtn.style.marginRight = '4px'
        expBtn.addEventListener('click', () => {
          void runClipExportFlow({
            call,
            markers: [mk],
            preset: syExportPreset(),
            statusEl: $id('sy-export-status'),
            activate: ctx.activate,
          })
        })
        const bcBtn = document.createElement('button')
        bcBtn.className = 'btn'
        bcBtn.textContent = '📡 推入播出通道'
        bcBtn.style.marginRight = '4px'
        bcBtn.addEventListener('click', () => {
          void pushPlaybackToLive({
            call,
            marker: mk,
            targetPath: 'pgm-replay',
            statusEl: $id('sy-export-status'),
            activate: ctx.activate,
            emit: ctx.emit,
          })
        })
        const delBtn = document.createElement('button')
        delBtn.className = 'btn'
        delBtn.textContent = '删除'
        delBtn.style.color = 'var(--xm-danger)'
        delBtn.addEventListener('click', () => {
          removeClipMarker(mk.id)
          renderMarkers()
        })
        tdAct.append(jumpBtn, expBtn, bcBtn, delBtn)
        tr.append(tdChk, tdPath, tdRange, tdDur, tdTag, tdAct)
        tbody.appendChild(tr)
      }
      table.appendChild(tbody)
      wrap.appendChild(table)
      container.appendChild(wrap)
    }

    const setMarkIn = (): void => {
      const r = range()
      if (r === null || r.liveOnly === true) return
      markInMs = timeMs
      if (markOutMs !== null && markOutMs <= markInMs) markOutMs = null
      paintMarkRange()
    }
    const setMarkOut = (): void => {
      const r = range()
      if (r === null || r.liveOnly === true) return
      markOutMs = timeMs
      if (markInMs !== null && markOutMs <= markInMs) markInMs = Math.max(r.startMs, markOutMs - 1000)
      paintMarkRange()
    }
    $id('sy-mark-in').addEventListener('click', setMarkIn)
    $id('sy-mark-out').addEventListener('click', setMarkOut)
    $id('sy-mark-save').addEventListener('click', () => {
      if (markInMs === null || markOutMs === null || markOutMs <= markInMs) return
      const recSlots = visibleSlots().filter((s) => s.live !== true)
      const pathLabel = recSlots.length > 0 ? recSlots.map((s) => s.path).join('+') : 'sync-wall'
      const r = range()
      let startIso: string | undefined
      if (r?.wall) {
        startIso = new Date(markInMs).toISOString()
      } else if (recSlots[0]) {
        const loc = locateInChain(recSlots[0], markInMs / 1000)
        const entry = loc ? recSlots[0].entries[loc.entryIndex] : undefined
        if (entry?.startIso && loc && loc.rel !== null) {
          const base = Date.parse(entry.startIso)
          if (Number.isFinite(base)) startIso = new Date(base + loc.rel * 1000).toISOString()
        }
      }
      const noteEl = $id<HTMLInputElement>('sy-mark-note')
      const tagEl = $id<HTMLSelectElement>('sy-mark-tag')
      addClipMarker({
        path: pathLabel,
        startMs: markInMs,
        endMs: markOutMs,
        ...(startIso ? { startIso } : {}),
        durationSec: Math.max(0.04, (markOutMs - markInMs) / 1000),
        tag: tagEl.value || '精彩瞬间',
        note: noteEl.value.trim(),
      })
      noteEl.value = ''
      markInMs = null
      markOutMs = null
      paintMarkRange()
      renderMarkers()
    })

    const onKeyDown = (e: KeyboardEvent): void => {
      if (ctx.activeView?.() !== 'player' || isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === ',') { e.preventDefault(); stepFrame(-FRAME_STEP_MS) }
      else if (e.key === '.') { e.preventDefault(); stepFrame(FRAME_STEP_MS) }
      else if (e.key === 'i' || e.key === 'I') { e.preventDefault(); setMarkIn() }
      else if (e.key === 'o' || e.key === 'O') { e.preventDefault(); setMarkOut() }
    }
    window.addEventListener('keydown', onKeyDown)

    const offRecordingsCleared = ctx.on('xmedia:recordings-cleared', () => {
      playing = false
      stopClock()
      for (let i = 0; i < SYNC_MAX_SLOTS; i++) {
        const s = slots[i]
        if (s !== null && s !== undefined && s.live !== true) slots[i] = null
        detachCell(i)
      }
      renderGrid()
      reflow()
    })

    paintMarkRange()
    renderMarkers()
    renderGrid()
    reflow()
    ;(el as HTMLElement & { __plCleanup?: () => void }).__plCleanup = () => {
      playing = false
      stopClock()
      window.removeEventListener('keydown', onKeyDown)
      offPlayerLayout()
      offPlayChain()
      offSyncAdd()
      offRecordingsCleared()
      for (let i = 0; i < SYNC_MAX_SLOTS; i++) {
        detachCell(i)
        panZooms[i]?.dispose()
        panZooms[i] = null
      }
    }
  },
  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __plCleanup?: () => void }).__plCleanup?.()
  },
}

export default plugin
