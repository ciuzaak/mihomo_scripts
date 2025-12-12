#!/bin/bash
set -euo pipefail

# Parse arguments
while [[ "$#" -gt 0 ]]; do
    case "$1" in
        -f|--flush)
            rm -rf "${MIHOMO_DIR}/rule_provider" "${MIHOMO_DIR}/ASN.mmdb" "${MIHOMO_DIR}/geoip.metadb"
            echo "Flushed cache files"
            ;;
        *) ;;
    esac
    shift
done

# Restart mihomo
if pkill mihomo 2>/dev/null; then
    echo "Stopped mihomo"
    sleep 1
fi
nohup "${MIHOMO_DIR}/mihomo" -d "${MIHOMO_DIR}" > "${MIHOMO_DIR}/runtime.log" 2>&1 &
echo "Started mihomo"
