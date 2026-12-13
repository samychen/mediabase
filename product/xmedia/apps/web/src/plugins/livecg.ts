// 数据驱动演播室图文包装（Live CG）：比分牌 / 球员卡 / 倒计时 / 滚动字幕，支持 JSON/WebSocket 热更新与透明流叠加。
import type { UiPanelDef, XMediaContext } from '../types.js'
import { escHtml } from './lib/agent-md.js'
import {
  CG_TEMPLATES,
  applyCgJsonPatch,
  buildCgOverlayCommand,
  buildLiveCgUrlCommand,
  createDefaultCgState,
  formatCountdown,
  renderCgTemplateHtml,
  type CgTemplateId,
  type LiveCgState,
} from './lib/live-cg-core.js'

const STORAGE_CG = 'xmedia:livecg:state:v1'

const CG_STYLES = `
#view-livecg .xm-cg-wrap { display:flex; flex-direction:column; gap:12px; }
#view-livecg .xm-cg-head { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px; }
#view-livecg .xm-cg-tpls { display:flex; flex-wrap:wrap; gap:6px; }
#view-livecg .xm-cg-tpl { padding:6px 12px; border-radius:8px; border:1px solid var(--xm-border); background:var(--xm-surface-2); color:var(--xm-text); font-size:12px; font-weight:600; cursor:pointer; }
#view-livecg .xm-cg-tpl.active { background:var(--xm-accent); border-color:var(--xm-accent); color:#fff; }

#view-livecg .xm-cg-stage { border-radius:12px; overflow:hidden; border:1px solid var(--xm-border); background:repeating-conic-gradient(#1e293b 0% 25%, #0f172a 0% 50%) 50% / 18px 18px; }
#view-livecg .xm-cg-stage-bar { display:flex; justify-content:space-between; align-items:center; padding:6px 12px; background:rgba(15,23,42,.9); color:#94a3b8; font-size:11px; }
#view-livecg .xm-cg-frame { width:100%; height:260px; border:0; display:block; background:transparent; }

#view-livecg .xm-cg-grid { display:grid; grid-template-columns:1.15fr 1fr; gap:12px; }
@media (max-width: 980px) { #view-livecg .xm-cg-grid { grid-template-columns:1fr; } }

#view-livecg .xm-cg-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
#view-livecg .xm-cg-field { display:flex; flex-direction:column; gap:4px; flex:1 1 140px; font-size:12px; }
#view-livecg .xm-cg-field label { color:var(--xm-muted); font-size:11px; }
#view-livecg .xm-cg-json { width:100%; min-height:190px; font-family:var(--xm-mono, monospace); font-size:12px; padding:10px; border-radius:8px; border:1px solid var(--xm-border); background:var(--xm-surface-2); color:var(--xm-text); resize:vertical; }
`

function loadInitialCgState(): LiveCgState {
  try {
    const raw = localStorage.getItem(STORAGE_CG)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LiveCgState>
      const def = createDefaultCgState()
      return {
        ...def,
        ...parsed,
        scoreboard: { ...def.scoreboard, ...(parsed.scoreboard ?? {}) },
        'player-card': { ...def['player-card'], ...(parsed['player-card'] ?? {}) },
        countdown: { ...def.countdown, ...(parsed.countdown ?? {}) },
        ticker: { ...def.ticker, ...(parsed.ticker ?? {}) },
      }
    }
  } catch { /* ignore */ }
  return createDefaultCgState()
}

const plugin: UiPanelDef = {
  id: 'livecg',
  title: '演播室图文包装',
  area: 'sidebar',
  group: '创作',
  order: 42,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M7 9h6M7 13h10M8 21h8"/></svg>',

  mount(el: HTMLElement, ctx: XMediaContext) {
    if (!document.getElementById('xm-livecg-styles')) {
      const style = document.createElement('style')
      style.id = 'xm-livecg-styles'
      style.textContent = CG_STYLES
      document.head.appendChild(style)
    }

    let state: LiveCgState = loadInitialCgState()
    let cdTimer: ReturnType<typeof setInterval> | null = null
    let cdTargetMs: number | null = null
    let feedWs: WebSocket | null = null

    el.innerHTML = `
      <div class="xm-cg-wrap">
        <div class="panel xm-cg-head">
          <div>
            <h2 style="margin:0 0 4px">数据驱动演播室图文包装（Live CG）</h2>
            <div style="font-size:12px;color:var(--xm-muted)">HTML/CSS/JS 透明图层模板 · 支持 JSON / WebSocket 实时热更新与 CEF/OBS 浏览器源叠加</div>
          </div>
          <div class="xm-cg-row">
            <button type="button" id="cg-toggle-vis" class="secondary">👁 隐藏图层</button>
            <button type="button" id="cg-push-overlay">📡 推送至直播流叠加</button>
            <button type="button" id="cg-export-html" class="secondary">⬇ 导出透明 HTML</button>
          </div>
        </div>

        <div class="xm-cg-tpls" id="cg-tpl-bar"></div>

        <div class="xm-cg-stage">
          <div class="xm-cg-stage-bar">
            <span>透明图层实时预览（棋盘格为 Alpha 镂空区域）</span>
            <span id="cg-stage-status">就绪</span>
          </div>
          <iframe id="cg-preview-frame" class="xm-cg-frame" sandbox="allow-scripts"></iframe>
        </div>

        <div class="xm-cg-grid">
          <div class="panel">
            <h3 style="margin:0 0 10px;font-size:14px">快捷导播控制</h3>
            <div id="cg-quick-form"></div>
          </div>

          <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <h3 style="margin:0;font-size:14px">JSON 热更新 & WebSocket 实时数据源</h3>
              <button type="button" id="cg-apply-json">⚡ 应用 JSON</button>
            </div>
            <textarea id="cg-json-editor" class="xm-cg-json" spellcheck="false"></textarea>
            <div id="cg-json-msg" style="font-size:11px;color:var(--xm-muted);margin:6px 0 10px">修改 JSON 后点击「应用 JSON」即可无刷新热更新预览。</div>
            <div class="xm-cg-row">
              <input id="cg-ws-url" value="ws://127.0.0.1:8765/cg" style="flex:1;min-width:170px" placeholder="ws://127.0.0.1:8765/cg" />
              <button type="button" id="cg-ws-conn" class="secondary">连接数据源</button>
              <button type="button" id="cg-ws-disc" class="secondary">断开</button>
            </div>
            <div id="cg-ws-status" style="font-size:11px;color:var(--xm-muted);margin-top:6px">WebSocket 未连接（支持推送 {"template","visible","data"} 或当前模板字段 JSON）</div>
          </div>
        </div>
      </div>
    `

    const q = <T extends HTMLElement>(sel: string) => el.querySelector(sel) as T
    const iframe = q<HTMLIFrameElement>('#cg-preview-frame')
    let frameInitialized = false

    const persistAndPushPreview = (): void => {
      try { localStorage.setItem(STORAGE_CG, JSON.stringify(state)) } catch { /* ignore */ }
      if (!frameInitialized) {
        iframe.srcdoc = renderCgTemplateHtml(state)
        frameInitialized = true
      } else {
        iframe.contentWindow?.postMessage({ type: 'xmedia-cg-update', state }, '*')
      }
      q<HTMLButtonElement>('#cg-toggle-vis').textContent = state.visible ? '👁 隐藏图层' : '👁 显示图层'
      q<HTMLTextAreaElement>('#cg-json-editor').value = JSON.stringify(state[state.activeTemplate], null, 2)
      q<HTMLElement>('#cg-stage-status').textContent =
        `${CG_TEMPLATES.find((t) => t.id === state.activeTemplate)?.label ?? state.activeTemplate} · ${state.visible ? 'ON AIR' : 'HIDDEN'}`
    }

    const pushToStreamOverlay = async (): Promise<void> => {
      const statusEl = q<HTMLElement>('#cg-stage-status')
      const html = renderCgTemplateHtml(state)
      let version: number | undefined
      try {
        const postRes = await fetch('/api/overlay/livecg', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ html }),
        })
        if (postRes.ok) {
          const body = (await postRes.json()) as { version?: number }
          if (typeof body.version === 'number') version = body.version
        }
      } catch { /* ignore if host offline */ }
      const cmd = state.activeTemplate === 'scoreboard'
        ? buildCgOverlayCommand(state)
        : buildLiveCgUrlCommand(window.location.origin, version ?? Date.now())
      const res = await ctx.call('xmedia.compose.overlay', cmd)
      ctx.show(res)
      statusEl.textContent = res.error
        ? `叠加推送失败: ${res.error.message ?? '未检测到活跃合成流'}`
        : `已推送至直播流 (${new Date().toLocaleTimeString()})`
    }

    const renderTemplateTabs = (): void => {
      const bar = q<HTMLDivElement>('#cg-tpl-bar')
      bar.innerHTML = CG_TEMPLATES.map(
        (t) => `<button type="button" class="xm-cg-tpl ${t.id === state.activeTemplate ? 'active' : ''}" data-tpl="${t.id}" title="${escHtml(t.description)}">${escHtml(t.label)}</button>`,
      ).join('')
      bar.querySelectorAll<HTMLButtonElement>('[data-tpl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state = { ...state, activeTemplate: btn.dataset.tpl as CgTemplateId }
          renderAll()
        })
      })
    }

    const renderQuickForm = (): void => {
      const host = q<HTMLDivElement>('#cg-quick-form')
      if (state.activeTemplate === 'scoreboard') {
        const d = state.scoreboard
        host.innerHTML = `
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>赛事标题</label><input id="f-sb-league" value="${escHtml(d.league)}" /></div>
            <div class="xm-cg-field"><label>节次/赛段</label><input id="f-sb-period" value="${escHtml(d.period)}" /></div>
            <div class="xm-cg-field"><label>比赛时钟</label><input id="f-sb-clock" value="${escHtml(d.clock)}" /></div>
          </div>
          <div class="xm-cg-row" style="margin-bottom:10px">
            <div class="xm-cg-field"><label>主队名称</label><input id="f-sb-home" value="${escHtml(d.homeName)}" /></div>
            <div class="xm-cg-field"><label>客队名称</label><input id="f-sb-away" value="${escHtml(d.awayName)}" /></div>
          </div>
          <div class="xm-cg-row">
            <button type="button" id="f-sb-h-minus" class="secondary">主队 -1</button>
            <strong style="min-width:34px;text-align:center">${d.homeScore}</strong>
            <button type="button" id="f-sb-h-plus">主队 +1</button>
            <span style="margin:0 8px;color:var(--xm-muted)">VS</span>
            <button type="button" id="f-sb-a-minus" class="secondary">客队 -1</button>
            <strong style="min-width:34px;text-align:center">${d.awayScore}</strong>
            <button type="button" id="f-sb-a-plus">客队 +1</button>
            <button type="button" id="f-sb-reset" class="secondary" style="margin-left:auto">↺ 比分归零</button>
          </div>
        `
        const bindText = (id: string, key: keyof typeof d) => {
          host.querySelector<HTMLInputElement>(id)?.addEventListener('input', (e) => {
            state = { ...state, scoreboard: { ...state.scoreboard, [key]: (e.target as HTMLInputElement).value } }
            persistAndPushPreview()
          })
        }
        bindText('#f-sb-league', 'league')
        bindText('#f-sb-period', 'period')
        bindText('#f-sb-clock', 'clock')
        bindText('#f-sb-home', 'homeName')
        bindText('#f-sb-away', 'awayName')
        const bump = (side: 'homeScore' | 'awayScore', delta: number) => {
          state = {
            ...state,
            scoreboard: { ...state.scoreboard, [side]: Math.max(0, state.scoreboard[side] + delta) },
          }
          renderQuickForm()
          persistAndPushPreview()
        }
        host.querySelector('#f-sb-h-plus')?.addEventListener('click', () => bump('homeScore', 1))
        host.querySelector('#f-sb-h-minus')?.addEventListener('click', () => bump('homeScore', -1))
        host.querySelector('#f-sb-a-plus')?.addEventListener('click', () => bump('awayScore', 1))
        host.querySelector('#f-sb-a-minus')?.addEventListener('click', () => bump('awayScore', -1))
        host.querySelector('#f-sb-reset')?.addEventListener('click', () => {
          state = { ...state, scoreboard: { ...state.scoreboard, homeScore: 0, awayScore: 0 } }
          renderQuickForm()
          persistAndPushPreview()
        })
      } else if (state.activeTemplate === 'player-card') {
        const d = state['player-card']
        host.innerHTML = `
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>姓名</label><input id="f-pc-name" value="${escHtml(d.name)}" /></div>
            <div class="xm-cg-field" style="flex:0 1 90px"><label>号码</label><input id="f-pc-num" value="${escHtml(d.number)}" /></div>
          </div>
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>所属队伍</label><input id="f-pc-team" value="${escHtml(d.team)}" /></div>
            <div class="xm-cg-field"><label>位置/头衔</label><input id="f-pc-role" value="${escHtml(d.role)}" /></div>
          </div>
          <div class="xm-cg-field"><label>实时数据条</label><input id="f-pc-stats" value="${escHtml(d.stats)}" /></div>
        `
        const bind = (id: string, key: keyof typeof d) => {
          host.querySelector<HTMLInputElement>(id)?.addEventListener('input', (e) => {
            state = { ...state, 'player-card': { ...state['player-card'], [key]: (e.target as HTMLInputElement).value } }
            persistAndPushPreview()
          })
        }
        bind('#f-pc-name', 'name')
        bind('#f-pc-num', 'number')
        bind('#f-pc-team', 'team')
        bind('#f-pc-role', 'role')
        bind('#f-pc-stats', 'stats')
      } else if (state.activeTemplate === 'countdown') {
        const d = state.countdown
        host.innerHTML = `
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>主标题</label><input id="f-cd-title" value="${escHtml(d.title)}" /></div>
            <div class="xm-cg-field"><label>副标题</label><input id="f-cd-sub" value="${escHtml(d.subtitle)}" /></div>
          </div>
          <div class="xm-cg-row">
            <strong style="font-family:var(--xm-mono,monospace);font-size:20px;min-width:74px" id="f-cd-readout">${formatCountdown(d.remainingSec)}</strong>
            <button type="button" id="f-cd-toggle">${cdTimer ? '⏸ 暂停倒计时' : '▶ 开始倒计时'}</button>
            <button type="button" id="f-cd-add60" class="secondary">+60 秒</button>
            <button type="button" id="f-cd-reset" class="secondary">↺ 重置 05:00</button>
          </div>
        `
        host.querySelector<HTMLInputElement>('#f-cd-title')?.addEventListener('input', (e) => {
          state = { ...state, countdown: { ...state.countdown, title: (e.target as HTMLInputElement).value } }
          persistAndPushPreview()
        })
        host.querySelector<HTMLInputElement>('#f-cd-sub')?.addEventListener('input', (e) => {
          state = { ...state, countdown: { ...state.countdown, subtitle: (e.target as HTMLInputElement).value } }
          persistAndPushPreview()
        })
        host.querySelector('#f-cd-toggle')?.addEventListener('click', () => {
          if (cdTimer) {
            clearInterval(cdTimer)
            cdTimer = null
            cdTargetMs = null
          } else {
            cdTargetMs = Date.now() + Math.max(0, state.countdown.remainingSec) * 1000
            cdTimer = setInterval(() => {
              if (cdTargetMs === null) return
              const nextSec = Math.max(0, Math.ceil((cdTargetMs - Date.now()) / 1000))
              if (nextSec !== state.countdown.remainingSec) {
                state = {
                  ...state,
                  countdown: { ...state.countdown, remainingSec: nextSec },
                }
                const r = host.querySelector('#f-cd-readout')
                if (r) r.textContent = formatCountdown(nextSec)
                persistAndPushPreview()
              }
              if (nextSec <= 0) {
                if (cdTimer) clearInterval(cdTimer)
                cdTimer = null
                cdTargetMs = null
                renderQuickForm()
              }
            }, 250)
          }
          renderQuickForm()
        })
        host.querySelector('#f-cd-add60')?.addEventListener('click', () => {
          const nextSec = state.countdown.remainingSec + 60
          if (cdTargetMs !== null) cdTargetMs += 60_000
          state = { ...state, countdown: { ...state.countdown, remainingSec: nextSec } }
          renderQuickForm()
          persistAndPushPreview()
        })
        host.querySelector('#f-cd-reset')?.addEventListener('click', () => {
          if (cdTargetMs !== null) cdTargetMs = Date.now() + 300_000
          state = { ...state, countdown: { ...state.countdown, remainingSec: 300 } }
          renderQuickForm()
          persistAndPushPreview()
        })
      } else {
        const d = state.ticker
        host.innerHTML = `
          <div class="xm-cg-row" style="margin-bottom:8px">
            <div class="xm-cg-field"><label>角标文字</label><input id="f-tk-badge" value="${escHtml(d.badge)}" /></div>
            <div class="xm-cg-field" style="flex:0 1 130px"><label>滚动周期 (秒)</label><input id="f-tk-speed" type="number" min="6" max="120" value="${d.speedSec}" /></div>
          </div>
          <div class="xm-cg-row" style="margin-bottom:8px">
            <input id="f-tk-new" style="flex:1" placeholder="输入新的快讯条目…" />
            <button type="button" id="f-tk-add">+ 添加条目</button>
          </div>
          <div style="font-size:12px;color:var(--xm-muted)">当前共 ${d.items.length} 条滚动字幕</div>
        `
        host.querySelector<HTMLInputElement>('#f-tk-badge')?.addEventListener('input', (e) => {
          state = { ...state, ticker: { ...state.ticker, badge: (e.target as HTMLInputElement).value } }
          persistAndPushPreview()
        })
        host.querySelector<HTMLInputElement>('#f-tk-speed')?.addEventListener('input', (e) => {
          state = { ...state, ticker: { ...state.ticker, speedSec: Number((e.target as HTMLInputElement).value) || 22 } }
          persistAndPushPreview()
        })
        host.querySelector('#f-tk-add')?.addEventListener('click', () => {
          const inp = host.querySelector<HTMLInputElement>('#f-tk-new')
          const val = inp?.value.trim()
          if (!val) return
          state = { ...state, ticker: { ...state.ticker, items: [...state.ticker.items, val] } }
          if (inp) inp.value = ''
          renderQuickForm()
          persistAndPushPreview()
        })
      }
    }

    const renderAll = (): void => {
      renderTemplateTabs()
      renderQuickForm()
      persistAndPushPreview()
    }

    // Top & JSON & WS controls
    q<HTMLButtonElement>('#cg-toggle-vis').addEventListener('click', () => {
      state = { ...state, visible: !state.visible }
      persistAndPushPreview()
    })
    q<HTMLButtonElement>('#cg-push-overlay').addEventListener('click', () => { void pushToStreamOverlay() })
    q<HTMLButtonElement>('#cg-export-html').addEventListener('click', () => {
      const html = renderCgTemplateHtml(state)
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `xmedia-livecg-${state.activeTemplate}.html`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    })

    q<HTMLButtonElement>('#cg-apply-json').addEventListener('click', () => {
      const raw = q<HTMLTextAreaElement>('#cg-json-editor').value
      const res = applyCgJsonPatch(state, state.activeTemplate, raw)
      const msgEl = q<HTMLElement>('#cg-json-msg')
      if (!res.ok) {
        msgEl.textContent = res.error ?? 'JSON 校验失败'
        msgEl.style.color = 'var(--xm-danger, #ef4444)'
        return
      }
      state = res.state
      msgEl.textContent = `✓ 已热更新 (${new Date().toLocaleTimeString()})`
      msgEl.style.color = 'var(--xm-ok, #22c55e)'
      renderAll()
    })

    const disconnectFeed = (): void => {
      if (feedWs) {
        try { feedWs.close() } catch { /* ignore */ }
        feedWs = null
      }
      q<HTMLElement>('#cg-ws-status').textContent = 'WebSocket 已断开'
    }

    q<HTMLButtonElement>('#cg-ws-conn').addEventListener('click', () => {
      disconnectFeed()
      const url = q<HTMLInputElement>('#cg-ws-url').value.trim()
      if (!url) return
      const statusEl = q<HTMLElement>('#cg-ws-status')
      statusEl.textContent = `正在连接 ${url}…`
      try {
        const ws = new WebSocket(url)
        feedWs = ws
        ws.addEventListener('open', () => { statusEl.textContent = `● 已连接实时数据源 (${url})` })
        ws.addEventListener('message', (ev: MessageEvent<string>) => {
          const res = applyCgJsonPatch(state, state.activeTemplate, ev.data)
          if (res.ok) {
            state = res.state
            renderAll()
            void pushToStreamOverlay()
          }
        })
        ws.addEventListener('error', () => { statusEl.textContent = `连接失败：请检查数据源服务 ${url}` })
        ws.addEventListener('close', () => { if (feedWs === ws) feedWs = null })
      } catch (e) {
        statusEl.textContent = `连接异常: ${e instanceof Error ? e.message : String(e)}`
      }
    })
    q<HTMLButtonElement>('#cg-ws-disc').addEventListener('click', disconnectFeed)

    renderAll()

    ;(el as HTMLElement & { __cgCleanup?: () => void }).__cgCleanup = () => {
      if (cdTimer) clearInterval(cdTimer)
      disconnectFeed()
    }
  },

  unmount(el: HTMLElement) {
    ;(el as HTMLElement & { __cgCleanup?: () => void }).__cgCleanup?.()
  },
}

export default plugin
