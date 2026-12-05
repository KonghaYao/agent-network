# M5-12/M5-13 · MCP 目录、真实客户端与故障矩阵证据

日期：2026-11-04
仓库：`/Users/konghayao/code/ai/webots-next` · 分支 `rewrite/webots-next` · HEAD `bb2e707`
范围：W19/W20（M5-12）与 W23（M5-13）；不做 M5-14 清理、不做 M6。

## 结论

| 验收项 | 状态 | 结论 |
|---|---|---|
| W19 MCP 目录 | **PASS** | 143 个旧工具逐项映射；默认 17、manual 20、只读 11；Memory 26、Focus 生命周期 3、旧秘书/万能 call 均无入口；14 个负例无副作用 |
| W20 MCP 真实客户端 | **PARTIAL** | 8 个真实客户端/token 组合全部匹配；真实 Worker 完成 Swarm/模型失败后的 retry 与恢复；**8 类提示 × 5 轮与旧目录 token 开销未执行** |
| W23 异常恢复 | **PARTIAL** | 22/22 故障断言通过：DB 503、ACD 不可达/超时/恢复、Swarm 断开/恢复、Worker 模型失败/重试/真实恢复、事件中断补读、非法游标；**模型网络分区未隔离验证** |

没有把未执行项写成 PASS。W20/W23 的剩余缺口与原因在文末“限制”中列明。

## 1. W19 · 143 个旧工具的去向

- 输入：交接包 `mcp-map.csv` 的仓库副本 `docs/next/mcp-map.csv`（144 行含表头，SHA-256 `be6bc26c38782f8f0f73d175bea8dcdee9d7dbc7066f0ecf0bf24d86f6ea2bbf`）。
- 生成器：`scripts/m5/mcp-catalog.ts`，只读 CSV 与客户端矩阵，不连接服务或写业务数据。
- 产物：`docs/next/W19-mcp-catalog.md`（逐行 143 行表）与 `evidence/m5/m5-12-13/catalog.json`。

CSV 原始归类保持交接包计数：管理 78、彻底删除 26、通信 12、文件 10、宿主 10、任务 4、移除旧模型 3。

逐行主处置：

| 处置 | 行数 | 说明 |
|---|---:|---|
| 默认 17（含合并） | 22 | 通信 12、文件 6、任务 3、旧文件上传准备 1 |
| 仅 manual 20（+3） | 3 | `delivery_claim`、`delivery_finish`（旧 complete/fail 合并） |
| 移交非 MCP | 88 | 管理 Web/API、Logto、宿主协议、SDK/HTTP、ACD 分享/附件管理 |
| 删除 | 30 | Memory 26 + Focus 生命周期 3 + 未实现的个人隐藏 1 |
| 合计 | **143** | |

固定目录差集（真实 token 实测）：

- 默认 17：`network_me`、`network_rooms`、`network_search`、`network_read`、`network_send`、`network_inbox`、`task_list`、`task_read`、`task_create`、`task_update`、`todo_update`、`file_list`、`file_search`、`file_read`、`file_write`、`file_move`、`file_history`。
- manual 20 = 默认 17 + `delivery_claim`、`delivery_renew`、`delivery_finish`；默认 `/mcp` 的 `tools/list` 不包含这 3 个。
- 只读 11 = 默认 17 去掉 6 个写工具：`network_send`、`task_create`、`task_update`、`todo_update`、`file_write`、`file_move`。

移除项：

- Memory 26：`network_agent_memory_*` 6 个 + `network_memory_*` 20 个；源码、迁移、工具注册、路由均无实现/开关/存根/旧表。
- Focus 6：`network_focus_get/list` 合并到 `task_read`/`task_list`；`network_focus_disable/enable/status` 删除；`network_focus_archive` 的个人隐藏在 V2 未实现（W13 PARTIAL），旧工具不注册。
- 旧秘书 `network_client_guide` 不再占用工具名额；Coordinator 使用同一套 17 工具。

负例（14 个，全部 blocked，业务行数前后一致）：

`network_memory_put`、`network_memory_list`、`network_agent_memory_get`、`network_agent_memory_list`、`network_focus_enable`、`network_focus_status`、`network_focus_archive`、`network_agent_create`、`network_client_guide`、`network_message_send`（旧名）、`call`（万能派发）、默认目录的 `delivery_claim`、只读 token 的 `network_send`、2025-06-18 legacy `initialize`。SDK 返回 `-32602` unknown tool；legacy initialize 返回 HTTP 404 / JSON-RPC `-32601`。负例前后 `users/rooms/messages/tasks/file_refs/deliveries` 行数完全一致。

扫描：`evidence/m5/m5-12-13/legacy-scan.txt` 对新运行源码、迁移与工具注册扫描 `network_memory_*`、`network_focus_*`、旧 `network_message_send`、旧 `network_agent_create`、`network_client_guide` 与通用 `call`，均为 0 命中。

## 2. W20 · 真实客户端矩阵

`scripts/m5/w20-client.ts` 在目标机 `http://127.0.0.1:18090` 上使用真实 Logto token；官方 `@modelcontextprotocol/client` 2.3.1，协议 pin `2026-07-28`，另加一个裸 JSON-RPC 客户端。

| 组合 | 客户端 | 主体/token | 端点 | 工具数 | 预期 |
|---|---|---|---|---:|---|
| agent-a-default | official MCP SDK | Agent A / full | `/mcp` | 17 | 17 |
| agent-b-default | official MCP SDK | Agent B / full | `/mcp` | 17 | 17 |
| agent-a-manual | official MCP SDK | Agent A / full | `/mcp/manual` | 20 | 20 |
| agent-b-manual | official MCP SDK | Agent B / full | `/mcp/manual` | 20 | 20 |
| agent-a-readonly-default | official MCP SDK | Agent A / `network:read task:read file:read` | `/mcp` | 11 | 11 |
| agent-b-readonly-manual | official MCP SDK | Agent B / read-only | `/mcp/manual` | 11 | 11 |
| agent-a-default-raw-http | raw JSON-RPC | Agent A / full | `/mcp` | 17 | 17 |
| coordinator-representative | official MCP SDK | 真实 active Coordinator binding 的 `wbc1` capability token | `/mcp/coordinator` | 17 | 17 或 11（按有效角色） |

代表组合的 `network_me` 返回 `representative` 对象；只读组合不注册任何写工具，直接调用 `network_send` 也被拒绝。代表 token 由测试脚本使用真实 active binding 行与 `COORDINATOR_TOKEN_SECRET`、按服务端同一 HMAC 契约铸造，服务端验签通过；不是从线上 run 截获。矩阵共 **8 个组合、14 个负例，`status=PASS`**（`client-matrix.json`）。

真实 Worker 恢复链（`fault-matrix.json` F16–F20）：

1. Swarm 代理断开，Worker 认领投递后失败，`reason=worker_swarm_unavailable`，投递 `failed`，Task 未完成。
2. 通过 `POST /api/network/deliveries/:id/retry` 重试；Swarm 恢复后，用无效模型名运行 Worker，turn 失败，投递再次 `failed`。
3. 再次 retry；使用 `deepseek-v4-flash` 运行真实 Worker，完成文件写入、Todo、回执与 Task，最终 `task=done`、`delivery=completed`，且该 Task 只有 **1 条** assignment delivery。
4. Worker 日志显示真实 MCP 工具调用（`network_me`、`task_read`、`todo_update`、`file_write`、`task_update`、`network_send`），不是脚本伪造结果。

未执行：8 类提示 × 5 轮真实模型识别测试；旧目录与新目录同 tokenizer 的 token 开销/首次选对工具率/参数错误率对比。因此 W20 只判 PARTIAL。

## 3. W23 · 故障矩阵

隔离夹具：

- 一次性 PostgreSQL 17 `wbnext-m513-pg`（宿主 55433，数据从主 V2 库 schema+data 克隆；只停这一个容器）。
- 一次性 app `wbnext-m513-app`（宿主 18095，新镜像，同一 Logto/ACD/Swarm 凭据，DB 指向夹具）。
- ACD/Swarm 故障用宿主 TCP 代理：`18096 -> 真实 ACD 18082`、`18097 -> 真实 Swarm 18084`；只停代理，真实容器保持运行。
- 主 `wbnext-m1-app-1`、主 PostgreSQL/Logto、真实 ACD/Swarm、旧 8792 均未被停止或修改。

`scripts/m5/faults.ts` 结果：**22/22 PASS**。

| ID | 类别 | 断言 | 观察 |
|---|---|---|---|
| F01 | baseline | healthz/readyz 200 | 200/200，4 依赖 ready |
| F02 | baseline | `/api/network/rooms` 200 | 真实 session 200 |
| F03 | DB | 只停隔离 PostgreSQL | 容器 stopped |
| F04 | DB | `/api/network/rooms` 503 UNAVAILABLE | 503，`UNAVAILABLE`，message `Service temporarily unavailable` |
| F05 | DB | readyz 503、healthz 200 | 503/200，postgres `unreachable` |
| F06 | DB | DB 断开时 MCP 写请求明确失败 | 503，`Identity store is unavailable` |
| F07 | DB | 恢复后无丢失/半写 | rooms 200，messages/tasks/deliveries 前后一致 |
| F08 | DB | 恢复后用同一 client_message_id 重试只建 1 条消息 | 同 message_id，`replayed=true`，+1 条 |
| F09 | ACD | 注入前 file_list 成功 | 200，3 个条目 |
| F10 | ACD | ACD 不可达返回 UNAVAILABLE | `isError`，`UNAVAILABLE` |
| F11 | ACD | 黑洞连接触发 5s 超时 | 5006 ms，`UNAVAILABLE` |
| F12 | ACD | 恢复后条目一致 | 3 = 3 |
| F13 | Swarm | Swarm 不可达 + readiness | `SwarmError unavailable`，readyz 503，healthz 200 |
| F14 | Swarm | 恢复后探针可达 | `not_found`（连接正常） |
| F15 | dispatch | 一次 task_create 只建 1 条 delivery | 1 |
| F16 | Swarm/Worker | Swarm 断开时 Worker 明确失败 | exit 1，`worker_swarm_unavailable`，delivery failed |
| F17 | retry | 失败投递可通过 HTTP 重试 | 200 |
| F18 | model | 无效模型失败而非静默完成 | exit 1，`worker_turn_failed`，delivery failed |
| F19 | retry | 模型失败后再次重试 | 200 |
| F20 | model/recovery | 有效模型恢复且不重复派发 | exit 0，task done，delivery completed，delivery_count=1 |
| F21 | events | 长轮询中断后同游标补读 | 同游标恰好 1 条新事件，无重复 |
| F22 | events | 非法游标 RESET_REQUIRED + 快照恢复 | 409 `RESET_REQUIRED`，fresh snapshot 正常 |

### DB 503 修改

- 新增 `apps/server/src/http/infrastructure-error.ts`：把 PostgreSQL 连接类 SQLSTATE（`08*`、`57P01/2/3`、`53300`）、postgres.js 连接码（`CONNECTION_*`、`CONNECT_TIMEOUT`）、socket 码（`ECONNREFUSED/ECONNRESET/ETIMEDOUT/...`）、Bun `DNSException`/`ConnectionRefused` 等映射为 503 `UNAVAILABLE`；其它未知错误仍保持 500，避免把业务 bug 伪装成依赖故障。
- `apps/server/src/app.ts` 的请求日志与 `onError` 共用该分类；`/readyz` 在 PostgreSQL 不可达时继续返回 503（`postgresProbe` 已存在）。
- 新增 `apps/server/src/http/infrastructure-error.test.ts`；`app.test.ts` 增加 `/db-down` 503 断言。原“未知错误 500 且不泄漏详情”的测试保持通过。

### 连带修复（故障测试发现）

1. `packages/network/src/delivery-service.ts`：retry 时清空 `claimed_by_connection_id`，否则 `deliveries_claimed_connection_shape_check` 会报 500，失败投递无法重试。
2. `packages/sdk/src/client.ts`：收到 `delivery.retried`/`delivery.released` 时清除已处理投递标记，Worker 才能重新认领同一投递；新增单测。
3. `apps/worker/src/worker-session.ts`：Worker 的 Swarm `logicalId` 加入 `attempt`，失败模型会话不会在 retry 时被复用；同一 attempt 重启仍复用同一会话/输入。另对失败 turn 追加新 input，而不是把失败 turn 当成本次结果。
4. `apps/worker/src/lease.ts`：`SwarmError` 映射为 `SWARM_<CATEGORY>`，日志不再只有 `UNKNOWN`；新增单测。

## 4. 验证

| 检查 | 结果 |
|---|---|
| `bun run typecheck` | PASS |
| `bun run test` | 180 pass / 210 skip / 0 fail（390 tests / 41 files） |
| Network 集成（真实 PostgreSQL） | 32 pass / 0 fail（network + device-stream） |
| Files 集成（真实 PostgreSQL） | 10 pass / 0 fail |
| Room workspace 集成 | 10 pass / 0 fail |
| Coordinator 集成 | 14 pass / 0 fail |
| Representative 集成 | 15 pass / 0 fail |
| `bun scripts/m5/w20-client.ts` | PASS，8 组合 / 14 负例 |
| `bun scripts/m5/faults.ts` | PASS，22/22 |
| Docker build 新镜像 | `webots-next-app:m5-12-13`，`sha256:8e2d03e…` |
| 主 app 重建/重启 | `wbnext-m1-app-1` healthy；`/healthz` 200，`/readyz` 200（postgres/logto/acd/swarm ready） |
| `git diff --check` | PASS |

## 5. 证据文件

| 文件 | 内容 |
|---|---|
| `evidence/m5/m5-12-13/catalog.json` | 143 行映射、17/20/11 列表、CSV digest |
| `evidence/m5/m5-12-13/client-matrix.json` | 8 个真实客户端组合、14 个负例、前后行数 |
| `evidence/m5/m5-12-13/fault-matrix.json` | 22 项断言、隔离夹具、命令与限制 |
| `evidence/m5/m5-12-13/fault-commands.txt` | 故障脚本实际执行的关键命令 |
| `evidence/m5/m5-12-13/worker-swarm-down.log` | Worker Swarm 断开失败轨迹 |
| `evidence/m5/m5-12-13/worker-model-rejected.log` | 无效模型失败轨迹 |
| `evidence/m5/m5-12-13/worker-recovered.log` | 真实模型恢复与完成轨迹 |
| `evidence/m5/m5-12-13/legacy-scan.txt` | Memory/Focus/旧入口/万能 call 扫描 |
| `evidence/m5/m5-12-13/environment.json` | 环境、镜像 ID、端口与限制 |
| `docs/next/W19-mcp-catalog.md` | 143 行可读映射表 |
| `docs/next/acceptance-m5.csv` | W19/W20/W23 局部验收行（其余仍 PENDING） |

## 6. 限制与未做

- W20：8 类提示 × 5 轮、工具开销/token 对比、首次选对工具率未做；因此 PARTIAL。
- W23：模型故障是真实 provider 对无效模型名的拒绝，不是 provider 网络分区；ACD/Swarm 用 TCP 代理断连，真实容器未停；因此 PARTIAL。
- 故障脚本的 DB 注入只停一次性 `wbnext-m513-pg`，没有停主 PostgreSQL/Logto；主栈与旧 8792 未动。
- 未做 M5-14 清理、M6、旧服务/旧库/旧端口改动；未提交、未推送、未部署通知。
