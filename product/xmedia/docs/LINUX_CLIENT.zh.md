# XMedia Linux 客户端打包指南

XMedia 支持在 Linux（`x64` / `arm64`）上打包为两种桌面客户端形态，并提供标准版与完整版（含 CEF 渲染引擎）两档分层，方便按体积与功能按需分发。

## 打包形态对比

| 形态 | 产物 | 运行依赖 | 适用场景 |
| --- | --- | --- | --- |
| **Electron 独立客户端** | `XMedia-<ver>-<arch>-<tier>.AppImage`、`xmedia_<ver>_<arch>_<tier>.deb` | 零 Node/浏览器依赖（内置 Electron 运行时，直接复用 `ELECTRON_RUN_AS_NODE=1` 启动闭环宿主） | 面向终端用户一键双击安装/运行、需要原生文件选择器与独立窗口 |
| **轻量便携包（Portable）** | `xmedia-linux-<arch>-<tier>-<ver>.tar.gz` | 宿主系统 Node >= 20（或通过 `--node-bin` 内嵌）+ 系统 Chromium/Chrome（`--app=` 独立窗口） | 内网工作站、工控机、需要极小包体或 `--headless` 无界面推流模式 |

## 功能分层（`--tier`）

| 分层 | 包含组件 | 说明 |
| --- | --- | --- |
| `--tier standard`（默认） | 闭环 Node 宿主 + Web UI + `xmedia-bridge` + `mediamtx` | 支持直播推流、转码、混音/混画、多通道慢放回放、NVENC/VAAPI 硬件加速，**不含 CEF**，体积更轻 |
| `--tier full` | 标准版全部内容 + `xmedia-bake` + `xmedia-composer` + Linux CEF 运行时（`libcef.so`、`icudtl.dat`、`*.pak` 等） | 额外支持离线 HTML 动效烘焙与实时透明叠层合成 |

## Linux 构建机完整打包步骤

在 Linux（如 Ubuntu 22.04 / 24.04）上执行：

### 1. 构建前端与 C++ 引擎

```bash
# 在仓库根目录构建前端静态资源
pnpm run build:xmedia:web

# 编译 Linux 原生 xmedia-bridge（自动检测 CUDA/NVENC 与 VAAPI）
cmake -S product/xmedia/engine -B product/xmedia/engine/build -DCMAKE_BUILD_TYPE=Release
cmake --build product/xmedia/engine/build -j
```

准备好对应架构的 Linux `mediamtx` 二进制（例如 `/usr/local/bin/mediamtx`）。若打包 `--tier full`，需额外准备好 Linux 版 `xmedia-bake`、`xmedia-composer` 以及 CEF 运行时目录（包含 `libcef.so`、`icudtl.dat`、`v8_context_snapshot.bin`、`*.pak`）。

### 2. 打包轻量便携包（Portable `tar.gz`）

```bash
# 标准版（推荐）
node product/xmedia/scripts/package-linux.mjs \
  --target portable \
  --tier standard \
  --engine-dir product/xmedia/engine/build \
  --mtx-bin /usr/local/bin/mediamtx

# 完整版（含 CEF）
node product/xmedia/scripts/package-linux.mjs \
  --target portable \
  --tier full \
  --engine-dir product/xmedia/engine/build \
  --mtx-bin /usr/local/bin/mediamtx \
  --cef-dir /opt/cef-linux/Release
```

产物输出在 `product/xmedia/release/linux/dist/`。解压后运行：

```bash
./xmedia-launcher.sh              # 启动本地宿主 + MediaMTX 并打开独立窗口
./xmedia-launcher.sh --headless   # 仅启动后台服务（无图形窗口）
./install-desktop.sh              # 注册到 Linux 桌面应用菜单（~/.local/share/applications）
```

### 3. 打包 Electron 客户端（`AppImage` + `.deb`）

```bash
# 首次安装 Electron 与 electron-builder（在有网环境的 Linux 构建机上执行）
pnpm --dir product/xmedia/apps/desktop install

# 一次性打包 Electron (AppImage + .deb) 与 Portable (tar.gz)
node product/xmedia/scripts/package-linux.mjs \
  --target all \
  --tier standard \
  --engine-dir product/xmedia/engine/build \
  --mtx-bin /usr/local/bin/mediamtx
```

## 运行时数据目录与硬件加速说明

- **可写数据目录**：无论 AppImage（只读挂载）还是 `.deb` 安装，客户端都会在 `~/.local/share/xmedia/`（或 `$XDG_DATA_HOME/xmedia`）下自动生成可写副本 `mediamtx.yml` 并保存宿主日志 `xmedia-host.log`。
- **共享库隔离**：打包脚本在 Linux 上会自动跳过系统级驱动库（`libc`、`libcuda`、`libnvidia-*`、`libva`、`libdrm`、`libGL` 等），确保运行时直接对接宿主机的 NVIDIA 驱动或 Mesa VAAPI 驱动。
- **常用环境变量覆盖**：
  - `XMEDIA_HW_ENCODER=nvenc|vaapi|x264`：指定首选硬件编码器
  - `XMEDIA_FORCE_SW_ENCODE=1`：强制回退软编
  - `XMEDIA_CUDA_DEVICE=0` / `XMEDIA_VAAPI_DEVICE=/dev/dri/renderD128`：指定 GPU 设备
  - `PORT=3092`、`XMEDIA_HOST=127.0.0.1`：自定义监听端口与地址
