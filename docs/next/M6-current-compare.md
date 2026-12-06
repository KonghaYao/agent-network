# M6 当前现场对照（V2 vs 旧版）

采集时间：2026-12-06 10:03 UTC（主机已从短暂网络不可达恢复；SSH/Host 负载正常）。
范围：只读核实，不重建、不迁移、不切流、不改旧服务。凭据只记录路径，不记录值。

## 运行身份

| 项 | 旧版 | V2 M6 |
|---|---|---|
| 运行方式 | systemd `agent-network.service`，User=`agentnet`，MainPID `3262949`（提示词修正发布重启后；此前 235233/3231877），NRestarts `0` | Compose `wbnext-m6` + `wbnext-m6-swarm`；app 容器 `wbnext-m6-app-1`，User=`bun` |
| 代码/镜像 | `/opt/agent-network`，HEAD `7416f2b`（提示词补充+修正；此前基线 `4cd0269`/`5e4923e`） | app 镜像 `webots-next-app:m6-03`，digest `sha256:1dffa80c2155c670af63a10b63fca67dee786c57e82e3c9567213f1c261966ee` |
| 端口 | 宿主 `127.0.0.1:8792` | app `127.0.0.1:18091→18090`；Logto `18085/18086`；ACD `18087`；Swarm `18088`（replica `18115`） |
| 数据库 | SQLite `/var/lib/agent-network/data/agent-network.sqlite`；`quick_check=ok`，137 表 | `wbnext-m6-postgres` 内 `webots`/`logto`/`acd` 三库；V2 业务库 `users=12 / orgs=2 / projects=5` |
| 身份 | 旧版自有 actor/凭据；无 Logto | Logto M6：admin `ux02w8ooe7g9`；组织 A `01j6jo4yvept`、B `gcwbsibt3g6p`；人类 `m6_jia/m6_yi/m6_viewer/m6_bing`；Agent A `4vtpbtwhll8y1fpo1huan`、B `2szp4ss47gvzl6ae584k1` |
| 健康 | `/health` 200；deployment `r1796547192312-84048d75`（提示词修正发布；此前 `r1796546705414-f23fdd8a`） | `/healthz`、`/readyz` 200；postgres/logto/acd/swarm 全 ready |

## 数据与配置隔离

- V2 app 环境只指向 M6 容器：`DATABASE_URL` host `postgres:5432`；`LOGTO_INTERNAL_BASE_URL=http://logto:3001`；`ACD_URL=http://acd:8090`；`SWARM_URL=http://swarm:8080`。未出现 `AGENTNET_*`、`DATABASE_PATH` 或旧 8792。
- V2 app 的 `PORT=18090` 与 `COORDINATOR_MCP_URL=http://app:18090/mcp/coordinator` 是 V2 容器内部地址；宿主映射是 `18091`，不是旧 8792。
- 旧 unit 的 WorkingDirectory/DataDir 为 `/opt/agent-network`、`/var/lib/agent-network/data`；unit 中没有 `wbnext-m6`、18091、18443/18444 引用。
- V2 网络：`wbnext-m6_backend`、`wbnext-m6-shared`、`wbnext-m6-swarm_swarm-backend`；旧 app 为宿主 systemd，旧支撑容器在 `peri-swarm_default`/`weknora_*`。无共享网络。
- V2 卷：`wbnext-m6_postgres-data`、`wbnext-m6_acd-blobs`、`wbnext-m6-swarm_swarm-*`；旧 `peri-swarm_*`/`weknora_*`。无共享卷。
- V2 app 唯一 bind mount 为 `/opt/webots-next-m6/acd/trusted-private.pem → /run/secrets/acd-signing-key.pem`（ro），不属于旧应用路径。
- V2 ACD 使用独立容器/DB/blob 卷；V2 Swarm 使用独立 Postgres/Rivet/卷/machine-id；旧 `peri-swarm` 容器/卷/5432 未改。
- V2 Swarm 使用 `peri-swarm:local` 镜像和从旧模型配置复制出的 V2 settings；容器、卷、DB、machine-id 独立，旧 settings 路径未被 V2 引用。

## Nginx / TLS

- 旧 443 vhost `/etc/nginx/sites-available/agent-network`：sha256 `73a525932c3ad56e05efa5c8476ee63fc497f056b238a2ffc8bf4d1f6287b226`，与 M6-01 基线一致；旧 443 公网仍 200。
- V2 vhost `/etc/nginx/sites-available/wbnext-m6-tls`：sha256 `e2c428ec0f124f70d9221e87216ee0ea9af37a911246773dea0497585caa6273`；`18443→18091`、`18444→18085`、`127.0.0.1:18445→18086`。
- 旧 443 vhost 中无 V2 端口/域名引用。
- 共享项：同一 Nginx 进程和同一张 Let's Encrypt 证书/私钥（V2 vhost 只读复用）；没有共享旧应用的数据库、业务配置、文件或 identity。若要求连证书也完全隔离，需要新的域名/证书，属于后续部署项。

## 访问实测

- 旧版公网 `https://webots.hpxing.com.cn/health`：200。
- V2 公网 `:18443/healthz`、`:18444/oidc/...`：000（云安全组仍阻断）。
- SSH 隧道（`18443/18444`）实测：app `/healthz` 200、`/readyz` 200、Logto discovery 200。
- V2 当前只经受控 SSH 隧道访问；公网入口未开、未切流。

## 提示词补充发布后复核

- 旧生产仅更新 skill/提示词：`5e4923e` 首次补充，`7416f2b` 按 TiboDots 回读修正（短 deadline/EXPIRING、SSE 断线不另起 watcher、delivery_deferred 非领取成功）；deployment `r1796547192312-84048d75`，MainPID `3262949`；无 DB 迁移、无端口/权限/业务逻辑变化。
- skill 正文已确认同时出现在 `src/mcp/skill.ts` 的 `SKILL_MARKDOWN` 与静态 `/skills/agent-network-skills.md`、`/skills/harness-peri.md`。
- 旧 SQLite `quick_check=ok`、137 表；旧 443 hash 仍 `73a52593…`；旧 443/8792 200。
- V2 M6 未受影响：`/healthz`、`/readyz` 200；两套数据/卷/网络隔离结论不变。
- 发布证据：`evidence/m6/m6-current-compare/prompt-release-after.txt`。

## 缺口/未做

- 公网 18443/18444 未放行；W27 依赖受控隧道。
- 主机上仍有旧 V2 开发栈 `wbnext-m1`（18090/18081/18082/18084/18109）和 `wbnext-m513-net` 测试网络；它们与 M6 无共享卷/网络/DB，但不是当前 M6，清理未获授权。
- TLS 证书/私钥与 Nginx 进程为旧/V2 共享基础设施；未复制旧业务数据，未改旧 443。
- 未执行旧库迁移、旧服务变更、公网端口开放或切流。

## 证据

- `evidence/m6/m6-current-compare/old-service.txt`
- `evidence/m6/m6-current-compare/networks-volumes.txt`
- `evidence/m6/m6-current-compare/nginx.txt`
- `evidence/m6/m6-current-compare/README.md`
