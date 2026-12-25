#!/bin/bash
set -euo pipefail

# Load common functions
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"
validate_env

usage() {
    cat <<EOF
Usage: $0 [--restart] [--refresh] [-h|--help]

Downloads MIHOMO_LINK, validates via 'mihomo -t', backs up config.yaml, and
applies via zero-downtime Mihomo API hot-reload (falling back to safe restart).

Options:
  --restart    Force cold restart instead of API hot-reload
  --refresh    Also refresh rule providers & Geo/ASN databases via API afterwards
  -h, --help   Show this help message
EOF
}

force_restart=0
refresh_after=0

while [[ "$#" -gt 0 ]]; do
    case "$1" in
        --restart)
            force_restart=1
            ;;
        --refresh)
            refresh_after=1
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            echo "Use -h or --help for usage information" >&2
            exit 1
            ;;
    esac
    shift
done

: "${MIHOMO_LINK:?Error: MIHOMO_LINK is not set}"

candidate=$(mktemp "${MIHOMO_DIR}/config.yaml.sub.XXXXXXXX")
trap 'rm -f -- "${candidate}"' EXIT

if ! curl -fsSL --connect-timeout 10 --max-time 30 "${MIHOMO_LINK}" -o "${candidate}"; then
    echo "Error: Failed to download subscription from MIHOMO_LINK" >&2
    exit 1
fi
chmod 600 "${candidate}"

# Once Studio manages settings, keep them across command-line updates too.
if [[ -f "${MIHOMO_DIR}/.mihomo-studio/runtime-flags.json" ]]; then
    helper="${SCRIPT_DIR}/server/dist/applySubscription.js"
    if ! command -v node >/dev/null || [[ ! -f "${helper}" ]]; then
        echo "Studio overrides detected. Install Node.js and run npm run build:server first." >&2
        exit 1
    fi
    resolve_mihomo_api
    helper_args=("${candidate}")
    [[ "${force_restart}" -eq 1 ]] && helper_args+=(--restart)
    OPS_MODE=production HOST=127.0.0.1 MIHOMO_DIR="${MIHOMO_DIR}" \
        MIHOMO_API_URL="${MIHOMO_API_URL:-http://127.0.0.1:9090}" \
        MIHOMO_SECRET="${MIHOMO_SECRET:-}" \
        node "${helper}" "${helper_args[@]}"
else
    if ! validate_config "${candidate}"; then
        echo "Error: Downloaded subscription failed 'mihomo -t' validation; keeping existing config.yaml" >&2
        exit 1
    fi

    config_path="${MIHOMO_DIR}/config.yaml"
    backup_path="${MIHOMO_DIR}/config.yaml.bak"
    had_existing=0
    if [[ -f "${config_path}" ]]; then
        cp -p "${config_path}" "${backup_path}"
        had_existing=1
        echo "Backed up config.yaml -> config.yaml.bak"
    fi

    mv -f "${candidate}" "${config_path}"
    echo "Updated config.yaml"

    if ! reload_or_restart_mihomo "${force_restart}"; then
        echo "Error: Failed to apply new config; restoring backup..." >&2
        if [[ "${had_existing}" -eq 1 && -f "${backup_path}" ]]; then
            cp -p "${backup_path}" "${config_path}"
            reload_or_restart_mihomo "${force_restart}" || true
        fi
        exit 1
    fi
fi

if [[ "${refresh_after}" -eq 1 ]] && mihomo_api_ready; then
    refresh_geo_via_api || true
    refresh_rule_providers_via_api || true
fi
