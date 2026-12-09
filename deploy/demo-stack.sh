#!/usr/bin/env bash
# Entry point for the VPS interview rehearsal. Run as the dedicated service user.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
release=$(pwd -P)
state=${STATE_DIRECTORY:?Set STATE_DIRECTORY to the Canvas state directory}
export PATH="$release/bin:$PATH"
export CANVAS_DATABASE_STATE="$state/database"
export CANVAS_DATABASE_LISTEN=127.0.0.1:3191
export CANVAS_STANDALONE="$release/bin/spacetimedb-standalone"
export CANVAS_SPACETIME_INTERNAL_URI=http://127.0.0.1:3191
export CANVAS_MODULE_PATH="$release/canvas.wasm"
export CANVAS_WORKER_CREDENTIALS="$state/worker"
export CANVAS_INVITE_ONLY=true
export CANVAS_LISTEN=127.0.0.1:3192
export CANVAS_SPACETIME_URI="${CANVAS_PUBLIC_URL:?Set CANVAS_PUBLIC_URL to the browser address}"
export CANVAS_STATIC_DIR="$release/dist"
export CANVAS_ASSET_DIR="$state/assets"
export CANVAS_ARCHIVE_DIR="$state/archives"
export CANVAS_ARCHIVE_TOKEN_FILE="$CANVAS_WORKER_CREDENTIALS/identity.json"
export CANVAS_SECURITY_REPORTS_DIR="$state/security-reports"
export CANVAS_CONTROL_DB="$state/accounts/accounts.sqlite"
export CANVAS_CONTROL_PORT=3193
export CANVAS_CONTROL_REQUIRE_SIGNUP_CODE=1
export CANVAS_PROXY_BIND=127.0.0.1
export CANVAS_SITE=http://127.0.0.1:3190
export CANVAS_PROXY_HEALTH_SITE=:3194
export CANVAS_DB_UPSTREAM=127.0.0.1:3191
export CANVAS_WEB_UPSTREAM=127.0.0.1:3192
export CANVAS_CONTROL_UPSTREAM=127.0.0.1:3193
export CANVAS_ROUTE_DIR="$release/deploy/routes"
export XDG_DATA_HOME="$state/proxy-data" XDG_CONFIG_HOME="$state/proxy-config"
export CANVAS_CADDY_ADMIN=off

db_pid=
app_pids=()
shutdown() {
    trap - EXIT
    if (("${#app_pids[@]}")); then
        kill -TERM "${app_pids[@]}" 2>/dev/null || true
        wait "${app_pids[@]}" 2>/dev/null || true
    fi
    if [[ -n "$db_pid" ]]; then
        kill -INT "$db_pid" 2>/dev/null || true
        wait "$db_pid" 2>/dev/null || true
    fi
}
trap shutdown EXIT
trap 'exit 0' INT TERM

sh deploy/database-start.sh &
db_pid=$!
curl -fsS --retry 30 --retry-connrefused --retry-delay 1 --max-time 2 \
    "$CANVAS_SPACETIME_INTERNAL_URI/v1/ping" >/dev/null
module=$(sha256sum "$CANVAS_MODULE_PATH" | cut -d ' ' -f 1)
if [[ ! -s "$state/published-module" || $(cat "$state/published-module") != "$module" ]]; then
    sh deploy/publish.sh
    printf '%s\n' "$module" > "$state/published-module.tmp"
    mv "$state/published-module.tmp" "$state/published-module"
fi

canvas-companion &
app_pids+=("$!")
canvas-companion --archive-worker &
app_pids+=("$!")
"${CANVAS_NODE:-node}" scripts/control-plane.mjs serve &
app_pids+=("$!")
CANVAS_PUBLIC_URL=http://127.0.0.1:3190 \
    caddy run --config "$release/deploy/Caddyfile" --adapter caddyfile &
app_pids+=("$!")
wait -n "$db_pid" "${app_pids[@]}" || true
echo 'A Canvas service exited. Restarting the stack.' >&2
exit 1
