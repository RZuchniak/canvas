#!/bin/sh
set -eu
umask 077
database=${CANVAS_DATABASE:-canvas}
cli=${CANVAS_DATABASE_STATE:-/state}/cli
db=${CANVAS_SPACETIME_INTERNAL_URI:-http://database:3000}
worker_credentials=${CANVAS_WORKER_CREDENTIALS:-/worker-credentials}
case "$database" in ''|*[!a-z0-9-]*) echo 'Unsafe database name' >&2; exit 1;; esac
mkdir -p "$cli" "$worker_credentials"
# Keep publisher credentials out of the web container and HTTP proxy. Persist across upgrades.
if [ ! -s "$cli/owner.json" ]; then
  curl -fsS -X POST "$db/v1/identity" > "$cli/owner.json.tmp"
  jq -e '.token | type == "string"' "$cli/owner.json.tmp" >/dev/null
  mv "$cli/owner.json.tmp" "$cli/owner.json"
fi
owner_token=$(jq -r .token "$cli/owner.json")
spacetime --root-dir "$cli" login --token "$owner_token"
# Explicit NEVER ensures neither a failed migration nor non-interactive prompts can wipe data.
spacetime --root-dir "$cli" publish --server "$db" --bin-path "${CANVAS_MODULE_PATH:-/app/canvas.wasm}" --delete-data=never --yes=remote,migrate,break-clients,skip-login --no-config "$database"
jq -cn --arg issuer "${CANVAS_AUTH_ISSUER:-localhost}" --arg audience "${CANVAS_AUTH_AUDIENCE:-spacetimedb}" '[$issuer,$audience]' |
  curl -fsS -X POST "$db/v1/database/$database/call/configure_auth" -H "Authorization: Bearer $owner_token" -H 'Content-Type: application/json' --data-binary @-
case "${CANVAS_INVITE_ONLY:-true}" in true|false) ;; *) echo 'CANVAS_INVITE_ONLY must be true or false' >&2; exit 1;; esac
printf '[%s]' "${CANVAS_INVITE_ONLY:-true}" |
  curl -fsS -X POST "$db/v1/database/$database/call/configure_admission" -H "Authorization: Bearer $owner_token" -H 'Content-Type: application/json' --data-binary @-
if [ ! -s "$worker_credentials/identity.json" ]; then
  curl -fsS -X POST "$db/v1/identity" > "$worker_credentials/identity.json.tmp"
  jq -e '.token | type == "string"' "$worker_credentials/identity.json.tmp" >/dev/null
  chmod 0444 "$worker_credentials/identity.json.tmp"
  mv "$worker_credentials/identity.json.tmp" "$worker_credentials/identity.json"
fi
jq -c '[[ ("0x" + (.identity | ltrimstr("0x"))) ]]' "$worker_credentials/identity.json" |
  curl -fsS -X POST "$db/v1/database/$database/call/configure_archive_worker" -H "Authorization: Bearer $owner_token" -H 'Content-Type: application/json' --data-binary @-
