#!/usr/bin/env bash
# set-staging-host.sh
# 用法：./scripts/set-staging-host.sh <hostname-or-ip> [repo]
# 例：./scripts/set-staging-host.sh staging.mediabase.internal
#     ./scripts/set-staging-host.sh 10.0.1.50:8080 myorg/myrepo

set -euo pipefail

HOST_VALUE="${1:-}"
REPO="${2:-samychen/mediabase}"

if [[ -z "$HOST_VALUE" ]]; then
  echo "❌  用法: $0 <hostname-or-ip> [repo]"
  echo "   例: $0 staging.example.com"
  echo "       $0 10.0.1.50:8080 myorg/myrepo"
  exit 1
fi

# 检查 gh 是否安装
if ! command -v gh &>/dev/null; then
  echo "❌  未找到 GitHub CLI (gh)，请先安装：https://cli.github.com/"
  exit 1
fi

# 检查是否已登录
if ! gh auth status &>/dev/null; then
  echo "⚠️  未登录 GitHub，正在启动登录流程..."
  gh auth login --git-protocol https --web
fi

echo "🔧  设置 STAGING_HOST = $HOST_VALUE 到 $REPO"
gh variable set STAGING_HOST --body "$HOST_VALUE" --repo "$REPO"

echo "✅  完成。可用下面命令验证："
echo "   gh variable list --repo $REPO | grep STAGING_HOST"