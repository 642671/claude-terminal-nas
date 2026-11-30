#!/bin/sh
set -eu
exec node --experimental-sqlite --no-warnings /app/server.js
