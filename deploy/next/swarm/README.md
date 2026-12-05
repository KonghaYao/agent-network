# deploy/next/swarm · M4-01 独立 Peri-Swarm 栈

本目录只包含无 secret 的 Compose、nginx、PostgreSQL 初始化与 Rivet 初始化文件。
真实密码、Rivet token、Peri API key 和模型配置放在目标机
`/opt/webots-next-runtime/swarm/`（目录 `0700`，文件 `0600`），不进入仓库、镜像、
日志或报告。

## 隔离边界

- Compose 项目：`wbnext-m1-swarm`（与旧 `peri-swarm`、`wbnext-m1` 均不同）。
- 容器名/网络/卷由 Compose 项目前缀派生，例如
  `wbnext-m1-swarm-postgres-1`、`wbnext-m1-swarm_swarm-postgres-data`。
- PostgreSQL 16 不发布宿主端口；`peri_session` + `peri_swarm_state` 两库。
- Rivet engine/init 只在本项目网络内；token、pool、namespace 独立。
- `peri-swarm` 使用独立 API key、独立 `swarm-peri-data` 卷（machine-id +
  settings 副本 + workspace）和独立模型配置挂载。
- nginx 只发布 `127.0.0.1:18084`；副本直连端口范围 `18100-18199`。
- 旧 `peri-swarm` 的 `8080`/`8112`/`5432`、旧卷、旧数据库与旧 settings 均不引用。
- 与 `wbnext-m1` app 只通过 external network `wbnext-next-shared` 互通；旧栈不加入。
  `peri-swarm` 在该网络别名为 `swarm`（`8080`），nginx 为 `swarm-nginx`（`80`）。

## 目标机运行目录

```bash
install -d -m 0700 /opt/webots-next-runtime/swarm
cd /opt/webots-next-runtime/swarm
umask 077

cat > swarm.env <<EOF
COMPOSE_PROJECT_NAME=wbnext-m1-swarm
SWARM_POSTGRES_IMAGE=postgres:16-alpine
SWARM_POSTGRES_PASSWORD=$(openssl rand -hex 24)
SWARM_RIVET_IMAGE=rivetdev/engine:latest
SWARM_RIVET_INIT_IMAGE=python:3.12-slim
SWARM_RIVET_ADMIN_TOKEN=$(openssl rand -hex 32)
SWARM_RIVET_POOL=wbnext-m1-swarm
SWARM_RIVET_NAMESPACE=wbnext-m1-swarm
SWARM_IMAGE=peri-swarm:local
SWARM_API_KEY=$(openssl rand -hex 32)
SWARM_SETTINGS_FILE=/opt/webots-next-runtime/swarm/settings.json
SWARM_ENTRY_PORT=18084
SWARM_REPLICA_PORT_RANGE=18100-18199
SWARM_NGINX_IMAGE=nginx:alpine
EOF
chmod 0600 swarm.env

# 受控复制旧模型配置；不要 cat/打印内容。
install -m 0600 -o 10001 -g 10001 \
  /opt/peri-swarm-deploy/config/peri-swarm/settings.json \
  /opt/webots-next-runtime/swarm/settings.json
```

`settings.json` 必须能被容器内的 UID/GID `10001` 读取；目录保持 `0700` 即可，
文件是 `0600`。Compose 以只读方式把它挂到 `/run/secrets/swarm_settings`。

## 启动与检查

```bash
cd /opt/webots-next-runtime/swarm
dc() {
  docker compose --project-name wbnext-m1-swarm --env-file swarm.env \
    -f /opt/webots-next-runtime/repo/deploy/next/swarm/compose.yaml "$@"
}

dc config --quiet
# 与 wbnext-m1 共享的 external network；创建一次，旧栈不加入。
docker network inspect wbnext-next-shared >/dev/null 2>&1 || \
  docker network create --driver bridge wbnext-next-shared
dc up -d --wait
dc ps

curl -fsS http://127.0.0.1:18084/healthz
# app → Swarm 与 Swarm → app 的双向自检
docker exec wbnext-m1-app-1 wget -qO- http://swarm:8080/healthz
docker exec wbnext-m1-swarm-peri-swarm-1 curl -fsS http://app:18090/healthz
```

容器内检查：

```bash
dc exec -T postgres psql -U peri -d peri_session -c 'select current_database(), current_user'
dc exec -T postgres psql -U peri -d peri_swarm_state -c '\dt'
dc exec -T peri-swarm sh -c \
  'curl -fsS -H "Authorization: Bearer $PERI_SWARM_RIVET_TOKEN" \
     "http://rivet-engine:6420/pools/wbnext-m1-swarm/nodes?namespace=wbnext-m1-swarm"'
dc exec -T peri-swarm cat /var/lib/peri-swarm/machine-id
```

期望：`/healthz` 返回 `{"status":"ok"}`；Postgres 两个库可连；`peri_swarm_state`
出现 `swarm_*` 表；Rivet pool 有 1 个 `connected: true` 的 node；machine-id 与旧栈
不同。

## 客户端调用

入口是 nginx 的 `/v1`，Bearer 为 `swarm.env` 中的 `SWARM_API_KEY`：

```bash
set -a; . ./swarm.env; set +a
curl -fsS http://127.0.0.1:18084/healthz
curl -fsS -H "Authorization: Bearer $SWARM_API_KEY" \
  'http://127.0.0.1:18084/v1/agents/sessions?limit=5'
```

Multitask 不是独立的 HTTP 端点：它由 Swarm 内的 Peri Agent 通过 `Agent` 工具
派生子线程完成。客户端仍只使用 `sessions`/`events`/`items`/`turns`/`subagents`。
本镜像在 `environment.type=none` 下关闭了 builtin workspace MCP 面，因此技能目录
为空、`Agent.cwd` 也不支持逐子线程重绑；验收记录必须如实写明这两项限制，不能把
普通并行会话冒充 Multitask 子任务。

## 重启、恢复与停止

```bash
# 只重启本项目网关，保留卷与数据。
dc restart peri-swarm
# 或重建本项目容器（保留命名卷）。
dc up -d --force-recreate peri-swarm

# 仅停止本项目；保留卷、日志与数据。禁止 down -v。
dc stop
```

重启后用原 `logicalId` 查询 session/turns/items/subagents；不要重复派发同一输入。

## 旧栈保护

- 不执行旧 `/opt/peri-swarm-deploy` 的 compose 命令。
- 不对旧 `peri-swarm` 项目执行 `stop`/`restart`/`down`/`down -v`。
- 部署前后记录旧容器 ID、启动时间、端口与卷；发现冲突立即停止并调整本栈端口。
