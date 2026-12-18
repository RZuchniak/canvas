#!/bin/sh
# Prints a one-time link that makes whoever opens it an instance administrator.
# Run only through an operator shell with access to the publisher credential.
#   admin-claim.sh INSTANCE_URL [FRONTEND_URL] [HOURS]
set -eu
instance=${1:-}
frontend=${2:-https://canvas.robertzuchniak.com}
hours=${3:-24}
case "$instance" in https://*|http://127.0.0.1*|http://localhost*) ;; *) echo 'Usage: admin-claim.sh https://your-instance.example [frontend-url] [hours]' >&2; exit 1;; esac
case "$hours" in ''|*[!0-9]*) echo 'Hours must be a number from 1 to 168' >&2; exit 1;; esac
[ "$hours" -ge 1 ] && [ "$hours" -le 168 ] || { echo 'Hours must be from 1 to 168' >&2; exit 1; }
database=${CANVAS_DATABASE:-canvas}
case "$database" in ''|*[!a-z0-9-]*) exit 1;; esac
internal=${CANVAS_SPACETIME_INTERNAL_URI:-http://localhost:3000}
token=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
expires=$(( ($(date +%s) + hours * 3600) * 1000 ))
id=$(curl -fsS "${instance%/}/api/instance" | jq -r .id)
case "$id" in ''|null) echo 'The instance did not report its ID' >&2; exit 1;; esac
jq -cn --arg token "$token" --argjson expires "$expires" '[$token, $expires]' |
  curl -fsS -X POST "$internal/v1/database/$database/call/create_admin_claim" -H "Authorization: Bearer $(jq -r .token "${CANVAS_DATABASE_STATE:-/state}/cli/owner.json")" -H 'Content-Type: application/json' --data-binary @-
echo "Open this link in the browser that should become the administrator. It works once and expires in $hours hours; making a new one cancels this one."
echo "${frontend%/}/#join=admin&instance=${instance%/}&id=$id&token=$token"
