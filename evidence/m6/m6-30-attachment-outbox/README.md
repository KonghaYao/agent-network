# m6-30 附件孤儿清理与发送对账

日期：2026-12-09（目标机 UTC）
对象：`webots-next-app:m6-30-attachment-outbox`，M6 栈 `wbnext-m6`
运行目录：`/opt/webots-next-m6/repo-m6-30-attachment-outbox`

## 范围与编号映射

权威文档 `docs/v2/chat-authoritative.md` 中的 **G19** 是正文 UTF-8 字节上限，
**G20** 是 targets/pins/page/group 上限收紧；本轮任务描述的“附件孤儿清理”对应
文档 **G26**，“发送 outbox/send_status”对应文档 **G32**。本实现按任务描述完成
G26/G32 能力，未改动 G19/G20 的正文与上限语义。

## G26（任务中的 G19）：附件孤儿清理

### 设计

- 上传时在 `attachment_uploads` 写一条台账（同一 `(space, acd_file, acd_version)` 唯一），
  状态 `uploaded`。台账只是元数据，不复制 ACD 内容。
- 消息发送事务在插入消息后、插入 `message_attachments` 前调用
  `claimMessageAttachments`：把台账原子更新为 `claimed` 并写 `message_id`。
  清理扫描只租用 `uploaded` 行；两边用同一行状态做竞争闸门：
  - 清理先租到 `deleting` → 发送 claim 失败，整个消息事务回滚；
  - 发送先 claim → 清理不再选中该行。
- 清理条件：`uploaded` 且超过 TTL（24h），或崩溃遗留的 `deleting` 超过 10 分钟租约。
  扫描按 `limit=50` 分批，`FOR UPDATE SKIP LOCKED`，多实例并发只处理一次。
- 删除前重新检查：任何 `file_refs`（消息或资料库）引用同一 ACD file 则标记
  `skipped`；ACD head 已不是上传版本也跳过；只对仍等于上传 version 的文件调用
  ACD 软删除（`DELETE /v2/spaces/{space}/files/{id}?revision=`，service token）。
- ACD 软删除幂等：重复删除返回 404 视为已删除。删除失败按指数退避重试，
  最多 10 次；每次成功/失败写 `audit_log`（`attachment.orphan_cleanup`）。
- 服务启动后异步 sweep，并每 60s 执行一次；不阻塞发送/上传。
- 运维入口：`apps/server/src/cli/sweep-attachment-orphans.ts`（支持 `--ttl-ms`、
  `--limit`、`--max-attempts`），验收用它将 TTL 显式设为 0 或提前老化台账。

### 迁移

新增加法迁移 `0017_attachment_cleanup.sql`：

- 表 `attachment_uploads`、状态约束、唯一键、清理/房间/上传者索引；
- `file_refs (acd_file_id)` 索引用于全局引用检查；
- 只新增表/索引，旧镜像可继续运行，无需降级。

### 测试

- `packages/files/src/room-workspace.integration.test.ts`（真实 PostgreSQL，17/17）：
  台账写入、消息 claim、TTL 前不删、TTL 后删除、重复 sweep 幂等、引用版本跳过、
  删除失败退避重试、并发 sweep 只删一次、崩溃租约恢复、head 变化跳过。
- `packages/files/src/files.integration.test.ts` 10/10；`packages/network` 44/44。

## G32（任务中的 G20）：发送 outbox/send_status

### 设计

- 新增 `GET /api/network/rooms/:roomId/messages/send-status?clientMessageId=`，
  服务端按 `(room, sender, clientMessageId)` 查询已提交消息；只读，不创建消息。
  返回 `sent`（附完整 `SendMessageResult`，`replayed=true`）或 `not_found`。
- 网页每个发送意图（body/bodyFormat/reply/targets/attachments/requestId/
  clientMessageId）在 POST 前写入 `localStorage` outbox：
  `webots:web-next:message-outbox:<userId>`，状态 `pending/sent/failed`，
  TTL 24h、最多 50 条、sent 提示保留 60s。登出时清除当前用户 outbox。
- 发送/重试前先查 `send-status`；`sent` 直接采用服务端结果，不再 POST。
  `not_found` 才复用同一身份重试，服务端 `clientMessageId`/`requestId` 幂等收敛。
- `room.message.created` 事件或同步补读携带同一 `clientMessageId` 时，直接标记
  sent，覆盖“服务端已提交但响应丢失”的窗口。
- 失败意图在 Composer 上方 outbox bar 可见，可重试/丢弃；刷新后仍存在。
- 多标签页通过 `storage` 事件同步 outbox；两个标签页同时发同一意图由服务端
  幂等保证最多一条消息。

### 测试

- `packages/network/src/network.integration.test.ts`（真实 PostgreSQL，44/44）：
  send-status 命中/未命中、撤回后仍为 sent/tombstone、不产生新消息。
- web-next 326/326：
  - `message-outbox.test.ts`：TTL/上限/损坏 JSON/用户隔离/登出清理；
  - `room-page-send.test.tsx`：失败保留、刷新恢复重试、丢失响应 reload 对账、
    多标签页 storage 事件拾取、原有 stale generation/重试用例。

## 真实验收（m6_jia / m6_yi）

全部在两位测试用户的 **direct room** `124366c4-9fa4-4747-acb4-bf0f466f39f5`，
未发送任何群消息。

- `acceptance.json`（11/11）：
  - `send-status` 未命中返回 `not_found`；
  - stale membership 失败 409 可见，随后同 `clientMessageId` 重试成功；
  - 再次重放返回同一 message id，DB `count=1`；
  - 上传后不发送的孤儿：台账 `uploaded` → sweep 后 `deleted`，ACD
    `acd.files.deleted_at` 非空；重复 sweep `scanned=0`；
  - 被消息引用的附件：台账 `claimed`，sweep 后仍 `claimed`，ACD 未删除。
- `ui-acceptance.json`（4/4）+ `ui/`：
  - `ui-01-lost-response-failed.png`：响应丢失后 outbox bar 可见；
  - `ui-02-lost-response-reconciled.png`：刷新后 send-status 对账，bar 消失，
    DB 仅 1 条；
  - `ui-03-retry-failed.png`：503 失败在刷新后仍保留；
  - `ui-04-retry-sent.png`：从 outbox 重试成功，两次 POST 的
    `clientMessageId`/`requestId` 相同，DB 仅 1 条。
- `db.txt`：迁移 0017、表/索引、台账 `deleted/claimed`、消息计数、审计行、
  ACD `deleted_at` 对比。
- `health.txt`：镜像 digest、容器 healthy、`healthz=200`、`readyz=200`。

## 构建与发布

- 测试：根 `typecheck`；根 `test` 194 pass / 295 skip / 0 fail；真实 PostgreSQL
  下 files 10/10、room-workspace 17/17、network 44/44、board 16/16、project 6/6、
  agents 17/17、db agent-management 12/12；web-next `typecheck`/`lint`/
  `format:check`/`build` 通过，vitest 326/326。
- 镜像：`webots-next-app:m6-30-attachment-outbox`，
  `sha256:d3a460b75f6339259ec63e965035116d9a940a22a9d49e9f1867c50c85f6f983`。
- 迁移：在旧 app 容器内执行 `bun apps/server/src/cli/migrate.ts`，仅应用
  `0017_attachment_cleanup.sql`。
- 发布：备份 `.env` 为
  `/opt/webots-next-m6/.env.bak-m6-30-attachment-outbox-20261209T021108Z`（0600），
  切换 `WEBOTS_APP_IMAGE` 与 `WEBOTS_REPO_PATH`，`--no-deps --force-recreate app`
  只重建 app；postgres/logto/acd 未换卷、未删数据（首次 `up` 曾按 compose
  重新创建 postgres/logto 容器，卷与数据保留）。
- 只重建 app 镜像；未重建 ACD/Swarm/Logto 镜像。

## 回滚

1. `.env` 恢复上述备份（0600）。
2. 镜像回滚到 `webots-next-app:m6-29-policies`（保留在目标机）。
3. `docker compose --env-file .env -f <repo>/deploy/next/compose.yaml --profile app
   up -d --no-deps --force-recreate app`。
4. 0017 是加法迁移；旧镜像不读取新表，无需降级 schema。

## 范围与剩余风险

- 只改 V2；V1 `/Users/konghayao/code/ai/agent-network` 未改动
  （`main` @ `050c676`，工作区原有未跟踪文件未触碰）。
- 未改权限模型、消息目标/invoke/delivery 语义；未发群消息；未打印 secret。
- 0017 之前已存在的上传没有台账，不会被自动扫描；需要时可按 ACD metadata
  另做一次性 backfill。
- ACD 只有文件级软删除、没有永久删除/单版本删除；台账按“一次上传一个文件”
  处理，并在 head 变化或存在任何 ref 时跳过。
- outbox 含消息正文，属于文档 G32 要求的持久化；按用户隔离、24h TTL、登出清除。
  仍建议后续在浏览器端加密或改为 IndexedDB + 设备密钥。
- 发送状态是客户端 outbox + 服务端查询，不是新的服务端发送队列表；消息提交
  仍是同步事务，可靠性来自幂等键与 outbox 对账。
