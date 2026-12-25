#!/bin/bash
set -euo pipefail

# Load common functions
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"
validate_env

readonly RELEASES_URL="${MIHOMO_RELEASES_URL:-https://github.com/MetaCubeX/mihomo/releases}"

usage() {
    cat <<EOF
Usage: $0 [-y|--yes] [--check] [--rollback] [-h|--help]

Checks latest stable Mihomo release via GitHub redirect (no API rate limit),
validates the new binary with '-v' and '-t', backs up mihomo.bak, performs a
targeted restart, and automatically rolls back if startup fails.

Options:
  -y, --yes     Skip confirmation prompt
  --check       Only check current vs latest version and exit
  --rollback    Roll back to ${MIHOMO_DIR}/mihomo.bak safely
  -h, --help    Show this help message
EOF
}

detect_arch() {
    case "$(uname -m)" in
        x86_64|amd64) echo "amd64" ;;
        aarch64|arm64) echo "arm64" ;;
        *)
            echo "Error: Unsupported architecture: $(uname -m)" >&2
            exit 1
            ;;
    esac
}

install_binary_safely() {
    resolve_mihomo_api || return 1
    local candidate="$1"
    local expected_version="$2"
    local save_backup="$3"

    chmod +x "${candidate}"
    local cand_ver
    cand_ver="$(get_binary_version "${candidate}")"
    if [[ ! "${cand_ver}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+ ]]; then
        echo "Error: Candidate binary failed version check: ${cand_ver}" >&2
        return 1
    fi
    if [[ -n "${expected_version}" && "${cand_ver}" != "${expected_version}" ]]; then
        echo "Error: Version mismatch (expected ${expected_version}, got ${cand_ver})" >&2
        return 1
    fi
    if [[ -f "${MIHOMO_DIR}/config.yaml" ]]; then
        if ! validate_config "${MIHOMO_DIR}/config.yaml" "${candidate}"; then
            echo "Error: Candidate binary rejected current config.yaml" >&2
            return 1
        fi
    fi

    local bin="${MIHOMO_DIR}/mihomo"
    local backup="${MIHOMO_DIR}/mihomo.bak"
    local stage_dir
    stage_dir="$(mktemp -d "${MIHOMO_DIR}/.mihomo-update-XXXXXXXX")"

    local has_prev=0
    if [[ -f "${bin}" ]]; then
        cp -p "${bin}" "${stage_dir}/previous"
        has_prev=1
    fi

    local was_running=0
    if [[ -n "$(find_mihomo_pids)" ]]; then
        was_running=1
    fi

    stop_mihomo
    mv -f "${candidate}" "${bin}"

    if start_mihomo "${cand_ver}"; then
        if [[ "${save_backup}" -eq 1 && "${has_prev}" -eq 1 ]]; then
            mv -f "${stage_dir}/previous" "${backup}"
            echo "Saved previous kernel to mihomo.bak"
        fi
        rm -rf -- "${stage_dir}"
        echo "Mihomo successfully switched to ${cand_ver}"
        return 0
    fi

    echo "Error: New kernel failed to start; rolling back..." >&2
    stop_mihomo || true
    if [[ "${has_prev}" -eq 1 ]]; then
        mv -f "${stage_dir}/previous" "${bin}"
        if [[ "${was_running}" -eq 1 ]]; then
            start_mihomo || true
        fi
    fi
    rm -rf -- "${stage_dir}"
    return 1
}

auto_yes=0
check_only=0
do_rollback=0

while [[ "$#" -gt 0 ]]; do
    case "$1" in
        -y|--yes)
            auto_yes=1
            ;;
        --check)
            check_only=1
            ;;
        --rollback)
            do_rollback=1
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

if [[ "${do_rollback}" -eq 1 ]]; then
    backup_bin="${MIHOMO_DIR}/mihomo.bak"
    if [[ ! -f "${backup_bin}" ]]; then
        echo "Error: Backup binary not found: ${backup_bin}" >&2
        exit 1
    fi
    tmp_dir=$(mktemp -d "${MIHOMO_DIR}/.mihomo-rb-XXXXXXXX")
    trap 'rm -rf "${tmp_dir}"' EXIT
    cp -p "${backup_bin}" "${tmp_dir}/candidate"
    install_binary_safely "${tmp_dir}/candidate" "" 0
    exit 0
fi

# Check dependencies
for cmd in curl gunzip; do
    if ! command -v "${cmd}" >/dev/null 2>&1; then
        echo "Error: ${cmd} is required but not installed." >&2
        exit 1
    fi
done

current_version="$(get_binary_version)"
echo "Current version: ${current_version}"

# GitHub's public latest-release URL redirects to the stable release tag.
if ! release_url=$(curl --fail --silent --show-error --no-location \
    --connect-timeout 10 --max-time 30 --output /dev/null \
    --write-out '%{redirect_url}' "${RELEASES_URL}/latest"); then
    echo "Error: Failed to check ${RELEASES_URL}/latest" >&2
    exit 1
fi

latest_release=${release_url#"${RELEASES_URL}/tag/"}
if [[ "${release_url}" != "${RELEASES_URL}/tag/"* || ! "${latest_release}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "Error: ${RELEASES_URL}/latest did not redirect to a stable Mihomo release tag." >&2
    exit 1
fi
echo "Latest release: ${latest_release}"

if [[ "${current_version}" == "${latest_release}" ]]; then
    echo "Already up to date."
    exit 0
fi

if [[ "${check_only}" -eq 1 ]]; then
    echo "Update available: ${current_version} -> ${latest_release}"
    exit 0
fi

if [[ "${auto_yes}" -ne 1 ]]; then
    read -rp "Download and install ${latest_release}? (y/n) " user_response
    if [[ "${user_response}" != "y" ]]; then
        echo "Operation cancelled."
        exit 0
    fi
fi

arch="$(detect_arch)"
file_name="mihomo-linux-${arch}-${latest_release}.gz"
file_url="${RELEASES_URL}/download/${latest_release}/${file_name}"
echo "Download URL: ${file_url}"

tmp_dir=$(mktemp -d "${MIHOMO_DIR}/.mihomo-dl-XXXXXXXX")
trap 'rm -rf "${tmp_dir}"' EXIT

output_path="${tmp_dir}/${file_name}"
echo "Downloading ${file_name}..."
curl --fail --location --show-error --progress-bar --connect-timeout 10 \
    --output "${output_path}" "${file_url}"
echo "Downloaded ${file_name}"

gunzip "${output_path}"
extract_path="${output_path%.gz}"

install_binary_safely "${extract_path}" "${latest_release}" 1
