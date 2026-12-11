# xmedia 广电级制播能力补齐任务清单

> 由每 20 分钟运行的定时巡检任务按阶段自主推进并逐项勾选；全部 `[x]` 完成、验证通过并提交到本地 `master` 后，自动调用 `schedules:mark_completed` 停止定时器。
> 仓库根目录：`/Users/chensi/develop/harness/mediabase`（关联 SDK：`/Users/chensi/develop/xmedia-kit`）。
> 构建/验证命令前缀：`PATH="/opt/homebrew/bin:$PATH"`。

## Phase 0：收尾与基线提交
- [x] **提交 `xmedia-bake` 无 Dock 图标修复**：将已修改并编译验证的 `product/xmedia/engine/CMakeLists.txt`（`LSUIElement=true`）和 `product/xmedia/engine/src/bake_main.cc`（`GLFW_COCOA_MENUBAR=GLFW_FALSE`）提交到本地 `master`。

## Phase 1：多通道收录治理（循环录制 + 收录编组一键同录）
- [x] **MediaMTX 循环录制默认配置与动态调参**：在 `product/xmedia/mediamtx.yml` 的 `pathDefaults` 增加 `recordSegmentDuration: 5m` 与 `recordDeleteAfter: 24h`；在 `packages/host/mtx-bridge/src/index.ts` 新增 `mediamtx.config.pathDefaults.get`、`mediamtx.config.pathDefaults.patch` 和 `mediamtx.recordings.stats`（统计本地 `recordings/` 总大小与文件数，兼容动态探测到的 `mediamtx` 进程 cwd）。
- [x] **收录编组持久化与一键同录 RPC**：在 `packages/host/mtx-bridge/src/index.ts` 新增 `xmedia-ingest-groups.json` 持久化，暴露 `mediamtx.ingest.groups.list` / `save` / `delete` 与 `mediamtx.ingest.group.toggleRecord`（并发 patch 组内所有路径的 `record` 开关）。
- [x] **前端收录治理 UI**：在 `apps/web/src/plugins/stream.ts` 的「录制回放与管理」区增加循环保留时长快捷设置、磁盘占用显示，以及收录编组管理条（新建/删除编组、一键全组开录/停录），并重新构建 `apps/web/dist`。

## Phase 2：慢动作回放、审看与时间轴打点（Replay / Review）
- [x] **倍速慢放与逐帧步进**：在 `apps/web/src/plugins/player.ts` 与 `apps/web/src/plugins/sync.ts` 增加倍速切换（`0.25× / 0.5× / 1× / 2×`）与逐帧步进（`±40ms`）；在 `sync.ts` 的 `rAF` 主时钟中按当前倍速推进并同步各路 `<video>.playbackRate`。
- [x] **画面局部缩放与平移**：在 `player.ts` 舞台和 `sync.ts` 每个格子增加滚轮缩放（`1×–4×`）、左键拖拽平移与双击复位（`transform: scale() translate()`）。
- [x] **时间轴 In/Out 打点与片段列表**：在 `player.ts` 与 `sync.ts` 增加快捷键/按钮设入点（`I`）、设出点（`O`）、打标签与持久化打点片段列表（`localStorage`），支持点击跳转回看和删除。

## Phase 3：模板化剪辑导出与集锦交付（轻量 XPort）
- [x] **协议契约扩展**：编辑 `product/xmedia/protocol/contract.json` 新增 `clip.export`、`clip.status`、`clip.cancel` 增量 verb，运行 `node product/xmedia/scripts/gen-protocol.mjs` 重新生成 `product/xmedia/engine/src/xmedia_protocol.h`。
- [x] **C++ 引擎实现快剪、拼接与转码导出**：在 `product/xmedia/engine/src/mediabase_bridge.cc` 实现 `clip.export` / `status` / `cancel`（支持拉取 MediaMTX playback 时间窗 fMP4，单段无损快剪走 `FFmpegRemuxer` 或 `FFmpegTranscodeJob`，多段集锦拼接走 `FFmpegConcatJob`，支持预设模板：`lossless` / `archive_1080p` / `social_9x16`），重新编译 `xmedia-bridge` 并通过 `ctest`。
- [x] **Host RPC 与前端导出交付闭环**：在 `packages/host/engine/src/index.ts` 注册 `xmedia.clip.export` / `status` / `cancel`；在 `player.ts` / `sync.ts` 的打点列表增加预设选择、「导出选中片段」「合成集锦 MP4」按钮、实时进度显示以及完成后「一键送到直播台推流」。

## Phase 4：VDR 回放转播出与节目延时（Playback-to-Live & Delay）
- [x] **回放/集锦推入播出通道**：在 `player.ts` / `sync.ts` 打点列表与录像分段列表中增加「📡 推入播出通道」按钮，复用 `xmedia.publish.start`（`realtime: true`）或 `xmedia.compose.start` 将录像时间窗或导出的集锦 MP4 推送到指定播出路径（默认 `pgm-replay`），并支持一键切到 `live` 监看。
- [x] **节目延时（Program Delay）控制**：在 `packages/host/engine/src/index.ts` 新增 `xmedia.delay.start` / `stop` / `list`（自动确认源路径已开启录制、等待延时窗口后持续从 MediaMTX playback 拉取 `now - delaySec` 分段并推向目标播出路径），并在 `stream.ts` 提供延时播出快捷入口。

## Phase 5：远程 SRT 回传与一源多目标冗余输出
- [x] **开启 MediaMTX SRT 远程回传**：在 `product/xmedia/mediamtx.yml` 开启 `srt: true`、`srtAddress: :8890`；在 `live.ts` 的推流地址面板与 `stream.ts` 接入面板展示可直接复制的 SRT 推流/拉流 URL（带 `streamid=publish:<path>` / `read:<path>`）。
- [x] **一源多目标本地备份/冗余输出**：在 `product/xmedia/engine/src/composer_main.cc` 与 `mediabase_bridge.cc` 的推流参数中增加可选 `backupOut`（本地 MP4 备份或备用 RTMP，共享已编码 `EncodedPacket` 零额外编码开销，备份失败不中断主路），在 `packages/host/engine/src/index.ts` 与 `live.ts` 高级设置中透出该开关，重新编译引擎并验证。

## 最终验收与收尾
- [x] **全量静态检查与单元测试**：运行 `PATH="/opt/homebrew/bin:$PATH" pnpm run typecheck:xmedia`、`PATH="/opt/homebrew/bin:$PATH" pnpm run build:xmedia:web`、`PATH="/opt/homebrew/bin:$PATH" pnpm exec vitest run --config product/xmedia/vitest.config.ts`（离线沙箱内 11 个纯单测套件 73/73 全部通过；`host.test.ts` / `mtx-bridge.host.test.ts` 依赖本地环回端口监听）以及 `ctest --test-dir product/xmedia/engine/build --output-on-failure`（2/2 通过）全部通过。
- [x] **全部改动提交到本地 `master` 且工作区干净**：确认 `git status --short` 无未提交改动，随后调用 `schedules:mark_completed` 停止本定时任务。
