#!/bin/bash
# Produce one offline-loadable Linux amd64 Canvas release. Docker is needed to run it.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."

version=${1:-}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.-]+)?$ ]] || {
    echo 'Usage: bash scripts/package-release.sh VERSION [--use-built-images]' >&2; exit 2;
}
export CANVAS_VERSION="$version" CANVAS_IMAGE_PREFIX=canvas
export DOCKER_DEFAULT_PLATFORM=linux/amd64
if [[ ${2:-} != --use-built-images ]]; then
    docker compose --env-file deploy/env.example --profile local-auth build database web organization-auth
    docker pull caddy:2.10.2-alpine
    docker pull alpine:3.22.2
fi

mkdir -p work
stage=$(mktemp -d work/package-release.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
directory="$stage/canvas-$version"
mkdir -p "$directory/scripts"
install -m 0755 canvas "$directory/canvas"
cp compose.yaml compose.lan.yaml LICENSE NOTICE "$directory/"
cp deploy/operator-AGENTS.md "$directory/AGENTS.md"
cp -R deploy licenses docs "$directory/"
cp scripts/{install.sh,install-lan.sh,backup.py,restore.py} "$directory/scripts/"
printf '%s\n' "$version" > "$directory/VERSION"
images=("canvas-database:$version" "canvas-web:$version" "canvas-organization-auth:$version" caddy:2.10.2-alpine alpine:3.22.2)
for reference in "${images[@]}"; do
    printf '%s %s\n' "$reference" "$(docker image inspect "$reference" --format '{{.Id}}')"
done > "$directory/IMAGES.list"
docker save -o "$directory/images.tar" "${images[@]}"
(cd -- "$directory" && sha256sum images.tar > IMAGES.sha256)
bundle="work/canvas-$version-linux-amd64.tar.gz"
tar -czf "$bundle.tmp" -C "$stage" "canvas-$version"
mv -f "$bundle.tmp" "$bundle"
sha256sum "$bundle"
