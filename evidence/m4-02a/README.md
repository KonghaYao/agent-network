# evidence/m4-02a · per-session MCP spike 与共享网络

日期：2026-12-05
目标机：`webots`；`wbnext-m1` app + `wbnext-m1-swarm`；新网络 `wbnext-next-shared`。
所有文件已脱敏：不含 Logto client secret、Agent access token、Swarm API key、Rivet
token、Postgres 密码、settings 正文或私有用户 prompt。token 只以长度/SHA-256 前缀或
`[REDACTED]` 出现；app-swarm 日志泄漏检查为 false。

## 结果

- 网络：外部 bridge 只连接 `wbnext-m1-app-1`、`wbnext-m1-swarm-peri-swarm-1`、
  `wbnext-m1-swarm-nginx-1`；旧 `peri-swarm` 容器仍在 `peri-swarm_default`。
- Agent A：真实模型调用 `mcp__webots_v2__network_me`，`user_id=e8232878-b287-4594-9dbe-fe5fabe45b1b`；
  session `m4-02a-a-31c23cb221be`，root `01a24555-a645-7fc3-b298-e08b8eb3dbef`。
- 重启：`docker compose restart peri-swarm`（同容器、同 machine-id），同一 session
  追加 input 后再次调用 `network_me`，root 不变、user_id 不变。
- Agent B：独立 session `m4-02a-b-75c720666801`，`user_id=84ebf2e2-eada-42fb-9305-b84e004737f7`；
  与 A 不同 root、不同 user_id。
- app 日志：每轮 `/mcp` 5/4 次 200、0 次 `mcp_auth_denied`；另见 2 次 404（Swarm 的
  `resources/list` 能力发现，非认证失败）。

## 文件

| 文件 | 内容 |
|---|---|
| `baseline-before.json` | 变更前旧/新栈容器、网络、端口、健康（旧栈 machine-id 读取当时未实现，故为 null；M4-01 记录为 `e00bf9ae-…`） |
| `baseline-after.json` | 变更后同一集合；旧栈 ID/StartedAt/端口/卷/网络不变，新栈多 `wbnext-next-shared` |
| `network.json` | 共享网络、各容器网络/别名、app→swarm 与 swarm→app 健康、宿主 `/readyz` |
| `a-create.json` | Agent A 真实 session 创建、payload 字段（header 脱敏）、工具调用、app/swarm 日志检查 |
| `a-attach-after-restart.json` | 重启 `peri-swarm` 后同 session 追加 input 的真实调用与 root 稳定性 |
| `b-create.json` | Agent B 独立 session 与身份隔离 |
| `a-first-probe-report.json` | 首次探测的分析回读（用于确认工具命名 `mcp__webots_v2__network_me`） |
| `settings-shape.json` | 全局 `settings.json` 顶层键、`mcpServers` 存在性、权限/属主（无内容） |
| `a-before-restart.json` | A session 重启前状态（root、seq、turn、调用） |
| `swarm-before-restart.json` / `swarm-after-restart.json` | peri-swarm 容器 ID、StartedAt、machine-id、健康 |
| `health.txt` | `/healthz`、`/readyz`、容器状态、双向健康 |
| `app-mcp.log` | app 的 `/mcp` 请求日志（仅 request_id/method/path/status/duration，无 token/正文） |

## 复现脚本

- `scripts/m4-02a/snapshot.py`：容器/网络/端口/健康快照。
- `scripts/m4-02a/netcheck.py`：共享网络别名与双向健康。
- `scripts/m4-02a/spike.py`：Logto token、真实 Swarm session、payload、items 分析、
  重启后 attach、日志泄漏检查；stdout 为脱敏 JSON。

运行方式见 `docs/next/M4-02a-spike.md` 第 7 节。凭据只从 0600 运行文件读取，不打印。
