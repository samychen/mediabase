// live-overlay.ts — CEF transparent overlay director panel & hot-update controller for Live Studio.
import { escHtml } from './agent-md.js'
import type { LiveConfig } from './live-config.js'
import type { StudioEventKind } from './live-studio.js'
import {
  adjustOverlayScore,
  buildOverlayDataPayload,
  resetOverlayScores,
  resolveOverlayUrl,
  swapOverlaySides,
} from './overlay-state.js'
import type { XMediaContext } from '../../types.ts'

export interface OverlayControllerDeps {
  el: HTMLElement
  call: XMediaContext['call']
  getConfig: () => LiveConfig
  setConfig: (next: LiveConfig) => void
  saveConfig: (cfg: LiveConfig) => void
  getJobInfo: () => { jobId: string | null; kind: 'publish' | 'compose' | 'external' }
  pushStudioEvent: (kind: StudioEventKind, tag: string, title: string, detail?: string) => void
  note: (text: string, isError: boolean) => void
}

export interface OverlayController {
  pushOverlayCommand: (command: 'data' | 'action' | 'visible' | 'url', payload: Record<string, unknown>) => Promise<void>
  renderOverlayPanel: (c?: LiveConfig) => void
}

export function createOverlayController(deps: OverlayControllerDeps): OverlayController {
  const { el, call, getConfig, setConfig, saveConfig, getJobInfo, pushStudioEvent, note } = deps

  const pushOverlayCommand = async (
    command: 'data' | 'action' | 'visible' | 'url',
    payload: Record<string, unknown>,
  ): Promise<void> => {
    try {
      const { jobId, kind } = getJobInfo()
      const jobArg = kind === 'compose' && jobId ? { jobId } : {}
      await call('xmedia.compose.overlay', { ...jobArg, command, payload })
      const cfg = getConfig()
      const label = command === 'data'
        ? '更新赛事包装数据'
        : command === 'visible'
          ? (payload.visible ? '显示包装图层' : '隐藏包装图层')
          : command === 'url'
            ? '热切包装 URL'
            : `执行动作 ${String(payload.action ?? '')}`
      pushStudioEvent('overlay', 'OVERLAY', label, `${cfg.overlay.blueTeam} ${cfg.overlay.blueScore}:${cfg.overlay.redScore} ${cfg.overlay.redTeam}`)
    } catch (e) {
      note(`包装热更新失败: ${e instanceof Error ? e.message : String(e)}`, true)
    }
  }

  const renderOverlayPanel = (c: LiveConfig = getConfig()): void => {
    const o = c.overlay
    const host = el.querySelector<HTMLElement>('#overlay-panel')
    if (!host) return
    const previewSrc = resolveOverlayUrl(o, window.location.origin)
    host.innerHTML = `
      <div class="row" style="gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
        <label class="row" style="gap:6px;align-items:center;font-weight:600">
          <input id="ov-enabled" type="checkbox" ${o.enabled ? 'checked' : ''}> 启用实时透明包装图层（CEF 实时合成）
        </label>
        <select id="ov-mode" style="min-width:210px">
          <option value="builtin-ograf" ${o.mode === 'builtin-ograf' ? 'selected' : ''}>内置电竞赛事模板（EBU OGraf v1）</option>
          <option value="external-url" ${o.mode === 'external-url' ? 'selected' : ''}>外部透明包装 URL（SPX-GC / NodeCG）</option>
        </select>
        <select id="ov-theme" style="min-width:130px;display:${o.mode === 'builtin-ograf' ? '' : 'none'}">
          <option value="esports-neon" ${o.theme === 'esports-neon' ? 'selected' : ''}>霓虹电竞主题</option>
          <option value="minimal-dark" ${o.theme === 'minimal-dark' ? 'selected' : ''}>极简暗色主题</option>
        </select>
      </div>
      <div id="ov-external-box" style="display:${o.mode === 'external-url' ? '' : 'none'};margin-bottom:10px">
        <div class="row" style="gap:8px;align-items:center">
          <label class="label" style="white-space:nowrap">包装页面 URL</label>
          <input id="ov-ext-url" class="grow" placeholder="例如 SPX-GC 或 NodeCG 透明渲染地址" value="${escHtml(o.externalUrl)}">
          <button type="button" class="btn" id="ov-apply-url">热切地址</button>
        </div>
        <p class="hint" style="margin-top:4px">支持任意透明背景 HTML 页面（SPX-GC Renderer、NodeCG Graphic、自建 OGraf 模板），推流中可直接热切地址不断流。</p>
      </div>
      <div id="ov-director-box" style="display:${o.mode === 'builtin-ograf' ? '' : 'none'}">
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px">
          <input id="ov-match-title" style="flex:1 1 180px" placeholder="赛事名称" value="${escHtml(o.matchTitle)}">
          <input id="ov-stage" style="flex:0 1 150px" placeholder="赛段（如 GRAND FINALS）" value="${escHtml(o.stageLabel)}">
          <input id="ov-bo" style="width:78px" placeholder="BO5" value="${escHtml(o.bestOf)}">
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-bottom:10px">
          <div style="padding:10px;border-radius:8px;border:1px solid rgba(59,130,246,0.35);background:rgba(37,99,235,0.08)">
            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px">
              <strong style="color:#60a5fa">蓝方（左侧）</strong>
              <div class="row" style="gap:6px;align-items:center">
                <button type="button" class="btn" id="ov-blue-minus">-1</button>
                <strong id="ov-blue-score" style="min-width:24px;text-align:center;font-size:18px">${o.blueScore}</strong>
                <button type="button" class="btn primary" id="ov-blue-plus">+1</button>
              </div>
            </div>
            <div class="row" style="gap:6px">
              <input id="ov-blue-tag" style="width:68px" placeholder="队标" value="${escHtml(o.blueTag)}">
              <input id="ov-blue-team" class="grow" placeholder="蓝方队名" value="${escHtml(o.blueTeam)}">
            </div>
            <input id="ov-blue-player" style="width:100%;margin-top:6px" placeholder="蓝方选手名" value="${escHtml(o.bluePlayer)}">
          </div>
          <div style="padding:10px;border-radius:8px;border:1px solid rgba(239,68,68,0.35);background:rgba(220,38,38,0.08)">
            <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px">
              <strong style="color:#f87171">红方（右侧）</strong>
              <div class="row" style="gap:6px;align-items:center">
                <button type="button" class="btn" id="ov-red-minus">-1</button>
                <strong id="ov-red-score" style="min-width:24px;text-align:center;font-size:18px">${o.redScore}</strong>
                <button type="button" class="btn primary" id="ov-red-plus">+1</button>
              </div>
            </div>
            <div class="row" style="gap:6px">
              <input id="ov-red-tag" style="width:68px" placeholder="队标" value="${escHtml(o.redTag)}">
              <input id="ov-red-team" class="grow" placeholder="红方队名" value="${escHtml(o.redTeam)}">
            </div>
            <input id="ov-red-player" style="width:100%;margin-top:6px" placeholder="红方选手名" value="${escHtml(o.redPlayer)}">
          </div>
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <button type="button" class="btn primary" id="ov-push-data">⚡ 应用热更新</button>
          <button type="button" class="btn" id="ov-swap">⇄ 交换红蓝</button>
          <button type="button" class="btn" id="ov-reset-score">↺ 比分归零</button>
          <button type="button" class="btn" id="ov-toggle-vis">${o.visible ? '👁 隐藏图层' : '👁 显示图层'}</button>
          <button type="button" class="btn" id="ov-play-anim">▶ 进场动效</button>
          <button type="button" class="btn" id="ov-stop-anim">⏹ 退场动效</button>
        </div>
      </div>
      <div style="border:1px solid var(--xm-border,rgba(255,255,255,0.12));border-radius:8px;overflow:hidden;background:repeating-conic-gradient(#1e293b 0% 25%,#0f172a 0% 50%) 50%/16px 16px">
        <div style="font-size:11px;padding:4px 8px;background:rgba(15,23,42,0.85);color:#94a3b8">透明图层实时预览（棋盘格区域为镂空透明，开播时将直接透出底层游戏画面）</div>
        <iframe id="ov-preview" src="${escHtml(previewSrc || 'about:blank')}" style="width:100%;height:210px;border:0;background:transparent;display:block"></iframe>
      </div>
    `

    const readFields = (): LiveConfig => {
      const cfg = getConfig()
      const v = (id: string, fb: string): string => host.querySelector<HTMLInputElement>(`#${id}`)?.value ?? fb
      const next: LiveConfig = {
        ...cfg,
        overlay: {
          ...cfg.overlay,
          matchTitle: v('ov-match-title', cfg.overlay.matchTitle),
          stageLabel: v('ov-stage', cfg.overlay.stageLabel),
          bestOf: v('ov-bo', cfg.overlay.bestOf),
          blueTag: v('ov-blue-tag', cfg.overlay.blueTag),
          blueTeam: v('ov-blue-team', cfg.overlay.blueTeam),
          bluePlayer: v('ov-blue-player', cfg.overlay.bluePlayer),
          redTag: v('ov-red-tag', cfg.overlay.redTag),
          redTeam: v('ov-red-team', cfg.overlay.redTeam),
          redPlayer: v('ov-red-player', cfg.overlay.redPlayer),
          externalUrl: v('ov-ext-url', cfg.overlay.externalUrl),
        },
      }
      setConfig(next)
      saveConfig(next)
      return next
    }

    const syncAndPush = (): void => {
      const next = readFields()
      void pushOverlayCommand('data', buildOverlayDataPayload(next.overlay))
    }

    host.querySelector<HTMLInputElement>('#ov-enabled')?.addEventListener('change', (e) => {
      const cfg = getConfig()
      cfg.overlay.enabled = (e.target as HTMLInputElement).checked
      saveConfig(cfg)
    })
    host.querySelector<HTMLSelectElement>('#ov-mode')?.addEventListener('change', (e) => {
      const cfg = getConfig()
      cfg.overlay.mode = (e.target as HTMLSelectElement).value === 'external-url' ? 'external-url' : 'builtin-ograf'
      saveConfig(cfg)
      renderOverlayPanel(cfg)
    })
    host.querySelector<HTMLSelectElement>('#ov-theme')?.addEventListener('change', (e) => {
      const cfg = getConfig()
      cfg.overlay.theme = (e.target as HTMLSelectElement).value === 'minimal-dark' ? 'minimal-dark' : 'esports-neon'
      saveConfig(cfg)
      void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
    })
    host.querySelector<HTMLButtonElement>('#ov-apply-url')?.addEventListener('click', () => {
      const cfg = readFields()
      const nextUrl = resolveOverlayUrl(cfg.overlay, window.location.origin)
      if (!nextUrl) { note('请输入有效的透明包装 URL', true); return }
      const iframe = host.querySelector<HTMLIFrameElement>('#ov-preview')
      if (iframe) iframe.src = nextUrl
      void pushOverlayCommand('url', { url: nextUrl })
    })
    host.querySelector<HTMLButtonElement>('#ov-push-data')?.addEventListener('click', syncAndPush)
    host.querySelector<HTMLButtonElement>('#ov-blue-plus')?.addEventListener('click', () => {
      const cfg = readFields()
      cfg.overlay = adjustOverlayScore(cfg.overlay, 'blue', 1)
      saveConfig(cfg)
      const elScore = host.querySelector('#ov-blue-score')
      if (elScore) elScore.textContent = String(cfg.overlay.blueScore)
      void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
    })
    host.querySelector<HTMLButtonElement>('#ov-blue-minus')?.addEventListener('click', () => {
      const cfg = readFields()
      cfg.overlay = adjustOverlayScore(cfg.overlay, 'blue', -1)
      saveConfig(cfg)
      const elScore = host.querySelector('#ov-blue-score')
      if (elScore) elScore.textContent = String(cfg.overlay.blueScore)
      void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
    })
    host.querySelector<HTMLButtonElement>('#ov-red-plus')?.addEventListener('click', () => {
      const cfg = readFields()
      cfg.overlay = adjustOverlayScore(cfg.overlay, 'red', 1)
      saveConfig(cfg)
      const elScore = host.querySelector('#ov-red-score')
      if (elScore) elScore.textContent = String(cfg.overlay.redScore)
      void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
    })
    host.querySelector<HTMLButtonElement>('#ov-red-minus')?.addEventListener('click', () => {
      const cfg = readFields()
      cfg.overlay = adjustOverlayScore(cfg.overlay, 'red', -1)
      saveConfig(cfg)
      const elScore = host.querySelector('#ov-red-score')
      if (elScore) elScore.textContent = String(cfg.overlay.redScore)
      void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
    })
    host.querySelector<HTMLButtonElement>('#ov-swap')?.addEventListener('click', () => {
      const cfg = readFields()
      cfg.overlay = swapOverlaySides(cfg.overlay)
      saveConfig(cfg)
      renderOverlayPanel(cfg)
      void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
    })
    host.querySelector<HTMLButtonElement>('#ov-reset-score')?.addEventListener('click', () => {
      const cfg = readFields()
      cfg.overlay = resetOverlayScores(cfg.overlay)
      saveConfig(cfg)
      renderOverlayPanel(cfg)
      void pushOverlayCommand('data', buildOverlayDataPayload(cfg.overlay))
    })
    host.querySelector<HTMLButtonElement>('#ov-toggle-vis')?.addEventListener('click', () => {
      const cfg = getConfig()
      cfg.overlay.visible = !cfg.overlay.visible
      saveConfig(cfg)
      const btn = host.querySelector('#ov-toggle-vis')
      if (btn) btn.textContent = cfg.overlay.visible ? '👁 隐藏图层' : '👁 显示图层'
      void pushOverlayCommand('visible', { visible: cfg.overlay.visible })
    })
    host.querySelector<HTMLButtonElement>('#ov-play-anim')?.addEventListener('click', () => {
      const cfg = getConfig()
      cfg.overlay.visible = true
      saveConfig(cfg)
      void pushOverlayCommand('action', { action: 'play' })
    })
    host.querySelector<HTMLButtonElement>('#ov-stop-anim')?.addEventListener('click', () => {
      const cfg = getConfig()
      cfg.overlay.visible = false
      saveConfig(cfg)
      void pushOverlayCommand('action', { action: 'stop' })
    })
  }

  return { pushOverlayCommand, renderOverlayPanel }
}
