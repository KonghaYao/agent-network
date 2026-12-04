#!/bin/sh
# Logto OSS 首次启动：seed -> alteration deploy -> start。
# 1.46.0 的 CLI 将 alteration 挂在 database 子命令下，故使用 `db alteration deploy`。
# db seed --swe 在 configs 表已存在时跳过，容器重启不会重复初始化。
set -eu

cd /etc/logto

npm run cli db seed -- --swe
npm run cli db alteration deploy

exec npm start
