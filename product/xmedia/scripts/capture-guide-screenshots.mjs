#!/usr/bin/env node
/**
 * capture-guide-screenshots.mjs
 *
 * 在本机终端一键抓取 xMedia 5 大工作台实机截图，输出至 product/xmedia/docs/screenshots/。
 * 依赖：本机已启动 xMedia Host（默认 http://localhost:3092）以及 Chrome / Edge。
 *
 * 用法：
 *   node product/xmedia/scripts/capture-guide-screenshots.mjs
 *   XMEDIA_URL=http://localhost:3092 CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node product/xmedia/scripts/capture-guide-screenshots.mjs
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(__dirname, '../docs/screenshots')
const baseUrl = (process.env.XMEDIA_URL || 'http://localhost:3092').replace(/\/+$/, '')

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'google-chrome',
  'chromium',
].filter(Boolean)

function findBrowser() {
  for (const candidate of CHROME_CANDIDATES) {
    if (candidate.startsWith('/') && existsSync(candidate)) return candidate
    if (!candidate.startsWith('/')) {
      try {
        const found = execFileSync('which', [candidate], { encoding: 'utf8' }).trim()
        if (found) return found
      } catch {
        // continue
      }
    }
  }
  return null
}

const TARGETS = [
  { file: '01-overview.png', hash: '#live', label: '直播与推流台 (live)' },
  { file: '02-mixer.png', hash: '#mixer', label: '多机位导播台 (mixer)' },
  { file: '03-stream.png', hash: '#stream', label: '流服务控制台 (stream)' },
  { file: '04-replay.png', hash: '#replay', label: '慢动作回放台 (replay)' },
  { file: '05-player.png', hash: '#player', label: '1/4/9 窗录像检索与剪辑 (player)' },
]

async function main() {
  const browser = findBrowser()
  if (!browser) {
    console.error('未检测到本机 Chrome / Edge / Chromium，可通过 CHROME_BIN=/path/to/chrome 指定路径。')
    process.exit(1)
  }

  try {
    const res = await fetch(`${baseUrl}/api/health`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  } catch (err) {
    console.error(`无法连接 xMedia Host (${baseUrl})：${err instanceof Error ? err.message : String(err)}`)
    console.error('请先启动服务：pnpm --filter @xmedia/host start')
    process.exit(1)
  }

  mkdirSync(outDir, { recursive: true })
  console.log(`使用浏览器：${browser}`)
  console.log(`输出目录：${outDir}`)

  for (const target of TARGETS) {
    const url = `${baseUrl}/${target.hash}`
    const dest = resolve(outDir, target.file)
    console.log(`→ 正在抓取 ${target.label} (${url}) ...`)
    execFileSync(
      browser,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--window-size=1440,900',
        '--virtual-time-budget=3000',
        `--screenshot=${dest}`,
        url,
      ],
      { stdio: 'inherit' },
    )
  }

  console.log(`\n✓ 已完成 ${TARGETS.length} 张工作台截图，输出在 ${outDir}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
