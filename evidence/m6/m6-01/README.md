# M6-01 evidence index

收集时间：2026-12-05（目标机 UTC）
状态：新栈与 TLS vhost 就绪；公网 18443/18444 被云安全组阻断，SSH 隧道可用。

## 基线（before）

| 文件 | 内容 |
|---|---|
| `before/old-service-systemd.txt` | 旧 `agent-network.service` PID/ActiveState/NRestarts、Nginx 状态 |
| `before/old-service-health.json` | 旧 8792 `/health` 与 `/web-version.json` |
| `before/old-service-sqlite.txt` | 旧 SQLite `quick_check=ok`、137 表、文件大小 |
| `before/old-nginx.txt` | `nginx -t`、旧 vhost sha256、证书、监听端口 |
| `before/old-public-443.txt` | 旧公网 443 HTTP/证书 |
| `before/old-stacks.txt` | 旧 docker ps / volumes / 旧仓库 HEAD/status |
| `before/webots-netbird-80.conf` | 旧 443 vhost 原文快照 |

## 新栈

| 文件 | 内容 |
|---|---|
| `m6-compose-ps.txt` | `wbnext-m6` 与 `wbnext-m6-swarm` 全服务状态 |
| `m6-health.txt` | app `/healthz` 200、`/readyz` 503 明细、Logto discovery、ACD/Swarm 健康、machine-id |
| `m6-ports.txt` | 新旧监听端口、M6 Postgres 无宿主端口、5432 属于旧 peri-swarm |
| `m6-isolation.txt` | 新卷/网络/挂载、三库连通、M6 与 m1 machine-id 对比 |
| `m6-build.txt` | HEAD、构建命令、app 镜像摘要与构建尾部日志 |
| `m6-images.txt` | app/Logto/ACD/Postgres/Swarm 镜像与摘要、Rivet pool 节点 |
| `m6-env-keys.txt` | `.env`/`swarm.env`/app-secrets/acd env 的键名（值已省略） |
| `m6-config-check.txt` | app 与 Swarm `docker compose config --quiet` 通过 |
| `m6-repro-files.txt` | M6 环境/ACD override 模板校验和、目标机副本、渲染 config 哈希一致 |
| `m6-logs.txt` | app/Swarm/ACD 日志尾部（无凭据） |

## TLS

| 文件 | 内容 |
|---|---|
| `tls/cert-and-nginx.txt` | `nginx -t`、旧 vhost checksum、nginx master、18443/18444/18445 证书 |
| `tls/local-curl.txt` | 本机 `--resolve` app/Logto/admin 与旧 443 对照 |
| `tls/public-curl.txt` | 外部 Mac 直连 18443/18444/18445 超时；443 对照 200 |
| `tls/ssh-tunnel.txt` | SSH 隧道下 app 200 与 Logto discovery |
| `tls/wbnext-m6.conf` | 新 TLS vhost 原文（证书路径公开，无密钥） |
| `wbnext-m6-nginx.conf` | 同上，路径便于引用 |

## 对照与校验

| 文件 | 内容 |
|---|---|
| `after/old-service.txt` | 旧服务 PID/health/version/SQLite 未变 |
| `after/old-nginx-repo.txt` | 旧 vhost sha256、证书、旧仓库 HEAD/status |
| `after/webots-netbird-80.conf` | 旧 443 vhost 原文；与 before diff 为空 |
| `verify-typecheck.txt` | `bun run typecheck` exit 0 |
| `verify-test.txt` | `bun run test`：180 pass / 210 skip / 0 fail |

## 关键结论

- 旧 443、旧 8792、旧 SQLite、旧 systemd、旧 Nginx vhost、旧仓库均未改变。
- 新栈使用 `wbnext-m6` / `wbnext-m6-swarm` 独立项目、新卷、新库、新凭据、新端口。
- Swarm `settings.json` 是空配置（无 model provider/key），M6-02 再注入新模型配置。
- app `/healthz` 200；`/readyz` 503 仅因 M6-02 前未创建 Logto Web/M2M；ACD/Swarm ready。
- TLS 证书复用 `webots.hpxing.com.cn`（到期 2027-02-09），本机与 SSH 隧道验证通过。
- 公网 18443/18444 超时，主机防火墙未阻断，阻塞在云安全组；需部署方放行或继续隧道。
