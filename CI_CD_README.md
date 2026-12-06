# mediabase CI/CD 流程说明

> 对应工作流文件：[`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml)  
> 流程图见对话记录内「mediabase CI/CD 流水线」可视化卡片

---

## 概览

| 触发方式 | 执行范围 |
|----------|----------|
| `push` 到 `master/main` | 完整流程：Build → Test → Security → Staging → 验收 → **生产部署** |
| `push` 打 `v*` tag (如 `v1.2.3`) | 同上，额外打版本号镜像标签并推送 |
| `pull_request` 到 `master/main` | 跑到 **Staging 部署 + 验收**，**不进生产**，不需人工审批 |

---

## 阶段详解

### 1️⃣ Build（并行 3 镜像）
| Job | Dockerfile | 产物镜像 |
|-----|------------|----------|
| `build-studio` | `Dockerfile.studio` | `ghcr.io/<org>/mediabase/studio` |
| `build-host` | `Dockerfile.host` | `ghcr.io/<org>/mediabase/host` |
| `build-xmedia-kit` | `Dockerfile.xmedia-kit` | `ghcr.io/<org>/mediabase/xmedia-kit` |

- 使用 **Buildx + GitHub Actions 缓存**（`type=gha`），二次构建极快
- 标签策略：`sha-<commit>`、`branch-<name>`、`pr-<num>`、`v<major>.<minor>`、`latest`（仅默认分支）

### 2️⃣ Test
| Job | 内容 |
|-----|------|
| `unit-tests` | `pytest` / `jest` 单元测试 |
| `integration-test` | **完整拉起 4 服务栈**（nginx + studio + host + mediamtx），`docker compose up --wait`，验证 4 端点 + RTMP 1935 |
| `artifact-verification` | 校验 3 镜像 digest 存在、多架构清单 |

### 3️⃣ Security（并行）
| Job | 工具 | 阻断阈值 |
|-----|------|----------|
| `security-trivy` | Trivy 镜像漏洞扫描 | `CRITICAL` / `HIGH` 即失败，SARIF 上传 GitHub Security 页 |
| `security-deps` | `npm audit` | `--audit-level=high` |
| `security-sbom` | Syft 生成 SPDX SBOM | 3 份产物上传 Artifact，留存 90 天 |

### 4️⃣ Staging 部署
- 使用独立 `docker-compose.staging.yml`（需自行维护，区别于生产的端口/卷/环境变量）
- 健康检查：`/health`、Studio API、Host API、RTMP 1935 全通
- 可选：运行 `scripts/migrate.sh` 做数据库迁移

### 5️⃣ Acceptance 验收（并行）
| Job | 说明 |
|-----|------|
| `e2e-tests` | Playwright Chromium 全链路 E2E |
| `smoke-checklist` | 8 项上线清单（SSL、MediaMTX 认证、Host Token、访问控制、日志轮转、监控、备份、灾难恢复），自动化项跑脚本，人工项标记待确认，生成 `checklist-report.md` |
| `manual-approval` | **GitHub Environment `production-approval`** —— UI 出现「Approve」按钮，团队确认无误后点击通过，才会继续进生产 |

> **PR 不触发生产审批**，仅跑到 Staging + 验收，供团队在 Staging 环境实测。

### 6️⃣ Production 生产部署
- 滚动更新：`docker compose up -d --wait --remove-orphans`
- 健康检查同 Staging
- **监控验证**：查询 Prometheus `/api/v1/targets` 确认 `mediabase` job 为 `healthy`
- 打 tag 时：同步推送 `vX.Y.Z` 语义化版本镜像标签

### 7️⃣ Notify 通知（无论成败都跑）
- 支持 **钉钉 / 飞书 / Slack** Webhook（三选一或多配）
- 自动生成 **GitHub Run Summary**（Workflow 页面顶部可见），含：
  - 状态/版本/Commit/触发人
  - 3 镜像完整引用（含 digest）
  - Staging / Production 链接
  - 冒烟检查表 Artifact 下载入口

---

## 必需 Secrets / Variables 配置

在 GitHub 仓库 **Settings → Secrets and variables → Actions** 中添加：

| 名称 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `DINGTALK_WEBHOOK` | Secret | 否 | 钉钉群机器人 Webhook URL |
| `FEISHU_WEBHOOK` | Secret | 否 | 飞书群机器人 Webhook URL |
| `SLACK_WEBHOOK` | Secret | 否 | Slack Incoming Webhook URL |
| `STAGING_HOST` | Variable | 否 | Staging 环境域名/IP，用于生成访问链接 |

> 至少配置一个 Webhook 才会发送即时通知；不配也能跑完全流程，只是没推送。

---

## Environment 保护规则

在 **Settings → Environments** 创建并配置：

| Environment | 保护规则 | 用途 |
|-------------|----------|------|
| `staging` | 无（或仅限可部署分支） | `deploy-staging` job 自动通过 |
| `production-approval` | **Required reviewers** 勾选 1+ 人 | `manual-approval` job 卡住等人工点击 |
| `production` | 可选：限制可部署分支（如仅 `master`） | `deploy-production` job 自动通过 |

---

## 本地验证流程

```bash
# 1. 完整栈启动（模拟 integration-test）
docker compose up -d --wait

# 2. 健康检查
curl -fsS http://localhost/health
curl -fsS http://localhost/studio/api/projects
curl -fsS http://localhost/api/health
nc -z localhost 1935

# 3. 运行单元测试
pytest -v

# 4. 本地跑 Trivy（需安装）
trivy image --severity CRITICAL,HIGH mediabase-studio:local mediabase-host:local mediabase-xmedia-kit:local

# 5. 本地生成 SBOM
syft mediabase-studio:local -o spdx-json > sbom-studio.spdx.json
```

---

## 常见问题

| 现象 | 排查 |
|------|------|
| `integration-test` 超时 | `docker compose logs` 看哪个服务 unhealthy；常见：nginx IPv6 监听缺失、Host/Studio 绑定 127.0.0.1 |
| Trivy 报 HIGH 漏洞阻断 | 基础镜像旧；升级 `Dockerfile.*` 中的 `FROM` 标签，或在 Trivy 步骤加 `--ignore-unfixed` 暂缓 |
| Staging 部署端口冲突 | `docker-compose.staging.yml` 端口映射改为非冲突端口（如 8080/1936/8889/8890） |
| 手动审批不通过 | 只有 Environment `production-approval` 的审批人能点；确认团队成员已加入 |
| 生产滚动更新中断 | `--wait` 会等 healthcheck；若新容器起不来，旧容器保留（`--remove-orphans` 仅清理废弃服务） |

---

## 扩展建议

1. **矩阵构建**：若需多架构（amd64/arm64），在 Build job 加 `platforms: linux/amd64,linux/arm64` 并用 `docker/buildx-build-action` 推 manifest list
2. **金丝雀发布**：在 `deploy-production` 前插入金丝雀步骤，仅把 10% 流量切到新版，观测指标后再全量
3. **回滚策略**：现有滚动更新失败会自动保留旧容器；如需显式回滚，可加 `rollback` job，用上一成功 Run 的镜像 digest 重新部署
4. **依赖缓存优化**：`npm ci` / `pip install` 已走 GitHub Actions cache；大型 monorepo 可考虑 `actions/cache` 指定 `node_modules` / `~/.cache/pip`

---

## 文件清单

```
.github/workflows/ci-cd.yml      # 主工作流
docker-compose.yml               # 生产/集成测试用
docker-compose.staging.yml       # Staging 专用（需自行维护）
scripts/
  ├─ migrate.sh                  # 可选：数据库迁移
  ├─ integration-test.sh         # 可选：额外集成测试
  └─ smoke-check.sh              # 可选：8项清单自动化检查
checklist.html                   # 冒烟测试人工交互版
```

---

> 维护者：团队平台组  
> 更新：2026-12-06