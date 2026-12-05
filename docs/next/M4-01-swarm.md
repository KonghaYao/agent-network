# M4-01 · 独立 Peri-Swarm 栈与真实 Multitask 验收

日期：2026-12-05
状态：**PASS（本任务范围；含已记录限制）**
范围：在目标机 `webots` 新建完全独立的 Peri-Swarm Compose 项目，复制受控模型配置，完成真实模型调用、两项并行 Agent/Multitask 派发、SSE 断流后查询、容器重建/全栈重启恢复，并确认旧 `peri-swarm` 未改变。未做 Coordinator、绑定、工具循环、Board 接入、Web UI、Worker 跨群，也未提交/推送/部署旧服务。

## 1. 拓扑与隔离

| 组件 | 新项目 | 旧项目（只读对照） |
|---|---|---|
| Compose 项目 | `wbnext-m1-swarm` | `peri-swarm` |
| nginx 入口 | `127.0.0.1:18084` | `127.0.0.1:8080` |
| peri-swarm 副本 | 仅容器内 `8080`；宿主范围 `127.0.0.1:18100-18199`（本次观测 `18105`，settings 重建后 `18106`；均在范围内） | `127.0.0.1:8112` |
| PostgreSQL | 不发布宿主端口；库 `peri_session` + `peri_swarm_state` | 宿主 `127.0.0.1:5432` |
| Rivet | 仅本项目网络；pool/namespace `wbnext-m1-swarm` | namespace `default` |
| 命名卷 | `wbnext-m1-swarm_swarm-{postgres-data,rivet-log,rivet-objects,peri-data}` | `peri-swarm_*` |
| 网络 | `wbnext-m1-swarm_swarm-backend` | `peri-swarm_default` |
| machine-id | `c8aad027-9719-4ce8-8ce7-b3e43bac05b9` | `e00bf9ae-192c-4c6d-aaf9-45983513ea3e` |
| 模型配置 | `/opt/webots-next-runtime/swarm/settings.json`（0600，UID 10001） | 旧 `/opt/peri-swarm-deploy/config/peri-swarm/settings.json` |

旧栈的容器 ID、`StartedAt`、端口、卷、网络和 machine-id 在部署前后一致；未执行旧 compose 的 `up`/`stop`/`restart`/`down`。新栈的 `peri_session` 初始为空，没有旧会话；`GET /v1/agents/sessions` 首次返回 `data: []`。

## 2. 镜像与版本

| 服务 | 镜像 | 版本/标识 |
|---|---|---|
| peri-swarm | `peri-swarm:local` | image `sha256:ca31ac9b8ff2…`；OCI revision `57826e18f6ed2fe97fb0cdbcff4fc6cf67719873` |
| PostgreSQL | `postgres:16-alpine` | image `sha256:0f421ecf8edb…` |
| Rivet engine | `rivetdev/engine:latest` | Rivet `3.1.1`；image `sha256:35991bab05b8…` |
| Rivet init | `python:3.12-slim` | image `sha256:8c2e8c324641…` |
| nginx | `nginx:alpine` | nginx `1.31.10`；image `sha256:c3ac91f4f4e5…` |

Compose 文件：`deploy/next/swarm/compose.yaml`；nginx：`deploy/next/swarm/nginx/default.conf`；Postgres/Rivet 初始化：`deploy/next/swarm/init/`。

## 3. 配置键（只列键名，不含值）

运行目录：`/opt/webots-next-runtime/swarm/`（`0700`）。`swarm.env` 与 `settings.json` 均为 `0600`；`settings.json` 属主 `10001:10001`，以只读方式挂到 `/run/secrets/swarm_settings`。

- `SWARM_POSTGRES_PASSWORD`：Postgres 超级用户密码，URL 安全字符。
- `SWARM_RIVET_ADMIN_TOKEN`：Rivet engine admin token；同时注入 engine、rivet-init、peri-swarm。
- `SWARM_API_KEY`：新栈客户端 Bearer；与旧栈不同。
- `SWARM_SETTINGS_FILE`：模型配置路径，仅运行目录。
- `SWARM_RIVET_POOL` / `SWARM_RIVET_NAMESPACE`：均为 `wbnext-m1-swarm`。
- `SWARM_ENTRY_PORT` / `SWARM_REPLICA_PORT_RANGE`：`18084` / `18100-18199`。
- 镜像变量：`SWARM_IMAGE`、`SWARM_POSTGRES_IMAGE`、`SWARM_RIVET_IMAGE`、`SWARM_RIVET_INIT_IMAGE`、`SWARM_NGINX_IMAGE`。

模型配置从旧 settings 受控复制：只保留 `config`（providers/profiles），省略旧 `mcpServers.emdash` 外部 MCP 声明，避免新实例连接与本次验收无关的外部工具；未打印、未提交。实际可用模型为 `deepseek-v4-flash`（`deepseek` provider）。旧 settings 中的 active alias 为 `sonnet`，但 Swarm 的 `agent.model` 会原样传给 provider，provider 拒绝字面值 `sonnet`；本次显式使用 `deepseek-v4-flash`。这是调用契约限制，M4-02 必须保存/使用实际模型 ID，不能直接存 alias。

## 4. 实际 API

Peri-Swarm 没有独立 Multitask HTTP 端点。客户端只使用：

- `POST /v1/agents/sessions`（`logicalId`、`cwd`、`model`、`environment.type=none`、`input`）
- `GET /v1/agents/sessions/{logicalId}`
- `GET .../{logicalId}/events?afterSeq=...`（SSE）
- `GET .../{logicalId}/turns`
- `GET .../{logicalId}/items?limit=...&order=desc`
- `GET .../{logicalId}/subagents`

Multitask 由 Peri Agent 通过核心 `Agent` 工具并行派生子线程实现。`subagents` 是子线程投影；`items` 的 `receipt` 帧给出 `subagent_stopped` 与结果。客户端的运行身份是 `logicalId` + root session + turn；没有单独的 Swarm “run ID”。

## 5. 真实模型调用

| 项 | 值 |
|---|---|
| logicalId | `agent-m401-real-f3c5f9ff577a` |
| rootSessionId | `01a24534-9102-79f2-853b-97fa06ffa15d` |
| turn | `turn_01a24534-9129-7931-8b13-96de0c1c7bd9` |
| 模型 | `deepseek-v4-flash` |
| 状态 | `completed`（会话 `idle`） |
| usage | input 6295 / output 18 / total 13865；`calls=1` |
| 模型返回（脱敏摘要） | `{"probe":"m4-01","sum":95,"word":"ready"}` |

这是真实 provider 调用，不是固定文本：`sum` 由模型计算为 95，`word` 是模型生成的词。创建时显式 `model:"sonnet"` 曾得到 provider 400（不支持该模型名），随后改用 `deepseek-v4-flash` 成功；该失败不用于验收，已记录为配置限制。

settings 收敛为仅 `config` 后再次执行真实调用：session `agent-m401-real-ebd161b858f3`，turn `turn_01a24541-6e8e-7582-938c-25a4ff4aee9c`，`completed`，输出 `{"probe":"m4-01","sum":95,"word":"ok"}`。这证明最终挂载的 settings 仍可真实调用模型。

## 6. 两项并行 Multitask 子任务

| 项 | 值 |
|---|---|
| logicalId | `agent-m401-mt-2528b3e3b10b` |
| rootSessionId | `01a24534-a1c8-7e53-bcb5-c5c2781e4acf` |
| turn | `turn_01a24534-a1ec-7471-b956-ae8e58615cff` |
| 状态 | `completed`（会话 `idle`） |
| usage | input 14238 / output 1269 / total 74899；`calls=6` |
| Agent 调用 | `call_00_XRAhygY1rtho9WAlcL331116`（Task A，`goal-alpha`）、`call_01_2HoSNjHNyVLjrvAc5YZn3238`（Task B，`goal-beta`） |
| 子线程 A | `01a24534-a8ae-79d1-a2c7-17c9f84f985c`，`closed`，结果 `A=391; steps=17×20+17×3=340+51=391` |
| 子线程 B | `01a24534-a8ae-79d1-a2c7-17f4160eec88`，`closed`，结果 `B=899; steps=29×31=29×30+29=870+29=899` |

模型在同一轮发起两个 `Agent` 调用，均使用 `fork:true`（该镜像的 agent catalog 未装配）；两个子线程都在 `1796457410` 关闭，主 turn 随后完成。最终回复包含两条结果。

**无重复派发核对**：`items.data` 中可能出现 3 个 `function_call`（`call_00` 有一次进行中帧和一次完成帧），但不同 `call_id` 只有 2 个，`subagents` 只有 2 条线程，`subagent_stopped` receipt 只有 2 条。按线程和 receipt 判定，没有第三次派发。证据见 `evidence/m4-01/verify-after-full-restart.json` 的 `duplicate_check`。

**工作目录限制**：两个任务有不同目标（`goal-alpha`/`goal-beta`）和独立子线程，但该镜像的 `Agent` 工具要求显式 `cwd` 必须等于父 session cwd，不支持逐子线程重绑；因此本次没有产生两个独立的文件系统工作目录。父 session cwd 为 `/var/lib/peri-swarm/workspace`。若验收强制要求每个子任务独立 cwd，需要在 M4-02 增加 workspace/sandbox 或改变执行策略。

**Multitask 技能面限制**：该镜像在 `environment.type=none` 下关闭 builtin workspace MCP（`builtin_mcp=false`），所以 `skills/list` 为空，`multitask` SKILL.md 没有加载。上面是同一套 `Agent` 并行派发机制的实测结果，不是伪造的固定文本；文档不把“加载了 SKILL.md”写成已发生。M4-02 需要 workspace/sandbox 或显式 MCP 工具面后再验证技能正文。

## 7. SSE 断流与查询

对 Multitask 会话打开 `GET /events?afterSeq=0`，读到 64 字节后由客户端关闭（HTTP 200，`Content-Type: text/event-stream`）。随后直接查询：

- `GET /sessions/...`：`idle`，`lastItemSeq=20`
- `GET /turns`：`completed`
- `GET /items`：14 个官方 item，含两条子线程结果

因此断流不影响已提交运行的查询；没有用轮询替代持久化，也没有重复派发。更早的 Multitask 创建脚本也在 create 后立即打开 SSE、读取首块后关闭，运行仍完成。

## 8. 重启与恢复

两次重启均保留命名卷与数据：

1. `docker compose up -d --force-recreate --no-deps peri-swarm`（只重建网关容器）
2. `docker compose restart`（Postgres、Rivet、网关、nginx、rivet-init 全部重启）

追加一次：把 `settings.json` 收敛为仅 `config`（移除旧 `mcpServers.emdash`）后再次
`--force-recreate peri-swarm`，复验既有会话仍可读（`verify-after-settings-trim.json`）。

结果：

- machine-id 前后均为 `c8aad027-9719-4ce8-8ce7-b3e43bac05b9`。
- 两个 session 的 root ID 不变，状态仍 `idle`，turn 仍 `completed`。
- item 数：真实调用 2 → 2；Multitask 14 → 14。
- 子线程仍为 2 条，结果仍为 `A=391` / `B=899`，assistant 正文一致。
- 冷读时网关日志出现 `swarm actor restored a read-only session view`（Multitask 会话 `last_item_seq=20`），首次读取约 6 秒；不是重复执行。

全栈重启时网关会在 Rivet engine 尚未就绪的几秒内报 `Connection refused`，重启策略随后恢复；本栈不承诺在途 turn 的跨实例接管或无中断 HA。

## 9. 旧栈对照

- 旧 `peri-swarm` 五个容器的 ID、`StartedAt`、`8080`/`8112`/`5432` 端口、四个旧卷和 `default` namespace 均未改变。
- 旧 machine-id 仍为 `e00bf9ae-192c-4c6d-aaf9-45983513ea3e`，与新栈不同。
- 未对旧库执行写操作；只读过旧 settings 的键/模型配置和旧会话列表用于对照，未打印 secret。
- 新栈 nginx 只绑定回环 `18084`；Postgres/Rivet 不发布宿主端口；副本端口在 `18100-18199` 内由 Docker 分配（本次观测 `18105`/`18106`）。

## 10. 限制与交付给 M4-02

1. `agent.model` 不解析配置 alias；必须使用实际模型 ID（`deepseek-v4-flash`）或省略后由默认配置解析。
2. `environment.type=none` 关闭 builtin workspace MCP：无 Bash/Read/Write、无技能目录、无 `multitask` SKILL.md；本次用核心 `Agent` 工具并行 fork 复现派发语义。
3. `Agent.cwd` 不支持逐子线程重绑；两项任务以目标/线程区分，未落两个独立文件系统目录。
4. 新栈没有 peri-sandbox；如果需要文件型 Worker、真实工作目录隔离或技能面，M4-02 需单独部署并验证 sandbox/工作区契约，不能把本轮结果当成文件执行验收。
5. Rivet 新 engine 首次启动没有默认 namespace；`init/rivet-init.py` 已加入幂等 `POST /namespaces {name}`，再 `PUT /pools/{pool}`。已在临时 probe namespace 验证创建路径，主 namespace 复跑返回 `409` 后继续 `pool ready`。首次部署若沿用旧脚本会卡在 404；本仓库版本已修正。临时 probe namespace 无 pool、无 session，保留作复现记录。
6. 入口仅回环 + Bearer，无 TLS、无公网/统一鉴权；不得作为公网入口。
7. 未做 Coordinator/绑定/工具循环/Board/Web UI/Worker 跨群；W11 整体仍不能判定通过。

## 11. 证据与验证

证据目录：`evidence/m4-01/`

- `real-run.raw.json`：真实模型创建与最终会话/turn/item 摘要。
- `multitask-run.raw.json`：两项并行派发的创建、SSE 关闭、items/subagents。
- `verify-before-restart.json`、`verify-after-restart.json`、`verify-after-full-restart.json`、`verify-after-settings-trim.json`：派发核对与三次重启前后对照。
- `recovery.json`：machine-id、root、turn、item、子线程结果的机器可读对照。
- `disconnect.json`：SSE 读 64 字节关闭后查询。
- `isolation.json`、`old-stack-before.json`：新旧项目/卷/网络/端口/machine-id。
- `health.txt`、`logs-startup.txt`：`/healthz` 200、容器健康、Rivet node、启动/恢复日志（已过滤 secret/模型正文）。
- `probe.py`、`verify.py`、`disconnect.py`、`isolation.py`：只读验收脚本，key 从环境读取，不落盘。

仓库验证：`bun run typecheck` 通过；`bun run test` 108 pass / 65 skip / 0 fail；`git diff --check` 通过。Compose 两侧 `config --quiet` 通过。

## 12. 边界

- 未提交、未推送、未部署旧服务。
- 未修改旧 Peri-Swarm 的 compose、settings、容器、卷、数据库、端口或 namespace。
- 未执行 `down -v`；本轮只对**新项目**执行 restart/force-recreate。
- 新栈保持运行，保留数据与卷，供 M4-02 继续接入。
