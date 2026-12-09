#!/bin/sh
# Run only through an operator shell with access to the publisher credential.
set -eu
identity=${1:-}
role=${2:-admin}
case "$identity" in 0x*) identity=${identity#0x};; esac
case "$identity" in ''|*[!0-9a-fA-F]*) echo 'Expected a 64-character server identity from Connection settings' >&2; exit 1;; esac
[ "${#identity}" -eq 64 ] || { echo 'Identity must have 64 hex characters' >&2; exit 1; }
case "$role" in admin|member|blocked) ;; *) echo 'Role must be admin, member or blocked' >&2; exit 1;; esac
database=${CANVAS_DATABASE:-canvas}
case "$database" in ''|*[!a-z0-9-]*) exit 1;; esac
jq -cn --arg identity "0x$identity" --arg role "$role" '[[ $identity ], $role]' |
  curl -fsS -X POST "${CANVAS_SPACETIME_INTERNAL_URI:-http://localhost:3000}/v1/database/$database/call/set_instance_account" -H "Authorization: Bearer $(jq -r .token "${CANVAS_DATABASE_STATE:-/state}/cli/owner.json")" -H 'Content-Type: application/json' --data-binary @-
echo 'Account policy updated. Refresh the signed-in browser.'
