import { MsePlayer, isSafariWebKit } from './lib/mse.js'
import { chainLocate, chainOffsetMs, chainTotalMs } from './lib/chain.js'
import { fmtDur } from './lib/_lib.js'
import { addClipMarker, attachPanZoom, escHtml, isTypingTarget, loadClipMarkers, pushPlaybackToLive, removeClipMarker, runClipExportFlow, type ClipExportPreset, type PanZoomHandle } from './lib/replay-tools.js'
import type { PlaybackEntry } from './lib/sync-math.js'
import type { UiPanelDef } from '../types.ts'

const EMPTY_HINT = '<span style="color: var(--xm-faint)">从「推流状态」录制面板点「从此播放」放一条链上来</span>'

interface PlayerChain {
  playlist: PlaybackEntry[]
  index: number
  label: string
}

const plugin: UiPanelDef = {
  id: 'player',
  title: '录像回放',
  area: 'sidebar',
  group: '媒体面',
  order: 30,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3z"/></svg>',

  mount(el, ctx) {
    el.innerHTML = `
      <header class="view-head">
        <h1>录像回放</h1>
        <p>单条录像链的深度回放：整条链一条 scrubber，可在任意窗口内 seek；
          回放 /get 无 Range，跨窗即从下一窗口首字节重新流式。
          链从「推流状态」录制面板的「从此播放」送来；多机位对齐用「同步回放」。</p>
      </header>

      <div class="panel">
        <div class="panel-head">
          <h2>单路深度回放</h2>
          <div class="row" style="gap:6px">
            <button id="pl-to-sync" class="btn" type="button" title="切到多机位同步墙（若当前已加载录像链将自动带入）">⊞ 切到多机位同步墙</button>
            <button id="pl-to-live" class="btn" type="button" title="返回实时转码推流画面">📺 返回实时画面</button>
            <button id="pl-vision-diag" class="cp-diag-btn" type="button" title="让 AI Copilot 截屏排查回放黑屏/卡顿">🔍 AI 看图诊断画面</button>
          </div>
        </div>
        <div class="row" style="margin-bottom: 10px; gap: 8px; flex-wrap: wrap; align-items: center">
          <button id="pl-stop" class="btn" style="display:none">停止</button>
          <select id="pl-rate" class="btn" title="播放倍速（支持慢动作审看）" style="min-width:86px">
            <option value="0.25">0.25× 慢放</option>
            <option value="0.5">0.5× 慢放</option>
            <option value="1" selected>1× 正常</option>
            <option value="2">2× 快进</option>
          </select>
          <button id="pl-step-back" class="btn" type="button" title="后退一帧（快捷键 ,）">⏮ -1帧</button>
          <button id="pl-step-fwd" class="btn" type="button" title="前进一帧（快捷键 .）">+1帧 ⏭</button>
          <button id="pl-zoom-reset" class="btn" type="button" title="滚轮缩放 1×-4×，左键拖拽平移，双击或点此复位">🔍 1.0×</button>
          <span id="pl-state" class="badge run" style="display:none"></span>
        </div>
        <div id="pl-stage" style="min-height: 160px; display: grid; place-items: center; color: var(--xm-faint); background: #000; border-radius: 10px; overflow: hidden">
          ${EMPTY_HINT}
        </div>
        <div id="pl-chainbar" style="display:none; margin-top: 10px" class="row">
          <input id="pl-scrub" type="range" min="0" max="1" step="250" style="flex: 1 1 320px" aria-label="链位置">
          <span id="pl-chaintime" class="label" style="font-family: var(--xm-mono)">—</span>
        </div>
        <div id="pl-marker-bar" class="row" style="margin-top: 10px; gap: 8px; flex-wrap: wrap; align-items: center">
          <button id="pl-mark-in" class="btn" type="button" title="快捷键 I">设入点 (I)</button>
          <button id="pl-mark-out" class="btn" type="button" title="快捷键 O">设出点 (O)</button>
          <span id="pl-mark-range" class="label" style="font-family: var(--xm-mono)">入/出点：—</span>
          <input id="pl-mark-tag" size="16" placeholder="标签（如 进球 / 精彩瞬间）">
          <button id="pl-mark-save" class="btn primary" type="button">💾 保存打点片段</button>
          <select id="pl-export-preset" class="btn" title="剪辑导出预设模板">
            <option value="lossless">无损快剪 (lossless)</option>
            <option value="archive_1080p">1080p 归档 (archive_1080p)</option>
            <option value="social_9x16">竖屏 9:16 (social_9x16)</option>
          </select>
          <button id="pl-export-selected" class="btn" type="button" title="导出勾选的打点片段（单段快剪或多段合成集锦 MP4）">✂️ 导出选中 / 合成集锦</button>
        </div>
        <div id="pl-export-status" style="margin-top: 8px; display: flex; align-items: center; flex-wrap: wrap; gap: 6px"></div>
        <div id="pl-markers-list" style="margin-top: 10px"></div>
      </div>

      <p class="label" style="margin-top: -6px">
        录制窗口由 MediaMTX playback 服务按 fMP4 提供（无 Range）——MSE 管线按窗口顺序流式，
        支持缓冲区内拖动，跨窗跳转会从目标窗口首字节重新缓冲。看实时画面请用「实时预览」。
      </p>`

    const $id = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!
    const stage = $id('pl-stage')
    const stateEl = $id('pl-state')

    let chain: PlayerChain | null = null
    let mse: MsePlayer | null = null
    let pendingSeekMs: number | null = null
    let video: HTMLVideoElement | null = null
    let playbackRate = 1
    let panZoom: PanZoomHandle | null = null
    let markInMs: number | null = null
    let markOutMs: number | null = null

    const setState = (state: 'connecting' | 'live' | 'error' | 'idle', detail?: string): void => {
      stateEl.style.display = 'inline-block'
      stateEl.className = 'badge ' + (state === 'live' ? 'done' : state === 'error' ? 'fail' : 'run')
      stateEl.textContent = state === 'connecting' ? '连接中'
        : state === 'live' ? '播放中'
        : state === 'error' ? (detail ?? '错误')
        : '停止'
    }

    const chainEl = $id('pl-chainbar')
    const scrub = $id<HTMLInputElement>('pl-scrub')
    const chainTime = $id('pl-chaintime')

    const currentPosMs = (): number => {
      if (chain === null || video === null) return 0
      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0
      return Math.min(chainOffsetMs(chain.playlist, chain.index) + cur * 1000, chainTotalMs(chain.playlist))
    }

    const paintChain = (): void => {
      if (chain === null || video === null) return
      const total = chainTotalMs(chain.playlist)
      const posMs = currentPosMs()
      scrub.value = String(posMs)
      chainTime.textContent = `${fmtDur(posMs / 1000)} / ${fmtDur(total / 1000)}`
    }

    const paintMarkRange = (): void => {
      const inTxt = markInMs !== null ? fmtDur(markInMs / 1000) : '—'
      const outTxt = markOutMs !== null ? fmtDur(markOutMs / 1000) : '—'
      $id('pl-mark-range').textContent = `入/出点：${inTxt} → ${outTxt}`
    }

    const seekToChainMs = (targetMs: number): void => {
      if (chain === null) return
      const total = chainTotalMs(chain.playlist)
      const v = Math.max(0, Math.min(total, targetMs))
      const startOffsetMs = chainOffsetMs(chain.playlist, chain.index)
      const relSec = (v - startOffsetMs) / 1000
      if (video !== null && relSec >= 0 && video.buffered.length > 0) {
        for (let b = 0; b < video.buffered.length; b++) {
          if (relSec >= video.buffered.start(b) && relSec <= video.buffered.end(b)) {
            video.currentTime = relSec
            paintChain()
            return
          }
        }
      }
      const pos = chainLocate(chain.playlist, v)
      pendingSeekMs = pos.relMs / 1000
      chain.index = pos.index
      startRecordingWindow()
      chainTime.textContent = `${fmtDur(v / 1000)} / ${fmtDur(total / 1000)}`
    }

    const renderMarkers = (): void => {
      const wrap = $id('pl-markers-list')
      const markers = loadClipMarkers()
      if (markers.length === 0) {
        wrap.innerHTML = '<p class="hint">暂无打点片段。播放时按 I / O 标记入出点并保存。</p>'
        return
      }
      wrap.innerHTML = `<table class="jobs"><thead><tr><th style="width:28px">选</th><th>路径</th><th>区间</th><th>时长</th><th>标签</th><th>操作</th></tr></thead><tbody>` +
        markers.map((m) => `<tr>
          <td><input type="checkbox" data-mk-chk="${escHtml(m.id)}"></td>
          <td class="path">${escHtml(m.path)}</td>
          <td class="path">${fmtDur(m.startMs / 1000)} → ${fmtDur(m.endMs / 1000)}</td>
          <td>${fmtDur(m.durationSec)}</td>
          <td>${escHtml(m.tag || '—')}</td>
          <td>
            <button class="btn" type="button" data-mk-jump="${escHtml(m.id)}">定位</button>
            <button class="btn" type="button" data-mk-export="${escHtml(m.id)}">导出</button>
            <button class="btn" type="button" data-mk-broadcast="${escHtml(m.id)}" title="将该打点录像窗口实时推入 pgm-replay 播出通道">📡 推入播出通道</button>
            <button class="btn" type="button" data-mk-del="${escHtml(m.id)}" style="color:var(--xm-danger)">删除</button>
          </td>
        </tr>`).join('') + '</tbody></table>'
    }

    const onProgress = (): void => {
      if (pendingSeekMs === null || video === null || video.buffered.length === 0) return
      const t = pendingSeekMs
      pendingSeekMs = null
      video.currentTime = t
    }
    const onTime = (): void => paintChain()
    const onPlaying = (): void => {
      if (video !== null) video.playbackRate = playbackRate
      setState('live')
    }
    const onError = (): void => {
      const err = video !== null ? video.error : null
      setState('error', err !== null ? `media error ${err.code}${err.message ? ` (${err.message})` : ''}` : 'playback error')
    }

    const teardown = (): void => {
      if (mse !== null) { mse.dispose(); mse = null }
      if (video !== null) {
        video.removeEventListener('progress', onProgress)
        video.removeEventListener('timeupdate', onTime)
        video.removeEventListener('playing', onPlaying)
        video.removeEventListener('error', onError)
        video.removeAttribute('src')
        video.load()
      }
    }

    const renderChrome = (): void => {
      if (panZoom !== null) { panZoom.dispose(); panZoom = null }
      const recording = chain !== null
      $id('pl-stop').style.display = recording ? '' : 'none'
      chainEl.style.display = recording && chain !== null && chain.playlist.length > 0 ? 'flex' : 'none'
      $id('pl-zoom-reset').textContent = '🔍 1.0×'
      if (recording) {
        stage.innerHTML = ''
        video = document.createElement('video')
        video.controls = true
        video.muted = true
        video.playsInline = true
        video.playbackRate = playbackRate
        video.style.cssText = 'width:100%; aspect-ratio:16/9; background:#000; border-radius:10px'
        stage.appendChild(video)
        panZoom = attachPanZoom(stage, video, (s) => {
          $id('pl-zoom-reset').textContent = `🔍 ${s.toFixed(1)}×`
        })
      } else if (stage.querySelector('video') !== null) {
        stage.innerHTML = EMPTY_HINT
        video = null
      }
      if (recording && chain !== null && chain.playlist.length > 0) {
        scrub.max = String(Math.max(chainTotalMs(chain.playlist), 1))
        paintChain()
      }
    }

    const startRecordingWindow = (): void => {
      if (chain === null || video === null) return
      const singleWindow = isSafariWebKit()
      const curEntry = chain.playlist[chain.index]
      const urls = singleWindow
        ? (curEntry && curEntry.url !== '' ? [curEntry.url] : [])
        : chain.playlist.slice(chain.index).map((e) => e.url).filter((u) => u !== '')
      if (urls.length === 0) { setState('error', '窗口无地址'); return }
      teardown()
      mse = new MsePlayer(video, (mseState, mseDetail) => {
        if (mseState === 'opening') setState('connecting')
        else if (mseState === 'playing') setState('live')
        else if (mseState === 'ended') {
          if (singleWindow && chain !== null && chain.index + 1 < chain.playlist.length) {
            chain.index += 1
            startRecordingWindow()
            return
          }
          chain = null
          setState('idle')
          renderChrome()
        } else setState('error', mseDetail === 'mse-unsupported' ? '此浏览器不支持 MSE' : (mseDetail ?? '回放错误'))
      })
      video.addEventListener('progress', onProgress)
      video.addEventListener('timeupdate', onTime)
      video.addEventListener('playing', onPlaying)
      video.addEventListener('error', onError)
      void mse.playChain(urls)
    }

    const applyStage = (): void => {
      renderChrome()
      if (chain !== null) { startRecordingWindow(); return }
      setState('idle')
      stateEl.style.display = 'none'
    }

    $id('pl-stop').addEventListener('click', () => {
      teardown()
      chain = null
      setState('idle')
      renderChrome()
    })
    $id('pl-to-sync').addEventListener('click', () => {
      if (chain !== null && chain.playlist.length > 0) {
        ctx.emit('xmedia:sync-add', { slot: { path: chain.label, entries: chain.playlist } })
      }
      ctx.activate('sync')
    })
    $id('pl-to-live').addEventListener('click', () => ctx.activate('live'))
    $id('pl-vision-diag').addEventListener('click', () => {
      ctx.askCopilot?.(`请用 Cua 截图查看当前「录像回放」舞台画面，排查是否存在黑屏、解码失败或无法拖动问题：
- 当前状态：${stateEl.textContent || '空闲'}
- 当前录像链：${chain ? `${chain.label}（${chain.playlist.length} 段）` : '未加载'}`, true)
    })

    scrub.addEventListener('input', () => {
      const v = Number(scrub.value)
      if (Number.isFinite(v)) seekToChainMs(v)
    })

    $id<HTMLSelectElement>('pl-rate').addEventListener('change', (e) => {
      const r = parseFloat((e.target as HTMLSelectElement).value)
      playbackRate = Number.isFinite(r) && r > 0 ? r : 1
      if (video !== null) video.playbackRate = playbackRate
    })

    const stepFrame = (deltaSec: number): void => {
      if (video === null) return
      if (!video.paused) video.pause()
      const next = Math.max(0, (Number.isFinite(video.currentTime) ? video.currentTime : 0) + deltaSec)
      video.currentTime = Number.isFinite(video.duration) ? Math.min(video.duration, next) : next
      paintChain()
    }
    $id('pl-step-back').addEventListener('click', () => stepFrame(-0.04))
    $id('pl-step-fwd').addEventListener('click', () => stepFrame(0.04))
    $id('pl-zoom-reset').addEventListener('click', () => panZoom?.reset())

    const setMarkIn = (): void => {
      if (chain === null) return
      markInMs = currentPosMs()
      paintMarkRange()
    }
    const setMarkOut = (): void => {
      if (chain === null) return
      markOutMs = currentPosMs()
      paintMarkRange()
    }
    $id('pl-mark-in').addEventListener('click', setMarkIn)
    $id('pl-mark-out').addEventListener('click', setMarkOut)
    $id('pl-mark-save').addEventListener('click', () => {
      if (chain === null) return
      const startMs = markInMs ?? Math.max(0, currentPosMs() - 5000)
      const endMs = markOutMs ?? currentPosMs()
      const lo = Math.min(startMs, endMs)
      const hi = Math.max(startMs, endMs)
      const durationSec = Math.max(0.5, (hi - lo) / 1000)
      const loc = chainLocate(chain.playlist, lo)
      const entry = chain.playlist[loc.index]
      let startIso: string | undefined
      if (entry?.startIso) {
        const base = Date.parse(entry.startIso)
        if (Number.isFinite(base)) startIso = new Date(base + loc.relMs).toISOString()
      }
      const tag = $id<HTMLInputElement>('pl-mark-tag').value.trim()
      addClipMarker({
        path: chain.label,
        startMs: lo,
        endMs: hi,
        ...(startIso ? { startIso } : {}),
        durationSec,
        tag,
        note: '',
      })
      $id<HTMLInputElement>('pl-mark-tag').value = ''
      markInMs = null
      markOutMs = null
      paintMarkRange()
      renderMarkers()
    })

    const exportPreset = (): ClipExportPreset => {
      const v = $id<HTMLSelectElement>('pl-export-preset').value
      return v === 'archive_1080p' || v === 'social_9x16' ? v : 'lossless'
    }
    $id('pl-export-selected').addEventListener('click', () => {
      const checkedIds = Array.from(el.querySelectorAll<HTMLInputElement>('input[data-mk-chk]:checked'))
        .map((c) => c.dataset.mkChk)
        .filter((x): x is string => Boolean(x))
      const all = loadClipMarkers()
      const picked = checkedIds.length > 0 ? all.filter((m) => checkedIds.includes(m.id)) : all.slice(0, 1)
      void runClipExportFlow({
        call: ctx.call,
        markers: picked,
        preset: exportPreset(),
        statusEl: $id('pl-export-status'),
        activate: ctx.activate,
      })
    })

    $id('pl-markers-list').addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null
      const jumpBtn = target?.closest<HTMLButtonElement>('button[data-mk-jump]')
      if (jumpBtn && jumpBtn.dataset.mkJump) {
        const m = loadClipMarkers().find((x) => x.id === jumpBtn.dataset.mkJump)
        if (m) seekToChainMs(m.startMs)
        return
      }
      const expBtn = target?.closest<HTMLButtonElement>('button[data-mk-export]')
      if (expBtn && expBtn.dataset.mkExport) {
        const m = loadClipMarkers().find((x) => x.id === expBtn.dataset.mkExport)
        if (m) {
          void runClipExportFlow({
            call: ctx.call,
            markers: [m],
            preset: exportPreset(),
            statusEl: $id('pl-export-status'),
            activate: ctx.activate,
          })
        }
        return
      }
      const bcBtn = target?.closest<HTMLButtonElement>('button[data-mk-broadcast]')
      if (bcBtn && bcBtn.dataset.mkBroadcast) {
        const m = loadClipMarkers().find((x) => x.id === bcBtn.dataset.mkBroadcast)
        if (m) {
          void pushPlaybackToLive({
            call: ctx.call,
            marker: m,
            targetPath: 'pgm-replay',
            statusEl: $id('pl-export-status'),
            activate: ctx.activate,
            emit: ctx.emit,
          })
        }
        return
      }
      const delBtn = target?.closest<HTMLButtonElement>('button[data-mk-del]')
      if (delBtn && delBtn.dataset.mkDel) {
        removeClipMarker(delBtn.dataset.mkDel)
        renderMarkers()
      }
    })

    document.addEventListener('keydown', (e) => {
      if (ctx.activeView?.() !== 'player' || isTypingTarget(e.target)) return
      if (e.key === 'i' || e.key === 'I') { setMarkIn(); e.preventDefault() }
      else if (e.key === 'o' || e.key === 'O') { setMarkOut(); e.preventDefault() }
      else if (e.key === ',') { stepFrame(-0.04); e.preventDefault() }
      else if (e.key === '.') { stepFrame(0.04); e.preventDefault() }
    })

    ctx.on<{ path: string; entries: PlaybackEntry[]; index?: number; label?: string }>('xmedia:play-chain', ({ path, entries, index, label }) => {
      chain = { playlist: entries.filter((e) => e.url !== ''), index: index ?? 0, label: label ?? path }
      markInMs = null
      markOutMs = null
      paintMarkRange()
      applyStage()
    })

    ctx.on('xmedia:recordings-cleared', () => {
      teardown()
      chain = null
      setState('idle')
      renderChrome()
    })

    renderChrome()
    renderMarkers()
  },
}

export default plugin
