#!/bin/bash
# Common functions for Mihomo CLI scripts (API-first with safe local fallback)

# Validate MIHOMO_DIR (defaults to this script's directory if unset)
validate_env() {
    if [[ -z "${MIHOMO_DIR:-}" ]]; then
        MIHOMO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
        export MIHOMO_DIR
    fi
    if [[ ! -d "${MIHOMO_DIR}" ]]; then
        echo "Error: MIHOMO_DIR does not exist: ${MIHOMO_DIR}" >&2
        exit 1
    fi
    MIHOMO_DIR="$(cd "${MIHOMO_DIR}" && pwd)"
    export MIHOMO_DIR
}

# Parse a simple top-level YAML scalar from config.yaml (strips quotes & inline comments)
_yaml_top_scalar() {
    local key="$1"
    local file="${2:-${MIHOMO_DIR}/config.yaml}"
    [[ -f "${file}" ]] || return 0
    awk -v k="${key}" '
        $0 ~ "^" k ":[ \t]*" {
            sub("^" k ":[ \t]*", "")
            sub(/[ \t]+#.*$/, "")
            gsub(/^[ \t]+|[ \t]+$/, "")
            if ((substr($0, 1, 1) == "\"" && substr($0, length($0), 1) == "\"") ||
                (substr($0, 1, 1) == "'"'"'" && substr($0, length($0), 1) == "'"'"'")) {
                $0 = substr($0, 2, length($0) - 2)
            }
            print
            exit
        }
    ' "${file}"
}

# Resolve MIHOMO_API_URL and MIHOMO_SECRET from env or config.yaml
resolve_mihomo_api() {
    if [[ -z "${MIHOMO_API_URL:-}" ]]; then
        local ctrl
        ctrl="$(_yaml_top_scalar "external-controller")"
        if [[ -n "${ctrl}" ]]; then
            case "${ctrl}" in
                http://*|https://*)
                    MIHOMO_API_URL="${ctrl}"
                    ;;
                :*)
                    MIHOMO_API_URL="http://127.0.0.1${ctrl}"
                    ;;
                0.0.0.0:*|\[::\]:*)
                    MIHOMO_API_URL="http://127.0.0.1:${ctrl##*:}"
                    ;;
                *)
                    MIHOMO_API_URL="http://${ctrl}"
                    ;;
            esac
        fi
    fi
    MIHOMO_API_URL="${MIHOMO_API_URL:-}"
    MIHOMO_API_URL="${MIHOMO_API_URL%/}"
    if [[ -z "${MIHOMO_SECRET:-}" ]]; then
        MIHOMO_SECRET="$(_yaml_top_scalar "secret")"
    fi
    export MIHOMO_API_URL MIHOMO_SECRET
}

# Call Mihomo REST API: mihomo_api <METHOD> <PATH> [JSON_BODY] [MAX_TIME]
mihomo_api() {
    local method="$1"
    local endpoint="$2"
    local body="${3:-}"
    local max_time="${4:-15}"
    resolve_mihomo_api
    [[ -n "${MIHOMO_API_URL}" ]] || return 1

    local args=(
        --fail --silent --show-error
        --noproxy '127.0.0.1,localhost,::1'
        --connect-timeout 5
        --max-time "${max_time}"
        -X "${method}"
    )
    if [[ -n "${MIHOMO_SECRET:-}" ]]; then
        args+=(-H "Authorization: Bearer ${MIHOMO_SECRET}")
    fi
    if [[ -n "${body}" ]]; then
        args+=(-H "Content-Type: application/json" -d "${body}")
    fi
    curl "${args[@]}" "${MIHOMO_API_URL}${endpoint}"
}

mihomo_api_ready() {
    resolve_mihomo_api
    [[ -n "${MIHOMO_API_URL}" ]] || return 1
    mihomo_api GET /version "" 3 >/dev/null 2>&1
}

# Find PIDs belonging strictly to ${MIHOMO_DIR}/mihomo with -d ${MIHOMO_DIR}
find_mihomo_pids() {
    local target_dir target_bin
    target_dir="$(readlink -f -- "${MIHOMO_DIR}" 2>/dev/null || echo "${MIHOMO_DIR}")"
    target_bin="$(readlink -f -- "${MIHOMO_DIR}/mihomo" 2>/dev/null || echo "${MIHOMO_DIR}/mihomo")"

    local pid exe cwd arg next_is_d dir_arg resolved_dir is_target skip
    for proc_dir in /proc/[0-9]*; do
        [[ -d "${proc_dir}" ]] || continue
        pid="${proc_dir#/proc/}"
        [[ "${pid}" == "$$" ]] && continue
        [[ -r "${proc_dir}/cmdline" ]] || continue

        mapfile -d '' -t argv < "${proc_dir}/cmdline" 2>/dev/null || continue
        [[ "${#argv[@]}" -gt 0 ]] || continue

        exe="$(readlink -f -- "${proc_dir}/exe" 2>/dev/null || true)"
        is_target=0
        if [[ "${exe}" == "${target_bin}" || "${exe}" == "${target_bin} (deleted)" ]]; then
            is_target=1
        elif [[ "${#argv[@]}" -ge 2 && "${argv[1]}" != -* ]]; then
            local script_path
            script_path="$(readlink -f -- "${argv[1]}" 2>/dev/null || true)"
            if [[ "${script_path}" == "${target_bin}" ]]; then
                is_target=1
            fi
        fi
        [[ "${is_target}" -eq 1 ]] || continue

        next_is_d=0
        dir_arg=""
        skip=0
        for arg in "${argv[@]}"; do
            if [[ "${next_is_d}" -eq 1 ]]; then
                dir_arg="${arg}"
                next_is_d=0
                continue
            fi
            case "${arg}" in
                -d) next_is_d=1 ;;
                -t|-v) skip=1 ;;
            esac
        done
        [[ "${skip}" -eq 0 && -n "${dir_arg}" ]] || continue

        if [[ "${dir_arg}" == /* ]]; then
            resolved_dir="$(readlink -f -- "${dir_arg}" 2>/dev/null || echo "${dir_arg}")"
        else
            cwd="$(readlink -f -- "${proc_dir}/cwd" 2>/dev/null || echo "/")"
            resolved_dir="$(readlink -f -- "${cwd}/${dir_arg}" 2>/dev/null || echo "${cwd}/${dir_arg}")"
        fi
        if [[ "${resolved_dir}" == "${target_dir}" ]]; then
            echo "${pid}"
        fi
    done | sort -n
}

get_binary_version() {
    local bin="${1:-${MIHOMO_DIR}/mihomo}"
    [[ -x "${bin}" ]] || { echo "unknown"; return 0; }
    local out
    out="$("${bin}" -v 2>/dev/null | head -n 1 || true)"
    if [[ "${out}" =~ (v[0-9]+\.[0-9]+\.[0-9]+[^[:space:]]*) ]]; then
        echo "${BASH_REMATCH[1]}"
    else
        echo "${out:-unknown}"
    fi
}

validate_config() {
    local cfg_file="${1:-${MIHOMO_DIR}/config.yaml}"
    local bin="${2:-${MIHOMO_DIR}/mihomo}"
    if [[ ! -x "${bin}" ]]; then
        echo "Error: Mihomo binary is not executable: ${bin}" >&2
        return 1
    fi
    if [[ ! -f "${cfg_file}" ]]; then
        echo "Error: Config file not found: ${cfg_file}" >&2
        return 1
    fi
    "${bin}" -t -d "${MIHOMO_DIR}" -f "${cfg_file}" >/dev/null
}

stop_mihomo() {
    local pids=()
    mapfile -t pids < <(find_mihomo_pids)
    if [[ "${#pids[@]}" -eq 0 ]]; then
        echo "Mihomo is not running"
        return 0
    fi

    local pid
    for pid in "${pids[@]}"; do
        kill -TERM "${pid}" 2>/dev/null || true
    done

    local i remaining=()
    for ((i = 0; i < 20; i++)); do
        mapfile -t remaining < <(find_mihomo_pids)
        if [[ "${#remaining[@]}" -eq 0 ]]; then
            echo "Stopped mihomo (PID: ${pids[*]})"
            return 0
        fi
        sleep 0.2
    done

    for pid in "${remaining[@]}"; do
        kill -KILL "${pid}" 2>/dev/null || true
    done
    sleep 0.2
    mapfile -t remaining < <(find_mihomo_pids)
    if [[ "${#remaining[@]}" -gt 0 ]]; then
        echo "Error: Failed to stop mihomo (PID: ${remaining[*]})" >&2
        return 1
    fi
    echo "Force-stopped mihomo (PID: ${pids[*]})"
}

start_mihomo() {
    local expected_version="${1:-}"
    local existing=()
    mapfile -t existing < <(find_mihomo_pids)
    if [[ "${#existing[@]}" -gt 0 ]]; then
        echo "Mihomo is already running (PID: ${existing[0]})"
        return 0
    fi

    if [[ ! -x "${MIHOMO_DIR}/mihomo" ]]; then
        echo "Error: Mihomo binary not found or not executable: ${MIHOMO_DIR}/mihomo" >&2
        return 1
    fi

    nohup "${MIHOMO_DIR}/mihomo" -d "${MIHOMO_DIR}" </dev/null >> "${MIHOMO_DIR}/runtime.log" 2>&1 &
    local pid=$!

    resolve_mihomo_api
    local has_ctrl=0
    [[ -n "${MIHOMO_API_URL:-}" ]] && has_ctrl=1

    local i
    for ((i = 0; i < 40; i++)); do
        sleep 0.25
        if ! kill -0 "${pid}" 2>/dev/null; then
            echo "Error: Mihomo exited immediately on startup. Check ${MIHOMO_DIR}/runtime.log" >&2
            return 1
        fi
        if [[ "${has_ctrl}" -eq 1 ]]; then
            local ver_json
            if ver_json="$(mihomo_api GET /version "" 2 2>/dev/null)"; then
                if [[ -z "${expected_version}" || "${ver_json}" == *"${expected_version#v}"* ]]; then
                    echo "Started mihomo (PID: ${pid}, API ready)"
                    return 0
                fi
            fi
        elif [[ "${i}" -ge 4 ]]; then
            echo "Started mihomo (PID: ${pid})"
            return 0
        fi
    done

    if [[ "${has_ctrl}" -eq 1 ]]; then
        echo "Error: Mihomo started (PID: ${pid}) but controller API did not become ready" >&2
        return 1
    fi
    echo "Started mihomo (PID: ${pid})"
}

# Restart mihomo service safely (targeted PID + config check)
restart_mihomo() {
    if [[ -f "${MIHOMO_DIR}/config.yaml" ]]; then
        if ! validate_config "${MIHOMO_DIR}/config.yaml"; then
            echo "Error: Config validation failed; aborting restart." >&2
            return 1
        fi
    fi
    stop_mihomo
    sleep 0.2
    start_mihomo
}

# Hot reload config via Mihomo API without dropping connections
hot_reload_mihomo() {
    local escaped_path
    escaped_path="${MIHOMO_DIR//\\/\\\\}"
    escaped_path="${escaped_path//\"/\\\"}"
    mihomo_api PUT "/configs?force=true" "{\"path\":\"${escaped_path}/config.yaml\"}" 15 >/dev/null
    echo "Hot-reloaded config.yaml via Mihomo API"
}

# Prefer zero-downtime API reload; fall back to safe cold restart
reload_or_restart_mihomo() {
    local force_restart="${1:-0}"
    if [[ "${force_restart}" != "1" ]] && mihomo_api_ready; then
        if hot_reload_mihomo; then
            return 0
        fi
        echo "Warning: API hot-reload failed, falling back to restart..." >&2
    fi
    restart_mihomo
}

# Extract URL-encoded updatable provider names from Mihomo /providers/* JSON
_extract_provider_names() {
    local json_input="$1"
    if command -v python3 >/dev/null 2>&1; then
        python3 -c '
import json, sys, urllib.parse
data = json.loads(sys.stdin.read())
for name, info in (data.get("providers") or {}).items():
    vt = (info or {}).get("vehicleType", "")
    if vt not in ("Inline", "Compatible"):
        print(name + "\t" + urllib.parse.quote(name, safe=""))
' <<< "${json_input}"
    elif command -v node >/dev/null 2>&1; then
        node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
for (const [name, info] of Object.entries(data.providers || {})) {
  if (!["Inline", "Compatible"].includes(info?.vehicleType)) {
    console.log(`${name}\t${encodeURIComponent(name)}`);
  }
}
' <<< "${json_input}"
    else
        echo "Error: python3 or node is required to parse provider list JSON." >&2
        return 1
    fi
}

refresh_rule_providers_via_api() {
    if ! mihomo_api_ready; then
        echo "Error: Mihomo API is not reachable (${MIHOMO_API_URL:-unset})." >&2
        return 1
    fi
    local json
    json="$(mihomo_api GET /providers/rules "" 15)"
    local ok=0 total=0 name encoded
    while IFS=$'\t' read -r name encoded; do
        [[ -n "${name}" ]] || continue
        total=$((total + 1))
        if mihomo_api PUT "/providers/rules/${encoded}" "" 60 >/dev/null; then
            ok=$((ok + 1))
            echo "  [OK] rule-provider: ${name}"
        else
            echo "  [FAIL] rule-provider: ${name}" >&2
        fi
    done < <(_extract_provider_names "${json}")
    echo "Rule providers refreshed: ${ok}/${total}"
    [[ "${ok}" -eq "${total}" ]]
}

refresh_proxy_providers_via_api() {
    if ! mihomo_api_ready; then
        echo "Error: Mihomo API is not reachable (${MIHOMO_API_URL:-unset})." >&2
        return 1
    fi
    local json
    json="$(mihomo_api GET /providers/proxies "" 15)"
    local ok=0 total=0 name encoded
    while IFS=$'\t' read -r name encoded; do
        [[ -n "${name}" ]] || continue
        total=$((total + 1))
        if mihomo_api PUT "/providers/proxies/${encoded}" "" 60 >/dev/null; then
            ok=$((ok + 1))
            echo "  [OK] proxy-provider: ${name}"
        else
            echo "  [FAIL] proxy-provider: ${name}" >&2
        fi
    done < <(_extract_provider_names "${json}")
    if [[ "${total}" -gt 0 ]]; then
        echo "Proxy providers refreshed: ${ok}/${total}"
    fi
    [[ "${ok}" -eq "${total}" ]]
}

refresh_geo_via_api() {
    if ! mihomo_api_ready; then
        echo "Error: Mihomo API is not reachable (${MIHOMO_API_URL:-unset})." >&2
        return 1
    fi
    mihomo_api POST /configs/geo "" 120 >/dev/null
    echo "Geo & ASN databases updated via Mihomo API"
}

flush_dns_and_fakeip_via_api() {
    if ! mihomo_api_ready; then
        echo "Error: Mihomo API is not reachable (${MIHOMO_API_URL:-unset})." >&2
        return 1
    fi
    mihomo_api POST /cache/dns/flush "" 15 >/dev/null && echo "Flushed DNS cache via API" || true
    mihomo_api POST /cache/fakeip/flush "" 15 >/dev/null && echo "Flushed Fake-IP cache via API" || true
}

flush_local_cache_files() {
    local removed=()
    local target
    for target in rules rule_provider ASN.mmdb Country.mmdb country.mmdb geoip.metadb GeoIP.dat geoip.dat GeoSite.dat geosite.dat; do
        if [[ -e "${MIHOMO_DIR}/${target}" ]]; then
            rm -rf "${MIHOMO_DIR}/${target}"
            removed+=("${target}")
        fi
    done
    if [[ "${#removed[@]}" -gt 0 ]]; then
        echo "Flushed local cache files: ${removed[*]}"
    else
        echo "No local cache files found to flush"
    fi
}
