#!/usr/bin/env bash
# Fetch the pinned Claude Code native binaries and static ttyd builds.
# Run on a Linux/macOS build host that has npm and curl.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CLAUDE_VERSION=2.1.332
TTYD_VERSION=1.7.7
mkdir -p "$ROOT/vendor"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"

npm pack "@anthropic-ai/claude-code-linux-x64@${CLAUDE_VERSION}" --silent
npm pack "@anthropic-ai/claude-code-linux-arm64@${CLAUDE_VERSION}" --silent

mkdir -p x64 arm64
tar -xzf "anthropic-ai-claude-code-linux-x64-${CLAUDE_VERSION}.tgz" -C x64 package/claude
tar -xzf "anthropic-ai-claude-code-linux-arm64-${CLAUDE_VERSION}.tgz" -C arm64 package/claude
cp x64/package/claude "$ROOT/vendor/claude-linux-amd64"
cp arm64/package/claude "$ROOT/vendor/claude-linux-arm64"
chmod 0755 "$ROOT/vendor/claude-linux-amd64" "$ROOT/vendor/claude-linux-arm64"

curl -fL --retry 3 --max-time 300 -o "$ROOT/vendor/ttyd-amd64" \
  "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.x86_64"
curl -fL --retry 3 --max-time 300 -o "$ROOT/vendor/ttyd-arm64" \
  "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.aarch64"
chmod 0755 "$ROOT/vendor/ttyd-amd64" "$ROOT/vendor/ttyd-arm64"

echo "vendor ready:"
ls -lh "$ROOT/vendor"
