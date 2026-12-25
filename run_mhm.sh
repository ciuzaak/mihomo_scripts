#!/bin/bash
set -euo pipefail

# Load common functions
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"
validate_env

usage() {
    cat <<EOF
Usage: $0 [COMMAND]

Commands:
  (default)        Validate config and safely restart Mihomo
  -r, --reload     Zero-downtime hot reload via Mihomo API (falls back to restart)
  -u, --refresh    Online refresh all rule/proxy providers + Geo/ASN + DNS/FakeIP cache via API
  --refresh-rules  Online refresh all rule providers via API
  --refresh-geo    Online update Geo & ASN databases via API
  --flush-dns      Flush DNS and Fake-IP caches via API
  --status         Show process, API status, and local Geo/rules file timestamps
  --start          Start Mihomo if not running
  --stop           Stop Mihomo (strictly matching this MIHOMO_DIR)
  -f, --flush      [Emergency] Remove local rules/Geo/ASN cache files and cold-restart
  -h, --help       Show this help message
EOF
}

show_status() {
    resolve_mihomo_api
    local pids=()
    mapfile -t pids < <(find_mihomo_pids)
    echo "Directory: ${MIHOMO_DIR}"
    echo "Binary version: $(get_binary_version)"
    if [[ "${#pids[@]}" -gt 0 ]]; then
        echo "Process: running (PID: ${pids[*]})"
    else
        echo "Process: stopped"
    fi
    if mihomo_api_ready; then
        echo "API (${MIHOMO_API_URL}): online"
    else
        echo "API (${MIHOMO_API_URL:-unset}): offline"
    fi
    echo "Local data files:"
    local item
    for item in rules Country.mmdb ASN.mmdb geoip.metadb GeoIP.dat GeoSite.dat cache.db; do
        if [[ -d "${MIHOMO_DIR}/${item}" ]]; then
            local count
            count=$(find "${MIHOMO_DIR}/${item}" -maxdepth 1 -type f | wc -l)
            echo "  ${item}/ (${count} files)"
        elif [[ -f "${MIHOMO_DIR}/${item}" ]]; then
            local meta
            meta=$(stat -c '%s bytes, mtime %y' "${MIHOMO_DIR}/${item}" 2>/dev/null || true)
            echo "  ${item} (${meta})"
        fi
    done
}

action="restart"
do_flush=0

while [[ "$#" -gt 0 ]]; do
    case "$1" in
        -u|--refresh)
            action="refresh-all"
            ;;
        --refresh-rules)
            action="refresh-rules"
            ;;
        --refresh-geo)
            action="refresh-geo"
            ;;
        --flush-dns)
            action="flush-dns"
            ;;
        -r|--reload)
            action="reload"
            ;;
        --restart)
            action="restart"
            ;;
        --start)
            action="start"
            ;;
        --stop)
            action="stop"
            ;;
        --status)
            action="status"
            ;;
        -f|--flush)
            do_flush=1
            action="restart"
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

case "${action}" in
    status)
        show_status
        ;;
    start)
        validate_config "${MIHOMO_DIR}/config.yaml"
        start_mihomo
        ;;
    stop)
        stop_mihomo
        ;;
    reload)
        validate_config "${MIHOMO_DIR}/config.yaml"
        reload_or_restart_mihomo 0
        ;;
    refresh-rules)
        refresh_rule_providers_via_api
        ;;
    refresh-geo)
        refresh_geo_via_api
        ;;
    flush-dns)
        flush_dns_and_fakeip_via_api
        ;;
    refresh-all)
        refresh_geo_via_api
        refresh_rule_providers_via_api
        refresh_proxy_providers_via_api
        flush_dns_and_fakeip_via_api
        ;;
    restart)
        if [[ "${do_flush}" -eq 1 ]]; then
            echo "Tip: For routine updates without downtime, prefer '$0 --refresh'."
            resolve_mihomo_api
            validate_config "${MIHOMO_DIR}/config.yaml"
            flush_local_cache_files
        fi
        restart_mihomo
        ;;
esac
