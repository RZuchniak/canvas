#!/usr/bin/env bash
# Run a Canvas board server on this laptop and give it a temporary public HTTPS
# address with a Cloudflare quick tunnel. For trials and demos: the address
# changes each time the tunnel restarts, and old invitation links stop working.
#
# Needs Docker Desktop (or Docker Engine with Compose v2) and cloudflared.
#   macOS:  brew install cloudflared
# Works with the bash that ships with macOS (3.2).
#
#   scripts/host-on-laptop.sh                 start, print the address, offer admin setup
#   scripts/host-on-laptop.sh --stop          stop the tunnel and the Canvas stack
#   scripts/host-on-laptop.sh --prepare       build the images and exit (do this at home)
#   scripts/host-on-laptop.sh --standalone    also serve the app from the tunnel address
#   scripts/host-on-laptop.sh --frontend URL  use another hosted app (https origin)
#
# By default this server only answers the API and WebSockets, and the hosted app at
# https://canvas.robertzuchniak.com is the interface: open it, choose "Connect to
# your own server" and enter the tunnel address. --standalone keeps the old
# behaviour, where the tunnel address serves its own app.
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$root"
state="$root/work/laptop-host"
log="$state/tunnel.log"
pidfile="$state/tunnel.pid"
mkdir -p "$state"

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

need() {
    command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. $2"
}

stop_tunnel() {
    if [[ -f $pidfile ]]; then
        pid=$(cat "$pidfile" 2>/dev/null || true)
        if [[ -n ${pid:-} ]] && kill -0 "$pid" 2>/dev/null; then
            kill "$pid" 2>/dev/null || true
        fi
        rm -f "$pidfile"
    fi
}

# Replace or append KEY=value in .env without relying on sed -i (it differs on macOS).
set_env() {
    local key=$1 value=$2 tmp
    tmp=$(mktemp "$state/env.XXXXXX")
    if [[ -f .env ]]; then grep -v "^${key}=" .env > "$tmp" || true; fi
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
    chmod 600 "$tmp"
    mv "$tmp" .env
}

random_secret() {
    if command -v openssl >/dev/null 2>&1; then openssl rand -hex 32
    else LC_ALL=C tr -dc 'a-f0-9' < /dev/urandom | head -c 64; fi
}

ensure_env() {
    if [[ -f .env ]]; then return; fi
    local sample=deploy/env.example
    [[ -f $sample ]] || die "$sample is missing. Run this from a Canvas checkout."
    local first second
    first=$(random_secret)
    second=$(random_secret)
    umask 077
    awk -v a="$first" -v b="$second" '
        { sub(/replace-with-random-32-byte-password/, a);
          sub(/replace-with-different-random-32-byte-password/, b);
          print }' "$sample" > .env
    say 'Created a private .env with random passwords.'
}

frontend=${CANVAS_LAPTOP_FRONTEND-https://canvas.robertzuchniak.com}
mode=start
while [[ $# -gt 0 ]]; do
    case $1 in
        --help|-h)
            sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
            exit 0 ;;
        --stop) mode=stop ;;
        --prepare) mode=prepare ;;
        --standalone) frontend= ;;
        --frontend)
            shift
            [[ -n ${1:-} ]] || die '--frontend needs an address, for example https://canvas.example.org'
            frontend=$1 ;;
        *) die "Unknown option: $1 (try --help)" ;;
    esac
    shift
done
frontend=${frontend%/}
if [[ -n $frontend && ! $frontend =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
    die "The frontend must be an https origin such as https://canvas.example.org, not '$frontend'."
fi

if [[ $mode == stop ]]; then
    stop_tunnel
    if command -v docker >/dev/null 2>&1; then docker compose stop; fi
    say 'Stopped. Your boards stay in Docker volumes; run the script again to resume.'
    exit 0
fi

need docker 'Install Docker Desktop: https://www.docker.com/products/docker-desktop/'
docker info >/dev/null 2>&1 || die 'Docker is not running. Start Docker Desktop and try again.'
docker compose version >/dev/null 2>&1 || die 'Docker Compose v2 is required.'
need cloudflared 'On macOS: brew install cloudflared'

ensure_env

if [[ $mode == prepare ]]; then
    say 'Building images. The first build compiles Rust and can take a long time.'
    docker compose build
    say 'Images are ready. Next time, run the script without --prepare.'
    exit 0
fi

# 1. The tunnel first: Canvas must be told its public address before it starts.
stop_tunnel
: > "$log"
cloudflared tunnel --no-autoupdate --url http://localhost:8080 > "$log" 2>&1 &
echo $! > "$pidfile"
trap 'stop_tunnel' INT TERM

url=
say 'Opening a temporary Cloudflare address…'
for _ in $(seq 1 45); do
    url=$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$log" 2>/dev/null | head -n 1 || true)
    [[ -n $url ]] && break
    kill -0 "$(cat "$pidfile")" 2>/dev/null || { cat "$log" >&2; die 'cloudflared stopped. See the output above.'; }
    sleep 1
done
[[ -n $url ]] || { cat "$log" >&2; die 'No tunnel address after 45 seconds.'; }

# 2. With a frontend, this server answers only the API and WebSockets for that app.
#    With --standalone it also serves the app, so the address is all anyone needs.
set_env CANVAS_PUBLIC_URL "$url"
set_env CANVAS_BIND 127.0.0.1
set_env CANVAS_HTTP_PORT 8080
set_env CANVAS_FRONTEND_ORIGIN "$frontend"

# Prefer the images that --prepare already built; only compile when they are missing.
if docker compose up -d --no-build >/dev/null 2>&1; then
    say 'Started from the images already built on this machine.'
else
    say 'Images not built yet. Compiling Rust inside Docker; this is the slow step (run --prepare ahead of time).'
    docker compose up -d --build
fi

# 3. Wait until the public address answers, not just the local port.
say "Waiting for $url …"
ready=
for _ in $(seq 1 90); do
    if curl -fsS --max-time 5 "$url/api/instance" 2>/dev/null | grep -q '"'; then ready=1; break; fi
    sleep 2
done
[[ -n $ready ]] || die "The address never answered. Check: docker compose ps, and $log"

if [[ -n $frontend ]]; then
    cat <<EOF

Ready.

  Server address:  $url
  Open the app:    $frontend

In the app, open the workspace menu, choose "Connect to your own server" and enter
the server address above. You have no access yet. Copy your identity from the
notice on the dashboard (or Profile and settings -> Server) and paste it below to
become the administrator, then refresh the app. Create boards and invitation
links there. Press Enter to skip if you already did this.
EOF
else
    cat <<EOF

Ready.

  Open:  $url/?mode=shared

First time on this server? Open that address, enter a name, then copy your
identity from  Profile and settings -> Server  and paste it below to become the
administrator. Guests then join with the board links you create there.
Press Enter to skip if you already did this.
EOF
fi
read -r -p 'Your identity (64 hex characters): ' identity || identity=
if [[ -n ${identity:-} ]]; then
    [[ $identity =~ ^[a-f0-9]{64}$ ]] || die 'That is not a 64-character hex identity.'
    docker compose exec -T database /app/admin-account.sh "$identity" admin
    say 'Done. Refresh the page to see your admin controls.'
fi

say
# A sleeping laptop drops the tunnel; keep it awake while this script runs (macOS).
if command -v caffeinate >/dev/null 2>&1; then caffeinate -dis -w $ & fi

say 'Leave this terminal open: closing it stops the tunnel. Press Ctrl+C to stop the tunnel.'
say "Stop everything:  scripts/host-on-laptop.sh --stop"
wait "$(cat "$pidfile")" 2>/dev/null || true
