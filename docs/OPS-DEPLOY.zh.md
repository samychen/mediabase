# Mediabase / XMedia 运维监控（ops-core & ops-agent）部署指南

本文档说明如何在单机、局域网多节点及跨机房生产环境中部署基础框架运维网关 `@mediabase/ops-core` 与被管节点守护进程 `@mediabase/ops-agent`（含 XMedia 音视频硬件与 MediaMTX 探针版），并通过 Web 控制台完成节点观测、告警、受控远程终端与 AI 根因诊断。

## 1. 架构概览

运维子系统采用**控制面（`ops-core`）+ 被管节点（`ops-agent`）**的星型长连接架构：

- **控制面（`ops-core`）**：随 Mediabase / XMedia Host 进程内置启动（默认关闭，通过环境变量开启），监听 TCP/TLS 网关端口（默认 `9443`），负责节点鉴权、心跳保活、指标汇总、阈值告警、受控远程终端转发、操作审计与 Web 控制台 RPC 接口。
- **被管节点（`ops-agent`）**：运行在需要纳管的服务器或工作站（macOS / Linux）上，**主动向控制面发起出站长连接**。只要被管节点能够访问控制面的 `9443` 端口，即可跨机器、跨网段集中纳管，无需在被管节点开放入站端口。
- **Web 控制台**：通过 Host 提供的 Web 页面（XMedia 默认 `http://<控制面地址>:3092/#ops`，基础框架默认 `http://<控制面地址>:3088/#ops`）实时查看所有在线节点、指标、告警与审计记录。

## 2. 控制面宿主（ops-core）部署

### 2.1 前置要求

- Node.js 20 及以上版本
- pnpm（源码运行或打包构建时）
- 跨服务器纳管时，控制面主机防火墙需放行运维网关端口（默认 `9443/TCP`）

### 2.2 源码方式启动（开发 / 本机验证）

在仓库根目录启动 XMedia Host 并开启运维网关：

```bash
# 本机单节点验证（仅监听 127.0.0.1）
XMEDIA_OPS_ENABLED=1 \
XMEDIA_OPS_HOST=127.0.0.1 \
XMEDIA_OPS_PORT=9443 \
XMEDIA_OPS_TOKENS="<共享令牌>" \
pnpm run host:xmedia
```

若需接收其他服务器的节点接入，将 `XMEDIA_OPS_HOST` 设为 `0.0.0.0`（或控制面内网 IP）：

```bash
XMEDIA_OPS_ENABLED=1 \
XMEDIA_OPS_HOST=0.0.0.0 \
XMEDIA_OPS_PORT=9443 \
XMEDIA_OPS_TOKENS="<共享令牌1>,<共享令牌2>" \
pnpm run host:xmedia
```

> 说明：若使用基础框架（非 XMedia）启动 Host，将上述环境变量前缀 `XMEDIA_` 替换为 `MEDIABASE_` 即可。

### 2.3 生产单文件打包运行

在构建机执行打包命令生成单文件产物：

```bash
pnpm run build:host
```

构建完成后会在 `build/` 目录产出：

- `build/xmedia-host.cjs`（XMedia 控制面宿主）
- `build/host.cjs`（基础框架控制面宿主）
- `build/xmedia-ops-agent.cjs`（XMedia 被管节点代理，可独立分发到任意目标机器）
- `build/plugins.json` 与 `build/plugins/*.cjs`

在控制面服务器使用 Node.js 直接运行 `build/xmedia-host.cjs` 并注入相同环境变量即可。

### 2.4 Docker Compose 部署

项目根目录的 `docker-compose.yml` 默认暴露了 Web 端口 `3088:3088`。如需在容器中开启 `ops-core`，在 `services.host` 下增加端口映射与环境变量：

```yaml
services:
  host:
    ports:
      - "3088:3088"
      - "9443:9443"
    environment:
      MEDIABASE_OPS_ENABLED: "1"
      MEDIABASE_OPS_HOST: "0.0.0.0"
      MEDIABASE_OPS_PORT: "9443"
      MEDIABASE_OPS_TOKENS: "<共享令牌>"
```

若启用 TLS，将证书目录以只读卷挂载到容器内，并配置对应的证书路径环境变量。

### 2.5 控制面环境变量参考

以 XMedia 为例（基础框架将前缀 `XMEDIA_` 替换为 `MEDIABASE_`）：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `XMEDIA_OPS_ENABLED` | `0` | 设为 `1` 或 `true` 启用 `ops-core` 网关 |
| `XMEDIA_OPS_HOST` | `127.0.0.1` | 监听地址；跨服务器接入需设为 `0.0.0.0` 或内网 IP |
| `XMEDIA_OPS_PORT` | `9443` | 运维网关监听端口 |
| `XMEDIA_OPS_TOKENS` | 空 | 允许接入的节点令牌，多个用英文逗号分隔 |
| `XMEDIA_OPS_TLS_CERT` | 空 | 服务端 TLS 证书路径（PEM） |
| `XMEDIA_OPS_TLS_KEY` | 空 | 服务端 TLS 私钥路径（PEM） |
| `XMEDIA_OPS_TLS_CA` | 空 | 校验客户端证书的 CA 证书路径（mTLS 时必填） |
| `XMEDIA_OPS_REQUIRE_MTLS` | `0` | 设为 `1` 强制校验客户端证书 |
| `XMEDIA_OPS_ALLOWED_FINGERPRINTS` | 空 | 允许的客户端证书 SHA-256 指纹白名单（逗号分隔） |
| `XMEDIA_OPS_HEARTBEAT_MS` | `15000` | 控制面心跳间隔（毫秒） |
| `XMEDIA_OPS_HEARTBEAT_TIMEOUT_MS` | `45000` | 节点心跳超时判定时间（毫秒） |

## 3. 被管节点（ops-agent）部署

### 3.1 单机源码启动（开发 / 验证）

控制面就绪后，在被管节点执行：

```bash
OPS_SERVER_HOST=127.0.0.1 \
OPS_SERVER_PORT=9443 \
OPS_TOKEN="<共享令牌>" \
OPS_NODE_ID=mac-local \
pnpm run ops:xmedia
```

### 3.2 跨服务器 / 多节点部署（单文件分发）

无需在被管服务器上安装完整源码或 pnpm。将构建产物 `build/xmedia-ops-agent.cjs` 分发至目标服务器（仅需 Node.js 20+），为每台机器指定唯一的 `OPS_NODE_ID`：

```bash
# 服务器 A（转码节点）
OPS_SERVER_HOST=<控制面IP或域名> \
OPS_SERVER_PORT=9443 \
OPS_TOKEN="<共享令牌>" \
OPS_NODE_ID=transcode-node-01 \
node xmedia-ops-agent.cjs

# 服务器 B（推流节点）
OPS_SERVER_HOST=<控制面IP或域名> \
OPS_SERVER_PORT=9443 \
OPS_TOKEN="<共享令牌>" \
OPS_NODE_ID=ingest-node-02 \
node xmedia-ops-agent.cjs
```

Linux 发布包也可通过 `node product/xmedia/scripts/package-linux.mjs` 一键打入 `runtime/ops-agent.cjs`、`ops/xmedia-ops-agent.service` 与 `ops/ops-agent.env.example`。

### 3.3 被管节点环境变量与 CLI 参数

CLI 参数优先级高于环境变量：

| 环境变量 | CLI 参数 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `OPS_SERVER_HOST` | `--server-host` | `127.0.0.1` | 控制面地址（IP 或域名） |
| `OPS_SERVER_PORT` | `--server-port` | `9443` | 控制面端口 |
| `OPS_TOKEN` | `--token` | 空 | 与控制面 `*_OPS_TOKENS` 匹配的认证令牌 |
| `OPS_NODE_ID` | `--node-id` | 本机主机名 | 节点唯一标识（多机部署请确保不重复） |
| `OPS_TLS` | — | `0` | 设为 `1` 或 `true` 启用 TLS 连接 |
| `OPS_TLS_CA` | — | 空 | 信任的 CA 证书路径（自签名证书场景） |
| `OPS_TLS_CERT` | — | 空 | 客户端证书路径（mTLS 场景） |
| `OPS_TLS_KEY` | — | 空 | 客户端私钥路径（mTLS 场景） |
| `OPS_TLS_INSECURE` | — | `0` | 设为 `1` 跳过证书校验（仅限内网调试，生产禁开） |
| `OPS_METRICS` | — | `1` | 设为 `0` 关闭周期指标上报 |
| `OPS_METRICS_INTERVAL_MS` | — | `5000` | 指标上报周期（毫秒） |
| `XMEDIA_MTX_API_BASE` | `--mtx-api` | `http://127.0.0.1:9997` | MediaMTX 控制 API 地址 |
| `XMEDIA_OPS_REQUIRE_HWACCEL` | — | `0` | 设为 `1` 时若无可用硬件加速则探针标记异常 |

### 3.4 内置采集与 XMedia 探针说明

- **主机与硬件全量指标**：自动上报 CPU、Load Average、多分区磁盘使用率、网卡收发速率与累计流量、磁盘读写 I/O、TCP 连接状态、GPU 算力/显存/温度/编解码器占用、Top-N 进程榜、本机监听端口、Docker 容器状态与系统服务（`systemd` / `launchd`）状态。其中 macOS 节点基于 `vm_stat` 统计真实已用内存（`active + wired + compressor`），避免将可回收文件缓存计为内存占用。
- **`xmedia-media` 探针**：定期检查本机 MediaMTX `/v3/paths/list` 存活状态、活跃推流路数、拉流读者数、每路流明细与收发字节，以及硬件编解码能力（VideoToolbox / NVENC / VAAPI / QSV）。
- **`xmedia-procs` 探针**：巡检 `xmedia-bridge`、`mediamtx`、`ffmpeg`、`xmedia-composer`、`xmedia-bake` 等核心音视频进程运行状态。
- **多路复用通道**：内置 `terminal`（受控远程终端，支持工作目录跟踪与多节点并发）、`fs`（安全受控远程目录浏览、UTF-8 预览与 Base64 下载，内置敏感路径黑名单）、`ota`（带 SHA-256 校验与自动回滚的在线原子更新）、`logs`（安全受控日志尾部查看）与 `portfwd`（端口转发）通道处理器。

## 4. TLS 与双向认证（mTLS）

跨机房或公网接入时，建议务必启用 TLS（或 mTLS）：

1. **控制面开启 TLS**：配置 `XMEDIA_OPS_TLS_CERT` 与 `XMEDIA_OPS_TLS_KEY`。
2. **被管节点开启 TLS**：设置 `OPS_TLS=1`，若使用内部私有 CA 签发证书，额外配置 `OPS_TLS_CA` 指向 CA 证书文件。
3. **升级为 mTLS**：控制面设置 `XMEDIA_OPS_REQUIRE_MTLS=1` 并指定 `XMEDIA_OPS_TLS_CA`（可选 `XMEDIA_OPS_ALLOWED_FINGERPRINTS` 绑定客户端证书指纹）；被管节点补充 `OPS_TLS_CERT` 与 `OPS_TLS_KEY`。

## 5. 系统服务托管与后台常驻

`ops-agent` 内置服务清单生成与安装能力，支持 Linux systemd 与 macOS launchd：

```bash
# 预览 Linux systemd unit 配置
node build/xmedia-ops-agent.cjs --print-systemd \
  --server-host <控制面地址> \
  --server-port 9443 \
  --node-id transcode-node-01 \
  --token "<共享令牌>"

# 预览 macOS launchd plist 配置
node build/xmedia-ops-agent.cjs --print-launchd \
  --server-host <控制面地址> \
  --server-port 9443 \
  --node-id mac-studio-01 \
  --token "<共享令牌>"

# 预览环境变量模板文件
node build/xmedia-ops-agent.cjs --print-env

# 将服务清单与环境模板输出到指定目录
node build/xmedia-ops-agent.cjs --install-service ./ops-service-out \
  --server-host <控制面地址> \
  --node-id transcode-node-01
```

可选自定义参数：`--service-name`（systemd 服务名）、`--launchd-label`（launchd 标签）、`--node-bin`（Node.js 可执行路径）、`--agent-entry`（代理入口文件路径）。生成后按操作系统常规方式交由 systemd 或 launchd 托管即可实现开机自启与异常拉起。

## 6. Web 控制台与安全策略

1. 浏览器访问 `http://<控制面地址>:3092/#ops`（基础框架为 `:3088/#ops`）。
2. **节点分组、离线保留与在线 OTA**：支持按标签（`key=value`）与在线/离线状态筛选节点、在线编辑节点标签（`ops.nodes.setLabels`）、保留历史离线节点并支持手动移除（`ops.nodes.forget`），以及在卡片内直接触发带 SHA-256 校验与回滚保护的在线 OTA 更新（`ops.nodes.ota`）。
3. **概览、多时间窗口趋势与 Prometheus 导出**：支持 `15m / 1h / 6h / 24h` 时间窗口降采样查询（`ops.metrics.history`），时序快照自动持久化至 `~/.mediabase/ops-metrics-snapshot.json`；支持一键导出标准 Prometheus 0.0.4 格式指标（`ops.metrics.prometheus`）。
4. **进程、端口、容器与服务**：支持按 CPU/内存排序的 Top-N 进程榜、监听端口表、Docker 容器与 `systemd`/`launchd` 服务状态巡检。
5. **远程文件浏览**：受敏感路径黑名单保护的远程目录浏览、UTF-8 文本预览与文件下载（`ops.fs.list` / `ops.fs.read`），所有读取操作均记录审计日志。
6. **多节点批量执行与定时维护作业**：支持勾选多个在线节点并发执行受控命令（`ops.terminal.batch`），以及创建持久化定时维护作业与可复用 Playbook（`ops.jobs.*`），失败时自动触发告警。
7. **拨测与实时日志**：内置 HTTP(S) / TCP / SSL 证书到期拨测引擎，以及受路径/unit 校验保护的远程日志尾部查看（`ops.logs.tail`）。
8. **告警中心、维护静默期与多渠道通知**：支持自定义指标规则、维护静默窗口（`ops.alerts.silences.*`，窗口内抑制 Webhook 推送）以及飞书、钉钉、企业微信、Slack 与通用 Webhook 渠道；全部配置自动持久化至 `~/.mediabase/ops-state.json`。
9. **状态化远程终端与全局 AI 健康巡检**：
   - 远程命令执行受 `CommandPolicy` 高危拦截保护，支持 `cd` 工作目录跟踪与命令历史，全部操作写入 `OpsAuditLog`。
   - 支持一键生成全集群健康巡检报告（`ops.inspect.report`，含 0–100 健康评分、A–F 等级、风险项与整改建议），并可直接交由 AI Copilot 进行深度排查。

## 7. 常见问题排查

- **Web 控制台提示 `method not found: ops.status`**：控制面未启用运维模块，确认启动 Host 时已传入 `XMEDIA_OPS_ENABLED=1`（或 `MEDIABASE_OPS_ENABLED=1`），且已重启旧的 Host 进程。
- **节点日志报错 `connect ECONNREFUSED`**：检查控制面是否已启动、监听端口是否一致；跨机器部署时确认控制面 `XMEDIA_OPS_HOST` 已改为 `0.0.0.0` 而非 `127.0.0.1`，且防火墙已放行 `9443/TCP`。
- **节点连上后被立即断开**：检查两端令牌（`OPS_TOKEN` 与 `XMEDIA_OPS_TOKENS`）是否完全一致，以及 TLS / mTLS 开关和证书配置是否匹配。
- **多个节点互相顶掉或覆盖**：确认每台机器配置了不同的 `OPS_NODE_ID`。
- **XMedia 探针显示 MediaMTX 离线**：确认本机 MediaMTX API 已启用，且 `XMEDIA_MTX_API_BASE` 指向正确的地址与端口（默认 `http://127.0.0.1:9997`）。
