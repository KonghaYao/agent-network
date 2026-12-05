#!/usr/bin/env bash
# M6-03 W23 teardown. Removes ONLY the disposable fixture containers, network
# and volume. It never runs `down -v` against wbnext-m6 and never stops a live
# container.
set -euo pipefail

APP=wbnext-m603-w23-app
PG=wbnext-m603-w23-pg
NET=wbnext-m603-w23-net
VOL=wbnext-m603-w23-pgdata

docker rm -f "$APP" >/dev/null 2>&1 || true
docker rm -f "$PG" >/dev/null 2>&1 || true
docker network rm "$NET" >/dev/null 2>&1 || true
docker volume rm "$VOL" >/dev/null 2>&1 || true
rm -rf /tmp/wbnext-m603-w23
printf 'fixture removed: %s %s %s %s\n' "$APP" "$PG" "$NET" "$VOL"
