// market.ts — xmedia Plugin Market & Runtime Plugin Manager panel (DSH Catalog + npm + Cordis hot-load).
import { escHtml } from './lib/agent-md.js'
import type { UiPanelDef } from '../types.ts'

interface MarketPluginItem {
  id: string
  name: string
  description: string
  version?: string
  license?: string
  author?: string
  stars?: number
  tags?: string[]
  homepage?: string
  repository?: string
  sourceId: string
  sourceName: string
  compatibility: 'xmedia-native' | 'dsh-tool' | 'dsh-only'
  installed?: boolean
  enabled?: boolean
}

interface MarketSource {
  id: string
  name: string
  url: string
  kind: string
  enabled: boolean
  builtin?: boolean
}

interface InstalledPlugin {
  id: string
  packageName: string
  version: string
  license?: string
  description: string
  installDir: string
  compatibility: 'xmedia-native' | 'dsh-tool' | 'dsh-only'
  hasDshBundle: boolean
  hasDshClient: boolean
  hasCordisEntry: boolean
  permissions: string[]
  adaptedTools?: string[]
  installedAt: number
  enabled: boolean
  runtimeState?: string
}

interface RuntimePlugin {
  id: string
  description: string
  state: 'loaded' | 'unloaded' | 'error'
}

function compatBadge(c: MarketPluginItem['compatibility']): string {
  if (c === 'xmedia-native') return '<span class="badge done">xmedia 原生</span>'
  if (c === 'dsh-tool') return '<span class="badge run">DSH 工具</span>'
  return '<span class="badge pause">仅限 DSH 宿主</span>'
}

const PERM_LABELS: Record<string, string> = {
  fs: '文件读写',
  exec: '子进程命令',
  network: '网络访问',
  env: '环境变量',
}

const plugin: UiPanelDef = {
  id: 'market',
  title: '插件市场',
  area: 'sidebar',
  group: '扩展',
  order: 75,
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3 3h4v4l3 3-3 3v4h-4l-3 3-3-3H5v-4l-3-3 3-3V5h4l3-3z"/><circle cx="12" cy="12" r="3"/></svg>',

  mount(el, ctx) {
    const { call, show } = ctx
    let activeTab: 'discover' | 'installed' | 'sources' = 'discover'
    let query = ''
    let compatFilter = 'all'
    let searching = false
    let installingPkg = ''
    let items: MarketPluginItem[] = []
    let sourceHealth: Array<{ id: string; name: string; ok: boolean; count: number; error?: string }> = []
    let installed: InstalledPlugin[] = []
    let runtimePlugins: RuntimePlugin[] = []
    let pluginsDir = ''
    let sources: MarketSource[] = []

    el.innerHTML = `
      <header class="view-head">
        <h1>插件市场</h1>
        <p>基于 <code>@deepseek-ai/cordis</code> 运行时插件系统：支持兼容 Format 1 社区索引与 npm 公共包检索，提供禁用安装脚本的安全下载、静态权限扫描、开源许可证展示与运行时工具桥接。</p>
      </header>

      <div class="panel" style="padding:10px 16px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:10px">
          <div class="row" style="gap:6px">
            <button id="mk-tab-discover" class="btn primary">🔍 发现市场</button>
            <button id="mk-tab-installed" class="btn">📦 已安装 (<span id="mk-inst-count">0</span>)</button>
            <button id="mk-tab-sources" class="btn">🌐 索引源 (<span id="mk-src-count">0</span>)</button>
          </div>
          <div class="row" style="gap:6px">
            <input id="mk-quick-pkg" placeholder="直接输入 npm 包名安装，如 dshmarket" style="width:240px">
            <button id="mk-quick-install" class="btn primary">⬇ 安装</button>
          </div>
        </div>
        <div class="hint" style="margin-top:6px;font-size:11px">⚠ 第三方插件均由各自作者提供并承担责任，xmedia 仅按用户指令从公共 npm 下载（默认禁用 install 脚本）；使用前请核对开源许可证与权限扫描结果。</div>
        <div id="mk-banner" class="hint" style="margin-top:6px;display:none"></div>
      </div>

      <div id="mk-view-discover">
        <div class="panel">
          <div class="row" style="gap:8px;align-items:center">
            <input id="mk-search" class="grow" placeholder="搜索社区 / npm 插件，如 memory、weather、mcp、search…">
            <select id="mk-compat" class="btn" style="padding:7px 10px">
              <option value="all">全部兼容级别</option>
              <option value="xmedia-native">仅看 xmedia 原生</option>
              <option value="dsh-tool">仅看 DSH 工具类</option>
              <option value="dsh-only">仅看 DSH 宿主专属</option>
            </select>
            <button id="mk-search-btn" class="btn primary">搜索</button>
            <button id="mk-refresh-btn" class="btn">🔄 刷新目录</button>
          </div>
          <div id="mk-src-status" class="hint" style="margin-top:8px">点击「搜索」或「刷新目录」拉取社区插件目录…</div>
        </div>
        <div id="mk-results" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:12px"></div>
      </div>

      <div id="mk-view-installed" style="display:none">
        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:10px">
            <h2 style="margin:0">市场已安装插件</h2>
            <span id="mk-dir-hint" class="label"></span>
          </div>
          <div id="mk-installed-list"></div>
        </div>
        <div class="panel">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:10px">
            <h2 style="margin:0">运行时 Cordis 插件（<code>@mediabase/plugins</code>）</h2>
            <button id="mk-rt-refresh" class="btn" style="padding:4px 10px;font-size:12px">刷新状态</button>
          </div>
          <div id="mk-runtime-list"></div>
        </div>
      </div>

      <div id="mk-view-sources" style="display:none">
        <div class="panel">
          <h2>插件市场索引源</h2>
          <p class="hint" style="margin:0 0 12px">兼容 DSH Format 1 JSON 目录（如 <code>dsh-plugin-catalog/index.json</code>）与 npm registry 搜索。你可以随时追加私有或团队内部插件目录 URL。</p>
          <div class="row" style="gap:8px;margin-bottom:12px">
            <input id="mk-src-name" placeholder="源名称（如 团队内部插件）" style="width:200px">
            <input id="mk-src-url" class="grow" placeholder="https://example.com/index.json">
            <button id="mk-src-add" class="btn primary">+ 添加索引源</button>
          </div>
          <div id="mk-sources-list"></div>
        </div>
      </div>
    `

    const $ = <T extends HTMLElement = HTMLElement>(id: string): T => el.querySelector('#' + id)!

    const showBanner = (text: string, isErr = false): void => {
      const b = $('mk-banner')
      b.style.display = text ? '' : 'none'
      b.textContent = text
      b.style.color = isErr ? 'var(--xm-danger)' : 'var(--xm-ok)'
    }

    const switchTab = (tab: 'discover' | 'installed' | 'sources'): void => {
      activeTab = tab
      $('mk-tab-discover').className = tab === 'discover' ? 'btn primary' : 'btn'
      $('mk-tab-installed').className = tab === 'installed' ? 'btn primary' : 'btn'
      $('mk-tab-sources').className = tab === 'sources' ? 'btn primary' : 'btn'
      $('mk-view-discover').style.display = tab === 'discover' ? '' : 'none'
      $('mk-view-installed').style.display = tab === 'installed' ? '' : 'none'
      $('mk-view-sources').style.display = tab === 'sources' ? '' : 'none'
      if (tab === 'installed') void loadInstalled()
      if (tab === 'sources') void loadSources()
    }

    const renderResults = (): void => {
      const box = $('mk-results')
      if (searching) {
        box.innerHTML = '<div class="panel" style="grid-column:1/-1;text-align:center;color:var(--xm-muted)">正在从 DSH 目录与 npm 检索插件…</div>'
        return
      }
      if (items.length === 0) {
        box.innerHTML = '<div class="panel" style="grid-column:1/-1;text-align:center;color:var(--xm-muted)">未找到匹配的插件。可尝试更换关键词，或在右上角直接输入 npm 包名安装。</div>'
        return
      }
      box.innerHTML = items.map((it) => {
        const busy = installingPkg === it.id
        const starStr = it.stars !== undefined ? `<span>★ ${it.stars}</span>` : ''
        const verStr = it.version ? `<code>v${escHtml(it.version)}</code>` : ''
        const licStr = it.license ? `<span style="font-size:10.5px;padding:0 5px;border-radius:4px;border:1px solid var(--xm-border);color:var(--xm-muted)">${escHtml(it.license)}</span>` : ''
        const tagsHtml = (it.tags ?? []).slice(0, 4).map((t) => `<span style="font-size:10.5px;padding:1px 6px;border-radius:5px;background:var(--xm-bg);color:var(--xm-muted)">${escHtml(t)}</span>`).join('')
        const installBtn = it.installed
          ? `<button class="btn" disabled>✓ 已下载</button>`
          : `<button class="btn primary" data-mk-install="${escHtml(it.id)}" data-mk-src="${escHtml(it.sourceId)}" ${busy ? 'disabled' : ''}>${busy ? '下载中…' : '⬇ 下载安装'}</button>`
        const linkBtn = it.homepage
          ? `<a class="btn" href="${escHtml(it.homepage)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:inherit">源码 / 主页 ↗</a>`
          : ''
        return `<div class="panel" style="margin:0;display:flex;flex-direction:column;gap:8px">
          <div class="row" style="justify-content:space-between;align-items:flex-start;gap:6px">
            <div style="min-width:0">
              <div style="font-weight:700;font-size:14px;word-break:break-word">${escHtml(it.name)}</div>
              <div class="label" style="font-family:var(--xm-mono);font-size:11px">${escHtml(it.id)} ${verStr} ${licStr} ${starStr}</div>
            </div>
            ${compatBadge(it.compatibility)}
          </div>
          <div style="font-size:12.5px;color:var(--xm-muted);line-height:1.55;flex:1">${escHtml(it.description || '暂无简介')}</div>
          ${tagsHtml ? `<div class="row" style="gap:4px">${tagsHtml}</div>` : ''}
          <div class="row" style="justify-content:space-between;align-items:center;padding-top:6px;border-top:1px solid #eef1f5">
            <span class="label" style="font-size:10.5px">${escHtml(it.sourceName)}</span>
            <div class="row" style="gap:6px">
              ${linkBtn}
              ${installBtn}
            </div>
          </div>
        </div>`
      }).join('')

      box.querySelectorAll<HTMLButtonElement>('[data-mk-install]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pkg = btn.dataset.mkInstall ?? ''
          const src = btn.dataset.mkSrc ?? ''
          if (pkg) void doInstall(pkg, src)
        })
      })
    }

    const renderInstalled = (): void => {
      $('mk-inst-count').textContent = String(installed.length)
      $('mk-dir-hint').textContent = pluginsDir ? `安装目录：${pluginsDir}` : ''
      const listEl = $('mk-installed-list')
      if (installed.length === 0) {
        listEl.innerHTML = '<div class="hint" style="margin:0">尚未通过市场下载任何插件。前往「发现市场」搜索或直接输入 npm 包名安装。</div>'
      } else {
        listEl.innerHTML = installed.map((r) => {
          const permHtml = r.permissions.length > 0
            ? r.permissions.map((p) => `<span class="badge pause" style="font-size:10px;padding:0 6px">${escHtml(PERM_LABELS[p] ?? p)}</span>`).join('')
            : '<span class="badge done" style="font-size:10px;padding:0 6px">无敏感权限</span>'
          const tools = Array.isArray(r.adaptedTools) ? r.adaptedTools : []
          const rtBadge = r.runtimeState === 'loaded'
            ? '<span class="badge done">运行中</span>'
            : r.runtimeState === 'adapted'
              ? `<span class="badge done">已桥接 ${tools.length} 个 AI 工具</span>`
              : (r.compatibility === 'xmedia-native' || r.compatibility === 'dsh-tool')
                ? '<span class="badge cancel">未加载</span>'
                : '<span class="badge pause">已落盘（仅限 DSH 宿主）</span>'
          const toolsHtml = tools.length > 0
            ? `<div class="row" style="gap:4px;align-items:center;margin-top:4px"><span class="label" style="font-size:11px">已挂载工具：</span>${tools.slice(0, 6).map((t) => `<code style="font-size:11px;padding:1px 5px;border-radius:4px;background:var(--xm-accent-soft);color:var(--xm-accent-strong)">${escHtml(t)}</code>`).join('')}</div>`
            : ''
          const canToggle = r.compatibility === 'xmedia-native' || r.compatibility === 'dsh-tool' || r.hasDshBundle
          return `<div style="padding:10px 4px;border-bottom:1px solid #eef1f5;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
            <div style="flex:1 1 280px;min-width:0">
              <div class="row" style="gap:6px;align-items:center">
                <strong style="font-family:var(--xm-mono);font-size:13px">${escHtml(r.packageName)}</strong>
                <code style="font-size:11px;color:var(--xm-muted)">v${escHtml(r.version)}</code>
                ${r.license ? `<span style="font-size:10.5px;padding:0 5px;border-radius:4px;border:1px solid var(--xm-border);color:var(--xm-muted)">${escHtml(r.license)}</span>` : ''}
                ${compatBadge(r.compatibility)}
                ${rtBadge}
              </div>
              <div style="font-size:12px;color:var(--xm-muted);margin:4px 0">${escHtml(r.description || '—')}</div>
              <div class="row" style="gap:4px;align-items:center">
                <span class="label" style="font-size:11px">静态权限扫描：</span>${permHtml}
              </div>
              ${toolsHtml}
            </div>
            <div class="row" style="gap:6px">
              ${tools.length > 0 ? `<button class="btn cp-diag-btn" data-mk-try="${escHtml(tools[0]!)}" data-mk-pkg="${escHtml(r.packageName)}">✨ Copilot 试用</button>` : ''}
              ${canToggle ? `<button class="btn" data-mk-toggle="${escHtml(r.id)}" data-mk-next="${r.enabled ? '0' : '1'}">${r.enabled ? '停用' : '启用'}</button>` : ''}
              <button class="btn" style="color:var(--xm-danger)" data-mk-uninst="${escHtml(r.id)}">卸载</button>
            </div>
          </div>`
        }).join('')

        listEl.querySelectorAll<HTMLButtonElement>('[data-mk-try]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const toolName = btn.dataset.mkTry ?? ''
            const pkg = btn.dataset.mkPkg ?? ''
            ctx.askCopilot?.(`我刚刚通过插件市场安装了 ${pkg}，请帮我介绍并试用新挂载的工具 \`${toolName}\`。`, true)
          })
        })
        listEl.querySelectorAll<HTMLButtonElement>('[data-mk-toggle]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.dataset.mkToggle ?? ''
            const enabled = btn.dataset.mkNext === '1'
            const res = await call('plugins.market.toggle', { id, enabled })
            show(res)
            if (res?.error) showBanner(`操作失败：${res.error.message ?? JSON.stringify(res.error)}`, true)
            else showBanner(enabled ? `✓ 已启用插件 ${id}` : `✓ 已停用插件 ${id}`)
            void loadInstalled()
          })
        })
        listEl.querySelectorAll<HTMLButtonElement>('[data-mk-uninst]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.dataset.mkUninst ?? ''
            const res = await call('plugins.market.uninstall', { id })
            show(res)
            if (res?.error) showBanner(`卸载失败：${res.error.message ?? JSON.stringify(res.error)}`, true)
            else showBanner(`✓ 已卸载并清理插件 ${id}`)
            void loadInstalled()
            void doSearch(false)
          })
        })
      }

      const rtEl = $('mk-runtime-list')
      if (runtimePlugins.length === 0) {
        rtEl.innerHTML = '<div class="hint" style="margin:0">暂无注册的运行时 Cordis 插件。</div>'
      } else {
        rtEl.innerHTML = `<table class="jobs"><thead><tr><th>插件 ID</th><th>说明</th><th>状态</th><th>操作</th></tr></thead><tbody>${runtimePlugins.map((p) => {
          const bCls = p.state === 'loaded' ? 'done' : p.state === 'error' ? 'fail' : 'cancel'
          return `<tr>
            <td><code>${escHtml(p.id)}</code></td>
            <td>${escHtml(p.description || '—')}</td>
            <td><span class="badge ${bCls}">${escHtml(p.state)}</span></td>
            <td>
              ${p.state === 'loaded'
                ? `<button class="btn" data-rt-act="reload" data-rt-id="${escHtml(p.id)}">重载</button><button class="btn" data-rt-act="unload" data-rt-id="${escHtml(p.id)}">卸载</button>`
                : `<button class="btn primary" data-rt-act="load" data-rt-id="${escHtml(p.id)}">加载</button>`}
            </td>
          </tr>`
        }).join('')}</tbody></table>`

        rtEl.querySelectorAll<HTMLButtonElement>('[data-rt-act]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.dataset.rtId ?? ''
            const act = btn.dataset.rtAct ?? 'load'
            const res = await call(`plugins.${act}`, { id })
            show(res)
            if (res?.error) showBanner(`运行时操作失败：${res.error.message ?? JSON.stringify(res.error)}`, true)
            else showBanner(`✓ plugins.${act}(${id}) 成功`)
            void loadInstalled()
          })
        })
      }
    }

    const renderSources = (): void => {
      $('mk-src-count').textContent = String(sources.length)
      const listEl = $('mk-sources-list')
      listEl.innerHTML = sources.map((s) => `
        <div style="padding:8px 4px;border-bottom:1px solid #eef1f5;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="min-width:0;flex:1">
            <div style="font-weight:600;font-size:13px">${escHtml(s.name)} ${s.builtin ? '<span class="badge done" style="font-size:10px;padding:0 6px">内置</span>' : ''}</div>
            <div style="font-family:var(--xm-mono);font-size:11.5px;color:var(--xm-muted);word-break:break-all">${escHtml(s.url)}</div>
          </div>
          <div class="row" style="gap:6px">
            <button class="btn" data-src-toggle="${escHtml(s.id)}" data-src-next="${s.enabled ? '0' : '1'}">${s.enabled ? '已启用' : '已停用'}</button>
            ${s.builtin ? '' : `<button class="btn" style="color:var(--xm-danger)" data-src-del="${escHtml(s.id)}">删除</button>`}
          </div>
        </div>
      `).join('')

      listEl.querySelectorAll<HTMLButtonElement>('[data-src-toggle]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const res = await call<{ sources?: MarketSource[] }>('plugins.market.sources', {
            action: 'toggle',
            id: btn.dataset.srcToggle,
            enabled: btn.dataset.srcNext === '1',
          })
          if (Array.isArray(res?.sources)) { sources = res.sources; renderSources() }
        })
      })
      listEl.querySelectorAll<HTMLButtonElement>('[data-src-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const res = await call<{ sources?: MarketSource[] }>('plugins.market.sources', {
            action: 'remove',
            id: btn.dataset.srcDel,
          })
          if (Array.isArray(res?.sources)) { sources = res.sources; renderSources() }
        })
      })
    }

    const doSearch = async (refresh = false): Promise<void> => {
      searching = true
      renderResults()
      try {
        const res = await call<{ items?: MarketPluginItem[]; sources?: typeof sourceHealth }>('plugins.market.search', {
          query,
          compat: compatFilter,
          refresh,
        })
        if (res?.error) {
          showBanner(`市场搜索失败：${res.error.message ?? JSON.stringify(res.error)}`, true)
          items = []
        } else {
          items = Array.isArray(res?.items) ? res.items : []
          sourceHealth = Array.isArray(res?.sources) ? res.sources : []
          const summary = sourceHealth.map((s) => (s.ok ? `✓ ${s.name}(${s.count})` : `✗ ${s.name}: ${s.error ?? '失败'}`)).join(' · ')
          $('mk-src-status').textContent = summary ? `检索完成（共展示 ${items.length} 项）：${summary}` : `共找到 ${items.length} 项`
        }
      } finally {
        searching = false
        renderResults()
      }
    }

    const loadInstalled = async (): Promise<void> => {
      const [instRes, rtRes] = await Promise.all([
        call<{ items?: InstalledPlugin[]; pluginsDir?: string }>('plugins.market.installed').catch(() => null),
        call<RuntimePlugin[]>('plugins.list').catch(() => null),
      ])
      installed = Array.isArray(instRes?.items) ? instRes.items : []
      pluginsDir = typeof instRes?.pluginsDir === 'string' ? instRes.pluginsDir : ''
      runtimePlugins = Array.isArray(rtRes) ? rtRes : []
      renderInstalled()
    }

    const loadSources = async (): Promise<void> => {
      const res = await call<{ sources?: MarketSource[] }>('plugins.market.sources', { action: 'list' }).catch(() => null)
      sources = Array.isArray(res?.sources) ? res.sources : []
      renderSources()
    }

    const doInstall = async (packageName: string, source?: string): Promise<void> => {
      if (installingPkg) return
      installingPkg = packageName
      renderResults()
      showBanner(`正在安全下载安装 ${packageName}（--ignore-scripts）…`, false)
      try {
        const res = await call<{ plugin?: InstalledPlugin; hotLoaded?: boolean; adaptedTools?: string[]; loadError?: string }>('plugins.market.install', {
          packageName,
          ...(source ? { source } : {}),
        })
        show(res)
        if (res?.error) {
          showBanner(`安装失败：${res.error.message ?? JSON.stringify(res.error)}`, true)
        } else if (res?.plugin) {
          const p = res.plugin
          const toolCount = Array.isArray(res.adaptedTools) ? res.adaptedTools.length : 0
          const note = toolCount > 0
            ? `已自动桥接 ${toolCount} 个工具到 AI Copilot 与 /mcp（${res.adaptedTools!.slice(0, 3).join(', ')}）`
            : res.hotLoaded
              ? '已自动热加载到当前运行实例'
              : res.loadError
                ? `已下载但加载/桥接失败：${res.loadError}`
                : p.compatibility === 'xmedia-native'
                  ? '已下载（可在「已安装」中启用）'
                  : '已下载到本机插件目录（未检测到可桥接的工具导出，已做静态权限扫描）'
          showBanner(`✓ 安装成功：${p.packageName}@${p.version}（${note}）`, Boolean(res.loadError))
          await loadInstalled()
          await doSearch(false)
        }
      } finally {
        installingPkg = ''
        renderResults()
      }
    }

    $('mk-tab-discover').addEventListener('click', () => switchTab('discover'))
    $('mk-tab-installed').addEventListener('click', () => switchTab('installed'))
    $('mk-tab-sources').addEventListener('click', () => switchTab('sources'))
    $('mk-search-btn').addEventListener('click', () => {
      query = $<HTMLInputElement>('mk-search').value.trim()
      void doSearch(false)
    })
    $('mk-refresh-btn').addEventListener('click', () => {
      query = $<HTMLInputElement>('mk-search').value.trim()
      void doSearch(true)
    })
    $<HTMLInputElement>('mk-search').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        query = $<HTMLInputElement>('mk-search').value.trim()
        void doSearch(false)
      }
    })
    $<HTMLSelectElement>('mk-compat').addEventListener('change', (e) => {
      compatFilter = (e.target as HTMLSelectElement).value
      void doSearch(false)
    })
    $('mk-quick-install').addEventListener('click', () => {
      const inp = $<HTMLInputElement>('mk-quick-pkg')
      const pkg = inp.value.trim()
      if (!pkg) return
      inp.value = ''
      void doInstall(pkg, 'manual')
    })
    $<HTMLInputElement>('mk-quick-pkg').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('mk-quick-install').click()
    })
    $('mk-rt-refresh').addEventListener('click', () => { void loadInstalled() })
    $('mk-src-add').addEventListener('click', async () => {
      const nameInp = $<HTMLInputElement>('mk-src-name')
      const urlInp = $<HTMLInputElement>('mk-src-url')
      const url = urlInp.value.trim()
      if (!url) return
      const res = await call<{ sources?: MarketSource[] }>('plugins.market.sources', {
        action: 'add',
        name: nameInp.value.trim(),
        url,
      })
      show(res)
      if (res?.error) {
        showBanner(`添加索引源失败：${res.error.message ?? JSON.stringify(res.error)}`, true)
      } else {
        nameInp.value = ''
        urlInp.value = ''
        if (Array.isArray(res?.sources)) { sources = res.sources; renderSources() }
        showBanner('✓ 已添加自定义插件索引源')
      }
    })

    void loadSources()
    void loadInstalled()
    void doSearch(false)
  },
}

export default plugin
