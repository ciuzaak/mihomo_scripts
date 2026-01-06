#!/bin/bash
set -euo pipefail

# Load common functions
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"
validate_env

# Parse arguments
while [[ "$#" -gt 0 ]]; do
    case "$1" in
        -f|--flush)
            rm -rf "${MIHOMO_DIR}/rule_provider" "${MIHOMO_DIR}/ASN.mmdb" "${MIHOMO_DIR}/geoip.metadb"
            echo "Flushed cache files"
            ;;
        -h|--help)
            echo "Usage: $0 [-f|--flush]"
            echo "  -f, --flush  Remove cached files before restart"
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

# Restart mihomo
restart_mihomo
