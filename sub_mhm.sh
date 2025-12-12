#!/bin/bash
set -euo pipefail

# Update config from subscription link
if ! wget "${MIHOMO_LINK}" -O "${MIHOMO_DIR}/config.yaml"; then
    echo "Error: Failed to download config.yaml" >&2
    exit 1
fi
echo "Updated config.yaml"

# Restart mihomo
if pkill mihomo 2>/dev/null; then
    echo "Stopped mihomo"
    sleep 1
fi
nohup "${MIHOMO_DIR}/mihomo" -d "${MIHOMO_DIR}" > "${MIHOMO_DIR}/runtime.log" 2>&1 &
echo "Started mihomo"
