# mediabase Docker 部署指南

## 快速开始

### 1. 构建 xmedia-kit 引擎（Linux 版本）
Studio 导出功能需要 xmedia-bake，必须先构建 Linux 版本的引擎：

```bash
# 在 Linux 环境下运行（或使用 Docker 编译）
./scripts/build-xmedia-kit.sh

# 产物: xmedia-kit-linux/ (包含 bin/, lib/, include/)
```

> **注意**: macOS 上无法直接构建 Linux 二进制。请使用：
> - Linux 物理机/VM
> - GitHub Actions (`.github/workflows/docker.yml` 中的 `build-engine` job)
> - Docker 容器: `docker run --rm -v $(pwd):/src ubuntu:24.04 /src/scripts/build-xmedia-kit.sh`

### 2. 启动全栈服务

```bash
# 生产模式（使用预构建镜像）
docker compose up -d

# 开发模式（热重载源码）
docker compose -f docker-compose.yml -f docker-compose.override.yml up -d
```

### 3. 访问服务

| 服务 | 端口 | 说明 |
|------|------|------|
| Nginx 入口 | 80 | 统一入口，反向代理所有服务 |
| Studio UI | 80/studio/ | 预览/编辑/导出 |
| Host UI | 80/ | Web 界面、API、RPC |
| MediaMTX RTMP | 1935 | 推流入口 |
| MediaMTX HLS | 80/media/hls/ | 原生回放 |
| MediaMTX WHEP | 80/media/whep/ | WebRTC 低延迟 |

---

## 架构图

```
                    ┌─────────────────┐
                    │   用户浏览器     │
                    └────────┬────────┘
                             │ HTTP/WS
                             ▼
                    ┌─────────────────┐
                    │    Nginx (80)   │  ◄── 反向代理、SSL 终结、RTMP TCP 代理
                    └────────┬────────┘
           ┌────────────────┼────────────────┐
           ▼                ▼                ▼
┌─────────────────┐ ┌──────────────┐ ┌──────────────┐
│   Studio:8120   │ │  Host:3088   │ │ MediaMTX     │
│  (预览/编辑/导出)│ │ (UI/API/RPC) │ │ 1935/8888/8889│
└─────────────────┘ └──────────────┘ └──────────────┘
        │                  │                │
        └──────────────────┴────────────────┘
                         │
                    ┌──────────────┐
                    │  共享存储卷   │
                    │ projects/    │
                    │ recordings/  │
                    └──────────────┘
```

---

## 服务详情

### MediaMTX (bluenviron/mediamtx:v1.12.0)
- 配置: `product/xmedia/mediamtx.yml`
- 录制存储: `mediamtx-recordings` volume → `/recordings`
- API: 内网 9997 (仅供内部验证)

### Studio (自构建)
- 依赖: xmedia-kit-linux (导出时调用 xmedia-bake)
- 依赖: Playwright Chromium (iframe 场景导出)
- 项目存储: `studio-projects` volume → `/data/projects`
- 缩略图缓存: `studio-thumbs` volume → `/data/thumbs`

### Host (自构建)
- 预打包: `build/host.cjs` + `build/plugins/` + `build/plugins.json`
- 配置: 环境变量 `MEDIABASE_*`
- 数据存储: `host-data` volume → `/data/mediabase`

### Nginx (nginx:1.27-alpine)
- 配置: `nginx.conf`
- 日志: `nginx-logs` volume → `/var/log/nginx`
- 支持: HTTP/WS, RTMP (stream 模块)

---

## 常用操作

### 查看日志
```bash
# 全部服务
docker compose logs -f

# 单个服务
docker compose logs -f studio
docker compose logs -f host
docker compose logs -f mediamtx
docker compose logs -f nginx
```

### 重启服务
```bash
docker compose restart studio
docker compose restart host
```

### 进入容器调试
```bash
docker compose exec studio bash
docker compose exec host sh
docker compose exec mediamtx sh
```

### 备份/恢复数据
```bash
# 备份项目数据
docker run --rm -v mediabase_studio-projects:/data -v $(pwd):/backup alpine tar czf /backup/projects-backup.tar.gz -C /data .

# 恢复
docker run --rm -v mediabase_studio-projects:/data -v $(pwd):/backup alpine tar xzf /backup/projects-backup.tar.gz -C /data
```

### 完全清理
```bash
docker compose down -v  # 删除容器、网络、卷
docker system prune -a  # 清理未使用的镜像
```

---

## 生产部署清单

- [ ] 配置 Nginx SSL 证书（挂载到 `/etc/nginx/certs/`，修改 `nginx.conf` 启用 443）
- [ ] MediaMTX 启用认证（`mediamtx.yml` 添加 `rtmpAuth`/`hlsAuth`/`webrtcAuth`）
- [ ] 设置 Host `MEDIABASE_TOKEN` 保护 API/RPC
- [ ] 配置 Nginx 访问控制（`/media/api/` 仅内网）
- [ ] 设置日志轮转（已在 `logging` 配置 `max-size: 10m, max-file: 3`）
- [ ] 配置监控告警（健康检查端点：`/health`, `/studio/api/projects`, `/api/health`）
- [ ] 设置定期备份 `studio-projects` 和 `host-data` 卷
- [ ] 准备灾难恢复演练

---

## CI/CD 流水线

`.github/workflows/docker.yml` 自动执行：

1. **build-engine**: Ubuntu 编译 xmedia-kit → 产物上传为 artifact
2. **build-studio**: 下载 engine artifact → 构建 Studio 镜像 → 推送到 GHCR
3. **build-host**: 安装依赖 → 打包 host.cjs → 构建 Host 镜像 → 推送到 GHCR
4. **build-xmedia-bake**: 下载 engine artifact → 构建 xmedia-bake 镜像
5. **integration-test**: 拉取镜像 → `docker compose up` → 冒烟测试 API
6. **deploy**: Tag 推送或手动触发 → 部署到 staging/production

镜像地址: `ghcr.io/<owner>/mediabase/<studio|host|xmedia-bake>:<tag>`

---

## 故障排查

### Studio 导出失败
- 检查 xmedia-kit-linux 是否正确拷贝到构建上下文
- 检查 Playwright Chromium 是否安装: `docker compose exec studio playwright --version`
- 查看 Studio 日志: `docker compose logs studio`

### Host 无法连接 MediaMTX
- 确认 `MEDIABASE_MEDIAMTX_API=http://mediamtx:9997` 环境变量
- 检查网络连通性: `docker compose exec host wget -qO- http://mediamtx:9997/v3/paths/list`

### Nginx 502 Bad Gateway
- 确认上游服务健康检查通过: `docker compose ps`
- 检查上游服务端口监听: `docker compose exec nginx wget -qO- http://studio:8120/api/projects`

### 端口冲突
- 宿主机 80/1935/8120/3088 被占用 → 修改 `docker-compose.yml` 的 `ports` 映射
- 或停止冲突服务: `sudo lsof -i :80`