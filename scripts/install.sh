#!/bin/sh
# Run from a Canvas source checkout or release bundle on a Linux VPS.
set -eu
cd "$(dirname "$0")/.."
usage() {
    echo 'Usage: sh scripts/install.sh HOSTNAME [--frontend HTTPS_ORIGIN] [--images REGISTRY/PREFIX] [--configure-only]'
}
case ${1:-} in --help|-h) usage; exit 0;; esac
site=${1:-}
if [ -n "$site" ]; then shift; fi
if [ -z "$site" ] && [ -t 0 ]; then
    printf 'Public Canvas hostname (for example canvas.example.org): '
    read -r site
fi
frontend=disabled
images=canvas
configure_only=false
while [ "$#" -gt 0 ]; do
    case "$1" in
        --frontend) [ "$#" -ge 2 ] || { usage; exit 2; }; frontend=${2%/}; shift 2;;
        --images) [ "$#" -ge 2 ] || { usage; exit 2; }; images=$2; shift 2;;
        --configure-only) configure_only=true; shift;;
        *) usage; exit 2;;
    esac
done
host_pattern='([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]'
printf '%s\n' "$site" | grep -Eq "^$host_pattern$" && [ "${#site}" -le 253 ] || {
    echo 'Use a lowercase public DNS hostname without a scheme, path or port.' >&2; exit 2;
}
if [ "$frontend" != disabled ]; then
    printf '%s\n' "$frontend" | grep -Eq "^https://$host_pattern(:[0-9]{1,5})?$" || {
        echo 'Use a frontend origin such as https://app.example.org, without a path.' >&2; exit 2;
    }
fi
printf '%s\n' "$images" | grep -Eq '^[a-z0-9][a-z0-9._/-]*$' || {
    echo 'Use an image prefix such as ghcr.io/your-org/canvas.' >&2; exit 2;
}

public_url=https://$site
package_version=${CANVAS_PACKAGE_VERSION:-}
project_name=${CANVAS_PACKAGE_PROJECT:-}
if [ -f .env ]; then
    grep -Fxq "CANVAS_PUBLIC_URL=$public_url" .env || {
        echo 'Existing .env belongs to a different address. Use a fresh checkout or update that deployment deliberately.' >&2; exit 1;
    }
    if [ "$frontend" != disabled ]; then
        grep -Fxq "CANVAS_FRONTEND_ORIGIN=$frontend" .env || {
            echo 'The frontend differs from the existing .env. Update CANVAS_FRONTEND_ORIGIN there before retrying.' >&2; exit 1;
        }
    fi
    if [ "$images" != canvas ]; then
        grep -Fxq "CANVAS_IMAGE_PREFIX=$images" .env || {
            echo 'The image prefix differs from the existing .env. Verify CANVAS_IMAGE_PREFIX there before retrying.' >&2; exit 1;
        }
    fi
    frontend=$(sed -n 's/^CANVAS_FRONTEND_ORIGIN=//p' .env)
    images=$(sed -n 's/^CANVAS_IMAGE_PREFIX=//p' .env)
    frontend=${frontend:-disabled}
    images=${images:-canvas}
    echo 'Using the existing .env.'
else
    command -v openssl >/dev/null || { echo 'Install openssl to generate deployment credentials.' >&2; exit 1; }
    db_password=$(openssl rand -hex 32)
    admin_password=$(openssl rand -hex 32)
    umask 077
    configured=$(sed -e 's/^CANVAS_BIND=.*/CANVAS_BIND=0.0.0.0/' \
            -e 's/^CANVAS_HTTP_PORT=.*/CANVAS_HTTP_PORT=80/' \
            -e 's/^CANVAS_HTTPS_PORT=.*/CANVAS_HTTPS_PORT=443/' \
            -e "s|^CANVAS_SITE=.*|CANVAS_SITE=$site|" \
            -e "s|^CANVAS_PUBLIC_URL=.*|CANVAS_PUBLIC_URL=$public_url|" \
            -e "s|^CANVAS_OIDC_REDIRECT_URI=.*|CANVAS_OIDC_REDIRECT_URI=$public_url/|" \
            -e "s/replace-with-random-32-byte-password/$db_password/" \
            -e "s/replace-with-different-random-32-byte-password/$admin_password/" \
            deploy/env.example)
    (
        set -C
        printf '%s\n\nCANVAS_FRONTEND_ORIGIN=%s\nCANVAS_IMAGE_PREFIX=%s\n' \
            "$configured" "$frontend" "$images" > .env
        if [ -n "$package_version" ]; then
            sed -i "s|^CANVAS_VERSION=.*|CANVAS_VERSION=$package_version|; s|^CANVAS_AUTH_ISSUER=.*|CANVAS_AUTH_ISSUER=$public_url/api/organization-auth|; s|^CANVAS_AUTH_AUDIENCE=.*|CANVAS_AUTH_AUDIENCE=canvas|; s|^CANVAS_OIDC_ISSUER=.*|CANVAS_OIDC_ISSUER=$public_url/api/organization-auth|" .env
            printf 'COMPOSE_PROFILES=local-auth\nCOMPOSE_PROJECT_NAME=%s\n' "$project_name" >> .env
            if [ "$frontend" != disabled ]; then
                printf 'CANVAS_SHARED_OIDC_CLIENT_ID=canvas-shared\n' >> .env
            fi
        fi
    )
    echo 'Created private .env.'
fi
[ "$configure_only" = false ] || exit 0

docker compose version >/dev/null
docker compose config --quiet
echo "Starting Canvas at $public_url. DNS must point to this server and TCP 80 and 443 must be reachable."
if [ -n "$package_version" ]; then
    docker compose up --no-build --pull never -d --wait --wait-timeout 300
elif [ "$images" = canvas ]; then
    docker compose build database web
    docker compose up --no-build -d --wait --wait-timeout 300
else
    docker compose up --no-build --pull always -d --wait --wait-timeout 300
fi

mkdir -p work
response_headers=$(mktemp work/install-headers.XXXXXX)
trap 'rm -f "$response_headers"' EXIT HUP INT TERM
curl -fsS --retry 8 --retry-all-errors --retry-delay 3 --max-time 8 "$public_url/api/health" >/dev/null
instance_id=$(curl -fsS --max-time 8 "$public_url/api/instance" | docker compose exec -T database jq -er '.id | select(test("^[a-f0-9]{64}$"))')
socket_origin=$public_url
if [ "$frontend" != disabled ]; then
    socket_origin=$frontend
    curl -fsS --max-time 8 -D "$response_headers" -o /dev/null -X OPTIONS \
        -H "Origin: $frontend" -H 'Access-Control-Request-Method: POST' \
        -H 'Access-Control-Request-Headers: Authorization' "$public_url/v1/identity/websocket-token"
    awk -v origin="$frontend" 'tolower($1)=="access-control-allow-origin:" { sub(/\r$/, "", $2); if ($2==origin) ok=1 } END { exit !ok }' "$response_headers" || {
        echo 'HTTPS works, but the shared frontend is missing its CORS permission.' >&2; exit 1;
    }
fi
# An upgraded WebSocket stays open. The timeout bounds this handshake probe.
curl -sS --http1.1 --max-time 4 -D "$response_headers" -o /dev/null \
    -H "Origin: $socket_origin" -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
    -H 'Sec-WebSocket-Protocol: v2.bsatn.spacetimedb' \
    "$public_url/v1/database/$instance_id/subscribe" 2>/dev/null || :
grep -Eq '^HTTP/1\.1 101([[:space:]]|$)' "$response_headers" || {
    echo 'HTTPS works, but the live database WebSocket could not upgrade. Check the proxy logs.' >&2; exit 1;
}

echo "Canvas is reachable at $public_url. HTTPS and the WebSocket handshake passed."
if [ -n "$package_version" ]; then
    issuer=$(sed -n 's/^CANVAS_OIDC_ISSUER=//p' .env)
    if [ "$issuer" = "$public_url/api/organization-auth" ]; then
        curl -fsS --max-time 8 "$issuer/.well-known/openid-configuration" |
            docker compose exec -T database jq -e --arg issuer "$issuer" '.issuer == $issuer' >/dev/null
    fi
    exit 0
fi
if [ "$frontend" != disabled ]; then
    echo "Open $frontend, select Connect to an instance, then I have a server address. Enter $public_url."
else
    echo "Open $public_url/?mode=shared to create your browser identity."
fi
echo 'Open Connection settings, expand Advanced connection settings, and copy Your identity.'
if [ -t 0 ]; then
    printf 'Paste your identity to become the first administrator, or press Enter to do it later: '
    read -r identity
    if [ -n "$identity" ]; then
        docker compose exec -T database /app/admin-account.sh "$identity" admin
        echo 'Refresh Canvas and create a workspace. You can now invite teammates.'
        exit 0
    fi
fi
echo 'To enroll the administrator later, run docker compose exec -T database /app/admin-account.sh YOUR_IDENTITY admin'
