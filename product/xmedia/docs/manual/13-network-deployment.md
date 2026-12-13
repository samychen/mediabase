---
id: 13-network-deployment
title: 局域网多机协同与公网生产部署
part: 第四部分 · 实战 SOP、速查参考与故障排错
order: 13
badge: 运维部署
readTime: 8 分钟
summary: 详解 xMedia 与 MediaMTX 的跨机器局域网协同配置、多节点服务器注册，以及面向公网云主机的生产级加固配置（鉴权、HTTPS、WebRTC NAT 穿透与 SRT 回传）。
---

# 局域网多机协同与公网生产部署

xMedia 默认采用**控制面与音视频数据面分离**的架构：浏览器与 xMedia Host（`:3092`）负责信令控制，底层音视频流由开源实时流媒体服务器 **MediaMTX** 统一承接转发。因此，你可以将系统从“单机开播”平滑扩展到**局域网多机协同**，乃至**公网云主机远程制播**。

## 一、局域网多机协同部署

适合场景：主机 A 运行 xMedia Host + MediaMTX，主机 B 的导播或回放员通过浏览器访问主机 A 协同操作，同时多台现场摄影机编码器或手机通过局域网向主机 A 推流。

### 1. 启动 Host 时指定局域网可达地址
默认配置下，MediaMTX 的 `mediamtx.yml` 已经监听了全网卡端口。你只需在启动 xMedia Host 时，通过以下 3 个环境变量把**浏览器可达的宿主机局域网地址**告知前端：

| 环境变量 | 作用 | 配置格式示例 |
| :--- | :--- | :--- |
| **`XMEDIA_PUBLISH_BASE`** | 引擎与外部编码器的推流基址 | 协议 `rtmp`，端口 `1935`，指向宿主机局域网地址 |
| **`XMEDIA_WHEP_BASE`** | 浏览器低延迟 WHEP 观看基址 | 协议 `http`（公网用 `https`），端口 `8889` |
| **`XMEDIA_HLS_BASE`** | 浏览器 HLS 回退观看基址 | 协议 `http`（公网用 `https`），端口 `8888` |

随后，局域网内其他电脑直接在浏览器访问宿主机的 `:3092` 端口即可使用导播台、慢动作回放台与录像检索台。

### 2. 多台 MediaMTX 节点纳管
如果你有主/备两台流媒体服务器，可在 **系统与扩展 → 配置与引擎 → 服务器注册表** 中点击 **「注册」** 录入多个节点的名称与地址，随时在下拉框中一键切换当前管理的流服务节点。

### 3. 局域网宿主机防火墙放行清单
- **TCP**：`3092`（Web 控制台）、`1935`（RTMP）、`8889`（WHEP 信令）、`8888`（HLS）、`9996`（录像回放）
- **UDP**：`8189`（WebRTC 媒体传输默认端口）、`8890`（SRT 抗丢包回传）

## 二、公网云主机生产部署指南

:::danger 切勿将默认开发配置直接暴露公网
仓库默认的 `product/xmedia/mediamtx.yml` 是本机测试配置，匿名用户 `any` 拥有 `api` 与 `publish` 权限且无 TLS 加密。公网部署**必须使用生产模板** `product/xmedia/mediamtx.prod.yml` 并完成以下加固。
:::

### 1. 生产模板 `mediamtx.prod.yml` 核心加固项
1. **管理口仅限私网**：`apiAddress`（`:9997`）与 `metricsAddress`（`:9998`）绑定为本机回环监听，严禁向公网开放。
2. **三角色最小权限鉴权**：
   - `admin`：仅限本机或内网网段，拥有完整管理与 API 权限。
   - `publisher`：启用强口令认证，仅允许推流（`publish`）。
   - `viewer`：只读权限（`read` + `playback`）。
3. **WebRTC 公网 NAT 穿透（核心防黑屏）**：
   - 在云服务器（位于 NAT 后）必须配置 **`webrtcAdditionalHosts`** 为公网域名或弹性 IP，否则公网浏览器收到的 ICE 候选是内网地址，WHEP 播放会黑屏超时。
   - 云厂商安全组务必同时放行 **`8189/UDP`** 与 **`8189/TCP`**；若观众端处于封锁 UDP 的严格企业内网，可在 `webrtcICEServers2` 中配置自建 TURN 中继（如 `coturn`）。
4. **全链路 HTTPS / TLS 加密**：为 WHEP (`:8889`)、HLS (`:8888`) 与录像回放 (`:9996`) 挂载有效 SSL 证书，并将 `XMEDIA_WHEP_BASE` / `XMEDIA_HLS_BASE` 切换为 `https` 域名。
5. **公网远端推流优先走 SRT**：跨公网复杂链路下，优先使用 **SRT (`:8890/UDP`)** 替代明文 RTMP 以获得 ARQ 抗丢包能力，并在前置 Nginx `stream` 层配合 `limit_conn` 防止带宽被打满。

### 2. 公网上线前安全核查单

:::checklist prod-security
- 已复制并使用 `product/xmedia/mediamtx.prod.yml`，替换全部账号口令、域名与 TLS 证书路径占位符
- 已确认云服务器安全组 **拒绝公网访问 `9997` (API) 与 `9998` (Metrics)**
- 已配置 **`webrtcAdditionalHosts`** 为公网域名或弹性 IP，并在安全组放行 **`8189/UDP`** 与 **`8189/TCP`**
- 已为 WHEP (`:8889`)、HLS (`:8888`) 与 Web 控制台配置有效 HTTPS 证书
- 已使用公网 4G/5G 手机流量实测 **SRT 推流 → WHEP 观看 → HLS 回退** 全链路通畅
:::
