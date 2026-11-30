#!/bin/sh
# Public `claude` entrypoint: always goes through the configured-model guard.
exec node /app/claude-exec.js "$@"
