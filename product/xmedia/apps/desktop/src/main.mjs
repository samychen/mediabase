import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import {
  buildHostEnv,
  ensureWritableMediaMtxConfig,
  readBundleManifest,
  resolveUserDataDir,
} from './env.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow = null;
let hostProcess = null;
let isQuitting = false;
let activeContext = null;

function resolveResourcesDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'xmedia');
  }
  if (process.env.XMEDIA_STAGE_DIR) {
    return path.resolve(process.env.XMEDIA_STAGE_DIR);
  }
  return path.resolve(__dirname, '../../../release/linux/standard/stage');
}

function isPortAvailable(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

async function findAvailablePort(preferredPort = 3092, host = '127.0.0.1') {
  for (let offset = 0; offset < 50; offset++) {
    const candidate = preferredPort + offset;
    if (await isPortAvailable(candidate, host)) {
      return candidate;
    }
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : preferredPort;
      server.close(() => resolve(port));
    });
  });
}

function probeHttp(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForHostReady(baseUrl, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hostProcess && hostProcess.exitCode !== null) {
      throw new Error(`XMedia host exited unexpectedly with code ${hostProcess.exitCode}`);
    }
    if (await probeHttp(`${baseUrl}/api/health`) || await probeHttp(baseUrl)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for XMedia host at ${baseUrl}`);
}

function stopHostProcess() {
  if (!hostProcess || hostProcess.exitCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const child = hostProcess;
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already exited
      }
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function startHost() {
  const resourcesDir = resolveResourcesDir();
  const hostEntry = path.join(resourcesDir, 'runtime', 'xmedia-host.cjs');
  if (!fs.existsSync(hostEntry)) {
    throw new Error(`Missing bundled host entry: ${hostEntry}`);
  }

  const manifest = readBundleManifest(resourcesDir);
  const userDataDir = resolveUserDataDir({ appDataDir: app.getPath('userData') });
  const mtxTemplate = path.join(resourcesDir, 'mediamtx.yml');
  const mtxConfigPath = ensureWritableMediaMtxConfig({ templatePath: mtxTemplate, userDataDir });

  const host = process.env.XMEDIA_HOST || '127.0.0.1';
  const preferredPort = Number(process.env.PORT || 3092);
  const port = await findAvailablePort(preferredPort, host === '0.0.0.0' ? '127.0.0.1' : host);

  const childEnv = buildHostEnv({
    resourcesDir,
    userDataDir,
    port,
    host,
    tier: manifest.tier,
    mtxConfigPath,
  });

  const logFile = path.join(userDataDir, 'xmedia-host.log');
  const logStream = fs.createWriteStream(logFile, { flags: 'a' });

  hostProcess = spawn(process.execPath, [hostEntry, 'start'], {
    cwd: userDataDir,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  hostProcess.stdout?.on('data', (chunk) => {
    logStream.write(chunk);
  });
  hostProcess.stderr?.on('data', (chunk) => {
    logStream.write(chunk);
  });
  hostProcess.once('exit', (code, signal) => {
    logStream.end();
    if (!isQuitting) {
      dialog.showErrorBox(
        'XMedia Host Exited',
        `Background media host stopped unexpectedly (code=${code}, signal=${signal}).\nLog: ${logFile}`,
      );
      app.quit();
    }
  });

  const connectHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const baseUrl = `http://${connectHost}:${port}`;
  await waitForHostReady(baseUrl);

  activeContext = {
    version: manifest.version,
    tier: manifest.tier,
    port,
    baseUrl,
    userDataDir,
    logFile,
    platform: process.platform,
    arch: process.arch,
  };
  return activeContext;
}

function createMainWindow(baseUrl) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'XMedia',
    backgroundColor: '#0f1117',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowed = new Set(['media', 'mediaKeySystem', 'fullscreen', 'clipboard-read', 'clipboard-sanitized-write']);
    const url = webContents.getURL();
    callback(url.startsWith(baseUrl) && allowed.has(permission));
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  win.loadURL(baseUrl);
  return win;
}

function registerIpc() {
  ipcMain.handle('xmedia:get-info', () => activeContext);

  ipcMain.handle('xmedia:pick-files', async (_event, options = {}) => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
      title: options.title || 'Select Media Files',
      properties: options.multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: options.filters || [
        { name: 'Media Files', extensions: ['mp4', 'mov', 'mkv', 'ts', 'flv', 'webm', 'mp3', 'wav', 'aac', 'png', 'jpg', 'jpeg', 'webp'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('xmedia:pick-directory', async (_event, options = {}) => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
      title: options.title || 'Select Directory',
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle('xmedia:open-data-dir', async () => {
    if (activeContext?.userDataDir) {
      await shell.openPath(activeContext.userDataDir);
      return true;
    }
    return false;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpc();
    try {
      const ctx = await startHost();
      mainWindow = createMainWindow(ctx.baseUrl);
    } catch (err) {
      dialog.showErrorBox('XMedia Startup Failed', err instanceof Error ? err.message : String(err));
      isQuitting = true;
      await stopHostProcess();
      app.quit();
    }
  });

  app.on('before-quit', async (event) => {
    if (isQuitting) return;
    event.preventDefault();
    isQuitting = true;
    await stopHostProcess();
    app.quit();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
