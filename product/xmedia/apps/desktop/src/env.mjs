import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Resolve a writable per-user data directory on Linux (or fallback for tests/dev).
 */
export function resolveUserDataDir(options = {}) {
  const {
    appDataDir,
    env = process.env,
    homeDir = os.homedir(),
  } = options;

  if (appDataDir && String(appDataDir).trim()) {
    return path.resolve(String(appDataDir).trim());
  }
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome) {
    return path.join(xdgDataHome, 'xmedia');
  }
  return path.join(homeDir, '.local', 'share', 'xmedia');
}

/**
 * Ensure a writable copy of mediamtx.yml exists in userDataDir so MediaMTX
 * can run cleanly even when the application is mounted read-only (e.g. AppImage).
 */
export function ensureWritableMediaMtxConfig({ templatePath, userDataDir }) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const targetPath = path.join(userDataDir, 'mediamtx.yml');
  if (!fs.existsSync(targetPath) && templatePath && fs.existsSync(templatePath)) {
    fs.copyFileSync(templatePath, targetPath);
  }
  return targetPath;
}

/**
 * Read optional bundle manifest.json staged alongside the runtime.
 */
export function readBundleManifest(resourcesDir) {
  const manifestPath = path.join(resourcesDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      name: 'xmedia',
      version: '0.1.0',
      tier: 'standard',
      arch: process.arch,
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return {
      name: parsed.name || 'xmedia',
      version: parsed.version || '0.1.0',
      tier: parsed.tier === 'full' ? 'full' : 'standard',
      arch: parsed.arch || process.arch,
    };
  } catch {
    return {
      name: 'xmedia',
      version: '0.1.0',
      tier: 'standard',
      arch: process.arch,
    };
  }
}

/**
 * Prepend bundled shared-library directories to LD_LIBRARY_PATH without duplicates.
 */
export function composeLdLibraryPath(extraDirs, existingValue = '') {
  const seen = new Set();
  const ordered = [];
  for (const dir of extraDirs) {
    if (!dir) continue;
    if (!seen.has(dir)) {
      seen.add(dir);
      ordered.push(dir);
    }
  }
  for (const part of String(existingValue || '').split(':')) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      ordered.push(trimmed);
    }
  }
  return ordered.join(':');
}

/**
 * Build the child process environment for launching the closed-runtime xmedia host.
 */
export function buildHostEnv({
  resourcesDir,
  userDataDir,
  port,
  host = '127.0.0.1',
  tier = 'standard',
  mtxConfigPath,
  baseEnv = process.env,
  fsExists = fs.existsSync,
}) {
  const binDir = path.join(resourcesDir, 'bin');
  const libDir = path.join(resourcesDir, 'lib');
  const cefDir = path.join(resourcesDir, 'cef');
  const webDistIndex = path.join(resourcesDir, 'web', 'dist', 'index.html');
  const engineBin = path.join(binDir, 'xmedia-bridge');
  const mtxBin = path.join(binDir, 'mediamtx');
  const bakeBin = path.join(binDir, 'xmedia-bake');
  const composerBin = path.join(binDir, 'xmedia-composer');

  const extraLibDirs = [];
  if (fsExists(libDir)) extraLibDirs.push(libDir);
  if (fsExists(cefDir)) extraLibDirs.push(cefDir);

  const ldLibraryPath = composeLdLibraryPath(extraLibDirs, baseEnv.LD_LIBRARY_PATH || '');

  const env = {
    ...baseEnv,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    PORT: String(port),
    XMEDIA_HOST: baseEnv.XMEDIA_HOST || host,
    XMEDIA_HOME: userDataDir,
    XMEDIA_DIST_INDEX: webDistIndex,
    XMEDIA_ENGINE_BIN: baseEnv.XMEDIA_ENGINE_BIN || engineBin,
    XMEDIA_MTX_BIN: baseEnv.XMEDIA_MTX_BIN || mtxBin,
    XMEDIA_MTX_CONFIG: baseEnv.XMEDIA_MTX_CONFIG || mtxConfigPath || path.join(userDataDir, 'mediamtx.yml'),
    XMEDIA_MTX_AUTO_START: baseEnv.XMEDIA_MTX_AUTO_START ?? '1',
    XMEDIA_STUDIO_AUTO_START: baseEnv.XMEDIA_STUDIO_AUTO_START ?? '0',
  };

  if (ldLibraryPath) {
    env.LD_LIBRARY_PATH = ldLibraryPath;
  }

  const includeFullBins = tier === 'full';
  if (includeFullBins || fsExists(bakeBin)) {
    env.XMEDIA_BAKE_BIN = baseEnv.XMEDIA_BAKE_BIN || bakeBin;
  }
  if (includeFullBins || fsExists(composerBin)) {
    env.XMEDIA_COMPOSER_BIN = baseEnv.XMEDIA_COMPOSER_BIN || composerBin;
  }

  return env;
}
