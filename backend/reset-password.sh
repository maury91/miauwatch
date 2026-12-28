#!/bin/sh
# Installed as `reset-password` in the images: docker compose exec miauwatch reset-password <email>
set -e
command=/usr/src/app/backend/src/commands/reset-password.ts
# `docker exec` runs as root; the database belongs to the server's user
if [ "$(id -u)" = 0 ]; then
    exec gosu "${PUID:-1000}:${PGID:-1000}" /usr/local/bin/bun "$command" "$@"
fi
exec /usr/local/bin/bun "$command" "$@"
