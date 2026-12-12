// product/xmedia / scripts / sync-studio.mjs — vendor the Xmedia Studio slice
// from the xmedia-kit checkout into studio/ (server + UI + assets).
//
// WHY vendored (highlight's engine-copy precedent, rather than
// consume-in-place): the Studio is a coherent Python program whose modules
// resolve siblings from their own directory and assets from the repo root —
// a synced mini-tree runs standalone, which is what a PRODUCT artifact must
// do. Upstream stays the single source of truth: edit there, re-run this
// script, commit the resulting diff. --check fails on drift (CI gate).
//
// The copy is byte-identical to upstream except for ONE guard (asserted by
// occurrence count so an upstream rewording turns the gate red instead of
// silently skipping). The former T1 (injecting a bake-binary probe into
// tools/xmedia.py) is gone: upstream now reads XMEDIA_BAKE_BIN itself
// (kit commit 35eecc5), and the bundle row defaults BAKE_BIN to the
// product's engine/build/xmedia-bake.
//   T2  tools/studio.py — GUARD ONLY. Upstream used to hardcode a
//       machine path (/Users/.../avbase) as the "repo root" handed to the
//       agent CLI; we parameterized it via XMEDIA_KIT_ROOT. Since upstream
//       commit e70cad6 the root is computed dynamically (ROOT_DIR = the
//       synced studio/ root) and the machine path is gone — the transform
//       asserts it STAYS gone, so a re-hardcoding turns the gate red.
//       The prompt references {ROOT_DIR}/docs/COMPOSE.md and
//       {ROOT_DIR}/skills/launch/SKILL.md, hence docs/ + skills/ are
//       vendored below to keep those references resolvable in-product.
//   T3  tools/brand_capture.mjs — CORE SEAM. Upstream's loadPlaywright()
//       only knows the kit layout (web/node_modules/playwright) and a global
//       npm install; the product image has neither — its Playwright lives in
//       the Python venv driver, exposed as XMEDIA_PLAYWRIGHT_CORE (the same
//       seam pw_bake.mjs already uses). The transform injects the CORE
//       lookup in front of the existing chain and ASSERTS the upstream
//       function shape, so an upstream rewording turns the gate red.
//       Missing this file (or Node < 20 for the driver bundle) makes
//       brand scan silently degrade to static-only rendering — the sync
//       gate + the Dockerfile node bump keep both halves honest.
//
// Usage:  node scripts/sync-studio.mjs            (sync; needs XMEDIA_KIT_SOURCE_DIR)
//         node scripts/sync-studio.mjs --check    (drift gate: exit 1 on drift)

import { spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const PRODUCT_ROOT = fileURLToPath(new URL('..', import.meta.url))
const STUDIO_ROOT = join(PRODUCT_ROOT, 'studio')
const SYNC_JSON = join(STUDIO_ROOT, 'SYNC.json')

const check = process.argv.includes('--check')

// ---- resolve the kit checkout ------------------------------------------------
// Order: XMEDIA_KIT_SOURCE_DIR → nearest `xmedia-kit/tools/studio.py`
// walking up from the product root. A fixed `..` count is fragile: this
// product lives in <workspace>/harness/mediabase while the kit checkout is
// at <workspace>/xmedia-kit (measured: both 3- and 4-level counts miss it).

function findSiblingKit() {
  let dir = PRODUCT_ROOT
  for (;;) {
    const candidate = join(dir, 'xmedia-kit')
    if (existsSync(join(candidate, 'tools', 'studio.py'))) return candidate
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

const kitSource = process.env.XMEDIA_KIT_SOURCE_DIR ?? findSiblingKit()
if (!kitSource) {
  console.error('需要 XMEDIA_KIT_SOURCE_DIR=/path/to/xmedia-kit（或把 kit 检出为本仓同级目录）')
  process.exit(2)
}
if (!existsSync(kitSource)) {
  console.error(`kit 源码树不存在: ${kitSource}`)
  process.exit(2)
}

// ---- the vendored slice (explicit list; a missing upstream file is fatal) ----

const FILES = [
  // server + facade + mcp
  'tools/studio.py',
  'tools/xmedia.py',
  'tools/xmedia_mcp.py',
  // brand scan 的无头浏览器捕获器（xmedia.py _browser_brand_capture 的
  // 子进程脚本）。缺失时品牌扫描静默回退 static——重 JS 站点只剩色板。
  // 清单里必须带上它：上游 kit 有此文件，产品切片曾因此丢动态渲染。
  'tools/brand_capture.mjs',
  // server-side feature modules (import closure of the server)
  'tools/agent.py',
  'tools/asr.py',
  'tools/compose.py',
  // digital-human providers (lazily imported by studio.py; stdlib-only).
  // The one-click deploy script tools/dh_setup.sh is NOT vendored: the module
  // only names it in an error hint, so the slice degrades to "not deployed".
  'tools/digital_human.py',
  'tools/importer.py',
  'tools/reference.py',
  'tools/storyboard.py',
  'tools/tts.py',
  'tools/validate.py',
  'tools/studio_contract.py',
  // UI single-file build artifact (committed upstream; byte-parity gate there)
  'tools/studio_ui.html',
  // compose inlines this into generated contract pages
  'tools/gsap.min.js',
  // compose appends this when present (SplitText/ScrambleText — GSAP 3.13+
  // free plugins; HF glyph-scramble 文字动效的依赖,缺失静默降级)
  'tools/gsap-plugins.min.js',
  // agent-chat prompt points the agent CLI at {ROOT_DIR}/docs/COMPOSE.md
  // (schema reference) — vendor it so the reference resolves in-product.
  'docs/COMPOSE.md',
]
const DIRS = [
  // compose's builtin SFX / template fallbacks (root-asset whitelist covers
  // everything under the synced studio root)
  'assets/sfx',
  // Lottie player compose inlines into generated contract pages (raises when
  // missing) — vendor the bundle incl. its LICENSE file.
  'assets/vendor',
  'templates',
  // compose 的内置设计预设（spec.design 段预设库,_design_presets() 按目录
  // 存在性优雅降级——vendored 后功能完整）
  'tools/design-presets',
  // agent prompt 的技能锚点 {ROOT_DIR}/skills/launch/SKILL.md（含 references/
  // scripts/ 兄弟文件）——vendored 后 agent 自主重组链在产品内可用
  'skills/launch',
]

// ---- the guard ---------------------------------------------------------------

const countOccurrences = (text, needle) => text.split(needle).length - 1

function transformHfStudioPy(text) {
  // T2 (guard-only): upstream e70cad6 computes the agent "repo root"
  // dynamically (ROOT_DIR = the synced studio/ root). A machine-specific
  // path reappearing here means upstream regressed — fail loudly instead
  // of vendoring it.
  const machinePath = '/Users/samychen'
  const occurrences = countOccurrences(text, machinePath)
  if (occurrences !== 0) {
    throw new Error(`T2 守卫: 上游 studio.py 重新出现机器路径 ${machinePath}（${occurrences} 处）——恢复 T2 参数化变换`)
  }
  return text
}

function transformBrandCaptureMjs(text) {
  // T3 (CORE seam): the product image keeps Playwright in the Python venv
  // driver (XMEDIA_PLAYWRIGHT_CORE) and has NO global npm playwright — the
  // same seam pw_bake.mjs resolves first. Inject the CORE lookup ahead of
  // the kit's web/node_modules → global chain; assert the upstream shape so
  // a rewording turns the gate red instead of silently losing the seam.
  const needle = 'function loadPlaywright() {'
  const occurrences = countOccurrences(text, needle)
  if (occurrences !== 1) {
    throw new Error(`T3 守卫: brand_capture.mjs 的 loadPlaywright 出现 ${occurrences} 次（期望 1）——上游结构调整后请重写本变换`)
  }
  const orig = [
    'function loadPlaywright() {',
    '  const localPw = join(__dir, "web", "node_modules", "playwright");',
    '  if (existsSync(localPw)) return require(localPw);',
    '  return require("playwright");',
    '}',
  ].join('\n')
  if (!text.includes(orig)) {
    throw new Error('T3 守卫: brand_capture.mjs 的 loadPlaywright 原文不匹配——上游调整后请重写本变换')
  }
  const patched = [
    'function loadPlaywright() {',
    '  // T3 (product): vendored 切片没有自己的 node_modules——与 pw_bake.mjs',
    '  // 同一接缝：先 XMEDIA_PLAYWRIGHT_CORE（Python playwright 自带的 Node',
    '  // driver 完整包），再 web/node_modules，最后全局 require。',
    '  const coreDir = process.env.XMEDIA_PLAYWRIGHT_CORE;',
    '  if (coreDir) {',
    '    const corePkg = join(coreDir, "package");',
    '    if (existsSync(join(corePkg, "package.json"))) return require(corePkg);',
    '    if (existsSync(coreDir)) return require(coreDir);',
    '  }',
    '  const localPw = join(__dir, "web", "node_modules", "playwright");',
    '  if (existsSync(localPw)) return require(localPw);',
    '  return require("playwright");',
    '}',
  ].join('\n')
  return text.replace(orig, patched)
}

const TRANSFORMS = {
  'tools/studio.py': transformHfStudioPy,
  'tools/brand_capture.mjs': transformBrandCaptureMjs,
}

// ---- upstream commit (provenance; null when the kit has no commits) ----------

function upstreamCommit() {
  const r = spawnSync('git', ['-C', kitSource, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
  const head = (r.stdout ?? '').trim()
  return r.status === 0 && /^[0-9a-f]{40}$/.test(head) ? head : null
}

// ---- copy + transform ---------------------------------------------------------

function collectFiles(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...collectFiles(p))
    else out.push(p)
  }
  return out
}

function syncOnce() {
  const missing = [...FILES, ...DIRS].filter((f) => !existsSync(join(kitSource, f)))
  if (missing.length > 0) {
    console.error(`kit 里缺少清单内文件/目录: ${missing.join(', ')}`)
    process.exit(1)
  }
  rmSync(STUDIO_ROOT, { recursive: true, force: true })
  mkdirSync(STUDIO_ROOT, { recursive: true })
  const files = []
  for (const rel of FILES) {
    const src = join(kitSource, rel)
    const dst = join(STUDIO_ROOT, rel)
    mkdirSync(dirname(dst), { recursive: true })
    let text = readFileSync(src, 'utf8')
    const transform = TRANSFORMS[rel]
    if (transform) text = transform(text)
    writeFileSync(dst, text)
    files.push(rel)
  }
  for (const dir of DIRS) {
    const srcDir = join(kitSource, dir)
    for (const abs of collectFiles(srcDir)) {
      const rel = relative(kitSource, abs)
      const dst = join(STUDIO_ROOT, rel)
      mkdirSync(dirname(dst), { recursive: true })
      copyFileSync(abs, dst)
      files.push(rel)
    }
  }
  const commit = upstreamCommit()
  writeFileSync(SYNC_JSON, `${JSON.stringify({
    comment: 'Xmedia Studio 切片的同步副本——上游 kit 是唯一真源：改上游 → 重跑 sync-studio → 提交 diff。机械变换（T3 品牌捕获 CORE 接缝 / T2 机器路径守卫）见脚本头注释，--check 闸门盯漂移。',
    upstream: kitSource,
    upstreamCommit: commit,
    syncedAt: new Date().toISOString(),
    files,
  }, null, 2)}\n`)
  console.log(`sync-studio: 已同步 ${files.length} 个文件 → studio/ (upstreamCommit=${commit ?? 'null'})`)
}

// ---- drift check --------------------------------------------------------------

function checkDrift() {
  const fail = (why) => {
    console.error(`sync-studio --check: 漂移 — ${why}`)
    process.exit(1)
  }
  if (!existsSync(SYNC_JSON)) fail('studio/SYNC.json 不存在（先跑一次同步）')
  for (const rel of FILES) {
    const src = join(kitSource, rel)
    const dst = join(STUDIO_ROOT, rel)
    if (!existsSync(src)) fail(`上游缺失 ${rel}`)
    if (!existsSync(dst)) fail(`副本缺失 ${rel}`)
    const want = TRANSFORMS[rel] ? TRANSFORMS[rel](readFileSync(src, 'utf8')) : readFileSync(src, 'utf8')
    if (readFileSync(dst, 'utf8') !== want) fail(`${rel} 与上游(经变换)不一致 — 重跑 sync-studio 并提交 diff`)
  }
  for (const dir of DIRS) {
    for (const abs of collectFiles(join(kitSource, dir))) {
      const rel = relative(kitSource, abs)
      const dst = join(STUDIO_ROOT, rel)
      // Byte comparison: two separately-read Buffers are never `===` (object
      // identity), so `!==` would report perpetual drift — measured.
      if (!existsSync(dst) ||
          Buffer.compare(readFileSync(dst), readFileSync(abs)) !== 0) {
        fail(`${rel} 与上游不一致 — 重跑 sync-studio`)
      }
    }
  }
  console.log('sync-studio: 副本与上游(经变换)一致')
}

if (check) checkDrift()
else syncOnce()
