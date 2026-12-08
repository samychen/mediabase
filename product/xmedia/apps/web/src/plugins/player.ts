import { MsePlayer, isSafariWebKit } from './lib/mse.js'
import { chainLocate, chainOffsetMs, chainTotalMs } from './lib/chain.js'
import { fmtDur } from './lib/_lib.js'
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
        <div class="row" style="margin-bottom: 10px">
          <button id="pl-stop" class="btn" style="display:none">停止</button>
          <span id="pl-state" class="badge run" style="display:none"></span>
        </div>
        <div id="pl-stage" style="min-height: 160px; display: grid; place-items: center; color: var(--xm-faint); background: #000; border-radius: 10px">
          ${EMPTY_HINT}
        </div>
        <div id="pl-chainbar" style="display:none; margin-top: 10px" class="row">
          <input id="pl-scrub" type="range" min="0" max="1" step="250" style="flex: 1 1 320px" aria-label="链位置">
          <span id="pl-chaintime" class="label" style="font-family: var(--xm-mono)">—</span>
        </div>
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

    const paintChain = (): void => {
      if (chain === null || chain.playlist.length < 2 || video === null) return
      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0
      const total = chainTotalMs(chain.playlist)
      const posMs = Math.min(chainOffsetMs(chain.playlist, chain.index) + cur * 1000, total)
      scrub.value = String(posMs)
      chainTime.textContent = `${fmtDur(posMs / 1000)} / ${fmtDur(total / 1000)}`
    }

    const onProgress = (): void => {
      if (pendingSeekMs === null || video === null || video.buffered.length === 0) return
      const t = pendingSeekMs
      pendingSeekMs = null
      video.currentTime = t
    }
    const onTime = (): void => paintChain()
    const onPlaying = (): void => setState('live')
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
      const recording = chain !== null
      $id('pl-stop').style.display = recording ? '' : 'none'
      chainEl.style.display = recording && chain !== null && chain.playlist.length > 1 ? 'flex' : 'none'
      if (recording) {
        stage.innerHTML = ''
        video = document.createElement('video')
        video.controls = true
        video.muted = true
        video.playsInline = true
        video.style.cssText = 'width:100%; aspect-ratio:16/9; background:#000; border-radius:10px'
        stage.appendChild(video)
      } else if (stage.querySelector('video') !== null) {
        stage.innerHTML = EMPTY_HINT
        video = null
      }
      if (recording && chain !== null && chain.playlist.length > 1) {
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
      if (chain === null) return
      const v = Number(scrub.value)
      if (!Number.isFinite(v)) return
      const startOffsetMs = chainOffsetMs(chain.playlist, chain.index)
      const relSec = (v - startOffsetMs) / 1000
      if (video !== null && relSec >= 0 && video.buffered.length > 0) {
        let bufferedHit = false
        for (let b = 0; b < video.buffered.length; b++) {
          if (relSec >= video.buffered.start(b) && relSec <= video.buffered.end(b)) {
            bufferedHit = true
            break
          }
        }
        if (bufferedHit) {
          video.currentTime = relSec
          chainTime.textContent = `${fmtDur(Math.min(v, chainTotalMs(chain.playlist)) / 1000)} / ${fmtDur(chainTotalMs(chain.playlist) / 1000)}`
          return
        }
      }
      const pos = chainLocate(chain.playlist, v)
      pendingSeekMs = pos.relMs / 1000
      chain.index = pos.index
      startRecordingWindow()
      chainTime.textContent = `${fmtDur(Math.min(v, chainTotalMs(chain.playlist)) / 1000)} / ${fmtDur(chainTotalMs(chain.playlist) / 1000)}`
    })

    ctx.on<{ path: string; entries: PlaybackEntry[]; index?: number; label?: string }>('xmedia:play-chain', ({ path, entries, index, label }) => {
      chain = { playlist: entries.filter((e) => e.url !== ''), index: index ?? 0, label: label ?? path }
      applyStage()
    })

    ctx.on('xmedia:recordings-cleared', () => {
      teardown()
      chain = null
      setState('idle')
      renderChrome()
    })

    renderChrome()
  },
}

export default plugin
