#!/bin/sh
# Package the built frontend and WASM with Linux x86-64 runtime binaries.
set -eu
cd "$(dirname "$0")/.."
module=${1:-work/target/wasm32-unknown-unknown/debug/canvas_module.wasm}
web_image=${2:-canvas-demo-web:working}
database_image=${3:-canvas-database:0.1.0}
[ -f "$module" ] && [ -f dist/index.html ] || {
    echo 'Build the frontend and WASM before packaging.' >&2
    exit 1
}
mkdir -p work
stage=$(mktemp -d work/package-demo.XXXXXX)
database=
web=
proxy=
cleanup() {
    for container in "$database" "$web" "$proxy"; do
        if [ -n "$container" ]; then docker rm "$container" >/dev/null; fi
    done
    rm -rf -- "$stage"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
mkdir -p "$stage/bin" "$stage/deploy/routes" "$stage/scripts"
database=$(docker create --platform linux/amd64 "$database_image")
web=$(docker create --platform linux/amd64 "$web_image")
proxy=$(docker create --platform linux/amd64 caddy:2.10.2-alpine)
docker cp "$database:/opt/spacetime/spacetimedb-standalone" "$stage/bin/"
docker cp "$database:/opt/spacetime/spacetimedb-cli" "$stage/bin/spacetime"
docker cp "$web:/usr/local/bin/canvas-companion" "$stage/bin/"
docker cp "$proxy:/usr/bin/caddy" "$stage/bin/"
chmod 0755 "$stage/bin/"*
cp -R dist "$stage/"
cp "$module" "$stage/canvas.wasm"
cp deploy/database-start.sh deploy/publish.sh deploy/admin-account.sh deploy/admin-claim.sh deploy/demo-stack.sh \
    deploy/canvas-demo.service deploy/canvas-demo-https.service deploy/Caddyfile "$stage/deploy/"
cp deploy/routes/accounts.caddy "$stage/deploy/routes/"
cp scripts/control-plane.mjs "$stage/scripts/"
cp LICENSE NOTICE "$stage/"
bundle=work/canvas-demo-linux-amd64.tar.gz
tar -czf "$bundle.tmp" -C "$stage" .
mv "$bundle.tmp" "$bundle"
sha256sum "$bundle"
