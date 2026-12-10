# xmedia-kit × mediabase 集成说明（中文）

> 以 [samychen/xmedia-kit](https://github.com/samychen/xmedia-kit)（C++20 媒体 SDK，BSD-3-Clause）
> 作为 mediabase 的**原生后端**。本产品是**转码 / 编码服务**；播放只是给内部测试看画面，
> 因此走浏览器原生播放，不自造帧管线。本文说明分层、线协议、MediaMTX 接线、构建/运行/验证与边界。

---

## 一、结论与定位

**基座近零改动**：`scripts/`、`apps/` 一个文件未动，根目录只有接线
（`package.json` 的 `*:xmedia` 脚本、`.gitignore`、`pnpm-lock.yaml`）。唯一触碰基座的一处是
`packages/base/engine-client/src/index.ts`：为 `proc.stdin` 增加错误处理器，吞掉对已退出子进程
写 stdin 的 `EPIPE`/`ECONNRESET`（退出处理器已结算在途请求），否则崩溃监督测试里子进程骤死会让
整个宿主随未捕获的 `error` 事件崩溃。这是**严格安全**的健壮性补丁，不改变任何命令/协议语义。
其余新增代码全在 `product/xmedia/`。

| 层 | 职责 |
|---|---|
| `xmedia-bridge`（C++ 子进程） | 消费 xmedia-kit：`media::TranscodeJob` 编码/封装并推 RTMP；`bake.*` 派生一次性 `xmedia-bake` 子进程 |
| `xmedia-bake`（C++ 子进程，可选） | 离线 HTML→MP4 烘焙（HyperFrames 对齐）：CEF OSR + GL 元素合成 + 编码封装 |
| `@xmedia/host-engine`（TS 能力包） | 进程监督、控制面命令、viewer URL、health、events、manifest、烘焙成片拉取路由 |
| MediaMTX（第三方进程，MIT） | 接收 RTMP，向浏览器提供 WHEP(WebRTC) / HLS |
| 浏览器 `<video>` | 直连 MediaMTX 播放，**媒体字节不经过 mediabase** |

关键取舍：**Host 只做控制面，不做任何媒体字节通道**。已删除的负债包括
拉取式 MJPEG 预览（`frame` / `xmedia.frames` / objectURL / pacing 泵 / fps UI）、
以及 C++ `xmedia::Player` 引擎自检管线（`open/play/pause/stop/reset/seek/rate/volume/mute/
status/info/diagnostics/snapshot`）、JPEG 抓帧、`--scratch` 字节交换、
`--allow-hardware` 硬解开关、`GET /api/xmedia.snapshot` 数据面路由与对应测试。
**净减代码**：C++ sidecar 只剩 `TranscodeJob` 一条产品路径，TS 能力包只剩
8 个控制面方法（含 `xmedia.metrics`）、4 个 agent 工具、0 条数据面路由。
（2026-11-17 起：新增 `xmedia.bake.*` 三方法/三工具与**烘焙成片拉取路由**——
本产品唯一的数据面路由，见第 3.2 节；控制面现为 11 方法 / 7 工具。）

**基座契约完全没动**：协议版本仍是 1，stdout 仍是一问一答 tab 行，
`EngineClient` 没有新增选项、没有 fd 3、没有 `StreamFrameMeta` 变更；
`readScratch()` 仍保留在基座，但本产品不再使用。新增的 `publish.*` 是产品自有动词，
旧引擎不认识就回 `UNKNOWN_COMMAND`，宿主可照常降级。

---

## 二、架构

```
   输入源（文件 / URL / FFmpeg 设备 URI）
        │
        ▼
  xmedia-bridge (C++ 子进程)                mediabase Host
   ┌────────────────────────────┐         ┌──────────────────────────┐
   │ media::TranscodeJob        │◄────────┤ WS /rpc：publish.start /  │
   │ demux → (encode/copy) → mux│  tab 行 │ stop/pause/resume/list    │
   │ （任务池：多 jobId 并发）     │         │ + viewer URL              │
   └────────────┬───────────────┘         └──────────────────────────┘
                │ RTMP/FLV（realtime 配速）          │ 只传地址
                ▼                                    │
        MediaMTX :1935                                │
         ├─ WHEP :8889 ──────────────────────────────┼─► 浏览器 <video>（WebRTC）
         ├─ HLS  :8888 ──────────────────────────────┼─► 浏览器 <video>（Safari 回退）
         └─ v3 API :9997（仅 verify 用来确认推流到达）
```

- **控制面**：只有命令与 URL。`xmedia.publish.start` 返回任务状态 + viewers。
- **媒体面**：xmedia-kit 的 muxer 直接把 RTMP 字节发给 MediaMTX；浏览器自己连 WHEP/HLS。
  没有像素、没有码流经过 WS `/rpc`、没有 `/stream` 通道、没有每帧文件 I/O、没有 scratch 文件。
- **stdout 洁净**：xmedia-kit 日志走 stderr，由 `onStderr` 转交 `ctx.log`；
  引擎的进度/完成回调**不写 stdout**（会毁掉 FIFO 匹配），改为进 `events` 队列，
  由 `xmedia.events` 按需拉取。

---

## 三、线协议（产品自有，`@mediabase/engine-client` 不懂动词）

请求每行一条、tab 分列；响应严格一问一答、每请求一行。`ok` 成功，
`err\t<code>\t<message>` 由 `callOk()` 转成 `RpcCode.ENGINE (-32003)`。

| 命令 | 参数 | 响应 |
|---|---|---|
| `hello` | — | `hello\t1\txmedia-kit/<version>\t<sandboxed>` |
| `ping` | — | `pong` |
| `publish.start` | `jobId, input, output, format, vcodec, acodec, realtime` | `ok\t<任务 JSON>` |
| `publish.stop` | `jobId` | `ok\t<任务 JSON>` |
| `publish.status` | `jobId`（**空=空闲快照**） | `ok\t<任务 JSON>` |
| `publish.pause` | `jobId` | `ok\t<任务 JSON>`（协作式暂停，幂等） |
| `publish.resume` | `jobId` | `ok\t<任务 JSON>`（恢复，幂等） |
| `publish.list` | — | `ok\t<[任务 JSON 数组]>`（全池快照，每行带 `jobId`） |
| `bake.start` | `jobId, htmlPath, outPath, optionsJson` | `ok\t<烘焙 JSON>` |
| `bake.status` | `jobId`（**空=空闲快照**） | `ok\t<烘焙 JSON>` |
| `bake.cancel` | `jobId` | `ok\t<烘焙 JSON>` |
| `events` | — | `ok\t<事件 JSON 数组>`（drain） |
| `quit` | — | `ok` |

**任务 JSON**（`publish.*`）：
`{running, done, ok, progress, input, output, format, error, elapsedMs, sandboxed,
paused, jobId}`。`paused` 是协作式暂停标志（worker 在下一个包边界挂起，阻塞中的
网络读会先读完当前包）；暂停期间 `elapsedMs` 不再累计。`jobId` 追加在尾部，使
`publish.list` 的每行快照自描述（其余回复回显请求的 id，空闲快照回空串）。
`publish.*` 三命令的**首列都是 `jobId`**（任务池键，由宿主生成，默认 `randomUUID`）；
`publish.status` 的 `jobId` 留空时引擎回**空闲快照**（`running:false`），宿主据此在没有任何任务时也返回结构化状态，
不再抛 "无可用任务"。`hello` 的第四列 `sandboxed` 表示引擎是否**真正进入**沙箱（见 3.1 节）。
`progress` / `done` 回调来自 `TranscodeJob` 的 worker 线程，桥接用 mutex 保护快照，
主循环照常一问一答。`Cancel()` 是**协作式**的：worker 在下一个包边界停止，
所以 `publish.stop` 的立即回包可能仍是 `running:true`，随后 `publish.status` 收敛为 done。

`publish.start` 的列约定：

- 网络输出必须显式给 `format`（`flv`），否则 FFmpeg 无法从 URL 推断容器 → `INVALID_PARAMS`。
- `vcodec` / `acodec` 缺列默认 `copy`；**显式空列 = 丢掉该轨**（`-vn` / `-an`）。
- `realtime=1` 按输入时戳配速（直播必需），`0` 为离线尽快跑完。
- 文件输出被取消时 `finalize_on_cancel=true`，仍留下可播放容器。

### 3.2 bake.*（离线 HTML→MP4，HyperFrames 对齐）

`bake.start` 把一个 HyperFrames Studio 对齐契约的页面（`data-start/duration` 等属性驱动）
烘成 MP4：宿主校验旋钮后经 `bake.start` 交给 bridge，bridge **spawn 一次性 `xmedia-bake`
子进程**（macOS 上是 CEF 契约要求的 `.app` bundle），子进程管线：
CEF OSR（VirtualTime bake 时钟逐帧步进）→ 元素拆纹理（`data-*` 元素各自成为 GL 场景层）→
合成读回 → I420 → 编码封装（macOS 默认 `h264_videotoolbox`，其他平台 `libx264`——
kit 按 `avcodec_find_encoder_by_name` 查找，要的是**编码器名**而非编解码名）→
可选音频混合轨（AAC 192k）→ 分块无损拼接 → `<out>.html_elements.json` 元数据导出。

- **进度**：子进程 stderr 发 `PROGRESS\t<stage>\t<percent>`，bridge 解析进 events 队列
  （`BakeProgress` / `BakeDone`），宿主经 `xmedia.events` 排空并转发 `xmedia.bake` 事件。
- **取消**：`bake.cancel` → 子进程 SIGTERM（协作式：帧循环退出、自行删除半成品与分块文件、
  退出码 3）；8s 未退升级 SIGKILL，此时由 bridge 删除已知输出路径。
- **旋钮**（`optionsJson`，宿主 zod 校验）：`seconds / fps / width / height / codec / clock
  / chunks / data(window.update 注入) / hfSeconds(HF 秒制时序) / audio`。
  **时钟默认按页面来源选择**：本地页 `virtual_time`（VT 步进，确定性可复现）；
  **远程 URL 默认 `live`**——VirtualTime 会冻结 CEF 网络服务的定时器，远程页面
  TLS 握手永远完不成（实测 `SSL handshake failed / net_error -100` → 30s 无首帧），
  而墙钟 live 下远程页面烘焙正常（bilibili 首页 10 帧实测通过）。
- **非契约页不再黑屏（2026-11-19）**：kit 的元素合成器只绘制 `data-*` 元素 quads——
  CEF 整帧上传到**不可见** master 层供元素裁切，零元素的页面（普通网页/APP 页）
  会烘成纯黑（本产品首版实测踩中，且 ffprobe/路由断言全绿，纯黑毫无察觉）。
  现产品 CLI 在**零元素帧**时把整帧上传为可见背景层直接合成；契约页不受影响
  （元素照常走合成器）。verify 新增**首帧均值亮度断言**（>2，内置冒烟页）防回归。
- **成片路由**：唯一数据面例外——`GET /api/xmedia.bake.<jobId>`（200 + Range 206）。
  路由名即任务 ID（无路径参数可穿越）、文件**真实存在**才注册、表有界（24 条最旧淘汰）；
  发布路径仍然零字节经过 mediabase。
- **诚实降级**：未构建 `xmedia-bake`（`XMEDIA_BUILD_CEF=1`）时 `bake.start` 回
  编码错误、detail 指名 `bake binary not found`——拒绝一个不存在的能力，绝不静默 0。
- **沙箱豁免**：bridge 自身可上 seccomp/Seatbelt，但 bake 子进程**不继承**——Chromium
  多进程模型与该类沙箱互斥（CEF 有自己的渲染进程沙箱），README 特此记录这一刻意决定。

### 3.3 HF Studio 编辑器（独立 Python 进程，`@xmedia/host-studio`）

上游 kit 的 HF Studio 应用（HyperFrames 对齐创作工作台：Home 项目管理 / agent 对话 /
分镜叙事 Arc 模板 / 5 轨时间线 / 导出）以**第二个 sidecar** 接入：

- **进程**：`python3 studio/tools/studio.py --serve --home --port 8120`（stdlib
  ThreadingHTTPServer，只绑 127.0.0.1）。编辑器 UI 与 REST API 由 Studio **自己提供**，
  浏览器直连——宿主只做监督与入口分发，**不代理任何 studio 字节**（与 MediaMTX 边界同构）。
- **vendored 切片 + 漂移闸门**：`scripts/sync-studio.mjs` 从 kit 检出同步 46 个文件到
  `studio/`（副本独立运行）：16 个工具文件（含数字人 `digital_human.py`；上游已统一为
  无前缀命名：`studio.py`/`compose.py`/`storyboard.py`…）+ `docs/COMPOSE.md`（agent 的
  schema 参考）、`assets/sfx`/`assets/vendor`（Lottie 播放器）/`templates`/
  `tools/design-presets`/`skills/launch` 目录（含 SKILL.md 与 references/scripts）+
  `gsap.min.js`/`gsap-plugins.min.js`（文字动效）。**副本与上游逐字节一致**（不再有
  注入式变换）：烘焙二进制走上游自带的 `XMEDIA_BAKE_BIN` 契约（kit 35eecc5），bundle
  行把 `BAKE_BIN` 默认指向产品的 `engine/build/xmedia-bake`，导出/分镜帧因此走产品
  烘焙管线；仅保留一处 T2 守卫——确保 agent 提示词不回流机器路径 `/Users/samychen`
  （上游已用动态 `ROOT_DIR`）。kit 检出自动向上查找，也可显式设 `XMEDIA_KIT_SOURCE_DIR`。
  `check:xmedia-drift` = `sync-studio --check` + 协议漂移检查。
- **身份对齐**：Studio 默认项目根 `~/.xmedia/projects` 与本产品身份目录 `.xmedia` 是
  **同一个目录**（刻意：项目数据在产品 home 内）。
- **监督**：spawn/崩溃事件（`xmedia.studio`）/重启上限/秒退判定都在能力包，
  `ctx.effect` 清理；`python3` 缺失时如实报告未运行（verify 断言）。
- **agent 对话**：规则引擎开箱即用；`claude`/`codex` CLI 在 PATH 上时自动启用子进程
  模式（5 轮历史 + 每轮 undo 快照）；可选 LLM 走
  `XMEDIA_LLM_ENDPOINT/_API_KEY/_MODEL`（`XMEDIA_LLM_BASE/_KEY` 为宿主
  `LLM_BASE/LLM_KEY` 的等价别名）。**模型设置公用 xmedia 模型**：不再内置
  DeepSeek 默认型号——宿主能力把 `settings llm.*`（其次行级 `LLM_BASE/LLM_KEY/
  LLM_MODEL`）经 `XMEDIA_LLM_*` 接缝下发给 Studio 子进程；模型未配置时给出
  明确的「未配置模型名」错误，DeepSeek 只是 UI 中的一个显式可选项。

**为什么用 `TranscodeJob` 而不是同步 `Transcode()`**：桥接是单线程 stdin 循环，
同步调用会冻结整条命令通道，导致 `status` / `stop` 无人应答。`TranscodeJob`
自带 worker 与 cancel，正是为异步宿主准备的。

### 3.1 四项企业级补强（协议单一真源 / 沙箱 / 可观测 / 任务池）

**1) 协议单一真源（`protocol/contract.json`）**
动词与列布局只写在一处 JSON。C++ 侧由 `scripts/gen-protocol.mjs` 生成
`engine/src/xmedia_protocol.h`（动词字面量、`Framing` 枚举、`*Req` / `*Res` 列索引枚举），
TS 侧 `packages/host/engine/src/protocol.ts` 直接 `import` 同一份 JSON（`resolveJsonModule`，
`VERB.PUBLISH_START === 'publish.start'`）。`pnpm run gen:protocol` 重生成头文件；
CMake 在 `contract.json` 变化时**自动重生成**；`pnpm run verify:protocol` 校验头文件覆盖全部动词；
`verify:xmedia` 比对 `contract.json` 与头文件是否漂移。C++ 侧不再手写任何动词字符串。

**2) 进程沙箱（`--sandbox`）**
`engine/src/sandbox.h` + `sandbox.cc` 提供 `xmedia_sandbox::ApplySandbox(bool)`：
- POSIX 资源上限（CPU 600s / 地址空间 2 GiB / 单文件 2 GiB / 打开文件 1024），**任何平台生效**；
- Linux：seccomp-BPF 系统调用白名单（未知调用返回 `EPERM`）；
- macOS：Seatbelt 最小档案（deny-default + 读 / `/tmp` 与 `/var/folders` 写 / 外连网络 / 自信号）。
`sandboxed` 标志**如实反映平台沙箱是否真正生效**：Linux 上 seccomp 应用成功 → `true`；
macOS 的废弃 `sandbox_init` API 不接受内联档案（报 `profile not found`），
此时如实回 `false` 并在 stderr 说明，**绝不谎报已隔离**——POSIX 资源上限仍照常应用。
沙箱为 best-effort、非致命：应用失败只记日志、不中止启动。

**3) 可观测性（metrics）**
`packages/host/engine/src/metrics.ts` 的 `Metrics` 类在进程内计数：
`jobsStarted / jobsSucceeded / jobsFailed / activeJobs / failureReasons / recent`（最近窗口）。
完成事件**幂等入账**（`recordCompletion` 重复调用返回 `false`），避免重复统计。
控制面新增 `xmedia.metrics` API；`xmedia.engine.state` 与 health 也携带 `sandboxed` 与 `metrics` 快照。

**4) 任务池（破除 BUSY）**
旧的"一个引擎只跑一个 `TranscodeJob`、第二个回 `BUSY`"已废弃。C++ 用
`std::map<std::string, std::unique_ptr<Job>>` 以 `jobId` 为键并发跑多个 `TranscodeJob`；
`publish.start` 返回 `jobId`，`publish.status` / `publish.stop` 按 `jobId` 路由，互不干扰。
`Job*` 地址在 `std::map` 中稳定，worker 回调可安全捕获。空闲（无 `jobId`）的 `publish.status`
返回中性快照（`running:false`）而非报错。

### 3.4 转码任务监控（暂停 / 继续 / 全池快照）

在任务池之上补齐了"看得见、按得住"的监控面，三层各加一件东西：

- **kit（`TranscodeCancelToken`，协作式）**：新增 `Pause() / Resume() / IsPaused() /
  WaitWhilePaused()`。暂停与取消同构——worker 在**下一个包边界**挂起（条件变量门闩，
  `Cancel()` 会唤醒已挂起的 worker，所以"暂停中取消"不需要先恢复）；与 `Cancel()` 不同，
  暂停**不中断阻塞中的 AVIO 读**（直播输入的读会先读完当前包）。`Transcode()` 主循环在
  读包前过一次门闩，`cancel == nullptr` 的同步调用方零变化。kit 单测 +2：暂停后进度冻结、
  恢复后跑完且输出可解码；暂停中取消得到 `kCancelled`。该改动已提交并合入
  **kit 上游 main（`04d6291`，2026-11-21）**。
- **bridge（协议动词）**：`publish.pause` / `publish.resume` 幂等（未知/已完成任务直接回
  快照）；`publish.list` 一次回全池快照（每行带 `jobId`）；`PublishSnapshot` 记
  `paused_at_ms / paused_total_ms`，`elapsedMs` 扣除暂停时长（挂起期间耗时不再虚涨）。
  `PublishPaused / PublishResumed` 进 `events` 队列。
- **TS + UI**：`xmedia.publish.pause/resume`（mutates）与 `xmedia.publish.jobs`（只读）
  注册进 API 与 agent 工具表；页面新增「转码任务监控」section——新建离线转码表单
  （输入/输出/编码器，空编码器字段**不发列**：显式空列 = 丢轨）+ 全池表格
  （进度条/状态徽章/耗时，每行 暂停/继续/停止），1s 轮询 `xmedia.publish.jobs`。

`verify:xmedia` 新增两类断言：fake 引擎的 pause→list→resume 形状链，以及**真实引擎的
离线暂停端到端**（`XMEDIA_MEDIA` 存在时：file→file 启动 → progress≥1 → 暂停 →
进度冻结 → 恢复 → 跑完且输出存在）。

---

## 四、MediaMTX 与观看地址

配置文件：`product/xmedia/mediamtx.yml`（v1.21.x 键名，loopback、无鉴权）。
开 RTMP(:1935)、WHEP(:8889)、HLS(:8888)、v3 API(:9997) 和 playback(:9996)，其余协议全关。
`paths: all_others` 是通配，任意流路径都能发布，无需改配置。
`pathDefaults` 开启 fMP4 录制（`record: yes` + `recordFormat: fmp4`），每段推流自动落盘为可回放窗口——
这是「录像回放 / 同步回放」有内容的前提；关掉它们，两个页面能打开但列表为空。

```sh
mediamtx product/xmedia/mediamtx.yml          # 需要自备二进制（brew install mediamtx 或官方 release）
pnpm run host:xmedia                          # http://127.0.0.1:3092
```

打开页面 → 填输入源 → 点「开播」（前端自动发布并等待首帧接通）。有限片源默认只推一遍；
播完需要反复播放时，先勾选「循环推流」再点「开播」。

**多路推流与回放**：「实时预览」的每次「开播」都用独立 `jobId` 新建一路任务，可在「多流任务池」
里同时看到多路、按各自路径观看或停播；多路并发由后端任务池承载，互不干扰。每路按 path 自动录制。
「流路径」输入框**留空时每次开播会自动生成唯一路径**（`live-<时间>-<随机>`）——若两路都留空却共用
后端默认 `xmedia`，MediaMTX 会把它们合并成一条：「推流状态」只剩一行、录像也只有一路，
「同步回放」看起来就和单路回放重合。想手动指定路径就每路填不同的名字。
要对齐回放多机位：到「推流状态 → 录制回放」选路径 → 点录像窗口的「加入同步」（或「从此播放」看单路），
在「同步回放」多窗墙里同时播放，控制条会显示「已接入 N 路」（≥2 路变绿）。
两种回放职责不同：**「录像回放」= 单路深度 seek（整链一条 scrubber）；「同步回放」= 多路同时播**（每格一条链）。

同步回放墙有两种**对齐方式**（控制条「对齐」下拉）：
- **顺序（默认）**：各路从自己第 1 段一起播，段首尾相接、忽略真实间隙。多路是先后推流时，
  录像起始时刻本就错开，用墙钟对齐会只剩最早那路有画面——顺序模式才是"多路同时回放"的预期。
- **墙钟（按录像时刻）**：按真实录像时刻对齐，只有各路**同时开播**时才有意义（多机位同拍同一事件）。
  该模式下某格在当前时刻没有录像时，会显示「该时段无录像」而不是静默黑屏。

**外部实时流**：同步回放控制条上方有「外部流」——填 `https://…flv` / `https://…m3u8` 等**流直链**
（B 站直播请填从抓包/直播源工具拿到的真实流地址，**不是 `live.bilibili.com/<房间号>` 页面地址**），
点「接入到墙」后由编码引擎转推到 MediaMTX，浏览器走 WHEP（少数支持原生 HLS 的浏览器走 HLS）直连观看，
每格标 `● LIVE`。也可以只填一个**已有 MediaMTX 路径名**（如「推流状态」里接入的拉流源），直接把该实时流放上墙，
不新建转推任务。实时流没有录像窗口、不可拖动，不参与顺序/墙钟对齐，只跟随整墙的播放/暂停；
只有实时流时控制条显示「● 实时」、scrubber 禁用、不会自动结束。
本面板接入的任务在格子 ✕ /「清空」时停止；对已有路径则只看不碰。`清空全部录像` 广播的
`xmedia:recordings-cleared` 只清录像链，不会误伤实时格。

任一模式下，某路内容时长较短、先播完时该格显示「本路已播完」；墙钟模式跨录像间隙显示「录像间隙」。
「推流状态 → 录制回放」的**「清空全部录像」**会删除所有路径下的全部录像段（不可恢复），
采用两步内联确认（第一次点击武装并给出警告，5 秒内再次点击才执行）；底层走
`mediamtx.recordings.deleteAll`，它按 MediaMTX 单段删除原语逐个聚合，并返回
`{paths, segments, deleted, failed}`——正在写入或已消失的段计入 `failed`，不中断整轮清理。
清空后当前选中的回放链会被释放，避免播放器继续指向已删除的 URL；同时广播
`xmedia:recordings-cleared` 事件，让已挂载的「录像回放」「同步回放」一并清台——
否则它们 holds 着之前送来的旧链（URL 指向已删段），切回页面还能看到旧片段、点了必失败。

**会话数怎么看**：「会话」表每个会话标出协议（rtmp/webrtc/…）与角色徽章——**推流**（publish）
= 一路正在发布的流，每路各占一个会话；**观看**（read）= 一个播放者（如页面的 WHEP 连接）。
所以「2 个 rtmp + 1 个 webrtc」通常是**两路推流 + 一个观看者**，属正常。
全部 8 种协议会话均可踢出；**踢掉 rtmp 只中断那一路推流**（其已录制段保留），
不会拖垮其他路——bridge 进程已全局忽略 SIGPIPE，避免被踢连接的写错误升级成进程级崩溃。

**录像分段时长为什么不同**：MediaMTX 按关键帧边界切段（默认 `recordSegmentDuration` 未设，
用约 10s 的段/1s 的 part），而每段实际时长取决于推流的续断与关键帧位置——中间停推的空档不落盘，
所以同一路会出现 3~8s 不等、偶尔十几秒的段。这是 fMP4 录制的正常行为，不是丢帧或故障；
可用 `recordSegmentDuration` 调整目标段长（例如 `10s`）。回放与同步回放都能跨段自动接续。

改 `mediamtx.yml` 后需重启 MediaMTX（配置只在启动读取）。

### 四个实测踩过的坑

**1. 三个 URL 必须指向同一个 MediaMTX path。**
MediaMTX 从 RTMP URL 的**整个** host 之后的部分取 path：
`rtmp://h:1935/live/key` 的 path 是 `live/key`，而 WHEP 要查 `/live/key/whep`。
初版 `publishBase` 带 `/live` 而 WHEP 不带，实测报
`no stream is available on path 'key'`。现在 `viewerUrls()` 自动把
`publishBase` 的路径前缀带到 WHEP/HLS，并且**默认 `publishBase` 不含 `/live`**
（`rtmp://127.0.0.1:1935`），保证三者一致。

**2. WHEP 不能带 AAC 音轨。**
MediaMTX v1.21 的 WebRTC egress 遇到 AAC 会让**整路会话**失败：
`400 {"error":"codecs not supported by client"}`（真实 SDP offer 实测）。
纯 H264 流返回 `201 Created` + SDP answer。因此
`xmedia.publish.start` 对**网络输出默认丢弃音频**（显式空 `acodec`），
对**离线文件输出默认保留两轨**（那才是转码服务的主业）。
需要音频的实时验收走 HLS（但原生 HLS 只在 Safari/iOS 可用），或显式传 `audioCodec`。
前端 WHEP 客户端也只加 video transceiver，与验证过的 offer 一致。

**3. `no stream is available on path '…'` 最常见的原因是"流已经结束"。**
MediaMTX 只在**发布者保持连接**时持有 path。文件片源在 `realtime=1` 下按输入时戳配速，
播完 `publish.status` 变成 `running:false / done:true / progress:100`，RTMP 连接随即断开，
`/v3/paths/list` 立刻变空。此时点观看（WHEP 或 HLS）都会得到
`no stream is available on path 'test'`，**与路径错配无关**（坑 1 的错长一样，要按 status 区分）。
首帧尚未到达的启动窗口也会报同一句。前端已处理：观看前检查任务状态、无活跃流时自动重新发布、
对这句错误按 400ms 重试最多 12s。片源正常播完默认停止并提示「未开启循环推流」；
只有勾选「循环推流」后才会自动重新发布并重连 WHEP。
诊断命令：

```sh
curl -s http://127.0.0.1:9997/v3/paths/list | python3 -m json.tool   # items 为空 = 没有流
curl -s http://127.0.0.1:3092/api/health | python3 -m json.tool      # xmedia.publish.running
```

需要真正不间断的画面，用屏幕采集等无限输入源；有限片源只能靠重发保持画面（中间有短暂黑屏）。

**4. WHEP 连接成功但画面全黑：stream copy 的长 GOP 没有 IDR。**
这是"201 + SDP answer 都正常，`readers` 也连上了，但 `<video>` 永远黑"的原因。
WebRTC reader 必须从一个 **IDR 关键帧**开始解码；`videoCodec=copy` 会把源片的
GOP 原样送进 MediaMTX。实测 `curve.mp4`（1080p High）前 120 帧只有 **1 个 I 帧**，
其余全是 B/P：Chrome 收到 `packets=55 / bytes=64KB`，但 `framesDecoded=0`、
`keyFrames=0`、`video.readyState=0`。对照组（FFmpeg `-g 25` 规范片源 copy 推流）
同一套 WHEP 客户端 `frames=165 / keyFrames=7 / readyState=4`，画面正常。
`answer` 的 `fmtp` 也没有 `sprop-parameter-sets`，所以不能指望带外 SPS/PPS 兜底。

修法：`xmedia.publish.start` 对**实时网络输出默认重新编码**（macOS
`h264_videotoolbox`，其他平台 `libx264`），由编码器产生规律 IDR；**离线文件输出仍用
`copy`**（没有浏览器在等关键帧）。可用 `XMEDIA_LIVE_VCODEC` 换成本机 FFmpeg 实际
支持的编码器，或在单次调用里显式传 `videoCodec`。本机 pinned FFmpeg **不含
libx264**（`video encoder: "libx264" not in this FFmpeg build`），所以 macOS 默认走
VideoToolbox。`publish.status` 会回显 `videoCodec` 便于诊断。

用同一条 `curve.mp4` 验证修法：改 `h264_videotoolbox` 后 Chrome 得到
`frames=200 / keyFrames=18 / readyState=4 / videoWidth=1920`；产品页真实浏览器
点「开始发布」→「观看」得到 `readers=1`、`outboundBytes≈25MB`、视频区域显示实际画面。
**若坚持用 `copy`，请自己保证输入是短 GOP、带 in-band SPS/PPS 的 H264。**

**远程访问**：浏览器必须能直连 MediaMTX 端口，不是宿主能连就行。
按 viewer 侧地址覆盖 `XMEDIA_PUBLISH_BASE` / `XMEDIA_WHEP_BASE` / `XMEDIA_HLS_BASE`；
跨域还需 MediaMTX 的 CORS 与（生产环境的）鉴权/TLS，这些是部署配置，不是产品代码负债。

**屏幕采集**：xmedia-kit 没有独立采集模块；把 FFmpeg 设备 URI 当 `input` 喂给
`publish.start`（macOS `avfoundation`、Linux `x11grab`、Windows `gdigrab`）。
`realtime` 对 live input 会被忽略（设备自身节拍即时钟）。设备 demuxer 兼容性需按目标机型实测。

---

## 五、落地结构

```
product/xmedia/
├─ mediamtx.yml                  本地验收用 MediaMTX 配置
├─ protocol/
│  └─ contract.json             线协议唯一真源（动词 / 列布局 / 版本）
├─ engine/
│  ├─ CMakeLists.txt            find_package / add_subdirectory；显式链接 xmedia::transcode
│  ├─ cmake/smoke.cmake         ctest：hello/ping/publish.*/events/quit
│  └─ src/
│     ├─ mediabase_bridge.cc    线协议 + TranscodeJob 发布（无 Player）+ 任务池
│     ├─ xmedia_protocol.h      (生成) contract.json → C++ 动词/列常量
│     ├─ sandbox.h / sandbox.cc 进程沙箱（POSIX rlimit + Linux seccomp / macOS Seatbelt）
├─ packages/
│  ├─ host/engine/
│  │  ├─ index.ts               @xmedia/host-engine（能力包；含 Metrics、任务池、sandbox 状态）
│  │  ├─ protocol.ts            (import) contract.json → TS 端 VERB / 列常量
│  │  └─ metrics.ts             Metrics 类（幂等计数 + 最近窗口）
│  └─ bundle/app/               @xmedia/bundle-app（cordis.patch.yml，端口 3092；
│                                组合 @xmedia/host-mtx-bridge 桥）
├─ apps/
│  ├─ cli/                      BootIdentity(XMEDIA_ / .xmedia) + 薄入口
│  └─ web/dist/                 零依赖壳 + ESM 插件：index.html（壳/loader/registry）
│                                + whep.js（共享模块镜像）+ plugins/{manifest.json, _lib.js,
│                                  live.js, monitor.js, stream.js, bake.js, studio.js, engine.js}
├─ scripts/
│  ├─ build-engine.mjs          cmake 配置/构建/ctest 转发
│  ├─ gen-protocol.mjs          contract.json → engine/src/xmedia_protocol.h
│  ├─ verify-protocol.mjs       (verify:protocol) 头文件覆盖全部动词
│  ├─ sync-whep.mjs             libs/whep/whep.js → apps/web/dist/whep.js 字节一致镜像
│  └─ verify.mjs                端到端冒烟（fake / 真实 C++ / 真实 MediaMTX）
├─ tests/
│  ├─ support/fake-engine.mjs   Node 版线协议测试替身（任务池 + sandbox 镜像契约）
│  ├─ support/host.ts           产品测试挂具
│  └─ host.test.ts              6 个世界 / 15 个用例（含沙箱 / 指标 / 任务池 / 协议契约）
└─ README.zh.md
```

能力包注册：**14 个 `xmedia.*` 控制面方法（含 `xmedia.metrics` 与监控三动词
`publish.pause/resume/jobs`）、10 个 agent 工具、1 条数据面路由（烘焙成片拉取）、
3 类事件、health、capabilities manifest**。没有 `ws /stream` 通道。
此外经**能力级组合**（见决策 9）挂载 `@xmedia/host-mtx-bridge` 宿主桥
（已从原独立流服务台产品完整迁入本仓）：22 个 `mediamtx.*`
控制面方法 + 10 个 agent 工具 + health 键 `mediamtx`，字节不过桥。
其中 `mediamtx.status` / `mediamtx.start` 管的是**本地进程**：页面「实时预览」与
「推流状态」各有一个状态灯 + 「启动流服务」按钮，API 可达才算在线（外部手工
启动的实例也算，不重复拉起、不停掉它）；启动幂等，等 API 真正响应才返回。
`server` 与 `ui-web` 一行未改。

WHEP 客户端是**仓库级共享模块** `libs/whep/whep.js`（纯 ESM、零依赖、带
`whep.d.ts`）。xmedia 的 `apps/web/dist/whep.js` 是它的**字节一致镜像**（由
`pnpm run sync:whep` 生成，`verify:xmedia` 断言一致）。两方共用，不会漂移。

---

## 六、构建 C++ 引擎

前置：CMake ≥ 3.20、C++20 编译器，以及 **FFmpeg 4.4–7.x（libavcodec 58..61）**。
`FindFFmpeg.cmake` 会拒绝 FFmpeg 8（Homebrew 当前默认），报 `found libavcodec 62`。
用 `XMEDIA_FFMPEG_ROOT` 指向项目自带的 pinned 7.1.1
（本机 `/Users/samychen/Develop/avbase/tools/build`），或先跑 xmedia-kit 的 `tools/setup_ffmpeg.sh`。

```sh
# A) 已 install 的 SDK（只编译 sidecar 一个 .cc，秒级）
cmake --install <xmedia-kit 构建目录> --prefix /path/to/prefix
XMEDIA_KIT_DIR=/path/to/prefix pnpm run build:xmedia:engine

# B) 直接用源码树（会重建整个 SDK，无需 install）
XMEDIA_KIT_SOURCE_DIR=/path/to/xmedia-kit \
XMEDIA_FFMPEG_ROOT=/path/to/pinned-ffmpeg \
XMEDIA_DEPS_LIBDIR=/path/to/pinned-ffmpeg/lib \
  pnpm run build:xmedia:engine
```

产物：`product/xmedia/engine/build/xmedia-bridge`。`XMEDIA_DEPS_LIBDIR` 写入运行时 rpath。

### 6.1 烘焙工具链（可选，`XMEDIA_BUILD_CEF=1`）

`xmedia-bake`（离线 HTML→MP4）需要 kit 的两个 **opt-in 层**：CEF（二进制 distro，
kit 自动探测 `<kit>/../cef` 与 `~/Develop/vspo/cef`）与 GLFW（brew install glfw）。
只支持**源码树消费**（CEF/GLFW 目标不随 installed SDK 导出）：

```sh
XMEDIA_BUILD_CEF=1 \
XMEDIA_KIT_SOURCE_DIR=/path/to/xmedia-kit \
XMEDIA_FFMPEG_ROOT=/path/to/pinned-ffmpeg \
XMEDIA_DEPS_LIBDIR=/path/to/pinned-ffmpeg/lib \
  pnpm run build:xmedia:engine
```

产物：`engine/build/xmedia-bake.app`（macOS CEF 契约要求的 bundle，bridge 探测
自身同级目录自动发现；`XMEDIA_BAKE_BIN` 可显式覆盖）。缺 distro 时 kit 降级为
`XMEDIA_HAS_CEF=0`，bake 目标不构建、配置不报错，宿主对 `bake.start` 回**编码拒绝**
并指名原因。许可姿态：CEF 的 BSD 许可与 Chromium 组件由部署方的 distro 承担，
kit 不重分发、本产品不打包任何 CEF 二进制。

**四个必须知道的点**（都是实测后修正的）：

- 消费方 CMake 工程要 `project(... LANGUAGES C CXX)`：SDK 的 `FindFFmpeg.cmake`
  用 `try_run()` 编译 `.c` 版本探针，只启用 CXX 会配置失败。
- `xmedia::xmedia-kit` 是 in-tree ALIAS，**不在导出集合**；install 模式链接
  唯一导出的 `xmedia::player`（它携带 media/FFmpeg 依赖，不代表本产品使用 Player）。
  而 **transcode 是 opt-in target**（`media/CMakeLists` decision D11）：
  umbrella 不带它，宿主必须显式链接 `xmedia::transcode`，否则 `TranscodeJob`
  链接失败。install 模式该库只安装不导出，用 `find_library` 从 `<prefix>/lib` 解析。
- **B 方案的 include 根**：SDK target 用 `$<BUILD_INTERFACE:${CMAKE_SOURCE_DIR}>`，
  被 `add_subdirectory()` 消费时指向消费方源码目录，`render/gl/gl_export.h` 等全部找不到。
  本工程在 `add_subdirectory` 前用 `include_directories("${XMEDIA_KIT_SOURCE_DIR}")`
  从父作用域补回根路径（不改上游）。
- 顶层 SDK configure 也要 pinned `XMEDIA_FFMPEG_ROOT`，否则 Homebrew 的
  FFmpeg 8 / libavcodec 62 会被 `FindFFmpeg.cmake` 拒绝。

**IDE / 单文件检查**：`clang++ -fsyntax-only render/gl/gl_api.h` 会因相对 SDK 根引用而失败。
走 CMake 或让编辑器读取编译数据库：

```sh
cmake -S /path/to/xmedia-kit -B /path/to/xmedia-kit/build/clangd \
  -DXMEDIA_FFMPEG_ROOT=/path/to/pinned-ffmpeg \
  -DXMEDIA_ENABLE_FFMPEG=ON -DXMEDIA_ENABLE_SDL2=OFF \
  -DXMEDIA_BUILD_TESTS=OFF -DXMEDIA_BUILD_EXAMPLES=OFF \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
```

---

## 七、运行与环境变量

```sh
pnpm install
pnpm run build:xmedia:engine
mediamtx product/xmedia/mediamtx.yml       # 另一个终端
pnpm run host:xmedia                       # http://127.0.0.1:3092
```

无需为引擎路径设任何变量：组合层默认用
`<产品根>/engine/build/xmedia-bridge`（`ctx.appPaths.root`，不依赖 PATH/cwd）。
`XMEDIA_ENGINE_BIN` 可覆盖（测试替身、另一份产物）。

| 变量 | 作用 | 默认 |
|---|---|---|
| `XMEDIA_ENGINE_BIN` | sidecar 可执行/解释器 | `<产品根>/engine/build/xmedia-bridge` |
| `XMEDIA_ENGINE_ARGS` | 逗号分隔的额外 argv | 空 |
| `XMEDIA_ENGINE_TIMEOUT_MS` | 单命令超时 | 30000 |
| `XMEDIA_ENGINE_AUTO_RESTART` / `_MAX_RESTARTS` / `_RESTART_DELAY_MS` | 崩溃监督 | 开 / 3 / 500 |
| `XMEDIA_PUBLISH_BASE` | MediaMTX RTMP 基址 | `rtmp://127.0.0.1:1935` |
| `XMEDIA_WHEP_BASE` | WHEP 基址（浏览器可达） | `http://127.0.0.1:8889` |
| `XMEDIA_HLS_BASE` | HLS 基址（浏览器可达） | `http://127.0.0.1:8888` |
| `XMEDIA_PUBLISH_PATH` | 默认流路径 | `xmedia` |
| `XMEDIA_LIVE_VCODEC` | 实时网络输出的视频编码器（覆盖平台默认） | macOS `h264_videotoolbox` / 其他 `libx264` |
| `XMEDIA_BAKE_BIN` | 烘焙 CLI 可执行（空 = bridge 探测自身同级 `.app`/平铺二进制） | 空 |
| `XMEDIA_BAKE_ROUTE` | 烘焙成片经 `/api/xmedia.bake.<jobId>` 拉取路由对外提供 | 开 |
| `XMEDIA_BUILD_CEF=1` | （仅构建期）同时构建 `xmedia-bake`：需要 kit 的 CEF distro + GLFW | 关 |
| `XMEDIA_STUDIO_PYTHON` / `XMEDIA_STUDIO_SCRIPT` | Studio 服务器解释器 / 入口脚本 | `python3` / `<产品根>/studio/tools/studio.py` |
| `XMEDIA_STUDIO_PORT` | Studio loopback 端口（浏览器直连，宿主不代理） | 8120 |
| `XMEDIA_BAKE_BIN` | 烘焙 CLI（Studio 导出/分镜帧；上游 bake_bin() 首选此变量） | 未设时宿主按平台默认：macOS `engine/build/xmedia-bake.app/Contents/MacOS/xmedia-bake`（CEF 要求从 .app 内启动），Linux `engine/build/xmedia-bake` |
| `XMEDIA_STUDIO_AUTO_START` / `_AUTO_RESTART` / `_MAX_RESTARTS` / `_RESTART_DELAY_MS` | Studio 监督策略 | 开 / 开 / 3 / 500 |
| `XMEDIA_AGENT_CMD` / `XMEDIA_AGENT_NAME` | 自定义 agent CLI（JSON 数组或 shell 串，prompt 作最后一个参数）/ 显示名；未设则自动探测 claude/codebuddy/codex | 空 |
| `XMEDIA_MTX_SERVER_URL` | MediaMTX v3 API 基址（桥接能力；未起时 `mediamtx.*` 如实报错） | `http://127.0.0.1:9997` |
| `XMEDIA_MTX_USERNAME` / `XMEDIA_MTX_PASSWORD` / `XMEDIA_MTX_SERVER_TOKEN` | MediaMTX API 鉴权（auth* 开启时才需要；token 优先于 basic） | 空 |
| `XMEDIA_MTX_SERVER_NAME` / `XMEDIA_MTX_SERVERS_FILE` / `XMEDIA_MTX_TIMEOUT_MS` | 桥的多服务器注册表与超时；serversFile 默认 `<home>/xmedia-mtx-servers.json` | `default` / 空 / 8000 |
| `XMEDIA_MTX_BIN` / `XMEDIA_MTX_CONFIG` | 「启动流服务」按钮用的二进制与配置；空 = 依次探测 `<产品根>/mediamtx`、`~/.local/bin/mediamtx`、`/usr/local/bin/mediamtx`、`/opt/homebrew/bin/mediamtx`（及 PATH）；配置默认 `<产品根>/mediamtx.yml` | 空 |
| `XMEDIA_MTX_AUTO_START` / `XMEDIA_MTX_START_TIMEOUT_MS` | 宿主启动时自动拉起本地 MediaMTX（默认关，避免顶替手工实例）/ 启动后等 API 就绪的时限 | 关 / 10000 |
| `XMEDIA_STRICT_CAPABILITIES=1` | manifest 不实即拒绝启动 | 关 |
| `XMEDIA_READONLY=1` | 拒绝一切 `mutates` 方法 | 关 |
| `XMEDIA_ENGINE_SANDBOX=1` | 启动引擎时加 `--sandbox`（POSIX 资源上限；Linux seccomp / macOS Seatbelt best-effort） | 关 |
| `XMEDIA_TOKEN` / `XMEDIA_LOG_LEVEL` / `PORT` | 令牌 / 日志 / 端口 | 无 / info / 3092 |

---

## 八、验证

```sh
pnpm run typecheck:xmedia
pnpm run verify:xmedia:compose
pnpm run gen:protocol                     # contract.json → engine/src/xmedia_protocol.h
pnpm run verify:protocol                  # 头文件覆盖全部动词、版本一致
pnpm run test:xmedia                      # 15 个用例，无需 C++ 工具链
pnpm run verify:xmedia                    # fake engine 端到端

# 真实 C++ 引擎 + 真实 MediaMTX 全链路（需先启动 mediamtx）
XMEDIA_ENGINE_BIN=$PWD/product/xmedia/engine/build/xmedia-bridge \
XMEDIA_MEDIA=/path/to/clip.mp4 \
XMEDIA_PUBLISH_OUTPUT=rtmp://127.0.0.1:1935/verify \
XMEDIA_MTX_API=http://127.0.0.1:9997 \
  pnpm run verify:xmedia

# （可选，仅 Linux 真实引擎）确认 --sandbox 真正生效
XMEDIA_TEST_SANDBOX=1 XMEDIA_ENGINE_BIN=$PWD/product/xmedia/engine/build/xmedia-bridge \
  pnpm run verify:xmedia
```

`verify:xmedia` 覆盖：health → strict `capabilities.verify` → `api.list` / `tools.list` /
`api.streams`（断言 **`xmedia.frames` 与整条引擎自检面已不存在**）→ 协议契约检查（头文件覆盖全部动词、版本=1）
→ `hello` → viewer URL → `publish.start/status/stop`（含空闲 `status` 与 `jobId` 路由）
→ **监控动词链**（fake：`publish.pause` → `publish.list` 全池快照 → `publish.resume`）→
**真实引擎离线暂停端到端**（`XMEDIA_MEDIA` 存在时：file→file → 暂停 → 进度冻结 → 恢复 → 跑完）
→ `xmedia.metrics` 结构化指标 → **bake 全链**（fake 引擎跑通；真实引擎烘真实页面后
ffprobe 解码断言；无工具链时断言诚实拒绝）→ （有 MediaMTX 时）v3 API 确认 `path.ready` 与轨列表、
**默认无 AAC**、**WHEP 真实 SDP 握手返回 201 + answer** → `events` → 监督状态（含 `sandboxed`）
→ 页面含 `<video>`、不含帧订阅与自检区块、含转码任务监控区。

### 本机实测（2026-11-07，macOS / x86_64）

| 检查 | 结果 |
|---|---|
| `cmake --build` + `ctest` | ✅ 链接 `xmedia::transcode`；`sandbox.cc` / 生成的 `xmedia_protocol.h` 编译通过；线协议冒烟通过 |
| `gen:protocol` / `verify:protocol` | ✅ `contract.json` → `xmedia_protocol.h`（10 动词）；头文件覆盖全部动词、版本=1 |
| **真实烘焙端到端（2026-11-17，XMEDIA_BUILD_CEF=1）** | ✅ `xmedia-bake.app` 组装；真引擎烘真实页面 9.7s（CEF OSR VT 时钟 + h264_videotoolbox 10 帧）→ 成片路由 `200` + `Range 206` → ffprobe 解码断言通过 |
| 真实引擎无烘焙工具链 | ✅ `bake.start` 编码拒绝，detail 指名 `bake binary not found`（诚实降级断言进 verify） |
| 真实 RTMP 推流 → MediaMTX | ✅ `path ready`，`source.type=rtmpConn`，`tracks=["H264"]`，`inboundBytes≈180 KB` |
| **WHEP 真实 SDP 握手** | ✅ `201 Created` + `Location` + 完整 SDP answer |
| WHEP 路径一致性（曾踩坑） | ✅ 同路径返回 201；错路径返回 `no stream is available` |
| AAC 约束 | ✅ 带 AAC → 400；丢音频 → 201，已固化进 verify 断言 |
| **真实 Chrome 像素渲染（headless + CDP）** | ✅ 规范片源 copy：`frames=165 / keyFrames=7 / readyState=4`；`curve.mp4` copy：`frames=0`（黑屏）；改 `h264_videotoolbox`：`frames=200 / keyFrames=18 / 1920×1080` |
| **产品页端到端浏览器验收** | ✅ 点「开始发布」→「观看」，`WHEP 播放中`、`readyState=4`、`currentTime=8.75`、`readers=1`、`outboundBytes≈25MB`、截图有实际画面 |
| 真实 C++ 引擎 `--sandbox` | ✅ Linux seccomp 应用 → `sandboxed:true`；macOS Seatbelt 内联不支持 → 如实 `false`（POSIX 资源上限仍生效），stderr 说明 |
| 任务池（多 `jobId` 并发） | ✅ 两个 `publish.start` 拿到不同 `jobId`，按 `jobId` 路由互不干扰，停止一个不影响另一个 |
| `xmedia.metrics` | ✅ 幂等计数；`jobsStarted/Succeeded/Failed/activeJobs/failureReasons/recent` 结构化返回 |
| `typecheck:xmedia` / `verify:xmedia:compose` | ✅ 全绿 |
| `test:xmedia` | ✅ 19/19（7 世界：正常 / **烘焙控制面** / 无引擎 / 崩溃监督 / 只读 / 沙箱 / 协议契约；含"任务池并发 / 指标幂等 / 空闲 status / 沙箱状态 / 成片路由 200+206 / 取消不留半成品 / 失败注入"） |
| `verify:xmedia` fake + 真实 C++ 各一遍 | ✅ 全部检查通过（含"自检面已移除 / 协议契约一致"逐项断言） |

### 转码任务监控（2026-11-21，本机 arm64，kit `26e96c8` + 协作式 Pause 补丁）

| 检查 | 结果 |
|---|---|
| kit `TranscodeJobTest`（含 `PauseParksThenResumeCompletes` / `CancelWhilePausedReportsCancelled`） | ✅ 16/16；套件内 1 个与本改动无关的环境性失败（`AudioEncoderTest.EveryAvailableEncoderInitializes`：pinned FFmpeg 缺 19 个第三方音频编码器） |
| 真实引擎离线暂停端到端（`XMEDIA_MEDIA`=60s 片源，libx264 重编码） | ✅ progress=9% 时暂停 → `paused:true`、进度与 `elapsedMs` 冻结（107ms 两次采样一致）→ 恢复 → `ok:true` 收口、`elapsedMs` 1854ms（暂停窗口被扣除）、输出文件存在 |
| 真实引擎 `verify:xmedia` 全链 | ✅ XMEDIA OK（含协议 13 动词、监控动词链 fake 断言、诚实拒绝、Studio、页面标记） |
| 浏览器验收（fake 引擎，监控页） | ✅ 新建 2 个并发任务 → 表格两行"运行中" → 暂停 A（黄色"已暂停"徽章、B 不受扰）→ 继续 → 停止（"已取消"徽章）→ 空表单被前端校验拦截；暂停期间耗时不再累计 |
| 顺带修复 | ✅ 真实引擎 `publish.*` 的 `elapsedMs` 恒为 0 的既有 bug（PublishSnapshot 一直没写 `started_ms`，fake 引擎掩盖了它） |

降级语义：引擎二进制不存在时宿主照常启动，调用返回带码
`UNAVAILABLE (-32002)` / `engine.notRunning`。先调 `xmedia.engine.state` 看
`running / pid / restarts / binary`，常见原因是没跑 `build:xmedia:engine` 或路径写错。

> 基座全量 `pnpm test` 在本沙箱有若干与本次改动无关的环境失败（裸 `pnpm`、
> Node 缺 `--permission`、`shm-ring` 计时波动），产品层未触及 `packages/`。

---

## 九、设计决策与边界

1. **不改上游、不进基座**。sidecar 是独立 CMake 工程，通过 SDK 官方的
   `find_package(xmedia-kit)` / `add_subdirectory` 消费；`@mediabase/*` 对 xmedia 一无所知。
   `publish.*` 是产品动词，协议版本 1 不变。
   **消费版本**：kit `main@26e96c8`（2026-11-18 pull，含 HF 对齐烘焙重构、GPU 合成修复、
   Studio 应用）——重建后 bake/bridge 无需产品侧改动即兼容，真机烘焙端到端复验通过。
   2026-11-21 本机 kit 检出更新至 `main@04d6291`（含协作式 Pause/Resume），
   产品引擎已重建并复验（离线暂停端到端 ✅）。
2. **播放交给浏览器**。音频、A/V 同步、seek、硬解、色彩管理、字幕由 `<video>` 与
   MediaMTX 提供，Host 不实现任何帧传输、背压或 pacing；C++ 侧连 Player 都不实例化。
   这是"用最小复杂度换可靠性"。
3. **控制面/媒体面彻底分离**。Host 只发命令、只返回 URL；`ctx.api.route` 有且仅有
   **烘焙成片拉取路由**（`xmedia.bake.<jobId>`，文件存在才注册、表有界）——发布路径仍
   零字节经过 mediabase，也不使用 `EngineClient.readScratch()`。
4. **能力自注册 + 边界校验**。方法、工具、health、manifest 全在 `apply()` 注册；
   参数用 `@mediabase/schema`，引擎 JSON 列显式解析成带码 `ENGINE` 错误。
5. **监督策略留在产品层**。`EngineClient` 只报 `onExit`；重启/退避/秒退判定在能力包，
   `ctx.effect` 保证销毁时杀子进程、清定时器。
6. **零依赖壳 + ESM 插件**。页面是一个**壳**（布局/主题/调用抽屉/插件 loader）
   + `plugins/` 下的原生 ESM 插件，无打包器。**插件契约刻意对齐基座 `UiPanel`**
   （`packages/client/ui` 的 `{id,title,area,order,component}` → 本壳
   `{id,title,area,order,icon,mount(el,ctx)}`），registry 与基座同为响应式——
   `window.xmediaCtx.ui.register()` 运行时注册即上侧栏（对齐基座
   `window.mediabaseCtx` 惯例）。新功能 = `plugins/` 加一个 `.js` +
   `manifest.json` 一行，不改壳。**升级路径**：当插件需要 i18n/theme/跨产品
   复用时迁基座 web shell（`client.yml` roster），契约一一对应，迁移是机械
   翻译。`live.js` 经 `import … from '../whep.js'` 加载 WHEP 客户端——该
   `whep.js` 是仓库级共享模块 `libs/whep/whep.js` 的字节一致镜像，无 hls.js / mse.js。
   HLS 仅作原生支持浏览器的回退。
7. **边界 / 未做**：浏览器端像素渲染已用 headless Chrome + CDP 做过**一次性**真实验收
   （`readyState=4`、`videoWidth=1920`、`readers=1`、截图有画面），但**没有纳入 CI**——
   自动化回归仍只到 WHEP `201 + SDP answer` 与 MediaMTX v3 API；实时预览无音频（见第四节）；
   任务池已破除单 `BUSY` 限制（多个 `TranscodeJob` 以 `jobId` 并发），但仍**不**做多租户隔离、
   配额、长稳 soak、崩溃后播放位置重建；macOS 的 Seatbelt 因废弃 API 不支持内联档案而不生效
   （如实回 `false`，仅 POSIX 资源上限兜底），真正的进程沙箱以 Linux seccomp 为准；
   烘焙子进程**不继承** bridge 沙箱（Chromium 多进程模型与 seccomp/Seatbelt 互斥，CEF 自带
   渲染进程沙箱）——刻意豁免，见 3.2 节。HF Studio 编辑器已作为**第二个 sidecar** 接入
   （3.3 节）：vendored 切片 + 两处机械变换 + 漂移闸门；上游 `xmedia_mcp.py` MCP 门面
   与 `tools/web` 的 Vite 源树不在移植范围（前者与基座 agent/tools 重复，后者是构建期
   源码，产品消费其单文件构建产物 `studio_ui.html`）。
   这些是"内部验收工具"不需要的复杂度，不做。
8. **许可**：xmedia-kit BSD-3-Clause（`media/filters/legacy/` 内算法保留 LGPL-2.1），
   MediaMTX MIT；捆绑 FFmpeg 的链接与分发义务由**产品仓**承担。基座 MIT、不含原生二进制。
9. **MediaMTX 能力已完整并入本产品，不再是独立产品**。原独立流服务台产品的能力包
   与 UI 已全部迁入 xmedia：宿主桥 `@xmedia/host-mtx-bridge`（凭据留宿主侧、CORS 一次
   解决、归一词表、纯控制面无数据路由）由 bundle 的一行 cordis row 挂载，`mediamtx.*`
   方法与工具随宿主就绪。UI 侧四个零依赖 ESM 插件覆盖完整管理台——`stream.js`（推流状态：
   paths/sessions/recordings/playback/metrics + 路径增删 + 踢会话）、`player.js`（录像回放：
   单条 MSE 录制链 + 全链 scrubber，实时观看归 `live.js`）、`sync.js`（≥2 路多窗墙钟对齐回放）、
   `config.js`（全局配置编辑器 + 多服务器注册表）。三个"看"的视图职责互斥：
   `live.js` 实时 WHEP/HLS、`player.js` 单路录像、`sync.js` 多路录像对齐。
   `server` 与 `ui-web` 一行未改；`serversFile` 默认落在本产品 home
   （`.xmedia`），不与其他产品共享注册表。

---

## 十、排错

| 现象 | 检查 |
|---|---|
| `bake.start` 报 `bake binary not found` | 未构建烘焙工具链：`XMEDIA_BUILD_CEF=1 XMEDIA_KIT_SOURCE_DIR=… pnpm run build:xmedia:engine`（需要 CEF distro 与 GLFW）；或用 `XMEDIA_BAKE_BIN` 指向已有产物。烘焙旗标有粘性（换 SDK 源重建自动沿用），`XMEDIA_BUILD_CEF=0` 显式关闭 |
| **烘焙远程 URL 失败 `no first frame in 30s`** | 机器必须**网络可达**该页面（本机实测 `hyperframes.heygen.com` 直连 exit 7 被阻断）。且注意：烘焙输入应是**契约页面**（`data-start/duration` 驱动）；远程 APP 页面（如 Studio 编辑器本体）只会被当作普通网页烘焙其界面。推荐把页面/工程落到本地后走 `file://`。失败时 `bake.status` 的 `error` 现在携带子进程的具体死因 |
| 烘焙失败报 `video encoder: "h264" not in this FFmpeg build` | 用了编解码名当编码器名。宿主默认已按平台注入（macOS `h264_videotoolbox` / 其他 `libx264`）；直跑 CLI 或显式传参时请给**编码器名**（kit 按 `avcodec_find_encoder_by_name` 查找） |
| `bake.status` 停在 failed、`error` 为 `no first frame in 30s` | CEF 冷启动超预算或页面无法加载：先用浏览器/`curl` 确认页面可达；`file://` 页面的**脚本子资源必须内联**（OSR 对相对 file:// 脚本渲染黑屏）；第二次烘焙通常显著变快（CEF 暖缓存） |
| 烘焙产物黑屏/上下颠倒 | 先跑 `data:text` 之外的真实页面样本；上下颠倒说明读回翻转被改动（引擎按"画面方向与浏览器一致"处理行序） |
| 开始发布后立刻失败 | `publish.status` 的 `error`：网络输出缺 `format` 会报 `INVALID_PARAMS`；`SourceOpenFailed: cannot open output` 说明 MediaMTX 没起来或 RTMP 端口不通——在「实时预览」或「推流状态」页点「启动流服务」，状态灯变绿后再开播（也可 `mediamtx.status` / `mediamtx.start` RPC） |
| `no stream is available on path '…'` | **先看 `/v3/paths/list`**：`items` 为空说明推流已结束或还没开始（第四节坑 3），重新「开播」即可；`/api/health` 里 `running:false / done:true` 可确认片源播完。只有推流中仍报错才是 path 不一致（坑 1）或未等首帧。前端会在无活跃流时自动重发一次；片源正常播完后仅在勾选「循环推流」时自动重发 |
| WHEP 连接失败 | 先确认 `mediamtx.yml` 已启动、`webrtc: true`；HLS 回退同样需要活跃流，流结束点 HLS 也无效 |
| `codecs not supported by client` | 流里带了 AAC；用默认的丢音频策略，或显式传 `audioCodec: ''` |
| **信令 201、`readers` 有值，但画面全黑** | 十有八九是 `videoCodec=copy` 遇到长 GOP 片源（第四节坑 4）。看 `publish.status` 的 `videoCodec`；浏览器 `getStats()` 会显示 `packetsReceived>0` 但 `framesDecoded=0 / keyFramesDecoded=0`。改用默认重编码或 `XMEDIA_LIVE_VCODEC`；确认片源有规律 IDR。`ffprobe -show_frames -show_entries frame=key_frame,pict_type` 可数 I 帧 |
| 页面能看到地址但没画面 | 等 1–2 秒让首个关键帧到达 MediaMTX；查 v3 API `/v3/paths/list` 的 `ready` 与 `tracks`；若 `ready` 为真仍黑，按上一条查关键帧 |
| 编码器初始化失败 `video encoder init failed` | 本机 FFmpeg 不含 `libx264`。macOS 用默认 `h264_videotoolbox`，或按目标 FFmpeg build 设 `XMEDIA_LIVE_VCODEC`（如 `h264_vaapi`、`h264_nvenc`） |
| `publish.stop` 后仍显示运行中 | 协作式取消，worker 在下一个包边界退出；轮询 `publish.status` 会收敛 |
| `publish.pause` 后 `status` 仍 `paused:false` | 同为协作式：暂停请求已受理，worker 在下一个包边界才真正挂起；阻塞中的网络读会先读完当前包。轮询会收敛为 `paused:true` |
| 暂停中的任务 `elapsedMs` 不涨 | 预期行为：暂停时长被扣除，耗时只计实际编码时间 |
| 远程浏览器打不开 | WHEP/HLS 基址必须是**浏览器**可达的地址，并放行 8888/8889 端口与 CORS |

---

## 十一、AI Copilot、插件市场与 Cua Driver 桌面控制

### 1. 全局 AI Copilot 抽屉（`⌘K`）
- **免密钥与多源模型**：内置 WorkBuddy/CodeBuddy/OpenCode 本地模型与 CLI 自动扫描（`agent.models.scan`），支持 CLI 后端自动挂载本机 `/mcp` 端点。
- **长期记忆与多会话**：跨会话持久化至宿主磁盘 `~/.xmedia/agent-memory.json` 与会话存储；支持 `/status`、`/recordings`、`/sessions`、`/memory`、`/cua`、`/tools`、`/mcp` 等快捷指令。
- **写操作审批与一键排障**：对 `mutates: true` 工具在执行前弹出审批确认卡（`agent.approve`）；底部控制台出现报错时支持一键发给 AI 自动诊断。

### 2. 插件市场与 DSH 生态适配（`plugins.market.*`）
- **多源索引与安全安装**：兼容 DSH Format 1 社区目录与 npm 实时检索，支持自定义索引源、包详情与 README 预览、许可证展示、静态权限扫描（`fs`/`exec`/`network`/`env`），安装全程强制 `--ignore-scripts`。
- **更新检测与一键升级**：支持 `plugins.market.checkUpdates` / `plugins.market.upgrade`（保留启用状态并自动热重载）。
- **后端工具与路由桥接**：`DshToolAdapter` 自动将 DSH 插件工具注册到 `ctx.tools`（同步暴露给 AI Copilot 与 `/mcp`），并将插件 `webServer` 路由与 `/api/plugins.assets/<pkg>/*` 静态媒体资源安全代理到宿主 HTTP 服务。
- **按需懒加载 React 18 前端渲染器**：`dsh-client.ts` 仅在启用含 `dsh.client` 的插件时动态加载官方 React 18（`react-dom/client`）与 `ErrorBoundary`，完整支持 `shell.overlay`、`conversation.input.right` 与 `settings.section`（在「已安装 → ⚙ 插件配置」弹窗中按需挂载）。

### 3. Cua Driver 桌面控制桥接（`cua.*`）
- **按需 stdio MCP 桥接**：通过 `cua-driver mcp` 接入本机桌面控制能力，自动探测二进制路径（支持 `XMEDIA_CUA_BIN` / `CUA_DRIVER_BIN` / `~/.local/bin` / Homebrew / `PATH`），将工具挂载为 `cua.<name>`。
- **读写分级审批**：`list_apps`、`screenshot`、`get_*` 等只读工具标记 `mutates: false`；`click`、`type`、`launch` 等交互修改动作标记 `mutates: true`，默认触发 Copilot 写操作审批确认卡。
- **截图内联预览与自动重连**：Copilot 自动提取 MCP 图像载荷并支持点击灯箱放大（同时对传回纯文本模型的 base64 做裁剪脱敏）；支持在插件市场卡片开启「启动宿主时自动连接」与「异常退出指数退避自动重连」（持久化于 `~/.xmedia/cua-bridge.json`），并提供一键桌面快捷场景与 `/cua` 指令。

