# M6-01 · V2 独立栈与 TLS 入口 bootstrap

执行时间：2026-12-05（目标机 UTC；证据时间戳同）
执行者：M6-01 owner（execution）
状态：**PARTIAL — 新栈与 TLS vhost 已就绪；公网 18443/18444 被云安全组阻断，保留 SSH 隧道**

范围：在目标机 `webots` 从清理后的 HEAD `8254b52` 建立全新 `wbnext-m6` 栈
（新目录/新卷/新库/新端口/新凭据），并新增独立 TLS 入口。未改旧 443、旧
`agent-network` systemd、旧 SQLite、旧 Nginx vhost、旧 DNS、旧仓库。

## 1. 旧服务基线（before）

证据：`evidence/m6/m6-01/before/`。

| 项 | 观测值 |
|---|---|
| `agent-network.service` | active/running，MainPID `235233`，NRestarts `0` |
| 旧 `/health` | `{"ok":true,"env":"production","drive":"enabled",...}` |
| 旧 `/web-version.json` | `deploymentId=r1796370424411-30e44935`，`buildId=sha256:6cc88cf3...` |
| 旧 SQLite | `/var/lib/agent-network/data/agent-network.sqlite`，`pragma quick_check = ok`，137 表，210,636,800 bytes |
| 旧 Nginx | master PID `4028072`；`nginx -t` 成功；443 vhost `/etc/nginx/sites-available/webots-netbird-80` sha256 `71cd4e4e...` |
| 旧公网 443 | `http=200`，证书 CN `webots.hpxing.com.cn` |
| 旧仓库 | `/opt/agent-network` HEAD `4cd02691648b06b0d3fc965e8ff0065240bcf0cc`，仅 `?? backups/` |
| 旧栈 | `peri-swarm`、`WeKnora`、`wbnext-m1*` 均保持运行；未执行 stop/down |

证书（旧 443 与新入口共用）：

| 项 | 值 |
|---|---|
| 证书链 | `/etc/letsencrypt/live/webots.hpxing.com.cn/fullchain.pem` |
| 私钥 | `/etc/letsencrypt/live/webots.hpxing.com.cn/privkey.pem` |
| 签发/到期 | Let's Encrypt YE1，`2026-11-11` → `2027-02-09` |
| SHA-256 指纹 | `B6:49:85:AE:09:2C:90:D6:4F:50:85:07:0F:C8:2C:28:30:80:C3:EA:62:35:52:0B:10:84:F4:9E:B8:82:58:B1` |

## 2. 新栈

| 项 | 值 |
|---|---|
| 运行目录 | `/opt/webots-next-m6/`（0700；env 0600） |
| 源码 | `git archive HEAD` → `/opt/webots-next-m6/repo`，HEAD `8254b526fb8f831060217964b64115dd958dfd4a` |
| Compose 项目 | `wbnext-m6`；Swarm 独立项目 `wbnext-m6-swarm` |
| Compose 文件 | 仓库 `deploy/next/compose.yaml` + ACD override（运行目录副本与 `deploy/next/m6-acd.override.yaml` 一致）；Swarm 用 `deploy/next/swarm/compose.yaml` |
| 环境模板 | `deploy/next/m6.env.example`、`deploy/next/swarm/m6.env.example`（CHANGE_ME，无真实值） |
| 网络 | `wbnext-m6_backend`、`wbnext-m6-shared`、`wbnext-m6-swarm_swarm-backend` |
| 凭据 | 新生成 Postgres/Logto/ACD/Swarm/Rivet 密码、SESSION_SECRET、COORDINATOR_TOKEN_SECRET、SWARM_API_KEY、ACD Ed25519 密钥；未复用 `wbnext-m1` 凭据 |

端口（宿主）：

| 服务 | 绑定 |
|---|---|
| app | `127.0.0.1:18091` → 容器 `18090` |
| Logto | `127.0.0.1:18085` → `3001`；admin `127.0.0.1:18086` → `3002` |
| ACD | `127.0.0.1:18087` → `8090` |
| Swarm nginx | `127.0.0.1:18088` → `80` |
| Swarm replica | `127.0.0.1:18100-18199`（本次分配到 `18113`） |
| M6 Postgres | 不发布宿主端口 |
| TLS | `0.0.0.0:18443` app；`0.0.0.0:18444` Logto；`127.0.0.1:18445` Logto admin |

命名卷（全部新建，未挂载任何 `wbnext-m1*` 卷）：

- `wbnext-m6_postgres-data`、`wbnext-m6_acd-blobs`
- `wbnext-m6-swarm_swarm-postgres-data`、`wbnext-m6-swarm_swarm-rivet-log`
- `wbnext-m6-swarm_swarm-rivet-objects`、`wbnext-m6-swarm_swarm-peri-data`

镜像：

| 服务 | 镜像 | 摘要 |
|---|---|---|
| app | `webots-next-app:m6` | `sha256:2e9c5ed5fcf7e267e0a301d2ef6daf6953906950dc9ff79eb8fd94379b09d28e` |
| Logto | `ghcr.io/logto-io/logto:1.46.0` | `sha256:d5e208ce705cbcf7c79ddba421216eb65413d0b0531aa658fb22a4ba659be983` |
| Postgres | `postgres:17-alpine` | `sha256:f9cf3e1f...` |
| ACD | `webots-next-acd:4bf57b8-wb1` | `sha256:791657bbdb5d7428ad6c50604091a4a493927fc5190383bc0228e4d84e79f393` |
| Swarm PG | `postgres:16-alpine` | `sha256:0f421ecf...` |
| peri-swarm | `peri-swarm:local` | `sha256:ca31ac9b8ff2913fa2123d9814c1ae2a9e1b9711cbd53f63247569a9a0efacf4` |
| Rivet | `rivetdev/engine:latest` | `sha256:35991bab...` |

app 构建上下文为 `git archive HEAD` 的 `apps/`、`packages/`、`adapters/`；`.dockerignore`
排除了 `deploy/`、`docs/`、`evidence/`，因此本轮新增的部署模板不影响镜像内容。

数据库隔离（容器内实测）：

- `webots|webots_app`、`logto|logto`、`acd|acd` 三个新库可连。
- M6 Postgres 的 `HostConfig.PortBindings` 为空；宿主 `5432` 属于旧 `peri-swarm-postgres-1`。
- M6 Swarm machine-id `37fb5875-1cee-42bc-92e9-358af9ba159e`，与 m1 的
  `c8aad027-9719-4ce8-8ce7-b3e43bac05b9` 不同。
- Rivet pool `wbnext-m6-swarm` 有 1 个 `connected:true` 节点。

## 3. 健康与 bootstrap 状态

| 检查 | 结果 |
|---|---|
| `GET http://127.0.0.1:18091/healthz` | 200 `{"status":"ok",...}` |
| `GET http://127.0.0.1:18091/readyz` | 503（`postgres=ready`、`acd=ready`、`swarm=ready`、`logto=probe_not_implemented`） |
| app 容器 | `Up (unhealthy)`：healthcheck 使用 `/readyz`，在 M6-02 写入 Logto Web/M2M 凭据前保持 503 |
| Logto discovery（容器内） | issuer `https://webots.hpxing.com.cn:18444/oidc` |
| ACD `/readyz` | 200 |
| Swarm `/healthz` | `{"status":"ok"}` |
| Swarm → app | `curl http://app:18090/healthz` 200 |
| app → Swarm | `wget http://swarm:8080/healthz` 200 |

`/readyz` 的 `logto=probe_not_implemented` 是预期状态：本轮没有创建 Logto 管理员、
Web app 或 M2M app，也没有跑 WeBots 的 `db:migrate` 或 M6-02 数据 seed；这些属于
M6-02。Logto 镜像 entrypoint 启动时的 `db seed`/alteration 是容器启动步骤，不属于
M6-02 的应用 bootstrap。app 的 `/healthz` 不依赖这些步骤。`.env` 中
`LOGTO_DEFAULT_ORGANIZATION_ID` 与 `MCP_ORGANIZATION_ID` 暂为 `CHANGE_ME_M6`，
M6-02 创建组织后必须替换为真实 ID。

## 4. TLS 入口

新增文件：`/etc/nginx/sites-available/wbnext-m6-tls`（软链到 `sites-enabled`）。
旧 `webots-netbird-80` 443 server 未修改（前后 diff 为空，sha256 仍为 `71cd4e4e...`）。

| 端口 | upstream | 可见性 |
|---|---|---|
| 18443 | app `127.0.0.1:18091` | 设计为公网 |
| 18444 | Logto `127.0.0.1:18085` | 设计为公网 |
| 18445 | Logto admin `127.0.0.1:18086` | 仅回环/SSH 隧道 |

验证（本机 `--resolve`）：

```text
https://webots.hpxing.com.cn:18443/healthz          http=200 tls=0
https://webots.hpxing.com.cn:18444/oidc/.well-known/openid-configuration
  issuer=https://webots.hpxing.com.cn:18444/oidc     http=200 tls=0
https://webots.hpxing.com.cn:18445/                  http=302 tls=0
```

证书在 18443/18444/18445 均由同一 `webots.hpxing.com.cn` 证书服务，有效期至
`2027-02-09`。

### 公网可达性阻塞

从外部 Mac 直接访问：

```text
https://webots.hpxing.com.cn:18443/  -> curl (28) Connection timed out
https://webots.hpxing.com.cn:18444/  -> curl (28) Connection timed out
https://webots.hpxing.com.cn:18445/  -> curl (28) Connection timed out（预期：仅回环）
https://webots.hpxing.com.cn/        -> http=200（旧 443 对照）
```

目标机 `iptables -S INPUT` 为 `-P INPUT ACCEPT`，`ufw` inactive，Nginx 已监听
`0.0.0.0:18443/18444`；因此阻塞在云厂商安全组，而不是主机防火墙。目标机没有
云 API 凭据或 `tccli`，本轮无法自行放行 18443/18444。**需要部署方在云安全组放行
18443/18444（18445 建议只开内网），或继续使用 SSH 隧道。**

SSH 隧道已验证可用：

```bash
ssh -N -L 18443:127.0.0.1:18443 -L 18444:127.0.0.1:18444 webots
curl --resolve webots.hpxing.com.cn:18443:127.0.0.1 \
  https://webots.hpxing.com.cn:18443/healthz
curl --resolve webots.hpxing.com.cn:18444:127.0.0.1 \
  https://webots.hpxing.com.cn:18444/oidc/.well-known/openid-configuration
```

浏览器使用隧道时需把 `webots.hpxing.com.cn` 解析到 `127.0.0.1`（例如专用浏览器
配置 `--host-resolver-rules`），否则浏览器仍会走公网地址。该限制只影响 M6-01 的
浏览器验证；M6-02 的登录/回调应在安全组放行后按公网 URL 进行。

## 5. 校验

| 命令 | 结果 |
|---|---|
| `bun run typecheck` | exit 0 |
| `bun run test` | 180 pass，210 skip，0 fail（390 tests / 41 files） |
| `docker compose ... config --quiet` | app 与 Swarm 均通过 |
| `nginx -t` | successful |
| `git diff --check` | 无输出 |

skip 项是需要真实 PostgreSQL 的集成测试，按仓库现有约定在无 `DATABASE_URL` 时跳过。

## 6. 边界与未做事项

- 未提交、未推送、未部署旧服务、未切流、未改 DNS。
- 未修改旧 Nginx 443/80 vhost、旧 systemd、旧 SQLite、旧端口 `8792`。
- 未执行 `down -v`，未停止 `wbnext-m1*`、`peri-swarm`、`WeKnora`。
- 未做 M6-02 的 Logto 管理员/Web app/M2M bootstrap、`db:migrate`、seed、两 Worker、
  W01–W28 walkthrough。
- Swarm 的 `settings.json` 是新写的空配置（只有 `providers: []`、`profiles: {}`，
  62 bytes），**不包含任何模型凭据**；M6-02 需要注入新的模型配置后才能跑 Worker。
  该文件以 0600、UID/GID 10001 挂载到新 Swarm 容器。其余栈内凭据全部新建。

## 7. 下一步

1. 部署方放行云安全组 18443/18444（18445 仅内网/隧道），或确认继续使用 SSH 隧道。
2. M6-02：Logto 管理员/tenant/Web app/M2M、写入 `logto-web.env`/`logto-m2m.env`、
   `db:migrate` 两次、seed；Logto Web app 的 redirect URI 必须登记为
   `https://webots.hpxing.com.cn:18443/auth/callback`。此后 `/readyz` 应为 200、
   app 容器转 healthy。
3. 需要时把 `webots-next-app:m6` 提升为 M6-02 的干净构建基线，并在文档记录最终 SHA。

## 8. 证据索引

`evidence/m6/m6-01/`：

- `before/`：旧 systemd/health/SQLite/Nginx/443/旧栈/旧仓库基线
- `after/`：旧服务、旧 vhost checksum、旧 443 前后对照
- `m6-compose-ps.txt`、`m6-health.txt`、`m6-ports.txt`、`m6-isolation.txt`
- `m6-build.txt`、`m6-images.txt`、`m6-env-keys.txt`、`m6-config-check.txt`、`m6-logs.txt`
- `m6-repro-files.txt`：M6 模板校验和与渲染 config 哈希
- `tls/cert-and-nginx.txt`、`tls/local-curl.txt`、`tls/public-curl.txt`、`tls/ssh-tunnel.txt`
- `tls/wbnext-m6.conf`、`wbnext-m6-nginx.conf`
- `verify-typecheck.txt`、`verify-test.txt`
