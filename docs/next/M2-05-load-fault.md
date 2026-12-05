# M2-05 · 万条消息与故障恢复验收

状态：**PASS（本任务范围内）**。日期：2026-12-05。提交：`c173a1d`（`rewrite/webots-next`）。
范围：隔离测试库中的 10,000 条合成消息、`network_read`/`network_rooms` 分页、Web `/messages/<room>` 首屏与 older 分页、app 重启、事件游标失效、慢客户端/长轮询、PostgreSQL 短时不可用。未改产品代码、API 契约、`0001/0003/0004` 迁移，未建 Board/File/Coordinator，未动旧 8792 服务/旧 SQLite/主栈。

## 环境与隔离

| 项 | 值 |
|---|---|
| app | 本机一次性 `127.0.0.1:18090`，由 `apps/server/src/main.ts` 启动 |
| 数据库 | 一次性容器 `wbnext-m205-pg`，`postgres:17.11-alpine`，库 `webots_m205`，宿主 `127.0.0.1:55432` |
| 集成测试库 | 同一一次性容器内的 `webots_network_test`（独立 schema，测试自行 reset） |
| 身份 | 固定测试组织/4 个测试用户（2 human + 2 Agent）与 1 个 seeded web session；均为合成数据 |
| Logto | **本地 OIDC discovery stub**（`127.0.0.1:18081`），仅用于 `/readyz`；未做真实登录/token 交换 |
| Web | `apps/web` 生产构建，由 app 同源静态服务 |
| 旧服务 | 旧 8792、旧 systemd/nginx、旧 SQLite、demo 组织/项目均未访问或修改 |

库名、用户、房间均为一次性合成值；测试凭据文件与 web session 只保存在 `/tmp`（0600），未写入仓库或证据。证据见 `evidence/m2-05/environment.json`。

## 10,000 条数据集

写入路径是生产用的 `NetworkService.messages.sendMessage`（与 HTTP/MCP 发送相同的房间锁、`room_seq` 分配、事件与 Delivery 事务），不是直接 SQL 灌入。

| 组成 | 值 |
|---|---|
| 消息总数 | 10,000 |
| 发送者 | 4 个：human 1（50%）、human 2（30%）、Agent A（10%）、Agent B（10%） |
| 文本格式 | `text` 与 `markdown` 混合 |
| 回复 | 909 条（`reply_to_message_id`） |
| `@` 提醒 | 894 个 target（mention-only，不产生 Delivery） |
| 显式 invoke | 240 个 Delivery |
| 长中文消息 | 11 条，单条约 4,028 字符 |
| 房间 | group `M2-05 万条载荷测试`（4 人）；另建 direct 房间用于切会话/长消息预览 |
| 写入耗时 | 20,952 ms（约 476 条/秒，串行、每条一个事务） |
| 最终 head | 10,000（group） |

数据文件：`evidence/m2-05/dataset.json`、`evidence/m2-05/messages.csv`（seq、id、发送者、字符数、reply/mention/invoke/long 标记）。

## 分页与摘要

### `network_read`（真实 MCP handler + 真实 SQL）

通过 `createMcpService` 启动真实 MCP 服务，使用固定测试 principal 调用 `network_read`；工具校验、SQL、payload 形状与 production 相同。分页按 `next_cursor` 向前翻到 `eof`。

| 页大小 | 页数 | 消息数 | 重复 | seq 连续 1..10000 | 总耗时 | 单页 p50 / p95 / max |
|---|---|---|---|---|---|---|
| 50 | 200 | 10,000 | 0 | 是 | 392.1 ms | 1.7 / 2.9 / 9.7 ms |
| 200 | 50 | 10,000 | 0 | 是 | 141.9 ms | 2.6 / 3.3 / 5.0 ms |

- 长中文正文按 1,000 字符 `chunk_chars` 读取，5 段拼接后 4,028 字符，与 `body_length` 一致。
- 大页 `limit=200` 是当前上限；HTTP `limit=999` 返回 `400 INVALID_ARGUMENT`（“limit must be between 1 and 200”），未静默截断。
- `network_rooms` 列表 100 次 p50 0.6 / p95 1.3 ms，详情 100 次 p50 1.5 / p95 2.5 ms。
- **发现（未改代码）**：`network_rooms` 的 MCP payload 只输出 `head_seq`/`unread_count`/`member_count` 等，不包含 `last_message_preview` 与 `last_message_sender_name`；Web/BFF 的 `RoomSummary` 有这两个字段。MCP 工具描述也未承诺预览，因此未在本轮扩大契约。

### HTTP/BFF 分页（Web 实际调用路径）

| 项 | 结果 |
|---|---|
| 首屏 4 个请求 | rooms 1.5 ms / detail 2.9 ms / messages(limit=30) 2.3 ms / sent-deliveries 4.5 ms |
| 首屏消息 | 30 条，seq `9971..10000`，watermark `10000` |
| older 分页 | 首屏 30 条 + 333 页 × 30 条 = 10,000 条；0 重复、0 缺页、`contiguous 1..10000`；总 372.6 ms，单页 p50 1.0 / p95 1.6 / max 3.8 ms |
| newer 补读 | `afterSeq=9000`，20 页 × 50 条 = 1,000 条；连续、无重复；总 28.0 ms |
| 房间摘要 | direct 房间 `lastMessagePreview` 恰好截断为 240 字符；group 为最后一条短消息；`unreadCount=10000` |
| 页大小上限 | `limit=999` → 400 `INVALID_ARGUMENT` |

## Web 首屏、DOM 与滚动

真实 Chrome（CDP，1440×900 与 390×844）加载生产构建。

| 指标 | 1440×900 | 390×844 |
|---|---|---|
| 到首条消息 | 117 ms | 103 ms（同一次构建，缓存命中） |
| 首屏消息节点 `.message-row` | **30** | 30 |
| 全页 DOM 节点 | **576** | 448 |
| 首屏 API 消息请求 | 10.3 ms，26,393 B | 同 API |
| 横向溢出 | 否（文档 1440/1440，滚动区 1043/1043） | 否（文档 390/390） |
| FCP | 52 ms | — |
| 连接状态 | 已连接 | 已连接 |

- 首屏只请求 `limit=30`，没有加载 10k；`.message-row` 30 个，远低于 300。全页 576 个 DOM 节点包含侧栏、头部、输入区与 30 条消息的完整标记；不是 10k 全量渲染。
- older 分页连续点击 5 次：每次 **30 条 / 约 106–114 ms**，DOM 从 576 线性增至 **2,378**（180 条消息），无重复 id、无横向溢出，滚动锚点保持（`scrollAnchorKept=true`）。
- 切会话：group → direct（1 条约 5,210 字符长消息，气泡宽 581 px）→ group，均无横向溢出、无重复消息 id；direct 首屏 103 ms。
- 窄屏：390 px 下只显示聊天列（`.room-column` display none），无横向溢出，输入区与消息区正常滚动。
- 未做窗口化：当前实现首屏 30 条、older 按需 30 条，没有“一次性渲染 10k”的路径；全页 576 节点属于正常页面外壳。若后续要求全页 DOM 严格 <300，需要虚拟列表或保留窗口，属于新的前端改造，本轮未做。

截图（均为合成内容）：
`evidence/m2-05/screenshots/01-first-screen-1440.png`、`02-older-pages-1440.png`、`03-direct-long-message-1440.png`、`04-reconnected-1440.png`、`05-mobile-390.png`。

## 故障与恢复

### 1. app 重启 + 离线写入 + 游标补读

步骤：先把 device/connection 的 room stream 游标推进到 head（10,031），停止 app；在 app 离线期间通过真实 `sendMessage` 写入 25 条；重启 app；用旧 cursor 调 `streams.sync`，并以 `afterSeq` 调 `listMessages`。

| 检查 | 结果 |
|---|---|
| 离线期间写入 | 25 条，head 10,031 → 10,056 |
| 重启后 stream 事件 | 25 条，1 页，watermark 10,057 |
| 事件 seq 连续 | 是 |
| 25 条消息事件恰好补读一次 | 25 / 25 |
| 缺失 / 重复 | 0 / 0 |
| `afterSeq` 消息补读 | 25 条，0 缺页、0 重复 |
| 重启后再写 5 条 | seq 10,057..10,061，全部可见 |

`/healthz` 200、`/readyz` 200 在重启后恢复；`evidence/m2-05/fault-catchup.json`。

### 2. 游标失效 / 成员代次变化

human 2 在自己的 device 上建立 room stream 游标后，owner 将 human 2 移出并重新加入 group（generation 1 → 3）。

| 检查 | 结果 |
|---|---|
| 旧 cursor | `RESET_REQUIRED`，detail `cursor_context_mismatch` |
| 伪造 cursor | `RESET_REQUIRED` |
| 无 cursor 重新快照 | `resetRequired=false`，watermark 10,064 |
| 新 cursor 继续同步 | `resetRequired=false`，可继续读取 |
| 恢复 | 是 |

`evidence/m2-05/fault-reset.json`。

### 3. 慢客户端 / 事件积压 / 长轮询

模拟客户端滞后 2 秒后从 5,061 开始追 5,000 条到 head 10,061。

| 检查 | 结果 |
|---|---|
| 分页 | 25 页 × 200 条 = 5,000 条 |
| 顺序 | 连续、0 重复、无重排 |
| 水位 | 全程 `10061` 不变 |
| 总耗时 | 60.2 ms；单页 p50 1.8 / p95 3.8 / max 8.7 ms |
| 长轮询 | `waitMs=2000`，发布一条后 **429 ms** 返回，1 个事件且命中新消息 |

`evidence/m2-05/fault-slow.json`。

### 4. PostgreSQL 短时不可用（一次性容器）

app 保持运行，停止隔离容器 `wbnext-m205-pg`，再启动。

| 阶段 | 结果 |
|---|---|
| 停止 DB 后 `/healthz` | 200（进程存活） |
| 停止 DB 后 `/readyz` | 503，`postgres: unreachable / database_unreachable` |
| 停止 DB 后 `GET /api/network/rooms` | **HTTP 500**，body `code: UNAVAILABLE`（不是 503） |
| 启动 DB 后 `/readyz` | 200 |
| 恢复后 `GET /api/network/rooms` | 200 |
| 恢复后写入 | 200，seq 10,063（head 10062 → 10063） |
| 前后对账 | messages +1、head +1、deliveries/events 无回退；无静默丢失 |

**发现（未改代码）**：数据库不可用被 app 的通用错误处理映射为 HTTP 500 + `UNAVAILABLE`；语义正确，但 HTTP 状态不是 503。若要求严格的 503，需要在错误映射层单独分类，不能在本任务里悄悄改契约。

### 5. Web 断流 / 重连

在已打开的 group 页面用 CDP 将网络置为 offline，等待轮询失败（连接胶囊显示“连接中断，正在补读”），服务端写入 1 条新消息，再恢复网络并触发 `online`。

| 检查 | 结果 |
|---|---|
| 离线时连接提示 | “连接中断，正在补读” + 断流 banner |
| 离线时写入 | 服务端 200，seq 10,001 |
| 恢复后补读 | 103 ms，31 条，`已补读 1 条新消息` |
| 连接状态 | 已连接 |
| 重复 id | 0 |
| 新消息可见 | 是 |

`evidence/m2-05/browser-results.json` 的 `reconnect` 段与 `04-reconnected-1440.png`。

## 未执行 / 限制

- **没有使用真实 Logto**：本机只起 OIDC discovery stub，未执行浏览器登录、授权码交换、Agent JWT 验签。Web 使用 seeded session；MCP 使用固定测试 principal。真实 Logto 的 M2-04b 登录链路已有独立证据，本任务不重复。
- **没有做真实网络抓包级断流**：用 CDP offline、app 进程停止、DB 容器停止三种可逆方式模拟；未改网卡/防火墙。
- **没有对 ACD/模型/Coordinator 做故障注入**：它们不在 M2-05 范围；本任务未建 Board/File/Coordinator。
- **没有跑真实跨设备双客户端并发**：本轮只验证单客户端慢读/长轮询与服务端顺序；多设备 claim 竞争见既有集成测试。
- **全页 DOM 576（30 条）**：若验收口径要求“全页 DOM <300”，当前不达标；按“消息节点 30”口径达标。未做虚拟列表，避免为本任务扩大前端改造。
- **`network_rooms` MCP 无预览字段**：Web BFF 有；本轮未改 MCP payload。
- 测试库、容器、app 均在验收后清理；证据保留。旧 8792/旧库/主 Postgres/Logto 未触碰。

## 验证

| 命令 | 结果 |
|---|---|
| `bun run typecheck` | 通过 |
| `bun run test`（无 `TEST_DATABASE_URL`） | 104 pass / 36 skip / 0 fail |
| `TEST_DATABASE_URL=…/webots_network_test bun run test` | **136 pass / 0 fail**（同一一次性容器的独立测试库） |
| `bun run build:web` | 通过（43 modules，JS 270.15 kB / gzip 84.09 kB） |
| app `/healthz` | 200 |
| app `/readyz` | 200（postgres ready、logto stub ready；acd/swarm not_configured） |
| `git diff --check` | 通过 |

## 证据索引

- `evidence/m2-05/dataset.json`、`messages.csv`：10k 数据组成与写入耗时
- `evidence/m2-05/mcp-results.json`：`network_read` / `network_rooms` 分页与耗时
- `evidence/m2-05/http-results.json`：BFF/HTTP 首屏、older/newer、摘要、页大小
- `evidence/m2-05/browser-results.json`：Web 首屏、DOM、older、切会话、重连、窄屏
- `evidence/m2-05/fault-catchup.json`、`fault-reset.json`、`fault-slow.json`
- `evidence/m2-05/db-outage.json`
- `evidence/m2-05/summary.csv`、`environment.json`、`raw/`
- `evidence/m2-05/screenshots/`：5 张脱敏截图（合成内容，无 token/密码）

## 复现脚本（工作区，未提交）

- `scripts/m2-05/fixture.ts`、`seed-messages.ts`：隔离库 schema reset、fixture、10k 写入
- `scripts/m2-05/measure-mcp.ts`、`measure-http.ts`、`browser.ts`
- `scripts/m2-05/faults.ts`（snapshot / publish / catchup / reset / slow）
- `scripts/m2-05/stub-logto.ts`（仅 discovery）

这些脚本只接受 `M205_DATABASE_URL` 等环境变量，不写死生产地址，也不打印 session/token；本轮未提交、未推送、未部署。
