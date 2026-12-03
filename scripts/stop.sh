#!/usr/bin/env bash
# 一键停止本地服务（api: 3000, web: 5173）
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PID_FILE="$ROOT_DIR/.run/dev.pid"

API_PORT=3000
WEB_PORT=5173

log() {
  printf '[stop] %s\n' "$*"
}

is_running() {
  local pid="$1"
  [ -n "$pid" ] && kill -0 "$pid" >/dev/null 2>&1
}

# 判断进程工作目录是否属于本仓库，避免误杀其他项目的同名端口进程
belongs_to_project() {
  local pid="$1" cwd
  cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)"
  case "$cwd" in
    "$ROOT_DIR"|"$ROOT_DIR"/*) return 0 ;;
  esac
  return 1
}

# 先杀子进程（concurrently 派生的 api/web），再杀主进程
terminate_pid() {
  local pid="$1"
  is_running "$pid" || return 0
  pkill -TERM -P "$pid" >/dev/null 2>&1 || true
  kill -TERM "$pid" >/dev/null 2>&1 || true
}

stopped=0

if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE")"
  if is_running "$PID"; then
    log "停止服务（PID ${PID}）..."
    terminate_pid "$PID"
    for _ in $(seq 1 10); do
      is_running "$PID" || break
      sleep 1
    done
    if is_running "$PID"; then
      log "进程未在 10s 内退出，强制结束"
      pkill -KILL -P "$PID" >/dev/null 2>&1 || true
      kill -KILL "$PID" >/dev/null 2>&1 || true
    fi
    stopped=1
  fi
  rm -f "$PID_FILE"
fi

# 兜底：按端口清理本项目的残留进程（其他项目的进程跳过）
for port in "$API_PORT" "$WEB_PORT"; do
  for pid in $(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true); do
    if belongs_to_project "$pid"; then
      log "清理占用端口 $port 的残留进程：$pid"
      kill -TERM "$pid" >/dev/null 2>&1 || true
      stopped=1
    else
      log "端口 $port 被其他项目进程占用（PID ${pid}），已跳过"
    fi
  done
done

sleep 1

for port in "$API_PORT" "$WEB_PORT"; do
  for pid in $(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true); do
    if belongs_to_project "$pid"; then
      log "强制结束占用端口 $port 的进程：$pid"
      kill -KILL "$pid" >/dev/null 2>&1 || true
    fi
  done
done

if [ "$stopped" -eq 1 ]; then
  log "服务已停止"
else
  log "未发现运行中的服务"
fi
