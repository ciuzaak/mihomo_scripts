#!/bin/bash
# Common functions for mihomo scripts

# Validate required environment variables
validate_env() {
    : "${MIHOMO_DIR:?Error: MIHOMO_DIR is not set}"
}

# Restart mihomo service
restart_mihomo() {
    if pkill mihomo 2>/dev/null; then
        echo "Stopped mihomo"
        sleep 1
    fi
    nohup "${MIHOMO_DIR}/mihomo" -d "${MIHOMO_DIR}" > "${MIHOMO_DIR}/runtime.log" 2>&1 &
    echo "Started mihomo"
}
