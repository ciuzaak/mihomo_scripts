#!/bin/bash
set -euo pipefail

# Load common functions
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"
validate_env

# Check dependencies
for cmd in curl gunzip; do
    if ! command -v "$cmd" &> /dev/null; then
        echo "Error: $cmd is required but not installed." >&2
        exit 1
    fi
done

readonly RELEASES_URL="https://github.com/MetaCubeX/mihomo/releases"

# Get current version
current_version=$("${MIHOMO_DIR}/mihomo" -v | grep "Mihomo" | awk '{print $3}')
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

# Ask user whether to continue
read -rp "Download and install ${latest_release}? (y/n) " user_response
if [[ "${user_response}" != "y" ]]; then
    echo "Operation cancelled."
    exit 0
fi

file_name="mihomo-linux-amd64-${latest_release}.gz"
file_url="${RELEASES_URL}/download/${latest_release}/${file_name}"
echo "Download URL: ${file_url}"

# Download and extract
tmp_dir=$(mktemp -d)
trap 'rm -rf "${tmp_dir}"' EXIT

output_path="${tmp_dir}/${file_name}"
echo "Downloading ${file_name}..."
curl --fail --location --show-error --progress-bar --connect-timeout 10 \
    --output "${output_path}" "${file_url}"
echo "Downloaded ${file_name}"

gunzip "${output_path}"
extract_path="${output_path%.gz}"

# Stop, update, and restart mihomo
if pkill mihomo 2>/dev/null; then
    echo "Stopped mihomo"
    sleep 1
fi

mv "${extract_path}" "${MIHOMO_DIR}/mihomo"
chmod +x "${MIHOMO_DIR}/mihomo"
echo "Installed new version"

nohup "${MIHOMO_DIR}/mihomo" -d "${MIHOMO_DIR}" > "${MIHOMO_DIR}/runtime.log" 2>&1 &
echo "Started mihomo"

