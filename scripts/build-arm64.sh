#!/usr/bin/env bash
# Assemble the aarch64 image on an x86_64 Docker host without qemu build
# emulation. The final image has no RUN instructions, so every payload is
# copied into an arm64 base container and committed as a new image.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
VERSION=${1:-1.0.0}
IMAGE="claude-code-terminal:${VERSION}-aarch64"
BASE=node:22-bookworm-slim
cd "$ROOT"

docker pull --platform linux/arm64 "$BASE" >/dev/null
CID=$(docker create --platform linux/arm64 --user 0:0 "$BASE" /bin/true)
trap 'docker rm -f "$CID" >/dev/null 2>&1 || true' EXIT

chmod 0755 app/entrypoint.sh app/claude-wrapper.sh vendor/claude-linux-arm64 vendor/ttyd-arm64
docker cp app/. "$CID":/app
docker cp data/. "$CID":/data
docker cp vendor/claude-linux-arm64 "$CID":/usr/local/bin/claude-real
docker cp vendor/ttyd-arm64 "$CID":/usr/local/bin/ttyd
docker cp app/claude-wrapper.sh "$CID":/usr/local/bin/claude

docker commit \
  --change 'LABEL org.opencontainers.image.source=https://github.com/642671/claude-terminal-nas' \
  --change 'LABEL org.opencontainers.image.description="Claude Code terminal for TOS 7"' \
  --change 'ENV NODE_NO_WARNINGS=1' \
  --change 'ENV TZ=Asia/Shanghai' \
  --change 'ENV HOME=/data/home' \
  --change 'ENV XDG_CACHE_HOME=/data/home/.cache' \
  --change 'ENV PORT=8080' \
  --change 'USER 1000:1000' \
  --change 'WORKDIR /app' \
  --change 'EXPOSE 8080' \
  --change 'ENTRYPOINT ["/app/entrypoint.sh"]' \
  "$CID" "$IMAGE" >/dev/null

docker tag "$IMAGE" "claude-code-terminal:${VERSION}"
docker image inspect "$IMAGE" --format '{{.Architecture}} {{.Os}} {{.Size}}'
