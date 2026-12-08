#!/usr/bin/env node
// product/xmedia/scripts/create-plugin.mjs
//
// Official scaffold generator for `xmedia-native` and `process-sandbox` plugins.
// Usage:
//   node product/xmedia/scripts/create-plugin.mjs my-plugin [--mode=native|sandbox] [--dir=./my-plugin]

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'

function parseArgs(argv) {
  let rawName = ''
  let mode = 'native'
  let dir = ''
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) mode = arg.slice('--mode='.length).trim()
    else if (arg.startsWith('--dir=')) dir = arg.slice('--dir='.length).trim()
    else if (!arg.startsWith('-') && !rawName) rawName = arg.trim()
  }
  return { rawName, mode, dir }
}

export function scaffoldXmediaPlugin({ name, mode = 'native', targetDir }) {
  const slug = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/^xmedia-plugin-/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!slug) throw new Error('请提供合法插件名，例如: node product/xmedia/scripts/create-plugin.mjs stream-notifier')
  if (mode !== 'native' && mode !== 'sandbox') {
    throw new Error(`不支持的模式 "${mode}"，请使用 --mode=native 或 --mode=sandbox`)
  }

  const pkgName = `xmedia-plugin-${slug}`
  const outDir = resolve(targetDir || pkgName)
  if (existsSync(join(outDir, 'package.json'))) {
    throw new Error(`目标目录已存在 package.json: ${outDir}`)
  }
  mkdirSync(outDir, { recursive: true })

  const pkgJson = {
    name: pkgName,
    version: '0.1.0',
    type: 'module',
    description: `xmedia ${mode === 'sandbox' ? '沙箱进程隔离' : '原生 Cordis 热重载'} 插件：${slug}`,
    keywords: ['xmedia-plugin', 'mediabase-plugin', slug],
    main: './index.mjs',
    mediabase: {
      entry: './index.mjs',
      isolation: mode === 'sandbox' ? 'process' : 'in-process',
    },
    license: 'MIT',
  }

  const nativeEntry = `// ${pkgName} — xmedia-native Cordis plugin (hot-reloadable)
export const name = '${pkgName}'
export const inject = ['api', 'tools', 'log']

export function apply(ctx) {
  const log = ctx.log?.child ? ctx.log.child(name) : ctx.log
  const disposers = []

  if (ctx.api?.register) {
    disposers.push(
      ctx.api.register({
        name: '${slug}.ping',
        description: '${pkgName} 健康探测',
        handler: () => ({ ok: true, plugin: name, ts: Date.now() }),
      }),
    )
  }

  if (ctx.tools?.register) {
    disposers.push(
      ctx.tools.register({
        name: 'xmedia.${slug}.ping',
        description: '调用 ${pkgName} 示例工具',
        mutates: false,
        execute: (args = {}) => ({ ok: true, plugin: name, echo: args }),
      }),
    )
  }

  log?.info?.('${pkgName} 已加载')
  ctx.effect?.(() => () => {
    while (disposers.length > 0) {
      try { disposers.pop()?.() } catch { /* ignore */ }
    }
    log?.info?.('${pkgName} 已卸载')
  })
}
`

  const sandboxEntry = `// ${pkgName} — xmedia process-isolated sandbox plugin
export const name = '${pkgName}'

export const api = {
  ping(payload = {}) {
    return { ok: true, plugin: name, isolated: true, payload }
  },
}

export function apply(ctx) {
  ctx.log?.info?.('${pkgName} 沙箱进程已启动', { instance: ctx.id })
  ctx.events?.emit?.('${slug}.ready', { id: ctx.id })
  ctx.effect?.(() => ctx.log?.info?.('${pkgName} 沙箱进程清理完成'))
}
`

  const readme = `# ${pkgName}

通过 \`create-plugin.mjs\` 生成的 **${mode === 'sandbox' ? '进程隔离沙箱' : 'xmedia-native 原生热重载'}** 插件。

## 调试与热重载
1. 在宿主 \`@mediabase/plugins\` catalog 中添加该插件入口（\`${join(outDir, 'index.mjs')}\`）。
2. 打开 xmedia 控制台「插件市场 → 已安装 → 运行时 Cordis 插件」即可一键加载、热重载或卸载。
`

  writeFileSync(join(outDir, 'package.json'), JSON.stringify(pkgJson, null, 2) + '\n', 'utf8')
  writeFileSync(join(outDir, 'index.mjs'), mode === 'sandbox' ? sandboxEntry : nativeEntry, 'utf8')
  writeFileSync(join(outDir, 'README.zh.md'), readme, 'utf8')
  return { pkgName, outDir, mode }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { rawName, mode, dir } = parseArgs(process.argv.slice(2))
  try {
    const res = scaffoldXmediaPlugin({ name: rawName, mode, targetDir: dir || undefined })
    console.log(`✓ 已生成 ${res.mode} 插件: ${res.pkgName} -> ${res.outDir}`)
  } catch (e) {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
  }
}
