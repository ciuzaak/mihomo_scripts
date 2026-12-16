#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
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

# Verify the actual Node entry point in addition to the PID. A numeric-only
# record from an older Studio is accepted only for that exact entry point.
studio_identity() {
    local pid="$1" exe stat boot
    local -a argv fields
    [[ "$pid" =~ ^[1-9][0-9]*$ && -r "/proc/$pid/cmdline" ]] || return 1
    exe=$(readlink "/proc/$pid/exe") || return 1
    [[ "${exe##*/}" == node || "${exe##*/}" == nodejs ]] || return 1
    mapfile -d '' -t argv < "/proc/$pid/cmdline" || return 1
    # Older launches may have used a symlink to this installation directory.
    local entry="${argv[1]:-}" suffix=/server/dist/index.js
    [[ "$entry" == "$SCRIPT_DIR$suffix" ||
       ( "$entry" == /*"$suffix" && "${entry%"$suffix"}" -ef "$SCRIPT_DIR" ) ]] || return 1
    IFS= read -r stat < "/proc/$pid/stat" || return 1
    read -r -a fields <<< "${stat##*) }"
    IFS= read -r boot < /proc/sys/kernel/random/boot_id || return 1
    [[ "${fields[19]:-}" =~ ^[0-9]+$ ]] || return 1
    printf '%s:%s\n' "$boot" "${fields[19]}"
}

is_running() {
    local recorded actual
    [[ -f "$PID_FILE" ]] || return 1
    read -r studio_pid recorded < "$PID_FILE" || return 1
    actual=$(studio_identity "$studio_pid") || return 1
    [[ -z "$recorded" || "$recorded" == "$actual" ]] || return 1
    studio_stamp="$actual"
}

# The caller's PORT may differ from the one inherited by the running server.
# Never print other environment fields or advertise a dynamically assigned port.
studio_port_label() {
    local env_file="/proc/$1/environ" item port=9099
    [[ -r "$env_file" ]] || return 0
    while IFS= read -r -d '' item; do
        if [[ "$item" == PORT=* ]]; then
            port=${item#PORT=}
            break
        fi
    done 2>/dev/null < "$env_file" || return 0
    port=${port:-9099}
    if [[ "$port" =~ ^[0-9]{1,5}$ ]] && (( 10#$port > 0 && 10#$port <= 65535 )); then
        printf ', 端口: %d' "$((10#$port))"
    fi
}

stop_server() {
    if ! is_running; then
        rm -f -- "$PID_FILE"
        echo "Mihomo Studio 当前未运行"
        return
    fi
    if [[ "$(studio_identity "$studio_pid")" == "$studio_stamp" ]]; then
        kill -TERM -- "$studio_pid"
    fi
    for ((i=0; i<50; i++)); do
        if [[ "$(studio_identity "$studio_pid")" != "$studio_stamp" ]]; then
            rm -f -- "$PID_FILE"
            echo "已停止 Mihomo Studio (PID: $studio_pid)"
            return
        fi
        sleep 0.1
    done
    echo "Studio 尚未退出，已保留 PID 记录" >&2
    return 1
}

start_server() {
    local mode="$1"
    if [[ ! -r /proc/sys/kernel/random/boot_id ]]; then
        echo "后台管理需要 Linux /proc，可使用 npm start 在前台运行面板" >&2
        return 1
    fi
    if is_running; then
        if grep -Fzxq -- "OPS_MODE=$mode" "/proc/$studio_pid/environ" 2>/dev/null; then
            echo "Mihomo Studio 已在 $mode 模式运行 (PID: $studio_pid)，未重新加载环境变量"
            return
        fi
        echo "Studio 正在运行，模式不同或无法确认。请先执行 ./studio.sh stop，再启动 $mode 模式。" >&2
        return 1
    fi

    if [[ ! -f "${SCRIPT_DIR}/server/dist/index.js" || ! -f "${SCRIPT_DIR}/web/dist/index.html" ]]; then
        echo "检测到未构建产物，正在执行构建..."
        (cd "${SCRIPT_DIR}" && npm run build)
    fi

    # Close the management lock before the long-lived Node process starts.
    if [[ "${mode}" == "sandbox" ]]; then
        OPS_MODE=sandbox READ_ONLY_PROXY="${READ_ONLY_PROXY:-true}" \
            nohup node "${SCRIPT_DIR}/server/dist/index.js" 9<&- > "${LOG_FILE}" 2>&1 &
    else
        OPS_MODE=production READ_ONLY_PROXY="${READ_ONLY_PROXY:-false}" \
            nohup node "${SCRIPT_DIR}/server/dist/index.js" 9<&- > "${LOG_FILE}" 2>&1 &
    fi

    local pid=$! stamp
    sleep 1
    if stamp=$(studio_identity "$pid"); then
        printf '%s %s\n' "$pid" "$stamp" > "$PID_FILE"
        echo "Mihomo Studio 已在 ${mode} 模式下启动 (PID: ${pid}$(studio_port_label "$pid"))"
        echo "日志文件: ${LOG_FILE}"
    else
        echo "启动失败，请检查日志: ${LOG_FILE}" >&2
        rm -f "${PID_FILE}"
        exit 1
    fi
}

# Lock the directory, whose inode stays stable when the PID file is replaced.
# Hold the lock through startup verification or shutdown and PID cleanup.
case "${1:-}" in
    start-sandbox|start-prod|stop|status)
        if ! command -v flock >/dev/null; then
            echo "Studio 后台管理需要 flock（util-linux）" >&2
            exit 1
        fi
        exec 9<"$SCRIPT_DIR"
        flock -x 9
        ;;
esac

case "${1:-}" in
    start-sandbox)
        start_server sandbox
        ;;
    start-prod)
        start_server production
        ;;
    stop)
        stop_server
        ;;
    status)
        if is_running; then
            echo "Mihomo Studio 运行中 (PID: $studio_pid$(studio_port_label "$studio_pid"))"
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
