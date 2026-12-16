#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="${SCRIPT_DIR}/.mihomo-studio.pid"
LOG_FILE="${SCRIPT_DIR}/.mihomo-studio.log"

usage() {
    cat <<EOF
Mihomo Studio 管理脚本

用法:
  ./studio.sh start-sandbox       以安全沙箱模式后台启动（默认端口 9099，绝不影响宿主 Mihomo）
  ./studio.sh start-prod          以生产模式后台启动（管理 \$MIHOMO_DIR，支持配置 PANEL_SECRET）
  ./studio.sh stop                停止 Mihomo Studio 进程
  ./studio.sh status              查看运行状态
  ./studio.sh build               重新构建前端与后端

常用环境变量:
  HOST=127.0.0.1                  监听地址，非回环地址必须配置 PANEL_SECRET
  PORT=9099                       监听端口
  MIHOMO_API_URL=http://127.0.0.1:9090
  MIHOMO_SECRET=""                Mihomo API 密钥（如 config.yaml 中配置了 secret）
  MIHOMO_DIR=/root/mihomo         生产模式下管理的 Mihomo 目录
  MIHOMO_LINK="https://..."       默认订阅链接
  PANEL_SECRET=""                 控制台访问密钥，远程访问时必填
EOF
}

is_running() {
    if [[ -f "${PID_FILE}" ]]; then
        local pid
        pid=$(cat "${PID_FILE}")
        if kill -0 "${pid}" 2>/dev/null; then
            return 0
        fi
    fi
    return 1
}

start_server() {
    local mode="$1"
    if is_running; then
        echo "Mihomo Studio 已在运行中 (PID: $(cat "${PID_FILE}"))"
        exit 0
    fi

    if [[ ! -f "${SCRIPT_DIR}/server/dist/index.js" || ! -f "${SCRIPT_DIR}/web/dist/index.html" ]]; then
        echo "检测到未构建产物，正在执行构建..."
        (cd "${SCRIPT_DIR}" && npm run build)
    fi

    if [[ "${mode}" == "sandbox" ]]; then
        OPS_MODE=sandbox READ_ONLY_PROXY="${READ_ONLY_PROXY:-true}" \
            nohup node "${SCRIPT_DIR}/server/dist/index.js" > "${LOG_FILE}" 2>&1 &
    else
        OPS_MODE=production READ_ONLY_PROXY="${READ_ONLY_PROXY:-false}" \
            nohup node "${SCRIPT_DIR}/server/dist/index.js" > "${LOG_FILE}" 2>&1 &
    fi

    local pid=$!
    echo "${pid}" > "${PID_FILE}"
    sleep 1
    if kill -0 "${pid}" 2>/dev/null; then
        echo "Mihomo Studio 已在 ${mode} 模式下启动 (PID: ${pid}, 端口: ${PORT:-9099})"
        echo "日志文件: ${LOG_FILE}"
    else
        echo "启动失败，请检查日志: ${LOG_FILE}" >&2
        rm -f "${PID_FILE}"
        exit 1
    fi
}

case "${1:-}" in
    start-sandbox)
        start_server sandbox
        ;;
    start-prod)
        start_server production
        ;;
    stop)
        if is_running; then
            pid=$(cat "${PID_FILE}")
            kill "${pid}" 2>/dev/null || true
            sleep 0.5
            rm -f "${PID_FILE}"
            echo "已停止 Mihomo Studio (PID: ${pid})"
        else
            rm -f "${PID_FILE}"
            echo "Mihomo Studio 当前未运行"
        fi
        ;;
    status)
        if is_running; then
            echo "Mihomo Studio 运行中 (PID: $(cat "${PID_FILE}"), 端口: ${PORT:-9099})"
        else
            echo "Mihomo Studio 未运行"
        fi
        ;;
    build)
        (cd "${SCRIPT_DIR}" && npm run install:all && npm run build)
        ;;
    *)
        usage
        exit 1
        ;;
esac
