# deploy/next · WeBots V2 隔离栈

本目录负责 WeBots V2 的独立 Compose 栈：PostgreSQL 17、Logto 1.46、app（BFF + API +
构建后的 Web），以及可选的 ACD。默认项目名 `wbnext-m1`，与旧 `agent-network`、WeKnora、
旧 `peri-swarm` 完全隔离。Swarm 是另一个独立项目 `wbnext-m1-swarm`，见
[`deploy/next/swarm/`](swarm/README.md)。

M6 最终独立栈使用 `wbnext-m6` / `wbnext-m6-swarm`，模板为
[`m6.env.example`](m6.env.example)、[`m6-acd.override.yaml`](m6-acd.override.yaml) 与
[`swarm/m6.env.example`](swarm/m6.env.example)；部署记录见
[`docs/next/M6-01-bootstrap.md`](../../docs/next/M6-01-bootstrap.md)。

## 边界

- 不发布 PostgreSQL 宿主端口；容器内 `postgres:5432`。
- Logto 只绑定 `127.0.0.1:18081`（浏览器）与 `127.0.0.1:18083`（admin）。
- app 只绑定 `127.0.0.1:18090`，默认不随 `up -d` 启动，使用 `--profile app`。
- ACD 是真实服务，使用 `--profile acd` 按需启动，只绑定 `127.0.0.1:18082`；未配置
  ACD 私钥/服务 token 时不要启动该 profile。
- Swarm 使用独立项目 `wbnext-m1-swarm`（`deploy/next/swarm/`），不在本文件内定义。
- app 与 `wbnext-m1-swarm` 仅通过 external network `wbnext-next-shared` 互通；旧
  `peri-swarm` 不加入该网络。
- 真实密码/secret 只存在于目标机运行目录的 0600 文件，不进入仓库。
- 旧 `8792` 服务、旧 SQLite、旧域名、旧 Nginx、旧 systemd 均不动。禁止
  `docker compose down -v`。

## 运行目录

仓库与运行配置分离：

```text
/opt/webots-next-runtime/
├── .env                    # Compose 变量，0600
├── repo/                   # 本仓库（不含 node_modules/.git）
├── logto-web.env           # Web app 凭据，0600
├── logto-m2m.env           # 管理 API / M2M 凭据，0600
├── app-secrets.env         # SESSION_SECRET / COORDINATOR_TOKEN_SECRET / SWARM_API_KEY，0600
├── acd.env                 # ACD 服务 token / issuer / audience，0600
├── acd-signing-key.pem     # Ed25519 私钥，app uid 0400
└── swarm/                  # 独立 Swarm 运行目录，见 swarm/README.md
```

`deploy/next/compose.yaml` 的默认值就是以上路径；如使用别的目录，设置
`WEBOTS_REPO_PATH`、`WEBOTS_WEB_ENV_FILE`、`WEBOTS_M2M_ENV_FILE`、
`WEBOTS_APP_SECRET_ENV_FILE`、`WEBOTS_ACD_ENV_FILE` 与 `ACD_SIGNING_KEY_FILE` 覆盖。

## 首次配置

```bash
install -d -m 0700 /opt/webots-next-runtime
# 将本仓库同步到 /opt/webots-next-runtime/repo（不含 node_modules/.git）
umask 077
cp deploy/next/.env.example /opt/webots-next-runtime/.env
# 编辑 .env，把所有 CHANGE_ME 换成 openssl rand -hex 24/32 生成的值
chmod 0600 /opt/webots-next-runtime/.env
```

`.env` 关键值与 `deploy/next/compose.yaml` 对齐：

```bash
COMPOSE_PROJECT_NAME=wbnext-m1
POSTGRES_IMAGE=postgres:17-alpine
POSTGRES_SUPERUSER=postgres
POSTGRES_SUPERUSER_DB=postgres
POSTGRES_SUPERUSER_PASSWORD=<generated>
WEBOTS_DB_PASSWORD=<generated>
LOGTO_DB_PASSWORD=<generated>
ACD_DB_PASSWORD=<generated>

LOGTO_IMAGE=ghcr.io/logto-io/logto:1.46.0
LOGTO_PORT=18081
LOGTO_ADMIN_PORT=18083
LOGTO_ISSUER=http://127.0.0.1:18081
LOGTO_ADMIN_ENDPOINT=http://127.0.0.1:18083
LOGTO_TRUST_PROXY_HEADER=0

WEBOTS_APP_IMAGE=webots-next-app:dev
WEBOTS_APP_PORT=18090
WEBOTS_REPO_PATH=/opt/webots-next-runtime/repo
WEBOTS_WEB_ENV_FILE=/opt/webots-next-runtime/logto-web.env
WEBOTS_M2M_ENV_FILE=/opt/webots-next-runtime/logto-m2m.env
WEBOTS_APP_SECRET_ENV_FILE=/opt/webots-next-runtime/app-secrets.env
APP_ORIGIN=http://127.0.0.1:18090
LOGTO_INTERNAL_BASE_URL=http://logto:3001
LOGTO_REDIRECT_URI=http://127.0.0.1:18090/auth/callback
LOGTO_POST_LOGOUT_REDIRECT_URI=http://127.0.0.1:18090/
LOGTO_API_RESOURCE=https://v2.net.peri-code.dev/api
LOGTO_API_SCOPES=network:read network:write task:read task:write file:read file:write
LOGTO_DEFAULT_ORGANIZATION_ID=<org id>
MCP_ORGANIZATION_ID=<org id>
MCP_REQUIRED_SCOPES=network:read

ACD_IMAGE=webots-next-acd:4bf57b8-wb1
ACD_DIAG_PORT=18082
ACD_URL=http://acd:8090
WEBOTS_ACD_ENV_FILE=/opt/webots-next-runtime/acd.env
ACD_SIGNING_KEY_FILE=/opt/webots-next-runtime/acd-signing-key.pem

# app 容器内访问 Swarm 的服务名；宿主机入口是 127.0.0.1:18084。
SWARM_URL=http://swarm:8080
COORDINATOR_MCP_URL=http://app:18090/mcp/coordinator
NEXT_SHARED_NETWORK=wbnext-next-shared
```

`logto-web.env`、`logto-m2m.env`、`app-secrets.env` 由
`scripts/logto-bootstrap.mjs`、`scripts/logto-web-bootstrap.mjs` 或运维流程写入。
`SESSION_SECRET` 与 `COORDINATOR_TOKEN_SECRET` 可用 `openssl rand -hex 32` 生成；后者
至少 32 字节。`SWARM_API_KEY` 同时写入 `app-secrets.env` 与独立 Swarm 的 `swarm.env`。

## 启动与检查

```bash
cd /opt/webots-next-runtime
dc() {
  docker compose --project-name wbnext-m1 --env-file .env \
    -f repo/deploy/next/compose.yaml "$@"
}

dc config --quiet
# app ↔ 独立 Swarm 的共享网络；只需创建一次，旧栈不加入。
docker network inspect wbnext-next-shared >/dev/null 2>&1 || \
  docker network create --driver bridge wbnext-next-shared
dc up -d --wait postgres logto
dc --profile app build app
dc --profile app up -d app
dc ps

curl -fsS http://127.0.0.1:18081/oidc/.well-known/openid-configuration
curl -fsS http://127.0.0.1:18090/healthz
curl -fsS http://127.0.0.1:18090/readyz
```

`/readyz` 真实探测 PostgreSQL 与 Logto discovery；ACD/Swarm 配置后会加入硬依赖检查。
未配置时对应依赖显示 `not_configured`，不阻塞 Network/Project/Board。

若 Docker Hub 不可达，可先拉镜像站并打回标准 tag：

```bash
docker pull docker.m.daocloud.io/oven/bun:1.4.2-alpine
docker tag docker.m.daocloud.io/oven/bun:1.4.2-alpine oven/bun:1.4.2-alpine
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

## Logto 首次管理员与 tenant

`db seed` 只初始化配置、tenant 和 OIDC 密钥，不创建管理员（`users` 为 0）。
首次需要：

```bash
ssh -N -L 18083:127.0.0.1:18083 -L 18081:127.0.0.1:18081 webots
# 浏览器打开 http://127.0.0.1:18083/ 创建第一个管理员
```

管理员创建属于浏览器步骤，CLI 不提供非交互命令；不要用伪造的 discovery 成功代替。
Logto OSS 首次管理员位于 `admin` tenant，不能登录 `default` tenant 的 Web app。
`scripts/logto-web-bootstrap.mjs` 会在 `default` tenant 创建 demo 人类并加入组织，密码只写
目标机 0600 env。

## Web 登录

```bash
ssh -N -L 18090:127.0.0.1:18090 -L 18081:127.0.0.1:18081 webots
# 浏览器打开 http://127.0.0.1:18090/
```

登录流程、Cookie 属性、组织切换与 Playwright 断言见
[`docs/next/M1-04-bff.md`](../../docs/next/M1-04-bff.md)。

## Agent 投影与 MCP

Agent 身份必须先在本地投影，之后 `/mcp` 才接受该 app 的 Logto access token。脚本只读取
app id，不读取/写入 client secret：

```bash
dc --profile app exec -T \
  -e AGENT_1_APP_ID=<from logto-agents.env> \
  -e AGENT_2_APP_ID=<from logto-agents.env> \
  app bun apps/server/src/cli/provision-agents.ts
```

重复运行是 no-op（已完成投影时输出 `unchanged`）。MCP 只接受 Modern `2026-07-28`，
`POST`-only；非 POST 返回 `405` 与 `Allow: POST`。Agent token 必须带
`aud=LOGTO_API_RESOURCE`、`organization_id=MCP_ORGANIZATION_ID` 与
`MCP_REQUIRED_SCOPES`；换 token 时必须显式传 `organization_id`，否则 Logto 不返回
组织/scope 声明：

```bash
# 只在目标机 shell 中使用，不打印 token
curl -sS -u "$AGENT_1_APP_ID:$AGENT_1_APP_SECRET" \
  -d "grant_type=client_credentials" \
  -d "resource=$LOGTO_API_RESOURCE" \
  -d "organization_id=$MCP_ORGANIZATION_ID" \
  -d "scope=network:read network:write" \
  "http://127.0.0.1:18081/oidc/token"
```

工具目录：

- 默认 `/mcp`：17 个（6 network、5 task、6 file）；只读 token 11 个。
- `/mcp/manual`：20 个，增加 `delivery_claim`、`delivery_renew`、`delivery_finish`。
- `/mcp/coordinator`：Coordinator 代表能力 token 使用同一目录。

完整目录与错误码见 [`docs/next/W19-mcp-catalog.md`](../../docs/next/W19-mcp-catalog.md)
与 [`docs/next/M1-05-mcp.md`](../../docs/next/M1-05-mcp.md)。

## Files / ACD（可选）

app 通过后端网络服务名 `acd:8090` 访问 ACD；不在仓库保存任何 token 或私钥。启用前准备：

```bash
cat > /opt/webots-next-runtime/acd.env <<EOF
ACD_SERVICE_TOKEN=...
ACD_TRUSTED_ISSUER=https://wbnext-m1.test/acd
ACD_TRUSTED_AUDIENCE=acd.webots-next
EOF
chmod 0600 /opt/webots-next-runtime/acd.env

# 只复制 Ed25519 私钥，owner 必须是 app 容器 uid 1000，mode 0400。
install -o 1000 -g 1000 -m 0400 \
  /opt/webots-next-runtime/acd-spike/trusted-private.pem \
  /opt/webots-next-runtime/acd-signing-key.pem
```

`.env` 中确认：

```bash
ACD_URL=http://acd:8090
WEBOTS_ACD_ENV_FILE=/opt/webots-next-runtime/acd.env
ACD_SIGNING_KEY_FILE=/opt/webots-next-runtime/acd-signing-key.pem
ACD_TIMEOUT_MS=5000
ACD_TOKEN_TTL_SECONDS=45
```

启动 ACD：

```bash
dc --profile acd up -d --wait acd
curl -fsS http://127.0.0.1:18082/healthz
```

未配置完整时不注册 `file_*` 工具/路由，`/readyz` 的 ACD 检查为 `not_configured`。ACD
停止时 app 仍提供 Network/Project/Board，但 `/readyz` 返回 503；项目 Library 保持
`provisioning/error`，恢复后 `POST /api/files/projects/:id/library/retry` 重试，不会创建
第二个 Space。

迁移顺序：`0002_files.sql` 建文件表，`0006_file_refs_foreign_keys.sql` 在 0003/0005 之后补
`message_attachments`/`tasks` 的外键；全新库与已应用 0003/0005 的库都可直接运行。

真实验收脚本（在 `wbnext-m1_backend` 网络内，使用真实 Agent token）：

```bash
docker run --rm --network wbnext-m1_backend \
  -v /opt/webots-next-runtime/repo:/app -w /app \
  --env-file /opt/webots-next-runtime/acd.env \
  --env-file /opt/webots-next-runtime/logto-agents.env \
  -e APP_INTERNAL_ORIGIN=http://app:18090 \
  webots-next-app:dev bun scripts/m3-03a/acceptance.ts
```

详见 [`docs/next/M3-03a-files.md`](../../docs/next/M3-03a-files.md)。

## 独立 Swarm（可选）

`deploy/next/swarm/` 是单独的项目 `wbnext-m1-swarm`：PostgreSQL 16（`peri_session` +
`peri_swarm_state`）、Rivet 3.1.1、`peri-swarm:local` 与 nginx。入口只绑定
`127.0.0.1:18084`，副本端口在 `18100-18199` 内由 Docker 分配，Postgres/Rivet 不发布
宿主端口。运行目录是 `/opt/webots-next-runtime/swarm/`（`swarm.env`、`settings.json`
均 0600）。启动、检查和旧栈保护命令见
[`deploy/next/swarm/README.md`](swarm/README.md) 与
[`docs/next/M4-01-swarm.md`](../../docs/next/M4-01-swarm.md)。

## app ↔ Swarm 共享网络

`wbnext-next-shared` 是独立 external bridge，只连接 `wbnext-m1` 的 `app` 与
`wbnext-m1-swarm` 的 `peri-swarm`/`nginx`；旧 `peri-swarm` 不在其中。

| 方向 | 地址 | 网络别名 |
|---|---|---|
| app → Swarm（`SWARM_URL`） | `http://swarm:8080` | `peri-swarm` 上的 `swarm` |
| app → Swarm nginx | `http://swarm-nginx:80` | `nginx` 上的 `swarm-nginx` |
| Swarm → app MCP | `http://app:18090/mcp/coordinator` | `app` 上的 `app` |
| 宿主机 → Swarm nginx | `http://127.0.0.1:18084` | 仅诊断/运维 |

注意：`SWARM_URL` 是 app 容器内的地址，不能写 `http://127.0.0.1:18084`；后者只在宿主机
有效。容器内自检：

```bash
docker exec wbnext-m1-app-1 wget -qO- http://swarm:8080/healthz
docker exec wbnext-m1-swarm-peri-swarm-1 curl -fsS http://app:18090/healthz
curl -fsS http://127.0.0.1:18090/readyz   # swarm 检查应为 ready
```

app 的 `/readyz` 对 `SWARM_URL` 发起不带凭据的 `/healthz` 探针；真实业务调用仍使用
Swarm API key，不能依赖健康检查代替认证。配置 `SWARM_URL` 后 Swarm 是 `/readyz` 的
硬依赖，Swarm 不可达时 app 会被标记为 not ready。

## 重启与数据保留

```bash
dc restart postgres logto app
dc ps
curl -fsS http://127.0.0.1:18090/healthz
curl -fsS http://127.0.0.1:18090/readyz
```

`postgres-data` 是项目命名卷；`restart` 或 `up -d --force-recreate postgres logto app`
都不会丢数据。Web session 存在 PostgreSQL，app 容器重启后仍可恢复。禁止 `down -v`。

## 端口

| 端口 | 用途 | 绑定 |
|---|---|---|
| 18081 | Logto OIDC / 登录 | 127.0.0.1 |
| 18083 | Logto Admin Console | 127.0.0.1 |
| 18082 | ACD 诊断（`--profile acd`） | 127.0.0.1 |
| 18084 | Swarm nginx（独立项目 `wbnext-m1-swarm`） | 127.0.0.1 |
| 18090 | app / BFF / API / MCP / Web | 127.0.0.1 |

18080 属于 WeKnora，8792 属于旧 WeBots，均不使用。

## 未包含 / 阻塞

- 最终 `v2.<domain>`、TLS 证书与 Nginx vhost：未提供；本轮不新增或修改任何 Nginx。
- HTTP 回环下 Cookie 未设置 Secure；接入 TLS 后设置 `APP_ORIGIN=https://...`、
  `COOKIE_SECURE=1` 并同步 Logto redirect URI。
- PWA 的 loopback 安装资格、离线、更新已验证；最终 standalone 安装与用户验收待 HTTPS。
- 第二台物理机/NetBird 未纳入当前栈；跨机器设备验收仍为 PARTIAL。
- 旧 8792 服务、旧库、旧域名、旧 systemd 保持只读，不在本目录管理。
