#!/usr/bin/env bash
# Create the four-file TOS Docker application package for one architecture.
# The image must be loaded on the NAS before installing (see README).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
ARCH=${1:-x86_64}
VERSION=${2:-1.0.0}
case "$ARCH" in
  x86_64) PLATFORM=x86_64 ;;
  aarch64) PLATFORM=aarch64 ;;
  *) echo "architecture must be x86_64 or aarch64" >&2; exit 1 ;;
esac

mkdir -p "$ROOT/dist"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

sed "s/\"platform\": \"x86_64\"/\"platform\": \"${PLATFORM}\"/" "$ROOT/packaging/config.ini" > "$TMP/config.ini"
cp "$ROOT/packaging/docker-compose.yml" "$TMP/docker-compose.yml"
cp "$ROOT/packaging/claude-code-terminal.lang" "$TMP/claude-code-terminal.lang"
cp "$ROOT/packaging/claude-code-terminal.svg" "$TMP/claude-code-terminal.svg"

OUT="$ROOT/dist/claude-code-terminal_${VERSION}_${ARCH}.tar.gz"
tar --owner=0 --group=0 --numeric-owner -czf "$OUT" -C "$TMP" \
  config.ini docker-compose.yml claude-code-terminal.lang claude-code-terminal.svg

echo "package: $OUT"
tar -tzf "$OUT"
NAME=$(basename "$OUT")
( cd "$ROOT/dist" && sha256sum "$NAME" > "$NAME.sha256" )
cat "$ROOT/dist/$NAME.sha256"
