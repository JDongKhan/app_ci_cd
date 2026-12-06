#!/usr/bin/env bash
# 一键启动本地服务（api: 3000, web: 5173）
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_DIR="$ROOT_DIR/.run"
LOG_DIR="$ROOT_DIR/logs"
PID_FILE="$RUN_DIR/dev.pid"
LOG_FILE="$LOG_DIR/dev.log"

API_PORT=3000
WEB_PORT=5173
DB_FILE="$ROOT_DIR/data/shipflow-qa.db"
MAX_WAIT=90

log() {
  printf '[start] %s\n' "$*"
}

die() {
  printf '[start] 错误：%s\n' "$*" >&2
  exit 1
}

port_listening() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t >/dev/null 2>&1
}

is_running() {
  local pid="$1"
  [ -n "$pid" ] && kill -0 "$pid" >/dev/null 2>&1
}

cd "$ROOT_DIR"

command -v pnpm >/dev/null 2>&1 || die "未找到 pnpm，请先安装 pnpm（npm i -g pnpm）"
command -v lsof >/dev/null 2>&1 || die "未找到 lsof，无法检测端口占用"

# 已存在运行中的实例时直接提示；若进程还在但端口未就绪，按残留状态清理后重启
if [ -f "$PID_FILE" ] && is_running "$(cat "$PID_FILE")"; then
  RUNNING_PID="$(cat "$PID_FILE")"
  if port_listening "$API_PORT" && port_listening "$WEB_PORT"; then
    log "服务已在运行（PID ${RUNNING_PID}）"
    log "Web:  http://localhost:$WEB_PORT"
    log "API:  http://localhost:$API_PORT"
    exit 0
  fi
  log "检测到残留进程（PID ${RUNNING_PID}），但 API/Web 端口未全部就绪，清理后重新启动"
  bash "$ROOT_DIR/scripts/stop.sh" || true
fi

rm -f "$PID_FILE"
mkdir -p "$RUN_DIR" "$LOG_DIR"

# 首次启动准备：依赖、环境变量、数据库
if [ ! -d "$ROOT_DIR/node_modules" ]; then
  log "未检测到依赖，执行 pnpm install ..."
  pnpm install
fi

if [ ! -f "$ROOT_DIR/.env" ]; then
  log "未检测到 .env，从 .env.example 复制一份"
  cp "$ROOT_DIR/.env.example" "$ROOT_DIR/.env"
fi

if [ ! -f "$DB_FILE" ]; then
  log "未检测到数据库 ${DB_FILE}，执行初始化（prisma generate + migrate + seed）..."
  pnpm prisma:generate
  pnpm db:init
fi

# 端口被其他进程占用时明确报错，避免误以为是本脚本的服务
if port_listening "$API_PORT"; then
  die "端口 $API_PORT 已被占用，请先执行 scripts/stop.sh 或释放该端口"
fi
if port_listening "$WEB_PORT"; then
  die "端口 $WEB_PORT 已被占用，请先执行 scripts/stop.sh 或释放该端口"
fi

log "启动服务中，日志输出到 $LOG_FILE"
nohup pnpm dev >"$LOG_FILE" 2>&1 &
echo $! >"$PID_FILE"

log "等待服务就绪（最长 ${MAX_WAIT}s）..."
for _ in $(seq 1 "$MAX_WAIT"); do
  if port_listening "$API_PORT" && port_listening "$WEB_PORT"; then
    log "启动成功"
    log "Web:  http://localhost:$WEB_PORT"
    log "API:  http://localhost:$API_PORT"
    log "停止服务：scripts/stop.sh"
    exit 0
  fi
  # 进程已退出则提前失败，输出日志尾部帮助定位
  if ! is_running "$(cat "$PID_FILE")"; then
    printf '[start] 服务进程已退出，日志末尾：\n' >&2
    tail -n 40 "$LOG_FILE" >&2 || true
    rm -f "$PID_FILE"
    exit 1
  fi
  sleep 1
done

printf '[start] 等待超时，服务可能仍在启动中，日志末尾：\n' >&2
tail -n 40 "$LOG_FILE" >&2 || true
exit 1
