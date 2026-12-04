# deploy/next · M1 独立测试栈

本目录只负责 WeBots V2 的独立 Compose 骨架：PostgreSQL 17 与 Logto 1.46.0。
默认项目名 `wbnext-m1`，与旧 `agent-network`、WeKnora、`peri-swarm` 完全隔离。

## 边界

- 不发布 PostgreSQL 宿主端口；容器内 `postgres:5432`。
- Logto 只绑定 `127.0.0.1:18081`（浏览器）与 `127.0.0.1:18083`（admin）。
- `app`、`acd`、`swarm` 只是 `profiles` 占位，`up -d` 不会启动。
- 真实密码只存在于目标机运行目录的 `.env`（0600），不进入仓库。
- 不执行 `docker compose down -v`；不修改旧服务、旧库、旧域名、旧 Nginx。

## 目标机运行目录

```bash
install -d -m 0700 /opt/webots-next-runtime
# 将本目录同步到 /opt/webots-next-runtime/compose，并生成 .env
umask 077
cat > /opt/webots-next-runtime/.env <<EOF
COMPOSE_PROJECT_NAME=wbnext-m1
POSTGRES_IMAGE=postgres:17-alpine
POSTGRES_SUPERUSER=postgres
POSTGRES_SUPERUSER_DB=postgres
POSTGRES_SUPERUSER_PASSWORD=$(openssl rand -hex 24)
WEBOTS_DB_PASSWORD=$(openssl rand -hex 24)
LOGTO_DB_PASSWORD=$(openssl rand -hex 24)
ACD_DB_PASSWORD=$(openssl rand -hex 24)
LOGTO_IMAGE=ghcr.io/logto-io/logto:1.46.0
LOGTO_PORT=18081
LOGTO_ADMIN_PORT=18083
LOGTO_ISSUER=http://127.0.0.1:18081
LOGTO_ADMIN_ENDPOINT=http://127.0.0.1:18083
LOGTO_TRUST_PROXY_HEADER=0
WEBOTS_APP_IMAGE=webots-next-app:dev
WEBOTS_APP_PORT=18090
ACD_IMAGE=webots-next-acd:4bf57b8
ACD_DIAG_PORT=18082
ACD_URL=
SWARM_IMAGE=peri-swarm:local
SWARM_DIAG_PORT=18084
SWARM_URL=
EOF
chmod 0600 /opt/webots-next-runtime/.env
```

## 启动与检查

```bash
cd /opt/webots-next-runtime
dc() {
  docker compose --project-name wbnext-m1 --env-file .env -f compose/compose.yaml "$@"
}

dc config --quiet
dc up -d --wait postgres logto
dc ps

curl -fsS http://127.0.0.1:18081/oidc/.well-known/openid-configuration
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18083/
```

三库连通性（容器内执行，不打印密码）：

```bash
dc exec -T postgres psql -U webots_app -d webots -c 'select current_database(), current_user'
dc exec -T postgres psql -U logto -d logto -c 'select current_database(), current_user'
dc exec -T postgres psql -U acd -d acd -c 'select current_database(), current_user'
```

首次初始化只在空数据卷执行。若卷已存在，修改 `.env` 密码不会自动改数据库密码；
需要轮换时用 `ALTER ROLE` 并同步 `.env`，不要删除卷。

Logto 1.46 会为每个 tenant 创建 `logto_tenant_*` 角色，因此：

- `logto` 角色需要 `CREATEROLE`（初始化脚本已授予，不要改成最小权限）。
- `logto` 库必须保留 PUBLIC 的 `CONNECT`（tenant 角色依赖它）；表级权限仍由
  Logto alteration 控制。

## Logto 首次管理员

`db seed` 只初始化配置、tenant 和 OIDC 密钥，不创建管理员（`users` 为 0）。
首次需要：

```bash
ssh -N -L 18083:127.0.0.1:18083 -L 18081:127.0.0.1:18081 webots
# 浏览器打开 http://127.0.0.1:18083/ 创建第一个管理员
```

管理员创建属于浏览器步骤，CLI 不提供非交互命令；不要用伪造的 discovery 成功代替。
目标机访问 `api.pwnedpasswords.com` 正常（HTTP 200），首次创建不会被 HIBP 检查卡住。

## 未包含（阻塞）

- Nginx vhost / TLS：`v2.<host>` 域名与证书尚未提供，本轮不新增或修改任何 Nginx。
- `app`、`acd`、`swarm` 只保留 profiles 占位；M1 本轮不启动、不验证。

## 重启与数据保留

```bash
dc restart postgres logto
dc ps
curl -fsS http://127.0.0.1:18081/oidc/.well-known/openid-configuration
```

`postgres-data` 是项目命名卷；`restart` 或 `up -d --force-recreate postgres logto`
都不会丢数据。禁止 `down -v`。

## 端口

| 端口 | 用途 | 绑定 |
|---|---|---|
| 18081 | Logto OIDC / 登录 | 127.0.0.1 |
| 18083 | Logto Admin Console | 127.0.0.1 |
| 18082 | ACD 诊断（占位） | 127.0.0.1 |
| 18084 | Swarm 诊断（占位） | 127.0.0.1 |
| 18090 | app（占位） | 127.0.0.1 |

18080 属于 WeKnora，8792 属于旧 WeBots，均不使用。
