// live-restream.ts — Multi-platform zero-transcode RTMP restream controller for Live Studio.
import { escHtml } from './agent-md.js'
import type { PublishStatus, ViewersInfo } from './live-config.js'
import {
  RESTREAM_PLATFORMS,
  buildRestreamOutputUrl,
  loadRestreamChannels,
  maskStreamKey,
  saveRestreamChannels,
  type RestreamChannel,
  type RestreamPlatformId,
  type StudioEventKind,
} from './live-studio.js'
import type { XMediaContext } from '../../types.ts'

export interface RestreamControllerDeps {
  el: HTMLElement
  call: XMediaContext['call']
  getViewers: () => ViewersInfo | null
  refreshViewers: () => Promise<unknown>
  pushSystemEvent: (kind: StudioEventKind, tag: string, title: string, detail?: string) => void
  refreshPool: () => Promise<void>
  updateRightCount: () => void
  note: (text: string, isError: boolean) => void
}

export interface RestreamController {
  startRestreamChannel: (ch: RestreamChannel) => Promise<void>
  stopRestreamChannel: (chId: string) => Promise<void>
  startEnabledRestreams: () => Promise<void>
  stopAllRestreams: () => Promise<void>
  renderChannelsPanel: () => void
  syncPoolRows: (rows: PublishStatus[]) => void
  getActiveCount: () => number
  getTotalCount: () => number
}

export function createRestreamController(deps: RestreamControllerDeps): RestreamController {
  const { el, call, getViewers, refreshViewers, pushSystemEvent, refreshPool, updateRightCount, note } = deps

  let restreamChannels: RestreamChannel[] = loadRestreamChannels()
  const restreamJobs = new Map<string, string>()
  const restreamErrors = new Map<string, string>()
  const revealedChannels = new Set<string>()
  let channelsFormPlatform: RestreamPlatformId = 'bilibili'

  const startRestreamChannel = async (ch: RestreamChannel): Promise<void> => {
    const outUrl = buildRestreamOutputUrl(ch.serverUrl, ch.streamKey)
    if (!outUrl) {
      restreamErrors.set(ch.id, '推流地址或密钥为空')
      renderChannelsPanel()
      return
    }
    if (!getViewers()?.publish) {
      await refreshViewers()
    }
    const ingestUrl = getViewers()?.publish
    if (!ingestUrl) {
      restreamErrors.set(ch.id, '主画面尚未就绪，请先点「开播」')
      renderChannelsPanel()
      return
    }
    restreamErrors.delete(ch.id)
    const jobId = `restream-${ch.id}-${Date.now().toString(36)}`
    try {
      const res = await call<PublishStatus>('xmedia.publish.start', {
        input: ingestUrl,
        output: outUrl,
        jobId,
        format: 'flv',
        realtime: false,
        videoCodec: ch.copyCodec ? 'copy' : undefined,
        audioCodec: ch.copyCodec ? 'copy' : undefined,
      })
      if (res && !res.error) {
        restreamJobs.set(ch.id, res.jobId ?? jobId)
        pushSystemEvent('live', 'RESTREAM', `开始转推 · ${ch.name}`, ch.platform)
        void refreshPool()
      } else {
        const err = typeof res?.error === 'string' ? res.error : JSON.stringify(res?.error ?? '启动失败')
        restreamErrors.set(ch.id, err)
        pushSystemEvent('error', 'RESTREAM', `转推失败 · ${ch.name}`, err)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      restreamErrors.set(ch.id, msg)
      pushSystemEvent('error', 'RESTREAM', `转推异常 · ${ch.name}`, msg)
    }
    renderChannelsPanel()
    updateRightCount()
  }

  const stopRestreamChannel = async (chId: string): Promise<void> => {
    const jobId = restreamJobs.get(chId)
    if (jobId) {
      try { await call('xmedia.publish.stop', { jobId }) } catch { /* ignore */ }
      restreamJobs.delete(chId)
      const ch = restreamChannels.find((c) => c.id === chId)
      pushSystemEvent('live', 'RESTREAM', `停止转推 · ${ch?.name ?? chId}`)
    }
    renderChannelsPanel()
    updateRightCount()
    void refreshPool()
  }

  const startEnabledRestreams = async (): Promise<void> => {
    const targets = restreamChannels.filter((c) => c.enabled && !restreamJobs.has(c.id))
    if (targets.length === 0) return
    await Promise.all(targets.map((c) => startRestreamChannel(c)))
  }

  const stopAllRestreams = async (): Promise<void> => {
    const entries = Array.from(restreamJobs.entries())
    if (entries.length === 0) return
    await Promise.all(entries.map(([, jobId]) => call('xmedia.publish.stop', { jobId }).catch(() => null)))
    restreamJobs.clear()
    renderChannelsPanel()
    updateRightCount()
  }

  const syncPoolRows = (rows: PublishStatus[]): void => {
    let channelsChanged = false
    for (const [chId, jid] of Array.from(restreamJobs.entries())) {
      const match = rows.find((r) => r.jobId === jid)
      if (match && !match.running) {
        restreamJobs.delete(chId)
        if (match.done && !match.ok && match.error) {
          restreamErrors.set(chId, String(match.error))
        }
        channelsChanged = true
      }
    }
    if (channelsChanged) renderChannelsPanel()
  }

  const renderChannelsPanel = (): void => {
    const host = el.querySelector<HTMLElement>('#channels-panel')
    if (!host) return
    const activePreset = RESTREAM_PLATFORMS.find((p) => p.id === channelsFormPlatform) ?? RESTREAM_PLATFORMS[0]!
    const activeCount = restreamJobs.size
    host.innerHTML = `
      <div style="padding:10px;border-radius:10px;background:var(--st-glass-soft);border:1px solid var(--st-border);margin-bottom:10px">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;flex-wrap:wrap">
          <strong style="font-size:12.5px">➕ 添加推流渠道（商业免费 · 本地零转码转发）</strong>
          <span class="badge ${activeCount > 0 ? 'run' : 'pause'}">${activeCount > 0 ? `正在转推 ${activeCount} 路` : '待机'}</span>
        </div>
        <div class="row" style="gap:6px;margin-bottom:6px;flex-wrap:wrap">
          <select id="rs-platform" style="flex:1 1 140px">
            ${RESTREAM_PLATFORMS.map((p) => `<option value="${p.id}" ${p.id === channelsFormPlatform ? 'selected' : ''}>${escHtml(p.label)}</option>`).join('')}
          </select>
          <input id="rs-name" style="flex:1 1 120px" placeholder="渠道别名（如 主号）">
        </div>
        <input id="rs-server" style="width:100%;margin-bottom:6px" placeholder="RTMP 服务器地址（如 rtmp://...）">
        <div class="row" style="gap:6px;margin-bottom:6px">
          <input id="rs-key" type="password" class="grow" placeholder="串流密钥 / 推流码（支持 ? 参数）">
          <button type="button" class="btn" id="rs-key-eye" title="显示/隐藏密钥">👁</button>
        </div>
        <div class="row" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <label class="row" style="gap:5px;align-items:center;font-size:11.5px;cursor:pointer">
            <input id="rs-copy-codec" type="checkbox" checked> 零转码直推（copy，推荐）
          </label>
          <button type="button" class="btn primary" id="rs-add">＋ 添加渠道</button>
        </div>
        <div class="hint" style="margin-top:6px;font-size:11px">${escHtml(activePreset.hint)}</div>
      </div>
      <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;flex-wrap:wrap">
        <span class="label" style="font-size:12px">已配置渠道 (${restreamChannels.length})</span>
        <div class="row" style="gap:6px">
          <button type="button" class="btn" id="rs-start-all" ${restreamChannels.length === 0 ? 'disabled' : ''}>▶ 全部开推</button>
          <button type="button" class="btn danger" id="rs-stop-all" ${activeCount === 0 ? 'disabled' : ''}>■ 全部停止</button>
        </div>
      </div>
      <div id="rs-list">
        ${restreamChannels.length === 0
          ? '<div class="hint" style="padding:10px;text-align:center">暂无推流渠道 —— 支持哔哩哔哩、抖音、快手、微信视频号及任意开源 RTMP 服务器，开播后自动同步转推</div>'
          : restreamChannels.map((ch) => {
              const pLabel = RESTREAM_PLATFORMS.find((p) => p.id === ch.platform)?.label ?? ch.platform
              const isLive = restreamJobs.has(ch.id)
              const err = restreamErrors.get(ch.id) ?? ''
              const revealed = revealedChannels.has(ch.id)
              const keyDisplay = revealed ? ch.streamKey : maskStreamKey(ch.streamKey)
              return `
                <div class="xm-clip-card" style="flex-direction:column;align-items:stretch;gap:6px">
                  <div class="row" style="justify-content:space-between;align-items:center;gap:6px">
                    <div class="xm-clip-badges" style="margin:0">
                      <span class="xm-clip-tag ${isLive ? 'kind-live' : err ? 'kind-error' : ''}">${escHtml(pLabel)}</span>
                      <strong class="xm-clip-title">${escHtml(ch.name)}</strong>
                      ${ch.copyCodec ? '<span class="badge pause" style="font-size:10px">copy</span>' : ''}
                    </div>
                    <label class="row" style="gap:4px;font-size:11px;cursor:pointer" title="主画面开播时自动同步推流">
                      <input type="checkbox" data-rs-enable="${escHtml(ch.id)}" ${ch.enabled ? 'checked' : ''}> 自动随播
                    </label>
                  </div>
                  <div class="xm-clip-meta" style="word-break:break-all">${escHtml(ch.serverUrl || '（直填完整地址）')} · ${escHtml(keyDisplay)}</div>
                  ${err ? `<div style="font-size:11px;color:var(--st-red)">⚠ ${escHtml(err)}</div>` : ''}
                  <div class="row" style="gap:6px;flex-wrap:wrap">
                    ${isLive
                      ? `<button type="button" class="btn danger" data-rs-stop="${escHtml(ch.id)}">■ 停止</button>`
                      : `<button type="button" class="btn primary" data-rs-start="${escHtml(ch.id)}">▶ 推流</button>`}
                    <button type="button" class="btn" data-rs-reveal="${escHtml(ch.id)}">${revealed ? '🙈 隐藏' : '👁 密钥'}</button>
                    <button type="button" class="btn" data-rs-copy="${escHtml(ch.id)}">📋 复制</button>
                    <button type="button" class="btn" data-rs-del="${escHtml(ch.id)}" style="margin-left:auto">🗑 删除</button>
                  </div>
                </div>
              `
            }).join('')}
      </div>
    `

    host.querySelector<HTMLSelectElement>('#rs-platform')?.addEventListener('change', (e) => {
      channelsFormPlatform = (e.target as HTMLSelectElement).value as RestreamPlatformId
      renderChannelsPanel()
    })
    host.querySelector<HTMLButtonElement>('#rs-key-eye')?.addEventListener('click', () => {
      const keyInput = host.querySelector<HTMLInputElement>('#rs-key')
      if (keyInput) keyInput.type = keyInput.type === 'password' ? 'text' : 'password'
    })
    host.querySelector<HTMLButtonElement>('#rs-add')?.addEventListener('click', () => {
      const platform = channelsFormPlatform
      const presetLabel = RESTREAM_PLATFORMS.find((p) => p.id === platform)?.label ?? platform
      const name = host.querySelector<HTMLInputElement>('#rs-name')?.value.trim() || presetLabel
      const serverUrl = host.querySelector<HTMLInputElement>('#rs-server')?.value.trim() || ''
      const streamKey = host.querySelector<HTMLInputElement>('#rs-key')?.value.trim() || ''
      const copyCodec = host.querySelector<HTMLInputElement>('#rs-copy-codec')?.checked ?? true
      if (!serverUrl && !streamKey) {
        note('请至少填写推流服务器地址或串流密钥', true)
        return
      }
      restreamChannels.push({
        id: `ch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        platform,
        name,
        serverUrl,
        streamKey,
        enabled: true,
        copyCodec,
      })
      saveRestreamChannels(restreamChannels)
      renderChannelsPanel()
      updateRightCount()
    })
    host.querySelector<HTMLButtonElement>('#rs-start-all')?.addEventListener('click', () => {
      void Promise.all(restreamChannels.filter((c) => !restreamJobs.has(c.id)).map((c) => startRestreamChannel(c)))
    })
    host.querySelector<HTMLButtonElement>('#rs-stop-all')?.addEventListener('click', () => {
      void stopAllRestreams()
    })
    host.querySelectorAll<HTMLInputElement>('input[data-rs-enable]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = chk.dataset.rsEnable ?? ''
        const ch = restreamChannels.find((c) => c.id === id)
        if (ch) {
          ch.enabled = chk.checked
          saveRestreamChannels(restreamChannels)
        }
      })
    })
    host.querySelectorAll<HTMLButtonElement>('button[data-rs-start]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ch = restreamChannels.find((c) => c.id === btn.dataset.rsStart)
        if (ch) void startRestreamChannel(ch)
      })
    })
    host.querySelectorAll<HTMLButtonElement>('button[data-rs-stop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.rsStop ?? ''
        if (id) void stopRestreamChannel(id)
      })
    })
    host.querySelectorAll<HTMLButtonElement>('button[data-rs-reveal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.rsReveal ?? ''
        if (revealedChannels.has(id)) revealedChannels.delete(id)
        else revealedChannels.add(id)
        renderChannelsPanel()
      })
    })
    host.querySelectorAll<HTMLButtonElement>('button[data-rs-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ch = restreamChannels.find((c) => c.id === btn.dataset.rsCopy)
        if (!ch) return
        const full = buildRestreamOutputUrl(ch.serverUrl, ch.streamKey)
        try {
          await navigator.clipboard.writeText(full)
          btn.textContent = '✓ 已复制'
          setTimeout(() => { btn.textContent = '📋 复制' }, 1500)
        } catch { note('复制失败，请检查浏览器剪贴板权限', true) }
      })
    })
    host.querySelectorAll<HTMLButtonElement>('button[data-rs-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.rsDel ?? ''
        if (restreamJobs.has(id)) await stopRestreamChannel(id)
        restreamChannels = restreamChannels.filter((c) => c.id !== id)
        restreamErrors.delete(id)
        revealedChannels.delete(id)
        saveRestreamChannels(restreamChannels)
        renderChannelsPanel()
        updateRightCount()
      })
    })
  }

  return {
    startRestreamChannel,
    stopRestreamChannel,
    startEnabledRestreams,
    stopAllRestreams,
    renderChannelsPanel,
    syncPoolRows,
    getActiveCount: () => restreamJobs.size,
    getTotalCount: () => restreamChannels.length,
  }
}
