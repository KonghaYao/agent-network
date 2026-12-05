# M6-02 · 最终栈身份、迁移与 seed

执行时间：2026-12-05（目标机 UTC）
执行者：M6-02 owner（execution）
状态：**PASS（M6-02 核心）· W27 PARTIAL（公网 18443/18444 仍被云安全组阻断）**
边界：只操作新 `wbnext-m6` 栈；未改旧服务、旧库、旧 8792、旧 Nginx 443/DNS；未提交、未推送、未部署旧服务、未切流。

## 1. 栈与入口

| 项 | 当前值 |
|---|---|
| 运行目录 | `/opt/webots-next-m6/`（0700；env 0600 root） |
| Compose 项目 | `wbnext-m6`；Swarm 独立项目 `wbnext-m6-swarm` |
| app | `127.0.0.1:18091` → 容器 `18090`；TLS `https://webots.hpxing.com.cn:18443` |
| Logto | `127.0.0.1:18085`（OIDC）/ `18086`（admin）；TLS 18444 / 18445 |
| ACD | `127.0.0.1:18087` |
| Swarm | `127.0.0.1:18088`；当前副本宿主端口 `18115`（范围 18100–18199） |
| app 镜像 | `webots-next-app:m6`（M6-01 构建；目标机 repo HEAD `8254b52`，app 代码与本地 `ffb2ca8` 相同；本轮未改 app 代码） |
| 模型 | 真实 `deepseek-v4-flash`（Coordinator 与两 Worker） |

公网 18443/18444 仍被云安全组阻断；本轮浏览器登录通过 SSH 隧道完成，W27 继续为 PARTIAL，未改旧 443/DNS。

## 2. Logto bootstrap（全新实例）

| 对象 | ID / 值 |
|---|---|
| 管理员（admin tenant） | `webots_admin`，user id `ux02w8ooe7g9`，拥有 `default:admin` 角色；凭据 `/opt/webots-next-m6/logto-admin.env`（0600 root） |
| Management API M2M | `WeBots M6 Automation`，app id `qsxdbovajemf161fmo6ch`，绑定 default tenant `Logto Management API access`；凭据 `/opt/webots-next-m6/logto-m2m.env`（0600 root） |
| WeBots API resource | id `45a636ytaln6jigwf5vqw`，indicator `https://v2.net.peri-code.dev/api` |
| Scopes（6） | `network:read`、`network:write`、`task:read`、`task:write`、`file:read`、`file:write` |
| 组织 A | `WeBots V2 Demo`，id `01j6jo4yvept` |
| 组织 B | `WeBots V2 Isolation`，id `gcwbsibt3g6p` |
| 人类角色 | `Owner`（6 scopes）、`Admin`（6）、`Member`（6）、`Viewer`（3 只读），type `User` |
| Agent 组织角色 | `Agent`，id `jb64wu70m20kui45wzzoo`，type `MachineToMachine`，6 scopes |
| Web app | `WeBots V2 Web M6`，id `a6t01d4f65bxw509gscby`，type `Traditional`；redirect `https://webots.hpxing.com.cn:18443/auth/callback`；post logout `https://webots.hpxing.com.cn:18443/` |
| Agent A app | `WeBots M6 Agent A`，id `4vtpbtwhll8y1fpo1huan`，凭据 `/opt/webots-next-m6/logto-agents.env`（0600 root） |
| Agent B app | `WeBots M6 Agent B`，id `2szp4ss47gvzl6ae584k1`，同一 0600 文件 |
| Discovery | `https://webots.hpxing.com.cn:18444/oidc`，HTTP 200；issuer 一致 |
| TLS | 证书 CN `webots.hpxing.com.cn`，`2026-11-11` → `2027-02-09`，SHA-256 `B6:49:85:...:58:B1`（沿用 M6-01 证书） |

人类账号（密码只在运行目录 0600 文件，报告不输出）：

| 人 | Logto username | 本地 user id | 组织 / 组织角色 | 项目角色 |
|---|---|---|---|---|
| 甲 | `m6_jia` | `b3c435d1-7805-4b2b-bae2-1b26b120e78f` | A / Owner | owner |
| 乙 | `m6_yi` | `4f0be9a7-eb8a-4f11-a393-e6e245480077` | A / Member | member |
| viewer | `m6_viewer` | `5bebb670-c9c2-407a-beb8-793745359014` | A / Member | **viewer（只读）** |
| 丙 | `m6_bing` | `90a935b7-9fb3-415f-a2c1-0cccc1e82eb0` | B / Owner | 无 A 项目 |

**viewer 的身份取舍（必须如实记录）**：BFF 登录固定请求 6 个 API scope 并在登录后刷新组织 token；Logto 的 read-only 组织角色 `Viewer` 只有 3 个 scope，刷新会返回 `invalid_scope`，导致登录被 `FORBIDDEN` 拒绝。M6-02 因此让 `m6_viewer` 使用组织 `Member` + **本地项目角色 `viewer`**；项目/Board/Files 的写操作均实测 403。`Viewer` 组织角色本身已创建并保留（3 只读 scope），但不是该人类当前的组织角色。这是产品登录 scope 请求与组织角色模型之间的既有约束，不在本轮改代码。

Agent B 同时属于 B（隔离对照）与 A（跨群 Worker 需要 A 的 organization token）；其 M2M token 实测 `organization_id=01j6jo4yvept`、6 scopes 生效。

## 3. 迁移

在新 Postgres `webots` 库执行：

```text
首次（apps/server/src/cli/migrate.ts，与 bun run db:migrate 同一入口）:
  applied 0001_identity_project.sql … 0010_room_workspace.sql，skipped []
再次:
  applied []，skipped 上述 10 个版本
```

随后在目标机仓库根目录用精确的 `bun run db:migrate`（`DATABASE_URL` 指向 M6 容器）连续执行两次，均为 `applied []`、10 个 skipped；见 `evidence/m6/m6-02/migrate/run-host-1.json` / `run-host-2.json`。

- `webots.schema_migrations` 有 10 行，checksum 见 `evidence/m6/m6-02/migrate/checksums.txt`。
- 未修改 0001–0010；未对旧库执行任何迁移。
- 迁移 CLI 只输出版本/checksum，不输出 `DATABASE_URL`。

## 4. Seed（真实 BFF/Logto/MCP/ACD）

### 4.1 项目与群

| 对象 | ID |
|---|---|
| 项目 `新产品调研` | `048a5a4c-25db-4e5d-bca6-6d3ea7f11571` |
| 调研群 | `247c1caa-e92e-4657-9383-9f447744542d` |
| 评审群 | `372212c1-e8a4-47d1-bd81-f7a6234313ee` |
| 项目 `内部成本` | `48b47767-f16d-4b9b-8105-740309d203f3` |
| 成本讨论群 | `de7d527f-b80e-4735-be6f-c1c51d4c003b` |

`新产品调研` 成员：甲、乙、viewer、Worker A、Worker B；`内部成本` 成员：甲、乙。viewer 与丙访问 `内部成本` 均为 404。

**已披露的实现缺口**：产品 HTTP API 只能在建项目时 `createGroup` 或 `linkRoomId` 二选一，没有“再链接一个已有群”的端点。为了让调研群和评审群都属于同一项目并作为 Task 来源，seed 对第二个群执行了一次受控 `insert into webots.project_rooms ... on conflict do nothing`（与 M4-02g 相同做法）；其余对象（项目、群、消息、Task、Todo、文件、Coordinator、设备）全部走真实 API/服务。

### 4.2 Board、文件与 MCP

| 对象 | 值 |
|---|---|
| Task A `调研方案` | `1c6a54e8-f706-4d04-9296-38337bb109da`，Agent A，3 Todos（初始），来源调研群 |
| Task B `成本评审` | `7723e3eb-249c-4c70-8419-f1ff3163cdaa`，Agent B，2 Todos（初始），来源评审群 |
| Delivery A/B | `2b7943ce-00f5-4066-893e-7d6b4ace473e` / `f840be69-2ee3-4125-9c3e-5ef005ff798b` |
| Library seed | `/Research/seed-brief.md`，file_ref `746d0ce9-73f5-4926-9af1-78227eeb0fa2`，Agent A 真实 `file_write/file_read/file_search` |
| MCP `/mcp` | **17** 工具 |
| MCP `/mcp/manual` | **20** 工具 |
| 只读 scope token `/mcp` | **11** 工具 |

Task 创建即产生 `task_assignment` delivery；两个 Task 并行、分别指向两个群。Worker 协议会为每次交付再新增一个交付 Todo，最终 A 4 / B 3 且全部 `done`（见 `seed/db-verify.json`）。viewer 读 Task 200、写 Task 403；丙打开 A 项目 404。

### 4.3 Agent、设备与 Coordinator

| 对象 | 值 |
|---|---|
| Agent A 本地 user | `c16672bf-54b4-4fd5-b9f6-2674557985be`；device `worker-a` = `b973c582-4d1d-4160-97e7-cfb046d802e1` |
| Agent B 本地 user | `41c33119-9cc0-4f0f-a30d-76dcde1c0a02`；device `worker-b` = `3360bc07-ec63-4451-bd27-3e4cf0c079c5` |
| 人类设备（Mac/ webots 上下文） | `MacBook-甲` = `fefff541-c5b1-4061-8403-e647130dc37f`；`webots-甲` = `7f57493b-92f1-4045-a271-d7ff23880629` |
| Agent A2 第二上下文 | 同一 device 上新建 connection（`worker-a2.log` 的 `worker_connected`；generation 随重跑递增），独立 state/runs 文件 |
| Coordinator binding | `1cf06b69-2f46-4e71-a68b-55437d42f159`，coordinator user `ace7ed1f-c27b-4a6e-8989-320f72e9aa85` |
| Coordinator logical id | `coordinator-1cf06b69-2f46-4e71-a68b-55437d42f159` |
| Coordinator run | `9f87a56d-4726-44d0-8ac8-d340384f7a71`，status `succeeded`，error `null` |
| 真实模型 | `agent_profiles.capabilities.model = deepseek-v4-flash`；Swarm session 15 items，工具含 `network_me`、`file_write` |
| 产物 | `/Decisions/coordinator-m6-02.md`（file id `3b0ed605bbca94f7d1cd8a9d316de8c7`） |

`agent_managements` 中 Worker A/B 与最终 Coordinator 均由甲持有 active owner；旧失败 Coordinator binding 的 owner 行已 revoked（证据 `seed/agent-managements.txt`）。

**模型配置阻塞与修复**：M6-01 的 Swarm `settings.json` 是空 providers/profiles。首次 Coordinator 提交返回 202，但 Swarm 日志报 `swarm ACP host assembly failed: no LLM provider is configured`，run 停留在非终态（`unknown`）。M6-02 从既有真实 provider 配置中提取 **deepseek** provider 与 `sonnet` profile（model `deepseek-v4-flash`）写入 `/opt/webots-next-m6/swarm/settings.json`（0600，uid 10001），并只对 `wbnext-m6-swarm-peri-swarm-1` 做 `--force-recreate`；随后撤销旧 binding、用新 request key 重新提交，最终 run `succeeded`。未使用 mock/固定文本。

## 5. 两 Worker 跨群 claim/task/file/receipt

Worker A / Worker B 由真实 Worker 进程启动（`apps/worker/src/main.ts --once`），各自只处理自己的目标 delivery：

| 检查 | Worker A | Worker B |
|---|---|---|
| claim | `worker_delivery_claimed` attempt 1 | `worker_delivery_claimed` attempt 1 |
| Swarm session | `worker_...-a1`，model `deepseek-v4-flash`，17 allowed tools | 同上 |
| 文件 | `/Deliverables/<taskA>-<agentA>.md`，v1，author Agent A | `/Deliverables/<taskB>-<agentB>.md`，v1，author Agent B |
| 回执 | 调研群 `1f6a9765-4767-4d11-b3d6-957d180dd155` | 评审群 `6954d927-12d8-475e-9f05-70209fb36877` |
| 完成 | delivery `completed`，task `done` | delivery `completed`，task `done` |
| 验证 | `worker_verification ok:true`，issues `[]` | 同上 |

Worker A2 在 A 的同一 device 上以新的 connection 连接（日志含 `worker_connected`，generation 随重跑递增），日志 `status=idle, handled=0`；由于没有待办，Worker 进程按现有语义以 exit 1 结束，这是“空闲退出”而非失败。Logto 的 Agent claim 语义会在重新 claim 时撤销旧 device，因此同一 Agent 不能通过第二个 claim code 稳定保留两台 device；本次用“同 device 第二连接”表达 A2 上下文，并在文档中明确该限制。

## 6. 真实登录与权限

- **浏览器（SSH 隧道）**：本机 `ssh -N -L 18443/18444/18445` 后，Chromium 通过 `--host-resolver-rules=MAP webots.hpxing.com.cn 127.0.0.1` 访问 `https://webots.hpxing.com.cn:18443/`，使用 `m6_jia` 完成 Logto 登录，落到“你的工作空间”。证据：`evidence/m6/m6-02/login/browser-login.json` 与 `browser-login.png`。控制台唯一的 401 来自登录前匿名 `/api/me`，属预期。
- **程序化真实登录**：甲/乙/viewer/丙均走 BFF `/auth/login` → Logto `/oidc/auth` → experience password/identification/submit → consent（组织）→ BFF `/auth/callback`，全部成功；结果见 `login/programmatic-logins.json`。
- 甲/乙看到 `新产品调研`、`内部成本`；viewer 只看到 `新产品调研`；丙没有任何 A 项目。
- viewer 读 Task 200、写 Task 403；丙打开 A 项目/内部成本均 404。

## 7. 健康、MCP、TLS

| 检查 | 结果 |
|---|---|
| `GET /healthz` | 200 |
| `GET /readyz` | 200；postgres/logto/acd/swarm 全部 `ready` |
| app 容器 | `Up (healthy)` |
| Logto discovery | 200；issuer `https://webots.hpxing.com.cn:18444/oidc` |
| MCP | 17 / 20 / 11 |
| 旧 8792 | 仍由旧 PID `235233` 监听；未改 |

## 8. 旧服务/旧库/旧仓库对照

与 M6-01 基线逐项一致：

| 项 | M6-01 before | M6-02 after |
|---|---|---|
| `agent-network.service` | active，MainPID `235233`，NRestarts `0` | active，MainPID `235233`，NRestarts `0` |
| 旧 `/health` | `ok:true`，actors 29/connections 30/online 23 | 同值 |
| 旧 `/web-version.json` | `r1796370424411-30e44935` | 同值 |
| 旧 SQLite | `quick_check=ok`，137 表 | `quick_check=ok`，137 表 |
| 旧 Nginx master | PID `4028072`，vhost sha256 `71cd4e4e...` | 同 PID/同哈希 |
| 旧仓库 | HEAD `4cd0269`，仅 `?? backups/` | 同值 |

旧 SQLite 文件大小从 `210,636,800` 变为 `210,706,432` bytes：旧服务本身仍在接流量并写库；M6-02 没有任何命令指向该文件/旧库。旧 SQLite 表数、quick_check 与旧服务 PID 均未变。

## 9. 校验命令

| 命令 | 结果 |
|---|---|
| `bun run typecheck` | exit 0 |
| `bun run test` | 180 pass，210 skip，0 fail（390 tests / 41 files） |
| `git diff --check` | 无输出 |
| `git diff --stat` | 无 tracked 修改；本轮新增均为未跟踪文件（`scripts/m6/`、`docs/next/M6-02-seed.md`、`evidence/m6/m6-02/`） |

## 10. 边界与未做事项

- 未提交、未推送、未部署旧服务、未切流、未改旧 443/DNS。
- 未执行 M6-03 的 W01–W28 全量 walkthrough、ZIP、RUNNING 交接；未改 0001–0010。
- 未执行 `docker compose down -v`；只对 M6 的 app/Swarm replica 做过 recreate/restart。
- 公网 18443/18444 仍被云安全组阻断；W27 维持 PARTIAL，浏览器验证走 SSH 隧道。
- viewer 的组织角色为 Member + 本地项目 viewer（原因见 §2）；`Viewer` 组织角色存在但当前未绑定该人类。
- 同一 Agent 只能有一个 active device；A2 用同 device 第二连接表达，不能声称是两台独立 Agent device。
- 第二个项目群通过一次受控 `project_rooms` SQL 链接补齐（产品缺少对应 HTTP 端点），已在 §4.1 明确。

## 11. 账号领取方式（不输出密码）

| 账号 | 领取位置 |
|---|---|
| Logto 管理员 `webots_admin` | `/opt/webots-next-m6/logto-admin.env`（0600 root） |
| 甲/乙/viewer/丙 | `/opt/webots-next-m6/logto-humans.env`（0600 root；变量 `M6_HUMAN_M6_JIA_PASSWORD`、`..._YI_...`、`..._VIEWER_...`、`..._BING_...`） |
| Management API M2M | `/opt/webots-next-m6/logto-m2m.env`（0600 root） |
| Agent A/B M2M | `/opt/webots-next-m6/logto-agents.env`（0600 root） |
| Web app | `/opt/webots-next-m6/logto-web.env`（0600 root） |
| Worker 运行状态 | `/opt/webots-next-m6/workers/worker-{a,b,a2}-state.json` 与 `*.log`（0600） |

密码、client secret、claim code、Bearer token、消息正文均未写入本报告或证据目录。

## 12. 证据索引

- `evidence/m6/m6-02/logto/`：bootstrap 日志、脱敏 facts、Management API 清单、账号领取方式。
- `evidence/m6/m6-02/migrate/`：两次迁移 JSON、checksums、表清单。
- `evidence/m6/m6-02/seed/`：seed facts、worker 日志、Coordinator、DB 验证、设备/连接。
- `evidence/m6/m6-02/health/`：healthz/readyz、discovery、TLS、docker ps、端口。
- `evidence/m6/m6-02/login/`：浏览器登录 JSON/截图、四人程序化真实登录。
- `evidence/m6/m6-02/mcp/catalog.json`：17/20/11 工具清单。
- `evidence/m6/m6-02/old-after/`：旧服务/旧库/旧仓库/旧 Nginx 对照。
- `evidence/m6/m6-02/git/`：typecheck、test、diff check、status。
