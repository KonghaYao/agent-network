#!/bin/sh
# 由 postgres:17-alpine 官方 entrypoint 在空数据卷首次初始化时执行。
# 重复执行安全：角色/数据库均先检查存在性；密码按本次 env 重新设置。
set -eu

: "${POSTGRES_USER:?POSTGRES_USER is required}"
: "${POSTGRES_DB:?POSTGRES_DB is required}"
: "${WEBOTS_DB_PASSWORD:?WEBOTS_DB_PASSWORD is required}"
: "${LOGTO_DB_PASSWORD:?LOGTO_DB_PASSWORD is required}"
: "${ACD_DB_PASSWORD:?ACD_DB_PASSWORD is required}"

psql \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set ON_ERROR_STOP=1 \
  --set webots_password="$WEBOTS_DB_PASSWORD" \
  --set logto_password="$LOGTO_DB_PASSWORD" \
  --set acd_password="$ACD_DB_PASSWORD" \
  --file /opt/webots-next/db/init.sql
