#!/bin/bash
set -euo pipefail

# Load common functions
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"
validate_env

# Check dependencies
for cmd in curl jq gunzip; do
    if ! command -v "$cmd" &> /dev/null; then
        echo "Error: $cmd is required but not installed." >&2
        exit 1
    fi
done

# GitHub repository details
readonly USER_OR_ORG="MetaCubeX"
readonly REPOSITORY="mihomo"
readonly API_URL="https://api.github.com/repos/${USER_OR_ORG}/${REPOSITORY}/releases"

# Get current version
current_version=$("${MIHOMO_DIR}/mihomo" -v | grep "Mihomo" | awk '{print $3}')
echo "Current version: ${current_version}"

# Fetch releases once and cache
releases_json=$(curl -s "${API_URL}")

# Validate API response
if [[ -z "${releases_json}" ]] || ! echo "${releases_json}" | jq -e 'type == "array"' > /dev/null 2>&1; then
    echo "Error: Failed to fetch releases from GitHub API" >&2
    exit 1
fi

# Get latest stable release
latest_release=$(echo "${releases_json}" | jq -r '[.[] | select(.prerelease == false)] | first | .tag_name')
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

# Find download URL
file_name="mihomo-linux-amd64-${latest_release}.gz"
file_url=$(echo "${releases_json}" | jq -r --arg FILE "${file_name}" \
    '.[] | select(.prerelease == false) | .assets[] | select(.name == $FILE) | .browser_download_url' | head -1)

if [[ -z "${file_url}" ]]; then
    echo "Error: ${file_name} not found in release assets." >&2
    exit 1
fi
echo "Download URL: ${file_url}"

# Download and extract
tmp_dir=$(mktemp -d)
trap 'rm -rf "${tmp_dir}"' EXIT

output_path="${tmp_dir}/${file_name}"
echo "Downloading ${file_name}..."
curl -L --progress-bar "${file_url}" -o "${output_path}"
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

