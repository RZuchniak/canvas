#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
address=${1:-}
[[ $# -eq 1 && $address =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || { echo 'Usage: scripts/install-lan.sh IPV4_ADDRESS' >&2; exit 2; }
IFS=. read -r a b c d <<< "$address"
for octet in "$a" "$b" "$c" "$d"; do (( 10#$octet <= 255 )) || { echo 'The LAN address must be a valid IPv4 address.' >&2; exit 2; }; done
a=$((10#$a)); b=$((10#$b)); c=$((10#$c)); d=$((10#$d))
[[ $address != 0.0.0.0 && $address != 255.255.255.255 ]] || { echo 'Supply the host IPv4 address, not a wildcard or broadcast address.' >&2; exit 2; }
if ! (( a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168) )); then
    echo 'Use an RFC 1918 private IPv4 address on the host LAN.' >&2; exit 2
fi
public_url=https://$address:8443
package_version=${CANVAS_PACKAGE_VERSION:-}
project_name=${CANVAS_PACKAGE_PROJECT:-}
[[ $package_version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.-]+)?$ && $project_name =~ ^canvas-[a-z0-9-]+$ ]] || { echo 'Run LAN setup through ./canvas start --lan IPV4_ADDRESS from an unpacked release.' >&2; exit 1; }
if [[ -f .env ]]; then
    grep -Fxq "CANVAS_PUBLIC_URL=$public_url" .env || { echo 'Existing .env belongs to another address.' >&2; exit 1; }
    grep -Fxq 'CANVAS_CADDYFILE=work/Caddyfile.lan' .env || { echo 'Existing .env is not configured for LAN TLS.' >&2; exit 1; }
    grep -Fxq 'COMPOSE_FILE=compose.yaml:compose.lan.yaml' .env || { echo 'Existing .env lacks the LAN Compose override.' >&2; exit 1; }
else
    command -v openssl >/dev/null || { echo 'Install openssl to generate deployment credentials.' >&2; exit 1; }
    db_password=$(openssl rand -hex 32)
    admin_password=$(openssl rand -hex 32)
    umask 077
    sed -e "s/^CANVAS_BIND=.*/CANVAS_BIND=$address/" \
        -e 's/^CANVAS_HTTP_PORT=.*/CANVAS_HTTP_PORT=80/' \
        -e 's/^CANVAS_HTTPS_PORT=.*/CANVAS_HTTPS_PORT=8443/' \
        -e "s|^CANVAS_SITE=.*|CANVAS_SITE=https://$address|" \
        -e "s|^CANVAS_PUBLIC_URL=.*|CANVAS_PUBLIC_URL=$public_url|" \
        -e "s|^CANVAS_OIDC_REDIRECT_URI=.*|CANVAS_OIDC_REDIRECT_URI=$public_url/|" \
        -e "s|^CANVAS_AUTH_ISSUER=.*|CANVAS_AUTH_ISSUER=$public_url/api/organization-auth|" \
        -e 's/^CANVAS_AUTH_AUDIENCE=.*/CANVAS_AUTH_AUDIENCE=canvas/' \
        -e "s|^CANVAS_OIDC_ISSUER=.*|CANVAS_OIDC_ISSUER=$public_url/api/organization-auth|" \
        -e "s/^CANVAS_VERSION=.*/CANVAS_VERSION=$package_version/" \
        -e "s/replace-with-random-32-byte-password/$db_password/" \
        -e "s/replace-with-different-random-32-byte-password/$admin_password/" deploy/env.example > .env
    printf '\nCANVAS_CADDYFILE=work/Caddyfile.lan\nCOMPOSE_FILE=compose.yaml:compose.lan.yaml\nCOMPOSE_PROFILES=local-auth\nCOMPOSE_PROJECT_NAME=%s\n' "$project_name" >> .env
    mkdir -p work
    chmod 700 work
    # IP-literal clients can omit SNI. Select the certificate for the same IP
    # the browser verifies, rather than the Docker-side listener address.
    sed -e "1a\	default_sni $address" \
        -e '/bind {$CANVAS_PROXY_BIND:0.0.0.0}/a\	tls internal' \
        deploy/Caddyfile > work/Caddyfile.lan
    chmod 600 work/Caddyfile.lan
    echo 'Created private LAN configuration.'
fi
[[ -f work/Caddyfile.lan ]] || { echo 'Missing generated LAN proxy configuration.' >&2; exit 1; }
docker compose config --quiet
echo "Starting Canvas at $public_url on the supplied host interface. Allow inbound TCP 8443 on the LAN."
docker compose up --no-build --pull never --no-deps -d proxy
mkdir -p work
copied=false
for attempt in {1..30}; do
    if docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt work/canvas-lan-root.crt >/dev/null 2>&1; then copied=true; break; fi
    sleep 1
done
[[ $copied == true ]] || { echo 'Caddy did not create its local CA certificate. Check proxy logs.' >&2; exit 1; }
chmod 644 work/canvas-lan-root.crt
docker compose up --no-build --pull never -d --wait --wait-timeout 300
curl --cacert work/canvas-lan-root.crt -fsS --retry 8 --retry-all-errors --retry-delay 3 --max-time 8 "$public_url/api/health" >/dev/null
instance_id=$(curl --cacert work/canvas-lan-root.crt -fsS --max-time 8 "$public_url/api/instance" | docker compose exec -T database jq -er '.id | select(test("^[a-f0-9]{64}$"))')
headers=$(mktemp work/install-lan-headers.XXXXXX)
trap 'rm -f "$headers"' EXIT HUP INT TERM
curl -sS --cacert work/canvas-lan-root.crt --http1.1 --max-time 4 -D "$headers" -o /dev/null \
    -H "Origin: $public_url" -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
    -H 'Sec-WebSocket-Protocol: v2.bsatn.spacetimedb' \
    "$public_url/v1/database/$instance_id/subscribe" 2>/dev/null || :
grep -Eq '^HTTP/1\.1 101([[:space:]]|$)' "$headers" || { echo 'HTTPS works, but the live database WebSocket could not upgrade. Check proxy/database logs.' >&2; exit 1; }
issuer=$public_url/api/organization-auth
curl --cacert work/canvas-lan-root.crt -fsS --max-time 8 "$issuer/.well-known/openid-configuration" | docker compose exec -T database jq -e --arg issuer "$issuer" '.issuer == $issuer' >/dev/null
echo "Canvas is reachable at $public_url/?mode=shared."
echo "For each client, import and trust this private root CA certificate: $(pwd)/work/canvas-lan-root.crt"
echo 'Choose a stable private IPv4 address for this host. No LAN scan is performed.'
