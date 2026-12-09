#!/bin/sh
set -eu
umask 077
state=${CANVAS_DATABASE_STATE:-/state}
mkdir -p "$state/db" "$state/keys" "$state/cli"
private_key=$state/keys/private.pem
write_private_key() (
  pending=$(mktemp "$state/keys/.private.XXXXXX")
  trap 'rm -f "$pending"' EXIT
  "$@" -out "$pending"
  mv "$pending" "$private_key"
)
if [ ! -f "$private_key" ]; then
  if [ -f "$state/db/metadata.toml" ]; then
    echo 'Existing database signing key is missing. Restore it from backup; refusing identity rotation.' >&2
    exit 1
  fi
  write_private_key openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1
elif grep -qx -- '-----BEGIN EC PRIVATE KEY-----' "$private_key"; then
  # Older deployments used SEC1. Re-encode the same key as PKCS#8 so the
  # database can read it without changing any existing identities.
  write_private_key openssl pkcs8 -topk8 -nocrypt -in "$private_key"
fi
openssl pkey -in "$private_key" -pubout -out "$state/keys/public.pem"
exec "${CANVAS_STANDALONE:-/opt/spacetime/spacetimedb-standalone}" start \
  --listen-addr "${CANVAS_DATABASE_LISTEN:-0.0.0.0:3000}" --data-dir "$state/db" \
  --jwt-priv-key-path "$private_key" --jwt-pub-key-path "$state/keys/public.pem" --non-interactive
