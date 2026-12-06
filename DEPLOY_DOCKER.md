# mediabase 部署与 CI/CD 团队手册

> 版本: v1.0 · 更新: 2026-12-06 · 适用: Docker Compose 部署

---

## 上线检查表（打印版）

> 上线前逐项确认，点击方框勾选。打印本页勾选即可。

- [ ] **1. SSL 证书** — 证书挂载到 `/etc/nginx/certs/`，改 `nginx.conf` 启用 443 ｜ 结论：<select><option value="">请选择</option><option value="Pass">Pass</option><option value="Fail">Fail</option></select>
- [ ] **2. MediaMTX 认证** — `mediamtx.yml` 加 `rtmpAuth` / `hlsAuth` / `webrtcAuth` ｜ 结论：<select><option value="">请选择</option><option value="Pass">Pass</option><option value="Fail">Fail</option></select>
- [ ] **3. Host Token** — 设置 `MEDIABASE_TOKEN` 保护 API / RPC ｜ 结论：<select><option value="">请选择</option><option value="Pass">Pass</option><option value="Fail">Fail</option></select>
- [ ] **4. 访问控制** — Nginx `/media/api/` 仅限内网访问 ｜ 结论：<select><option value="">请选择</option><option value="Pass">Pass</option><option value="Fail">Fail</option></select>
- [ ] **5. 日志轮转** — 已配置 `max-size: 10m, max-file: 3` ｜ 结论：<select><option value="">请选择</option><option value="Pass">Pass</option><option value="Fail">Fail</option></select>
- [ ] **6. 监控告警** — 覆盖 `/health`、`/studio/api/projects`、`/api/health` ｜ 结论：<select><option value="">请选择</option><option value="Pass">Pass</option><option value="Fail">Fail</option></select>
- [ ] **7. 定期备份** — `studio-projects` 和 `host-data` 卷 ｜ 结论：<select><option value="">请选择</option><option value="Pass">Pass</option><option value="Fail">Fail</option></select>
- [ ] **8. 灾难恢复** — 演练一次数据恢复流程 ｜ 结论：<select><option value="">请选择</option><option value="Pass">Pass</option><option value="Fail">Fail</option></select>

---

## 目录

1. [快速开始](#1-快速开始)
2. [架构总览](#2-架构总览)
3. [服务详情](#3-服务详情)
4. [CI/CD 流水线](#4-cicd-流水线)
5. [常用运维操作](#5-常用运维操作)
6. [生产部署清单](#6-生产部署清单)
7. [故障排查](#7-故障排查)

---

## 1. 快速开始

### 1.1 前置条件

| 依赖 | 版本 | 说明 |
|------|------|------|
| Docker | ≥ 24.0 | 容器运行时 |
| Docker Compose | ≥ 2.20 | 编排工具 |
| xmedia-kit | Linux 二进制 | Studio 导出引擎（见 1.2） |
| Playwright Chromium | 自动安装 | iframe 场景导出 |

### 1.2 构建 xmedia-kit 引擎

Studio 导出功能依赖 xmedia-bake，必须先准备 Linux 版引擎：

```bash
# 方式 A: Linux 环境直接构建
./scripts/build-xmedia-kit.sh
# 产物: xmedia-kit-linux/ (bin/, lib/, include/)

# 方式 B: Docker 容器构建（macOS 推荐）
docker run --rm -v $(pwd):/src ubuntu:24.04 /src/scripts/build-xmedia-kit.sh

# 方式 C: GitHub Actions 自动构建（推送代码后自动产出 artifact）
```

> ⚠️ macOS 无法直接编译 Linux 二进制，必须使用方式 B 或 C。

### 1.3 启动全栈

```bash
# 生产模式（预构建镜像）
docker compose up -d

# 开发模式（热重载源码，修改代码即时生效）
docker compose -f docker-compose.yml -f docker-compose.override.yml up -d
```

### 1.4 访问入口

| 入口 | 地址 | 用途 |
|------|------|------|
| **统一入口** | http://localhost/ | Nginx 反向代理，所有请求从这里进 |
| Studio UI | http://localhost/studio/ | 项目管理、可视化编辑、导出 |
| Host UI | http://localhost/ | Web 界面、REST API、WebSocket RPC |
| HLS 回放 | http://localhost/media/hls/ | 原生 HLS 拉流 |
| WHEP 低延迟 | http://localhost/media/whep/ | WebRTC 低延迟拉流 |
| RTMP 推流 | rtmp://localhost/live/stream | 推流入口（端口 1935） |

### 1.5 健康检查

```bash
curl http://localhost/health              # Nginx
curl http://localhost/api/health          # Host
curl http://localhost/studio/api/projects # Studio
```

---

## 2. 架构总览

```
                    ┌─────────────────┐
                    │   用户浏览器     │
                    └────────┬────────┘
                             │ HTTP / WS
                             ▼
                    ┌─────────────────┐
                    │   Nginx :80     │  ◄── 反向代理 · SSL 终结 · RTMP TCP 代理
                    └────────┬────────┘
           ┌────────────────┼────────────────┐
           ▼                ▼                ▼
  ┌────────────────┐ ┌──────────────┐ ┌──────────────┐
  │  Studio :8120  │ │  Host :3088  │ │  MediaMTX    │
  │ 预览/编辑/导出 │ │ UI / API/RPC │ │ 1935/8888/89 │
  └───────┬────────┘ └──────┬───────┘ └──────┬───────┘
          │                 │                │
          └─────────────────┴────────────────┘
                            │
                   ┌──────────────┐
                   │  共享存储卷   │
                   │  projects/   │
                   │  recordings/ │
                   └──────────────┘
```

**请求流转**:
- 浏览器 → Nginx(:80) → 按路径分发到 Studio / Host / MediaMTX
- `/studio/*` → Studio:8120（项目管理、编辑器、导出）
- `/api/*`, `/rpc`(WS) → Host:3088（数据面、RPC、MCP）
- `/media/*` → MediaMTX（HLS / WHEP / RTMP）
- RTMP 推流直连 Nginx(:1935) → TCP 透传 MediaMTX

---

## 3. 服务详情

### 3.1 MediaMTX

| 项目 | 说明 |
|------|------|
| 镜像 | `bluenviron/mediamtx:v1.12.0` |
| 配置 | `product/xmedia/mediamtx.yml` |
| 录制存储 | `mediamtx-recordings` 卷 → `/recordings` |
| 内部 API | 9997（仅容器内网访问） |
| 健康检查 | `mediamtx --version` |

### 3.2 Studio

| 项目 | 说明 |
|------|------|
| 镜像 | 自构建（`Dockerfile.studio`） |
| 引擎依赖 | xmedia-kit-linux（导出时调用 xmedia-bake） |
| 浏览器依赖 | Playwright Chromium（iframe 场景导出） |
| 项目存储 | `studio-projects` 卷 → `/data/projects` |
| 缩略图缓存 | `studio-thumbs` 卷 → `/data/thumbs` |
| 绑定地址 | `XMEDIA_STUDIO_BIND_HOST=0.0.0.0`（Docker 环境） |
| 健康检查 | `curl http://localhost:8120/api/projects` |

### 3.3 Host

| 项目 | 说明 |
|------|------|
| 镜像 | 自构建（`Dockerfile.host`） |
| 预打包产物 | `build/host.cjs` + `build/plugins/` + `build/plugins.json` |
| 配置 | 环境变量 `MEDIABASE_*` |
| 数据存储 | `host-data` 卷 → `/data/mediabase` |
| 绑定地址 | `HOST=0.0.0.0`（Docker 环境） |
| 健康检查 | `curl http://localhost:3088/api/health` |

### 3.4 Nginx

| 项目 | 说明 |
|------|------|
| 镜像 | `nginx:1.27-alpine` |
| 配置 | `nginx.conf` |
| 日志 | `nginx-logs` 卷 → `/var/log/nginx` |
| 支持 | HTTP/WS 反向代理、RTMP TCP 透传（stream 模块） |
| 健康检查 | `wget http://localhost/health` |

---

## 4. CI/CD 流水线

`.github/workflows/docker.yml` 在每次 push / PR / tag 时自动触发，共 6 个阶段：

```
  ┌─────────────────────────────────────────────┐
  │           代码触发 (push / PR / tag)         │
  └──────────────────────┬──────────────────────┘
                         ▼
  ┌─────────────────────────────────────────────┐
  │  build-engine                               │
  │  Ubuntu 编译 xmedia-kit → 上传 artifact      │
  └──────┬──────────────┬──────────────┬────────┘
         ▼              ▼              ▼
  ┌────────────┐ ┌────────────┐ ┌──────────────┐
  │build-studio│ │ build-host │ │build-xmedia- │
  │Studio 镜像 │ │Host 镜像   │ │bake 镜像     │
  │→ GHCR      │ │→ GHCR      │ │              │
  └──────┬─────┘ └─────┬──────┘ └──────┬───────┘
         └─────────────┴───────────────┘
                       ▼
  ┌─────────────────────────────────────────────┐
  │  integration-test                           │
  │  拉取镜像 → docker compose up → 冒烟测试 API │
  └──────────────────────┬──────────────────────┘
                         ▼
  ┌─────────────────────────────────────────────┐
  │  deploy                                     │
  │  tag 推送或手动触发 → staging / production   │
  └─────────────────────────────────────────────┘
```

### 各阶段说明

| 阶段 | 触发条件 | 产出 |
|------|----------|------|
| **build-engine** | 自动 | xmedia-kit Linux artifact |
| **build-studio** | build-engine 完成后 | `ghcr.io/<owner>/mediabase/studio:<tag>` |
| **build-host** | build-engine 完成后（可并行） | `ghcr.io/<owner>/mediabase/host:<tag>` |
| **build-xmedia-bake** | build-engine 完成后（可并行） | `ghcr.io/<owner>/mediabase/xmedia-bake:<tag>` |
| **integration-test** | 三个构建全部完成 | 测试报告 |
| **deploy** | tag 推送或手动 | 部署到目标环境 |

### 镜像地址

```
ghcr.io/<owner>/mediabase/studio:<tag>
ghcr.io/<owner>/mediabase/host:<tag>
ghcr.io/<owner>/mediabase/xmedia-bake:<tag>
```

---

## 5. 常用运维操作

### 5.1 查看日志

```bash
docker compose logs -f               # 全部服务
docker compose logs -f studio        # 单个服务
docker compose logs -f host
docker compose logs --tail=50 nginx  # 最近 50 行
```

### 5.2 重启 / 重建

```bash
docker compose restart studio        # 重启（不重建）
docker compose up -d --build studio  # 重建并启动
docker compose up -d --force-recreate host  # 强制重建容器
```

### 5.3 进入容器调试

```bash
docker compose exec studio bash
docker compose exec host sh
docker compose exec mediamtx sh
```

### 5.4 数据备份与恢复

```bash
# 备份 Studio 项目数据
docker run --rm -v mediabase_studio-projects:/data -v $(pwd):/backup \
  alpine tar czf /backup/projects-backup.tar.gz -C /data .

# 恢复
docker run --rm -v mediabase_studio-projects:/data -v $(pwd):/backup \
  alpine tar xzf /backup/projects-backup.tar.gz -C /data
```

### 5.5 完全清理

```bash
docker compose down -v    # 删除容器、网络、卷（⚠️ 数据丢失）
docker system prune -a    # 清理未使用的镜像
```

---

## 6. 生产部署清单

上线前逐项确认：

- [ ] **SSL 证书**: 挂载到 `/etc/nginx/certs/`，修改 `nginx.conf` 启用 443
- [ ] **MediaMTX 认证**: `mediamtx.yml` 添加 `rtmpAuth` / `hlsAuth` / `webrtcAuth`
- [ ] **Host Token**: 设置 `MEDIABASE_TOKEN` 保护 API / RPC
- [ ] **访问控制**: Nginx `/media/api/` 仅限内网访问
- [ ] **日志轮转**: 已配置 `max-size: 10m, max-file: 3`
- [ ] **监控告警**: 健康检查端点 `/health`、`/studio/api/projects`、`/api/health`
- [ ] **定期备份**: `studio-projects` 和 `host-data` 卷
- [ ] **灾难恢复**: 演练数据恢复流程

---

## 7. 故障排查

### 7.1 Studio 导出失败

```bash
# 检查引擎是否存在
docker compose exec studio ls -la /app/xmedia-kit-linux/bin/

# 检查 Playwright
docker compose exec studio playwright --version

# 查看详细日志
docker compose logs studio
```

### 7.2 Host 无法连接 MediaMTX

```bash
# 确认环境变量
docker compose exec host env | grep MEDIAMTX

# 测试网络连通
docker compose exec host wget -qO- http://mediamtx:9997/v3/paths/list
```

### 7.3 Nginx 502 Bad Gateway

```bash
# 确认上游服务健康
docker compose ps

# 测试上游连通
docker compose exec nginx wget -qO- http://studio:8120/api/projects
docker compose exec nginx wget -qO- http://host:3088/api/health
```

### 7.4 端口冲突

```bash
# 查看占用
sudo lsof -i :80
sudo lsof -i :1935

# 修改 docker-compose.yml 中的 ports 映射
```

### 7.5 容器 unhealthy

```bash
# 查看健康检查详情
docker inspect <container> --format '{{json .State.Health}}' | python3 -m json.tool

# 手动触发健康检查
docker compose exec <service> <healthcheck-command>
```

---

## 附录: 关键文件索引

| 文件 | 说明 |
|------|------|
| `docker-compose.yml` | 4 服务编排定义 |
| `docker-compose.override.yml` | 开发热重载覆盖 |
| `Dockerfile.studio` | Studio 镜像（含 xmedia-kit + Playwright） |
| `Dockerfile.host` | Host 镜像（含预打包 bundle） |
| `Dockerfile.xmedia-kit` | xmedia-kit 引擎构建（FFmpeg + libyuv） |
| `nginx.conf` | 反向代理 + RTMP TCP 代理配置 |
| `.github/workflows/docker.yml` | CI/CD 流水线定义 |
| `scripts/build-xmedia-kit.sh` | 引擎构建脚本 |
| `scripts/build-host-bundle.mjs` | Host 打包脚本 |