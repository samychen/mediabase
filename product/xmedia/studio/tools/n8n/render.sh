#!/bin/bash
# xmedia 渲染脚本：供 n8n「执行命令」节点调用（cron / CI 同样可用）。
#
#   bash tools/n8n/render.sh <spec.json 的绝对路径> <输出 .mp4 的绝对路径> \
#       [<结果回传地址>]
#
# 与调用方的约定：
#   - stdout 只有一行 JSON 结果：成功时 ok / out / bytes / duration / log，
#     失败时 ok / exit_code / error / log；
#   - 渲染过程全部写进日志文件，不进 stdout——n8n 的执行命令节点在命令输出
#     过多时会直接报错；
#   - 失败时另往 stderr 写几行人读的摘要并以非零状态退出，n8n 会把 stderr 带
#     进节点的报错信息；
#   - 给了第三个参数（http:// 或 https:// 开头的地址）时，把同一行 JSON 结果
#     POST 给它，成功失败都会回传。渲染时间超过 webhook 的等待上限时，调用方
#     靠它拿到结果。
#
# 注意：xmedia render 会在 spec 所在目录生成中间文件（契约网页、旁白音频）。

set -u
# 消息里的变量一律写成 ${var}：macOS 自带的 bash 3.2 在 UTF-8 locale 下，
# 会把紧跟变量名的多字节字符（如中文括号）并入变量名，set -u 下直接报
# unbound variable

# 从脚本自身位置推导仓库根目录，换机器不用改
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
# n8n 以服务方式启动时 PATH 很短，找不到 Homebrew 的 python3 / ffprobe
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
PYTHON="${PYTHON:-python3}"

log=""
callback=""

json_line() {
  # 交给 Python 生成 JSON：路径里的引号、反斜杠、中文都能正确转义
  "$PYTHON" -c '
import json, sys


def value(v):
    if v in ("true", "false"):
        return v == "true"
    try:
        return int(v)
    except ValueError:
        try:
            return float(v)
        except ValueError:
            return v


pairs = (a.split("=", 1) for a in sys.argv[1:])
print(json.dumps({k: value(v) for k, v in pairs}, ensure_ascii=False))
' "$@"
}

notify() {
  # $1 结果 JSON。回传失败只告警，不改变渲染本身的成败
  if [ -z "$callback" ]; then
    return 0
  fi
  if ! curl --silent --show-error --max-time 15 \
       -H 'Content-Type: application/json' --data-binary "$1" "$callback" >/dev/null; then
    echo "xmedia render: 结果回传失败：${callback}" >&2
  fi
}

fail() {
  # $1 退出码，$2 原因。日志存在时附上末尾几行，n8n 的报错弹窗里就能直接看到
  local tail_log="" result
  if [ -n "$log" ] && [ -s "$log" ]; then
    tail_log="$(tail -n 8 "$log" | cut -c1-300)"
  fi
  result="$(json_line "ok=false" "exit_code=$1" "error=$2" "log=$log")"
  echo "${result}"
  notify "${result}"
  {
    echo "xmedia render 失败：${2}"
    [ -n "$log" ] && echo "完整日志：${log}"
    [ -n "$tail_log" ] && echo "$tail_log"
  } >&2
  exit "$1"
}

spec="${1:-}"
out="${2:-}"
if [ -z "$spec" ] || [ -z "$out" ]; then
  echo "用法：bash tools/n8n/render.sh <spec.json 绝对路径> <输出.mp4 绝对路径> [<结果回传地址>]" >&2
  exit 2
fi
# 先校验再赋给 callback，这样报错时不会去回传一个非法地址
case "${3:-}" in ""|http://*|https://*) ;; *) fail 2 "结果回传地址必须以 http:// 或 https:// 开头";; esac
callback="${3:-}"
case "$spec" in /*) ;; *) fail 2 "spec 必须是绝对路径（${spec}）";; esac
case "$out" in /*) ;; *) fail 2 "out 必须是绝对路径（${out}）";; esac
[ -f "$spec" ] || fail 2 "找不到 spec 文件：${spec}"

log="$(mktemp "${TMPDIR:-/tmp}/xmedia-render.XXXXXX")"
mkdir -p "$(dirname "$out")" || fail 2 "无法创建输出目录：$(dirname "$out")"
cd "$REPO" || fail 2 "无法进入仓库目录：${REPO}"

"$PYTHON" tools/xmedia.py render "$spec" --out "$out" >"$log" 2>&1
rc=$?
if [ "$rc" -eq 0 ] && [ -s "$out" ]; then
  bytes="$(wc -c <"$out" | tr -d '[:space:]')"
  duration="$(ffprobe -v error -show_entries format=duration \
                -of csv=p=0 "$out" 2>/dev/null || true)"
  result="$(json_line "ok=true" "out=$out" "bytes=$bytes" \
                      "duration=${duration:-unknown}" "log=$log")"
  echo "${result}"
  notify "${result}"
  exit 0
fi

if [ "$rc" -eq 0 ]; then
  fail 1 "渲染进程正常退出，但没有生成输出文件：${out}"
fi
fail "$rc" "渲染进程以退出码 ${rc} 结束"
