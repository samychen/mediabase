#!/usr/bin/env node
/**
 * product/xmedia/scripts/package-linux.mjs
 *
 * Unified Linux desktop client packager for XMedia.
 * - Builds the closed-runtime Node host bundle (xmedia-host.cjs, sandbox.cjs,
 *   ops-agent.cjs, plugins/*.cjs, plugins.json, shared @mediabase/rpc, bundles/) directly
 *   under product/xmedia/release/linux/<tier>/stage/runtime (zero writes outside product/xmedia).
 * - Stages Web dist, mediamtx.yml, Linux native binaries (xmedia-bridge, mediamtx,
 *   plus xmedia-bake & xmedia-composer + CEF runtime when --tier full).
 * - Produces:
 *     1) Portable bundle: release/linux/dist/xmedia-linux-<arch>-<tier>-<version>.tar.gz
 *        (with xmedia-launcher.sh, install-desktop.sh, xmedia.desktop, icon.svg, ops/)
 *     2) Electron standalone desktop client: AppImage + .deb via electron-builder
 *
 * Usage:
 *   node product/xmedia/scripts/package-linux.mjs --target all --tier standard
 *   node product/xmedia/scripts/package-linux.mjs --target portable --tier full --cef-dir /path/to/cef/Release
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as yaml from 'js-yaml';
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include';
import {
  computeBundleMetadata,
  isSystemSharedLib,
  parsePackArgs,
  renderDesktopEntry,
  renderInstallDesktopScript,
  renderLauncherScript,
  resolveTierManifest,
} from './linux-packaging-lib.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const XMEDIA_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(XMEDIA_ROOT, '../..');

function printHelp() {
  console.log(`XMedia Linux Packager

Usage:
  node product/xmedia/scripts/package-linux.mjs [options]

Options:
  --target <portable|electron|all>   Packaging output target (default: all)
  --tier <standard|full>             Feature tier: standard (no CEF) or full (+CEF) (default: standard)
  --arch <x64|arm64>                 Target Linux architecture (default: host arch or x64)
  --version <semver>                 Package version string (default: 0.1.0)
  --engine-dir <dir>                 Directory containing Linux xmedia-bridge (+ bake/composer for full)
  --mtx-bin <path>                   Path to Linux mediamtx binary
  --cef-dir <dir>                    Path to Linux CEF Release/Resources directory (required for --tier full)
  --node-bin <path>                  Optional Linux node binary to embed inside portable tar.gz
  --out-dir <dir>                    Output base dir (default: product/xmedia/release/linux)
  --allow-missing-native             Allow staging/portable dry-run without Linux ELF binaries
  --skip-electron-builder            Stage files for Electron without invoking electron-builder
  -h, --help                         Show this help message
`);
}

function bareRowNames(bundleLayers) {
  const entries = bundleLayers.flatMap((f) => yaml.load(fs.readFileSync(f, 'utf8'), { schema: entryListSchema }));
  const names = [];
  const walk = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    if (
      typeof value.name === 'string' &&
      !value.name.startsWith('cordis:') &&
      !value.name.startsWith('.') &&
      !value.name.startsWith('/')
    ) {
      if (!names.includes(value.name)) names.push(value.name);
    }
    if (Array.isArray(value.insert)) walk(value.insert);
  };
  walk(entries);
  return names;
}

const slugOf = (name) => `${name.replace(/^@/, '').replaceAll('/', '-')}.cjs`;

function buildClosedRuntime(runtimeDir) {
  const esbuildBin = path.join(REPO_ROOT, 'node_modules/.bin/esbuild');
  if (!fs.existsSync(esbuildBin)) {
    throw new Error(`esbuild not found at ${esbuildBin}. Run pnpm install at repo root first.`);
  }

  fs.rmSync(runtimeDir, { recursive: true, force: true });
  fs.mkdirSync(runtimeDir, { recursive: true });

  const xmediaEntry = path.join(XMEDIA_ROOT, 'apps/cli/src/index.ts');
  const xmediaSourceUrl = pathToFileURL(xmediaEntry).href;

  execFileSync(
    esbuildBin,
    [
      xmediaEntry,
      '--bundle',
      '--platform=node',
      '--format=cjs',
      `--define:import.meta.url=${JSON.stringify(xmediaSourceUrl)}`,
      `--outfile=${path.join(runtimeDir, 'xmedia-host.cjs')}`,
      '--log-level=warning',
    ],
    { stdio: 'inherit', cwd: REPO_ROOT },
  );

  execFileSync(
    esbuildBin,
    [
      path.join(REPO_ROOT, 'packages/host/plugins/sandbox/entry.ts'),
      '--bundle',
      '--platform=node',
      '--format=cjs',
      `--outfile=${path.join(runtimeDir, 'sandbox.cjs')}`,
      '--log-level=warning',
    ],
    { stdio: 'inherit', cwd: REPO_ROOT },
  );

  const xmediaOpsAgentEntry = path.join(XMEDIA_ROOT, 'apps/cli/src/ops-agent.ts');
  const opsAgentEntry = fs.existsSync(xmediaOpsAgentEntry)
    ? xmediaOpsAgentEntry
    : path.join(REPO_ROOT, 'packages/host/ops-agent/src/cli.ts');
  if (fs.existsSync(opsAgentEntry)) {
    execFileSync(
      esbuildBin,
      [
        opsAgentEntry,
        '--bundle',
        '--platform=node',
        '--format=cjs',
        `--define:import.meta.url=${JSON.stringify(pathToFileURL(opsAgentEntry).href)}`,
        `--outfile=${path.join(runtimeDir, 'ops-agent.cjs')}`,
        '--log-level=warning',
      ],
      { stdio: 'inherit', cwd: REPO_ROOT },
    );
  }

  const bundleLayers = [
    path.join(REPO_ROOT, 'packages/bundle/app/cordis.patch.yml'),
    path.join(XMEDIA_ROOT, 'packages/bundle/app/cordis.patch.yml'),
  ].filter((f) => fs.existsSync(f));

  const sharedModules = ['@mediabase/rpc'];
  const sharedRoot = path.join(runtimeDir, 'node_modules');
  for (const name of sharedModules) {
    const dir = path.join(sharedRoot, ...name.split('/'));
    fs.mkdirSync(dir, { recursive: true });
    execFileSync(
      esbuildBin,
      [
        name,
        '--bundle',
        '--platform=node',
        '--format=cjs',
        `--outfile=${path.join(dir, 'index.cjs')}`,
        '--log-level=warning',
      ],
      { stdio: 'inherit', cwd: REPO_ROOT },
    );
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      `${JSON.stringify(
        {
          name,
          version: '0.0.0',
          private: true,
          main: 'index.cjs',
        },
        null,
        2,
      )}\n`,
    );
  }

  const pluginDir = path.join(runtimeDir, 'plugins');
  fs.mkdirSync(pluginDir, { recursive: true });
  const names = bareRowNames(bundleLayers);
  const plugins = {};

  for (const name of names) {
    const file = slugOf(name);
    execFileSync(
      esbuildBin,
      [
        name,
        '--bundle',
        '--platform=node',
        '--format=cjs',
        '--external:@deepseek-ai/cordis',
        ...sharedModules.map((mod) => `--external:${mod}`),
        `--outfile=${path.join(pluginDir, file)}`,
        '--log-level=warning',
      ],
      { stdio: 'inherit', cwd: REPO_ROOT },
    );
    plugins[name] = `plugins/${file}`;
  }

  fs.writeFileSync(
    path.join(runtimeDir, 'plugins.json'),
    `${JSON.stringify(
      {
        note: 'closed runtime for xmedia-host.cjs (Linux desktop package)',
        generatedFrom: bundleLayers.map((f) => path.relative(REPO_ROOT, f)),
        plugins,
      },
      null,
      2,
    )}\n`,
  );

  const bundleDest = path.join(runtimeDir, 'bundles');
  const copyBundleLayer = (srcDir, relDest) => {
    if (!fs.existsSync(srcDir)) return;
    const dst = path.join(bundleDest, relDest);
    fs.mkdirSync(dst, { recursive: true });
    for (const file of ['cordis.patch.yml', 'package.json']) {
      const srcFile = path.join(srcDir, file);
      if (fs.existsSync(srcFile)) {
        fs.copyFileSync(srcFile, path.join(dst, file));
      }
    }
  };

  copyBundleLayer(path.join(REPO_ROOT, 'packages/bundle/app'), '@mediabase/bundle-app');
  copyBundleLayer(path.join(XMEDIA_ROOT, 'packages/bundle/app'), '@xmedia/bundle-app');

  return { pluginCount: names.length };
}

function isElfBinary(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    fs.readSync(fd, buf, 0, 4, 0);
    fs.closeSync(fd);
    return buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
  } catch {
    return false;
  }
}

function collectNonSystemSharedLibs(binaryPath, libDestDir) {
  if (process.platform !== 'linux') return;
  try {
    const out = execFileSync('ldd', [binaryPath], { encoding: 'utf8' });
    fs.mkdirSync(libDestDir, { recursive: true });
    for (const line of out.split('\n')) {
      const match = line.match(/^\s*(\S+)\s+=>\s+(\/\S+)/);
      if (!match) continue;
      const [, soname, resolvedPath] = match;
      if (isSystemSharedLib(soname)) continue;
      if (!fs.existsSync(resolvedPath)) continue;
      const target = path.join(libDestDir, soname);
      if (!fs.existsSync(target)) {
        fs.copyFileSync(resolvedPath, target);
      }
    }
  } catch {
    // ldd unavailable or static binary
  }
}

function copyDirRecursive(src, dst) {
  fs.cpSync(src, dst, { recursive: true, force: true });
}

function stageNativeAndWeb(stageDir, opts) {
  const tierInfo = resolveTierManifest(opts.tier);
  const missingNative = [];

  // 1. Web dist
  const webDistSrc = path.join(XMEDIA_ROOT, 'apps/web/dist');
  const webDistIndex = path.join(webDistSrc, 'index.html');
  if (!fs.existsSync(webDistIndex)) {
    throw new Error(`Web dist not found at ${webDistIndex}. Run: pnpm run build:xmedia:web`);
  }
  copyDirRecursive(webDistSrc, path.join(stageDir, 'web/dist'));

  // 2. mediamtx.yml
  const mtxConfigSrc = path.join(XMEDIA_ROOT, 'mediamtx.yml');
  if (fs.existsSync(mtxConfigSrc)) {
    fs.copyFileSync(mtxConfigSrc, path.join(stageDir, 'mediamtx.yml'));
  }

  // 3. Native Linux binaries
  const binDir = path.join(stageDir, 'bin');
  const libDir = path.join(stageDir, 'lib');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(libDir, { recursive: true });

  const engineDir = opts.engineDir
    ? path.resolve(opts.engineDir)
    : path.join(XMEDIA_ROOT, 'engine/build');

  const binarySources = {
    'xmedia-bridge': path.join(engineDir, 'xmedia-bridge'),
    'xmedia-bake': path.join(engineDir, 'xmedia-bake'),
    'xmedia-composer': path.join(engineDir, 'xmedia-composer'),
    mediamtx: opts.mtxBin ? path.resolve(opts.mtxBin) : path.join(engineDir, 'mediamtx'),
  };

  for (const binName of tierInfo.requiredBinaries) {
    const srcPath = binarySources[binName];
    if (!srcPath || !fs.existsSync(srcPath) || !isElfBinary(srcPath)) {
      missingNative.push(binName);
      continue;
    }
    const dstPath = path.join(binDir, binName);
    fs.copyFileSync(srcPath, dstPath);
    fs.chmodSync(dstPath, 0o755);
    collectNonSystemSharedLibs(srcPath, libDir);
  }

  // Optional embedded Linux node binary (useful for standalone portable tar.gz)
  if (opts.nodeBin) {
    const resolvedNode = path.resolve(opts.nodeBin);
    if (fs.existsSync(resolvedNode) && isElfBinary(resolvedNode)) {
      const dstNode = path.join(binDir, 'node');
      fs.copyFileSync(resolvedNode, dstNode);
      fs.chmodSync(dstNode, 0o755);
    }
  }

  // 4. CEF runtime (only in --tier full)
  if (tierInfo.includesCef) {
    const cefDir = opts.cefDir ? path.resolve(opts.cefDir) : '';
    const cefDest = path.join(stageDir, 'cef');
    if (cefDir && fs.existsSync(cefDir)) {
      copyDirRecursive(cefDir, cefDest);
      for (const reqFile of tierInfo.cefRequiredFiles) {
        if (!fs.existsSync(path.join(cefDest, reqFile))) {
          missingNative.push(`cef/${reqFile}`);
        }
      }
    } else {
      missingNative.push('cef (pass --cef-dir /path/to/cef-linux)');
    }
  }

  if (missingNative.length > 0 && !opts.allowMissingNative) {
    throw new Error(
      `Missing Linux ELF native artifacts for tier "${opts.tier}": ${missingNative.join(', ')}.\n` +
        `Provide --engine-dir / --mtx-bin${tierInfo.includesCef ? ' / --cef-dir' : ''} on a Linux build host, ` +
        `or pass --allow-missing-native for a staging dry-run.`,
    );
  }

  // 5. Manifest
  const manifest = computeBundleMetadata({
    version: opts.version,
    tier: opts.tier,
    arch: opts.arch,
    target: opts.target,
    missingNative,
  });
  fs.writeFileSync(path.join(stageDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return { missingNative, manifest };
}

function buildPortableArchive({ stageDir, outBaseDir, opts }) {
  const pkgName = `xmedia-linux-${opts.arch}-${opts.tier}-${opts.version}`;
  const portableRoot = path.join(outBaseDir, opts.tier, 'portable');
  const bundleDir = path.join(portableRoot, pkgName);
  const distDir = path.join(outBaseDir, 'dist');

  fs.rmSync(bundleDir, { recursive: true, force: true });
  fs.mkdirSync(bundleDir, { recursive: true });
  fs.mkdirSync(distDir, { recursive: true });

  copyDirRecursive(stageDir, bundleDir);

  const launcherPath = path.join(bundleDir, 'xmedia-launcher.sh');
  fs.writeFileSync(launcherPath, renderLauncherScript({ tier: opts.tier, version: opts.version }));
  fs.chmodSync(launcherPath, 0o755);

  const installScriptPath = path.join(bundleDir, 'install-desktop.sh');
  fs.writeFileSync(installScriptPath, renderInstallDesktopScript());
  fs.chmodSync(installScriptPath, 0o755);

  fs.writeFileSync(path.join(bundleDir, 'xmedia.desktop'), renderDesktopEntry());

  const iconSrc = path.join(XMEDIA_ROOT, 'apps/desktop/assets/icon.svg');
  if (fs.existsSync(iconSrc)) {
    fs.copyFileSync(iconSrc, path.join(bundleDir, 'icon.svg'));
  }

  if (fs.existsSync(path.join(bundleDir, 'runtime/ops-agent.cjs'))) {
    const opsServiceDir = path.join(bundleDir, 'ops');
    fs.mkdirSync(opsServiceDir, { recursive: true });
    fs.writeFileSync(
      path.join(opsServiceDir, 'xmedia-ops-agent.service'),
      [
        '[Unit]',
        'Description=XMedia Ops Agent Daemon',
        'After=network-online.target',
        'Wants=network-online.target',
        '',
        '[Service]',
        'Type=simple',
        'EnvironmentFile=-/etc/xmedia/ops-agent.env',
        'ExecStart=/usr/bin/node /opt/xmedia/runtime/ops-agent.cjs',
        'Restart=always',
        'RestartSec=5',
        'NoNewPrivileges=yes',
        'PrivateTmp=yes',
        'ProtectSystem=strict',
        '',
        '[Install]',
        'WantedBy=multi-user.target',
        '',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(opsServiceDir, 'ops-agent.env.example'),
      [
        '# Copy to /etc/xmedia/ops-agent.env and adjust for your ops-core gateway',
        'OPS_SERVER_HOST=127.0.0.1',
        'OPS_SERVER_PORT=9443',
        '# OPS_TOKEN=replace-with-shared-token',
        '# OPS_TLS=1',
        'OPS_METRICS=1',
        'OPS_METRICS_INTERVAL_MS=5000',
        '',
      ].join('\n'),
    );
  }

  fs.writeFileSync(
    path.join(bundleDir, 'README.txt'),
    [
      `XMedia Linux Portable Client v${opts.version} (${opts.tier}, ${opts.arch})`,
      '',
      'Quick Start:',
      '  ./xmedia-launcher.sh              # Start local host + MediaMTX and open app window',
      '  ./xmedia-launcher.sh --headless   # Run headless server without opening a browser window',
      '  ./install-desktop.sh              # Register XMedia in Linux desktop application menu',
      '  ./install-desktop.sh --uninstall  # Remove desktop menu entry',
      '',
      'Optional Ops Agent Daemon:',
      '  node ./runtime/ops-agent.cjs --help',
      '  ops/xmedia-ops-agent.service      # Ready-to-install systemd unit template',
      '  ops/ops-agent.env.example         # Environment config template',
      '',
      'Runtime Data & Logs:',
      '  ~/.local/share/xmedia/            # Writable mediamtx.yml, host logs, browser app profile',
      '',
    ].join('\n'),
  );

  const archivePath = path.join(distDir, `${pkgName}.tar.gz`);
  execFileSync('tar', ['-czf', archivePath, '-C', portableRoot, pkgName], { stdio: 'inherit' });
  return archivePath;
}

function buildElectronPackages({ stageDir, opts }) {
  const desktopDir = path.join(XMEDIA_ROOT, 'apps/desktop');
  const builderBin = path.join(desktopDir, 'node_modules/.bin/electron-builder');
  if (!fs.existsSync(builderBin)) {
    throw new Error(
      `electron-builder not installed at ${builderBin}.\n` +
        `Run on your Linux build host:\n` +
        `  pnpm --dir product/xmedia/apps/desktop install\n` +
        `Then re-run this script.`,
    );
  }
  const archFlag = opts.arch === 'arm64' ? '--arm64' : '--x64';
  execFileSync(
    builderBin,
    ['--linux', 'AppImage', 'deb', archFlag, '--config', 'electron-builder.yml'],
    {
      cwd: desktopDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        XMEDIA_STAGE_DIR: stageDir,
        XMEDIA_TIER: opts.tier,
      },
    },
  );
}

function main() {
  const opts = parsePackArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const outBaseDir = opts.outDir
    ? path.resolve(opts.outDir)
    : path.join(XMEDIA_ROOT, 'release/linux');
  const stageDir = path.join(outBaseDir, opts.tier, 'stage');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  console.log(`[package-linux] Building closed-runtime host bundle (tier=${opts.tier}, arch=${opts.arch})...`);
  const { pluginCount } = buildClosedRuntime(path.join(stageDir, 'runtime'));
  console.log(`[package-linux] Closed runtime ready (${pluginCount} bundled plugins).`);

  const { missingNative } = stageNativeAndWeb(stageDir, opts);
  if (missingNative.length > 0) {
    console.warn(`[package-linux] Dry-run warning: missing Linux ELF native items: ${missingNative.join(', ')}`);
  }

  if (opts.target === 'portable' || opts.target === 'all') {
    const archivePath = buildPortableArchive({ stageDir, outBaseDir, opts });
    console.log(`[package-linux] Portable archive created: ${path.relative(REPO_ROOT, archivePath)}`);
  }

  if (opts.target === 'electron' || opts.target === 'all') {
    if (opts.skipElectronBuilder) {
      console.log(`[package-linux] Skipped electron-builder (--skip-electron-builder). Stage dir: ${stageDir}`);
    } else {
      buildElectronPackages({ stageDir, opts });
      console.log(`[package-linux] Electron AppImage & .deb built in ${path.relative(REPO_ROOT, path.join(outBaseDir, 'dist'))}`);
    }
  }
}

main();
