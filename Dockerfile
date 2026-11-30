FROM node:22-bookworm-slim

LABEL org.opencontainers.image.source="https://github.com/642671/claude-terminal-nas"
LABEL org.opencontainers.image.description="Claude Code terminal for TOS 7"

# ARCH is amd64 or arm64. The final stage deliberately has no RUN instruction:
# the aarch64 image is assembled on an x86 build host from the arm64 base image
# and pre-fetched binaries, without qemu emulation.
ARG ARCH=amd64

ENV NODE_NO_WARNINGS=1 \
    TZ=Asia/Shanghai \
    HOME=/data/home \
    XDG_CACHE_HOME=/data/home/.cache \
    PORT=8080

COPY --chown=1000:1000 data/ /data/
COPY --chown=0:0 app/ /app/
COPY vendor/claude-linux-${ARCH} /usr/local/bin/claude-real
COPY vendor/ttyd-${ARCH} /usr/local/bin/ttyd
COPY app/claude-wrapper.sh /usr/local/bin/claude

USER 1000:1000
WORKDIR /app
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
