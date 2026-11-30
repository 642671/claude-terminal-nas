#!/usr/bin/env bash
# Build the image for one TOS architecture on a running Docker host.
# Usage: scripts/build-image.sh x86_64|aarch64
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
ARCH=${1:-x86_64}
VERSION=1.0.0
cd "$ROOT"

for file in app/entrypoint.sh app/claude-wrapper.sh vendor/claude-linux-amd64 vendor/claude-linux-arm64 vendor/ttyd-amd64 vendor/ttyd-arm64; do
  [ -f "$file" ] || { echo "missing $file (run scripts/fetch-vendor.sh first)" >&2; exit 1; }
done
chmod 0755 app/entrypoint.sh app/claude-wrapper.sh vendor/claude-linux-* vendor/ttyd-*

case "$ARCH" in
  x86_64)
    docker pull --platform linux/amd64 node:22-bookworm-slim >/dev/null
    docker build --build-arg ARCH=amd64 -t "claude-code-terminal:${VERSION}-x86_64" .
    docker tag "claude-code-terminal:${VERSION}-x86_64" "claude-code-terminal:${VERSION}"
    ;;
  aarch64)
    bash scripts/build-arm64.sh "$VERSION"
    ;;
  *)
    echo "architecture must be x86_64 or aarch64" >&2
    exit 1
    ;;
esac

docker image inspect "claude-code-terminal:${VERSION}-${ARCH}" --format '{{.Architecture}} {{.Os}} {{.Size}}'
