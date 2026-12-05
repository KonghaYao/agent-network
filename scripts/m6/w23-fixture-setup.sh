#!/usr/bin/env bash
# M6-03 W23 disposable fixture. Creates a one-off PostgreSQL, a clone of the
# live M6 data and a second app container on :18095. It never stops, recreates
# or writes to the live wbnext-m6 containers, volumes or database.
set -euo pipefail

RUNTIME=/opt/webots-next-m6
FIX=/tmp/wbnext-m603-w23
REPO="${W23_REPO:-$RUNTIME/repo-m6-03}"
IMAGE="${W23_APP_IMAGE:-webots-next-app:m6-03}"
PG=wbnext-m603-w23-pg
APP=wbnext-m603-w23-app
NET=wbnext-m603-w23-net
PORT=18095

log() { printf '%s\n' "$*"; }

install -d -m 0700 "$FIX"

# Read individual keys; the .env is not shell-safe (scopes contain spaces).
env_get() {
  grep -E "^$1=" "$RUNTIME/.env" | head -1 | cut -d= -f2-
}
LOGTO_ISSUER="$(env_get LOGTO_ISSUER)"
LOGTO_API_RESOURCE="$(env_get LOGTO_API_RESOURCE)"
LOGTO_API_SCOPES="$(env_get LOGTO_API_SCOPES)"
LOGTO_DEFAULT_ORGANIZATION_ID="$(env_get LOGTO_DEFAULT_ORGANIZATION_ID)"
MCP_ORGANIZATION_ID="$(env_get MCP_ORGANIZATION_ID)"
MCP_REQUIRED_SCOPES="$(env_get MCP_REQUIRED_SCOPES)"

if [ ! -s "$FIX/pg.env" ]; then
  umask 077
  printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 24)" > "$FIX/pg.env"
fi
# shellcheck disable=SC1091
. "$FIX/pg.env"

if ! docker network inspect "$NET" >/dev/null 2>&1; then
  docker network create "$NET" >/dev/null
  log "network created: $NET"
fi

if ! docker inspect "$PG" >/dev/null 2>&1; then
  docker run -d --name "$PG" --label m6=03-w23 \
    --network "$NET" \
    -e POSTGRES_PASSWORD="$POSTGRES_PASSWORD" -e POSTGRES_DB=webots \
    -p 127.0.0.1:55434:5432 \
    -v wbnext-m603-w23-pgdata:/var/lib/postgresql/data \
    postgres:17-alpine >/dev/null
  log "postgres started: $PG"
fi

for _ in $(seq 1 60); do
  if docker exec "$PG" pg_isready -U postgres -d webots >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$PG" psql -U postgres -d webots -c 'create schema if not exists webots' >/dev/null

if [ ! -s "$FIX/migrated" ]; then
  docker run --rm --network "$NET" \
    -e DATABASE_URL="postgres://postgres:$POSTGRES_PASSWORD@$PG:5432/webots" \
    "$IMAGE" bun apps/server/src/cli/migrate.ts
  touch "$FIX/migrated"
fi

if [ ! -s "$FIX/cloned" ]; then
  # Read-only dump of the live database; the live container is not modified.
  docker exec wbnext-m6-postgres-1 pg_dump -U webots_app -d webots \
    --data-only --schema=webots --no-owner --no-privileges --disable-triggers \
    --exclude-table=webots.schema_migrations \
    | docker exec -i "$PG" psql -U postgres -d webots -v ON_ERROR_STOP=1 >/dev/null
  touch "$FIX/cloned"
  log "data cloned from wbnext-m6-postgres-1"
fi

docker rm -f "$APP" >/dev/null 2>&1 || true

docker run -d --name "$APP" --label m6=03-w23 \
  --network "$NET" --add-host=host.docker.internal:host-gateway \
  -p "127.0.0.1:$PORT:$PORT" \
  --env-file "$RUNTIME/logto-web.env" \
  --env-file "$RUNTIME/logto-m2m.env" \
  --env-file "$RUNTIME/app-secrets.env" \
  --env-file "$RUNTIME/acd.env" \
  -e HOST=0.0.0.0 -e PORT="$PORT" \
  -e DATABASE_URL="postgres://postgres:$POSTGRES_PASSWORD@$PG:5432/webots" \
  -e APP_ORIGIN="http://127.0.0.1:$PORT" \
  -e LOGTO_ISSUER="${LOGTO_ISSUER:?}" \
  -e LOGTO_INTERNAL_BASE_URL=http://logto:3001 \
  -e LOGTO_REDIRECT_URI="http://127.0.0.1:$PORT/auth/callback" \
  -e LOGTO_POST_LOGOUT_REDIRECT_URI="http://127.0.0.1:$PORT/" \
  -e LOGTO_API_RESOURCE="${LOGTO_API_RESOURCE:?}" \
  -e LOGTO_API_SCOPES="${LOGTO_API_SCOPES:?}" \
  -e LOGTO_DEFAULT_ORGANIZATION_ID="${LOGTO_DEFAULT_ORGANIZATION_ID:?}" \
  -e MCP_ORGANIZATION_ID="${MCP_ORGANIZATION_ID:?}" \
  -e MCP_REQUIRED_SCOPES="${MCP_REQUIRED_SCOPES:-network:read}" \
  -e ACD_URL=http://host.docker.internal:18096 \
  -e ACD_SIGNING_PRIVATE_KEY_FILE=/run/secrets/acd-signing-key.pem \
  -e SWARM_URL=http://host.docker.internal:18097 \
  -e COORDINATOR_TOKEN_SECRET= \
  -v "$RUNTIME/acd/trusted-private.pem:/run/secrets/acd-signing-key.pem:ro" \
  "$IMAGE" >/dev/null
log "isolated app started: $APP on 127.0.0.1:$PORT"

docker network connect wbnext-m6_backend "$APP" 2>/dev/null || true
docker network connect --alias app-m603 wbnext-m6-shared "$APP" 2>/dev/null || true

log "fixture ready. live containers were not stopped or recreated."
