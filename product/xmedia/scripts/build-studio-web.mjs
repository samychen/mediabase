#!/usr/bin/env node
/**
 * xmedia Studio Web 单文件构建器（基于 mediabase 内置 esbuild，零额外依赖、离线可构建）。
 *
 * - 默认模式：打包 product/xmedia/studio/tools/web/src/main.js（JS + CSS 内联）并生成
 *   单文件自包含的 product/xmedia/studio/tools/studio_ui.html。
 * - --check 模式：在内存中构建并与磁盘上的 studio_ui.html 做逐字节新鲜度比对。
 */
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const studioToolsDir = join(scriptDir, "..", "studio", "tools");
const webSrcDir = join(studioToolsDir, "web", "src");
const entryJs = join(webSrcDir, "main.js");
const templateHtmlPath = join(webSrcDir, "index.html");
const outHtmlPath = join(studioToolsDir, "studio_ui.html");

const checkOnly = process.argv.includes("--check");

const result = await build({
  entryPoints: [entryJs],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  write: false,
  outdir: join(studioToolsDir, "web", "dist"),
  logLevel: "silent",
});

let jsCode = "";
let cssCode = "";
for (const file of result.outputFiles) {
  if (file.path.endsWith(".js")) jsCode += file.text;
  else if (file.path.endsWith(".css")) cssCode += file.text;
}

if (!jsCode) {
  console.error("build-studio-web: esbuild produced no JS output");
  process.exit(1);
}

const template = readFileSync(templateHtmlPath, "utf8");
const scriptTag = '<script type="module" src="/main.js"></script>';
if (!template.includes(scriptTag)) {
  console.error(`build-studio-web: missing ${scriptTag} in ${templateHtmlPath}`);
  process.exit(1);
}
if (!template.includes("</head>")) {
  console.error(`build-studio-web: missing </head> in ${templateHtmlPath}`);
  process.exit(1);
}

// 防止内联脚本中字面量 "</script>" 提前闭合 HTML 标签
const safeJs = jsCode.replace(/<\/script/gi, "<\\/script");
const safeCss = cssCode.replace(/<\/style/gi, "<\\/style");

const builtHtml = template
  .replace("</head>", () => `<style>${safeCss}</style>\n</head>`)
  .replace(scriptTag, () => `<script type="module">${safeJs}</script>`);

const builtBuf = Buffer.from(builtHtml, "utf8");

if (checkOnly) {
  let shippedBuf;
  try {
    shippedBuf = readFileSync(outHtmlPath);
  } catch {
    console.error(`STALE BUILD: missing ${outHtmlPath}`);
    process.exit(1);
  }
  if (!builtBuf.equals(shippedBuf)) {
    console.error(
      "STALE BUILD: product/xmedia/studio/tools/studio_ui.html 与 web/src 源码不一致。\n" +
        "修复：pnpm run build:studio:web",
    );
    process.exit(1);
  }
  console.log(
    `freshness ok: studio_ui.html matches web/src (${builtBuf.length} bytes)`,
  );
  process.exit(0);
}

writeFileSync(outHtmlPath, builtBuf);
console.log(
  `built studio_ui.html (${builtBuf.length} bytes, js=${Buffer.byteLength(safeJs)}B, css=${Buffer.byteLength(safeCss)}B)`,
);
