#!/bin/bash
set -euo pipefail

# Load common functions
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"
validate_env
: "${MIHOMO_LINK:?Error: MIHOMO_LINK is not set}"

# Once Studio manages settings, keep them across command-line updates too.
if [[ -f "${MIHOMO_DIR}/.mihomo-studio/runtime-flags.json" ]]; then
    helper="${SCRIPT_DIR}/server/dist/applySubscription.js"
    if ! command -v node >/dev/null || [[ ! -f "$helper" ]]; then
        echo "Studio overrides detected. Install Node.js and run npm run build:server first." >&2
        exit 1
    fi
    candidate=$(mktemp "${MIHOMO_DIR}/config.yaml.sub.XXXXXXXX")
    trap 'rm -f -- "$candidate"' EXIT
    curl -fsSL "${MIHOMO_LINK}" -o "$candidate"
    OPS_MODE=production HOST=127.0.0.1 MIHOMO_DIR="${MIHOMO_DIR}" node "$helper" "$candidate"
    exit 0
fi

# Backup existing config
config_path="${MIHOMO_DIR}/config.yaml"
backup_path="${MIHOMO_DIR}/config.yaml.bak"
if [[ -f "${config_path}" ]]; then
    cp "${config_path}" "${backup_path}"
    echo "Backed up config.yaml"
fi

# Update config from subscription link
if ! curl -fsSL "${MIHOMO_LINK}" -o "${config_path}"; then
    echo "Error: Failed to download config.yaml" >&2
    if [[ -f "${backup_path}" ]]; then
        mv "${backup_path}" "${config_path}"
        echo "Restored backup config.yaml"
    fi
    exit 1
fi
echo "Updated config.yaml"

# Restart mihomo
restart_mihomo
