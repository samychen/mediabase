# xmedia 实时推流包装（方案 2：CEF 实时透明图层 + EBU OGraf / SPX-GC）任务清单

目标：在 `/Users/chensi/develop/harness/mediabase` 仓库中完成方案 2 的端到端落地，验证通过后提交到本地 `master`（不 push），全部勾选 `[x]` 后停止监督定时器并通知用户。

## Step 1：引擎与协议层（`compose.*` + 实时双层透明合成）
- [x] 在 `product/xmedia/protocol/contract.json` 增量新增 `compose.start` / `compose.overlay` / `compose.status` / `compose.stop` 四个动词（保持 `protocolVersion: 1`），并运行 `node product/xmedia/scripts/gen-protocol.mjs` 重新生成 `product/xmedia/engine/src/xmedia_protocol.h` 与检查 `protocol.ts` 对齐。
- [x] 在 `product/xmedia/engine/src/mediabase_bridge.cc` 实现 `compose.*` 子进程生命周期管理（派生 `xmedia-composer.app` / `xmedia-composer`、保留 stdin 热控管道写入 `OVERLAY_URL` / `OVERLAY_DATA` / `OVERLAY_ACTION` / `OVERLAY_VISIBLE`、stderr 进度/状态读取、`SIGTERM -> SIGKILL` 优雅退出与 `quit` 清理）。
- [x] 基于 `product/xmedia/engine/src/bake_main.cc` 与 `product/xmedia/engine/CMakeLists.txt` 新增 `xmedia-composer` 入口（`product/xmedia/engine/src/composer_main.cc`），实现底层视频源解复用解码上传 `GlScene`（`z=0`）+ 顶层 `CefLayerSource` 实时透明 HTML 渲染（`z=10`，`bake_virtual_time = false`，透明背景 Alpha 混合）+ stdin 非阻塞热控指令 + 锁定 WHEP 兼容编码参数（`libx264` `baseline`/`bf=0`/`gop=25`）直推 MediaMTX RTMP。

## Step 2：宿主侧 OGraf 托管 + 内置电竞赛事模板
- [x] 在 `product/xmedia/packages/host/engine/src/index.ts` 注册 `xmedia.compose.start` / `xmedia.compose.overlay` / `xmedia.compose.status` / `xmedia.compose.stop` RPC 与参数校验，并支持通过本地 HTTP 提供透明包装页面及状态广播（WebSocket 或 SSE）。
- [x] 新增内置 EBU OGraf v1 兼容宿主页（`/overlay/ograf-host.html`，背景强制透明）以及一套内置电竞赛事模板（红蓝双方选手边框 + 队标/选手名 + 顶部实时比分栏 + 中间全透明镂空区，支持 `playAction` / `updateAction` / `stopAction` 进出场动效与实时热改比分）。

## Step 3：前端导播控台、SPX-GC 外接与全量验证
- [x] 在 `product/xmedia/apps/web/src/plugins/live.ts` 新增「🎭 赛事包装图层」配置区（支持开关、选择「内置电竞模板 (OGraf)」或「外部透明 URL（SPX-GC / NodeCG）」），开启时走 `xmedia.compose.start`，关闭时保持 `xmedia.publish.start`；并新增实时导播控台（红蓝队名/选手/比分 `+1/-1`/交换场地/一键显隐/动效触发，推流中热更新不断流）。
- [x] 补齐单元测试（协议校验、OGraf 模板与宿主状态、前端包装工具函数），运行 `pnpm run typecheck`、`pnpm run typecheck:xmedia`、`oxlint`、Vitest 单测与 `pnpm run build:xmedia:web` 全部通过（如本地具备构建条件同时验证 CMake 引擎编译），并将全部改动干净提交到本地 `master`。
