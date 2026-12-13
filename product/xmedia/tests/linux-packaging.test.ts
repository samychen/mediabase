import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildHostEnv,
  composeLdLibraryPath,
  ensureWritableMediaMtxConfig,
  readBundleManifest,
  resolveUserDataDir,
} from '../apps/desktop/src/env.mjs';
import {
  computeBundleMetadata,
  isSystemSharedLib,
  parsePackArgs,
  renderDesktopEntry,
  renderInstallDesktopScript,
  renderLauncherScript,
  resolveTierManifest,
} from '../scripts/linux-packaging-lib.mjs';

describe('linux-packaging-lib', () => {
  it('parses CLI arguments with sensible defaults and overrides', () => {
    const defaults = parsePackArgs([]);
    expect(defaults.target).toBe('all');
    expect(defaults.tier).toBe('standard');
    expect(defaults.allowMissingNative).toBe(false);

    const custom = parsePackArgs([
      '--target',
      'portable',
      '--tier',
      'full',
      '--arch',
      'arm64',
      '--version',
      '1.2.3',
      '--engine-dir',
      '/tmp/engine',
      '--mtx-bin',
      '/tmp/mediamtx',
      '--cef-dir',
      '/tmp/cef',
      '--allow-missing-native',
      '--skip-electron-builder',
    ]);
    expect(custom).toMatchObject({
      target: 'portable',
      tier: 'full',
      arch: 'arm64',
      version: '1.2.3',
      engineDir: '/tmp/engine',
      mtxBin: '/tmp/mediamtx',
      cefDir: '/tmp/cef',
      allowMissingNative: true,
      skipElectronBuilder: true,
    });
  });

  it('rejects invalid target, tier, or arch values', () => {
    expect(() => parsePackArgs(['--target', 'dmg'])).toThrow(/Invalid --target/);
    expect(() => parsePackArgs(['--tier', 'ultra'])).toThrow(/Invalid --tier/);
    expect(() => parsePackArgs(['--arch', 'riscv64'])).toThrow(/Invalid --arch/);
    expect(() => parsePackArgs(['--unknown'])).toThrow(/Unknown option/);
  });

  it('resolves standard vs full (CEF) tier manifests accurately', () => {
    const standard = resolveTierManifest('standard');
    expect(standard.includesCef).toBe(false);
    expect(standard.requiredBinaries).toEqual(['xmedia-bridge', 'mediamtx']);
    expect(standard.cefRequiredFiles).toEqual([]);

    const full = resolveTierManifest('full');
    expect(full.includesCef).toBe(true);
    expect(full.requiredBinaries).toEqual([
      'xmedia-bridge',
      'mediamtx',
      'xmedia-bake',
      'xmedia-composer',
    ]);
    expect(full.cefRequiredFiles).toContain('libcef.so');
    expect(full.cefRequiredFiles).toContain('icudtl.dat');
  });

  it('identifies Linux system & GPU driver shared libraries that must not be bundled', () => {
    expect(isSystemSharedLib('libc.so.6')).toBe(true);
    expect(isSystemSharedLib('libcuda.so.1')).toBe(true);
    expect(isSystemSharedLib('libnvidia-encode.so.1')).toBe(true);
    expect(isSystemSharedLib('libva.so.2')).toBe(true);
    expect(isSystemSharedLib('libdrm.so.2')).toBe(true);
    expect(isSystemSharedLib('/usr/lib/x86_64-linux-gnu/libGL.so.1')).toBe(true);

    expect(isSystemSharedLib('libavcodec.so.60')).toBe(false);
    expect(isSystemSharedLib('libx264.so.164')).toBe(false);
    expect(isSystemSharedLib('libcef.so')).toBe(false);
  });

  it('renders portable launcher script, desktop entry, and desktop installer', () => {
    const launcher = renderLauncherScript({ tier: 'full', version: '0.2.0', defaultPort: 3092 });
    expect(launcher).toContain('#!/usr/bin/env bash');
    expect(launcher).toContain('APP_TIER="full"');
    expect(launcher).toContain('xmedia-host.cjs');
    expect(launcher).toContain('XMEDIA_MTX_AUTO_START');
    expect(launcher).toContain('--headless');
    expect(launcher).toContain('--app=');
    expect(launcher).toContain('LD_LIBRARY_PATH');

    const desktop = renderDesktopEntry({ execPath: '/opt/xmedia/xmedia-launcher.sh' });
    expect(desktop).toContain('[Desktop Entry]');
    expect(desktop).toContain('Exec=/opt/xmedia/xmedia-launcher.sh');
    expect(desktop).toContain('Categories=AudioVideo;Video;Recorder;');
    expect(desktop).toContain('StartupWMClass=xmedia');

    const installer = renderInstallDesktopScript();
    expect(installer).toContain('$HOME/.local/share');
    expect(installer).toContain('--uninstall');
    expect(installer).toContain('xmedia.desktop');
  });

  it('computes bundle manifest metadata cleanly', () => {
    const meta = computeBundleMetadata({
      version: '0.1.0',
      tier: 'full',
      arch: 'x64',
      target: 'all',
      missingNative: [],
      builtAt: '2026-12-13T00:00:00.000Z',
    });
    expect(meta).toEqual({
      name: 'xmedia',
      version: '0.1.0',
      platform: 'linux',
      arch: 'x64',
      tier: 'full',
      includesCef: true,
      target: 'all',
      missingNative: [],
      builtAt: '2026-12-13T00:00:00.000Z',
    });
  });
});

describe('desktop env helper', () => {
  it('resolves writable user data dir respecting appDataDir and XDG_DATA_HOME', () => {
    expect(resolveUserDataDir({ appDataDir: '/var/lib/xmedia' })).toBe('/var/lib/xmedia');
    expect(
      resolveUserDataDir({ env: { XDG_DATA_HOME: '/home/dev/.data' }, homeDir: '/home/dev' }),
    ).toBe(path.join('/home/dev/.data', 'xmedia'));
    expect(resolveUserDataDir({ env: {}, homeDir: '/home/dev' })).toBe(
      path.join('/home/dev', '.local', 'share', 'xmedia'),
    );
  });

  it('copies mediamtx.yml into writable userDataDir once without overwriting user edits', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmedia-desktop-test-'));
    try {
      const templatePath = path.join(tmpDir, 'template-mediamtx.yml');
      const userDataDir = path.join(tmpDir, 'user-data');
      fs.writeFileSync(templatePath, 'rtmpAddress: :1935\n');

      const copied = ensureWritableMediaMtxConfig({ templatePath, userDataDir });
      expect(fs.readFileSync(copied, 'utf8')).toBe('rtmpAddress: :1935\n');

      fs.writeFileSync(copied, 'rtmpAddress: :1936\n');
      const second = ensureWritableMediaMtxConfig({ templatePath, userDataDir });
      expect(second).toBe(copied);
      expect(fs.readFileSync(copied, 'utf8')).toBe('rtmpAddress: :1936\n');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('composes LD_LIBRARY_PATH without duplicates', () => {
    expect(composeLdLibraryPath(['/app/lib', '/app/cef'], '/usr/lib:/app/lib:/opt/cuda/lib64')).toBe(
      '/app/lib:/app/cef:/usr/lib:/opt/cuda/lib64',
    );
  });

  it('builds host child env for standard vs full tiers and preserves GPU overrides', () => {
    const resourcesDir = '/opt/xmedia/resources/xmedia';
    const userDataDir = '/home/dev/.local/share/xmedia';

    const stdEnv = buildHostEnv({
      resourcesDir,
      userDataDir,
      port: 3092,
      tier: 'standard',
      baseEnv: {
        XMEDIA_HW_ENCODER: 'nvenc',
        XMEDIA_CUDA_DEVICE: '0',
        LD_LIBRARY_PATH: '/usr/local/cuda/lib64',
      },
      fsExists: (p) => p === path.join(resourcesDir, 'lib'),
    });

    expect(stdEnv.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(stdEnv.PORT).toBe('3092');
    expect(stdEnv.XMEDIA_HOST).toBe('127.0.0.1');
    expect(stdEnv.XMEDIA_ENGINE_BIN).toBe(path.join(resourcesDir, 'bin', 'xmedia-bridge'));
    expect(stdEnv.XMEDIA_MTX_BIN).toBe(path.join(resourcesDir, 'bin', 'mediamtx'));
    expect(stdEnv.XMEDIA_MTX_AUTO_START).toBe('1');
    expect(stdEnv.XMEDIA_HW_ENCODER).toBe('nvenc');
    expect(stdEnv.XMEDIA_CUDA_DEVICE).toBe('0');
    expect(stdEnv.LD_LIBRARY_PATH).toBe(`${path.join(resourcesDir, 'lib')}:/usr/local/cuda/lib64`);
    expect(stdEnv.XMEDIA_BAKE_BIN).toBeUndefined();
    expect(stdEnv.XMEDIA_COMPOSER_BIN).toBeUndefined();

    const fullEnv = buildHostEnv({
      resourcesDir,
      userDataDir,
      port: 3093,
      tier: 'full',
      baseEnv: {},
      fsExists: (p) => p === path.join(resourcesDir, 'lib') || p === path.join(resourcesDir, 'cef'),
    });

    expect(fullEnv.XMEDIA_BAKE_BIN).toBe(path.join(resourcesDir, 'bin', 'xmedia-bake'));
    expect(fullEnv.XMEDIA_COMPOSER_BIN).toBe(path.join(resourcesDir, 'bin', 'xmedia-composer'));
    expect(fullEnv.LD_LIBRARY_PATH).toBe(
      `${path.join(resourcesDir, 'lib')}:${path.join(resourcesDir, 'cef')}`,
    );
  });

  it('reads staged manifest.json with safe fallback', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmedia-manifest-test-'));
    try {
      expect(readBundleManifest(tmpDir).tier).toBe('standard');
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ name: 'xmedia', version: '1.0.0', tier: 'full', arch: 'x64' }),
      );
      expect(readBundleManifest(tmpDir)).toEqual({
        name: 'xmedia',
        version: '1.0.0',
        tier: 'full',
        arch: 'x64',
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
