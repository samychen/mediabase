import path from 'node:path';

export const VALID_TARGETS = new Set(['portable', 'electron', 'all']);
export const VALID_TIERS = new Set(['standard', 'full']);
export const VALID_ARCHES = new Set(['x64', 'arm64']);

/**
 * Parse CLI arguments for scripts/package-linux.mjs.
 */
export function parsePackArgs(argv = []) {
  const opts = {
    target: 'all',
    tier: 'standard',
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    version: '0.1.0',
    engineDir: '',
    mtxBin: '',
    cefDir: '',
    nodeBin: '',
    outDir: '',
    allowMissingNative: false,
    skipElectronBuilder: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for option: ${arg}`);
      }
      i += 1;
      return argv[i];
    };

    switch (arg) {
      case '--help':
      case '-h':
        opts.help = true;
        break;
      case '--target':
        opts.target = next();
        break;
      case '--tier':
        opts.tier = next();
        break;
      case '--arch':
        opts.arch = next();
        break;
      case '--version':
        opts.version = next();
        break;
      case '--engine-dir':
        opts.engineDir = next();
        break;
      case '--mtx-bin':
        opts.mtxBin = next();
        break;
      case '--cef-dir':
        opts.cefDir = next();
        break;
      case '--node-bin':
        opts.nodeBin = next();
        break;
      case '--out-dir':
        opts.outDir = next();
        break;
      case '--allow-missing-native':
        opts.allowMissingNative = true;
        break;
      case '--skip-electron-builder':
        opts.skipElectronBuilder = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!VALID_TARGETS.has(opts.target)) {
    throw new Error(`Invalid --target "${opts.target}". Expected one of: portable, electron, all`);
  }
  if (!VALID_TIERS.has(opts.tier)) {
    throw new Error(`Invalid --tier "${opts.tier}". Expected one of: standard, full`);
  }
  if (!VALID_ARCHES.has(opts.arch)) {
    throw new Error(`Invalid --arch "${opts.arch}". Expected one of: x64, arm64`);
  }
  return opts;
}

/**
 * Return the binary & CEF runtime requirements for each packaging tier.
 */
export function resolveTierManifest(tier = 'standard') {
  if (!VALID_TIERS.has(tier)) {
    throw new Error(`Unsupported tier: ${tier}`);
  }
  if (tier === 'full') {
    return {
      tier: 'full',
      includesCef: true,
      requiredBinaries: ['xmedia-bridge', 'mediamtx', 'xmedia-bake', 'xmedia-composer'],
      cefRequiredFiles: [
        'libcef.so',
        'icudtl.dat',
        'v8_context_snapshot.bin',
        'chrome_100_percent.pak',
        'resources.pak',
      ],
      description: 'Full tier: live streaming, transcoding, replay, MediaMTX + CEF HTML baking & transparent overlay composer',
    };
  }
  return {
    tier: 'standard',
    includesCef: false,
    requiredBinaries: ['xmedia-bridge', 'mediamtx'],
    cefRequiredFiles: [],
    description: 'Standard tier: live streaming, transcoding, mixer, replay, MediaMTX (excludes CEF runtime)',
  };
}

const SYSTEM_LIB_PREFIXES = [
  'linux-vdso',
  'ld-linux',
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
  'libresolv.so',
  'libstdc++.so',
  'libgcc_s.so',
  'libcuda.so',
  'libnvidia-',
  'libnvcuvid.so',
  'libGL',
  'libEGL',
  'libOpenGL',
  'libvulkan',
  'libdrm',
  'libva',
  'libX11',
  'libXext',
  'libXfixes',
  'libxcb',
  'libwayland',
  'libasound',
  'libpulse',
  'libdbus',
  'libudev',
  'libz.so',
];

/**
 * Determine whether a Linux shared object should remain provided by the host OS
 * (glibc, libstdc++, GPU/CUDA/VAAPI drivers, X11/Wayland) instead of being bundled.
 */
export function isSystemSharedLib(sonameOrPath) {
  const base = path.basename(String(sonameOrPath || ''));
  return SYSTEM_LIB_PREFIXES.some((prefix) => base.startsWith(prefix));
}

/**
 * Render the Linux portable launcher shell script (xmedia-launcher.sh).
 */
export function renderLauncherScript({ tier = 'standard', version = '0.1.0', defaultPort = 3092 } = {}) {
  return `#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
APP_VERSION="${version}"
APP_TIER="${tier}"
HOST="\${XMEDIA_HOST:-127.0.0.1}"
PORT="\${PORT:-${defaultPort}}"
HEADLESS=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --headless)
      HEADLESS=1
      shift
      ;;
    --port)
      PORT="$2"
      shift 2
      ;;
    --host)
      HOST="$2"
      shift 2
      ;;
    --version)
      echo "xmedia \${APP_VERSION} (\${APP_TIER})"
      exit 0
      ;;
    -h|--help)
      cat <<'USAGE'
Usage: xmedia-launcher.sh [options]
  --headless        Run local host & MediaMTX without opening a browser app window
  --port <port>     HTTP port (default: ${defaultPort})
  --host <host>     Bind host (default: 127.0.0.1)
  --version         Print version and tier
USAGE
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

DATA_DIR="\${XDG_DATA_HOME:-\$HOME/.local/share}/xmedia"
mkdir -p "\$DATA_DIR"

MTX_CFG="\$DATA_DIR/mediamtx.yml"
if [[ ! -f "\$MTX_CFG" && -f "\$SCRIPT_DIR/mediamtx.yml" ]]; then
  cp "\$SCRIPT_DIR/mediamtx.yml" "\$MTX_CFG"
fi

EXTRA_LD=""
if [[ -d "\$SCRIPT_DIR/lib" ]]; then
  EXTRA_LD="\$SCRIPT_DIR/lib"
fi
if [[ -d "\$SCRIPT_DIR/cef" ]]; then
  EXTRA_LD="\${EXTRA_LD:+\$EXTRA_LD:}\$SCRIPT_DIR/cef"
fi
if [[ -n "\$EXTRA_LD" ]]; then
  export LD_LIBRARY_PATH="\${EXTRA_LD}\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}"
fi

NODE_BIN=""
if [[ -x "\$SCRIPT_DIR/bin/node" ]]; then
  NODE_BIN="\$SCRIPT_DIR/bin/node"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
else
  echo "[xmedia] Error: Node.js >= 20 is required (not found in PATH or \$SCRIPT_DIR/bin/node)" >&2
  exit 1
fi

export NODE_ENV=production
export PORT="\$PORT"
export XMEDIA_HOST="\$HOST"
export XMEDIA_HOME="\$DATA_DIR"
export XMEDIA_DIST_INDEX="\$SCRIPT_DIR/web/dist/index.html"
export XMEDIA_ENGINE_BIN="\${XMEDIA_ENGINE_BIN:-\$SCRIPT_DIR/bin/xmedia-bridge}"
export XMEDIA_MTX_BIN="\${XMEDIA_MTX_BIN:-\$SCRIPT_DIR/bin/mediamtx}"
export XMEDIA_MTX_CONFIG="\${XMEDIA_MTX_CONFIG:-\$MTX_CFG}"
export XMEDIA_MTX_AUTO_START="\${XMEDIA_MTX_AUTO_START:-1}"
export XMEDIA_STUDIO_AUTO_START="\${XMEDIA_STUDIO_AUTO_START:-0}"

if [[ -x "\$SCRIPT_DIR/bin/xmedia-bake" ]]; then
  export XMEDIA_BAKE_BIN="\${XMEDIA_BAKE_BIN:-\$SCRIPT_DIR/bin/xmedia-bake}"
fi
if [[ -x "\$SCRIPT_DIR/bin/xmedia-composer" ]]; then
  export XMEDIA_COMPOSER_BIN="\${XMEDIA_COMPOSER_BIN:-\$SCRIPT_DIR/bin/xmedia-composer}"
fi

LOG_FILE="\$DATA_DIR/xmedia-host.log"
HOST_PID=""

cleanup() {
  if [[ -n "\$HOST_PID" ]] && kill -0 "\$HOST_PID" 2>/dev/null; then
    kill -TERM "\$HOST_PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "\$HOST_PID" 2>/dev/null || break
      sleep 0.25
    done
    kill -KILL "\$HOST_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

"\$NODE_BIN" "\$SCRIPT_DIR/runtime/xmedia-host.cjs" start >>"\$LOG_FILE" 2>&1 &
HOST_PID=$!

CONNECT_HOST="\$HOST"
if [[ "\$CONNECT_HOST" == "0.0.0.0" ]]; then
  CONNECT_HOST="127.0.0.1"
fi
APP_URL="http://\${CONNECT_HOST}:\${PORT}"

READY=0
for _ in $(seq 1 80); do
  if ! kill -0 "\$HOST_PID" 2>/dev/null; then
    echo "[xmedia] Host exited unexpectedly. See \$LOG_FILE" >&2
    exit 1
  fi
  if curl -fsS "\${APP_URL}/api/health" >/dev/null 2>&1 || curl -fsS "\${APP_URL}" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.25
done

if [[ "\$READY" -ne 1 ]]; then
  echo "[xmedia] Timed out waiting for \${APP_URL}. See \$LOG_FILE" >&2
  exit 1
fi

if [[ "\$HEADLESS" -eq 1 ]]; then
  echo "[xmedia] Running in headless mode at \${APP_URL} (log: \$LOG_FILE)"
  wait "\$HOST_PID"
  exit $?
fi

PROFILE_DIR="\$DATA_DIR/browser-profile"
mkdir -p "\$PROFILE_DIR"

BROWSER=""
for candidate in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge brave-browser; do
  if command -v "\$candidate" >/dev/null 2>&1; then
    BROWSER="$(command -v "\$candidate")"
    break
  fi
done

if [[ -n "\$BROWSER" ]]; then
  "\$BROWSER" \\
    --app="\${APP_URL}" \\
    --user-data-dir="\$PROFILE_DIR" \\
    --class=xmedia \\
    --new-window
else
  echo "[xmedia] Chromium/Chrome not found; opening \${APP_URL} with xdg-open"
  xdg-open "\${APP_URL}" >/dev/null 2>&1 || true
  wait "\$HOST_PID"
fi
`;
}

/**
 * Render an XDG .desktop entry for Linux application menus.
 */
export function renderDesktopEntry({
  execPath = '/opt/xmedia/xmedia-launcher.sh',
  iconPath = 'xmedia',
  name = 'XMedia',
  comment = 'XMedia Live Streaming, Transcoding & Replay Client',
} = {}) {
  return `[Desktop Entry]
Type=Application
Version=1.0
Name=${name}
Comment=${comment}
Exec=${execPath}
Icon=${iconPath}
Terminal=false
Categories=AudioVideo;Video;Recorder;
StartupWMClass=xmedia
StartupNotify=true
`;
}

/**
 * Render install-desktop.sh for registering the portable bundle in ~/.local/share/applications.
 */
export function renderInstallDesktopScript() {
  return `#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="\${XDG_DATA_HOME:-\$HOME/.local/share}/applications"
ICON_DIR="\${XDG_DATA_HOME:-\$HOME/.local/share}/icons/hicolor/scalable/apps"
DESKTOP_FILE="\$APP_DIR/xmedia.desktop"
ICON_FILE="\$ICON_DIR/xmedia.svg"

if [[ "\${1:-}" == "--uninstall" ]]; then
  rm -f "\$DESKTOP_FILE" "\$ICON_FILE"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "\$APP_DIR" || true
  echo "[xmedia] Removed desktop entry and icon."
  exit 0
fi

mkdir -p "\$APP_DIR" "\$ICON_DIR"
if [[ -f "\$SCRIPT_DIR/icon.svg" ]]; then
  cp "\$SCRIPT_DIR/icon.svg" "\$ICON_FILE"
fi

cat > "\$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=XMedia
Comment=XMedia Live Streaming, Transcoding & Replay Client
Exec="\$SCRIPT_DIR/xmedia-launcher.sh"
Icon=xmedia
Terminal=false
Categories=AudioVideo;Video;Recorder;
StartupWMClass=xmedia
StartupNotify=true
EOF

chmod 0644 "\$DESKTOP_FILE"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "\$APP_DIR" || true
echo "[xmedia] Installed desktop entry: \$DESKTOP_FILE"
`;
}

/**
 * Construct bundle manifest.json metadata written into the staged bundle.
 */
export function computeBundleMetadata({
  version = '0.1.0',
  tier = 'standard',
  arch = 'x64',
  target = 'all',
  missingNative = [],
  builtAt = new Date().toISOString(),
} = {}) {
  const tierInfo = resolveTierManifest(tier);
  return {
    name: 'xmedia',
    version,
    platform: 'linux',
    arch,
    tier: tierInfo.tier,
    includesCef: tierInfo.includesCef,
    target,
    missingNative,
    builtAt,
  };
}
