# m6-31 引用/回复 P0+P1 对齐

日期：2026-12-09（目标机 UTC）
对象：`webots-next-app:m6-31-quote-p1`，M6 栈 `wbnext-m6`
依据：`.peri/plans/v1-v2-message-quote-comparison.md` Q-01~Q-05
权威文档：`docs/v2/chat-authoritative.md` §10.5

## 修复

| ID | 修复 | 代码 |
|---|---|---|
| Q-01 | `loadMessageViews` 的 `readableFromSeq` 改为必传；live room stream 使用事件边界 `context.readableFrom`，`listPins`/`#pinView` 使用 `membership.readable_from_seq`。新增 `from_join` + Agent 回复 + stream + pin 集成测试。 | `views.ts`、`stream-service.ts`、`message-service.ts` |
| Q-02 | Composer 按 V1 `pruneSelections`：正文删除 `@名字` 后丢弃 mention 来源 target（含自动 reply 的 mention+invoke）；发送前再 prune。显式“请求处理”invoke 目标保留。 | `composer-draft.ts:pruneBodyTargets`、`use-composer.ts` |
| Q-03 | `message.recalled` 清理所有已缓存回复的 `quote` 并标记 `quoteRecalled`；父消息未加载时显示“消息已撤回”，跨页生效。 | `timeline-cache.ts:clearQuotesForRecalledParent`、`use-room-sync.ts`、`message-row.tsx` |
| Q-04 | 发送事务增加 `hop > 4` 与新 invoke 的 root 32 次投递预算；只拦新派发，纯消息/文件卡/无 invoke 回复放行。错误 `CONFLICT` + `depth_exceeded`/`root_budget_exceeded`。 | `limits.ts`、`message-service.ts` |
| Q-05 | `network_send` 增加 `claim: {delivery_id, attempt, claim_id}`，校验归属/claimed/attempt/房间，未显式 `reply_to` 时以源消息为父并续 root/hop，不改变 delivery 状态；claim 完成后的同 `client_message_id` 重试仍 replay。`delivery_finish` 增加 `final_body` + `client_message_id`，同一事务写最终回复（无新派发），重放不重复。 | `contracts.ts`、`message-service.ts`、`delivery-service.ts`、`network-tools.ts`、`manual-tools.ts` |

无数据库迁移；0017 为最新。

## 测试

- 根 `typecheck`；根 `test` 194 pass / 300 skip / 0 fail。
- 真实 PostgreSQL `packages/network` 81 pass / 43 skip / 0 fail（network core 49/49）。
- web-next `typecheck`/`lint`/`format:check`/`build` 通过；vitest 329/329。
- 详见 `tests.txt`。

## 真实验收（m6_jia / m6_yi）

- `acceptance.json` 12/12：
  - Q-01：临时群 `39c85c66-f4c6-4f68-b2e0-48ed1f40af85` 设 `from_join`；m6_yi
    `readable_from_seq=2`、`readable_from_event_seq=4`；父消息 seq 1，Agent 回复
    seq 2。m6_yi 的 pin 视图 `quote=null`，m6_jia 仍有 quote；m6_yi 的 live
    stream 中回复 `quote=null`。
  - Q-03：direct room `124366c4-9fa4-4747-acb4-bf0f466f39f5` 中父消息撤回前后，
    回复 quote 从有值变为 `null`。
  - Q-05：direct room `ba25c7d4-c346-498c-adc3-ddef2c84b15c` 中 AgentB
    claim → `network_send`（claim）→ 回复 `replyTo/rootId=源消息, hop=1`；
    `delivery_finish.final_body` 原子写最终回复，源消息 delivery 仍只有 1 条；
    重放不重复。
- `ui-acceptance.json` 4/4 + `ui/`：真实 web 客户端回复 Agent 时预填 `@Worker B `，
  删除后 chip 消失，发送后 `targets=[]`、`deliveryStates.total=0`。
- 临时群只含 m6_jia、m6_yi、Worker B；未向任何既有项目/人类群发送消息。
  前两次调试运行遗留临时群 `4cd0b5c6-99b6-4359-87e6-a3b611cddff0`（空）与
  `881044db-9e47-47d1-a497-d08336f3a47a`（Q-01 用例），最终证据群为
  `39c85c66-f4c6-4f68-b2e0-48ed1f40af85`。
- 一次 MCP 超时的中间运行在 direct room 留下 `claimed` delivery
  `dd6d91e3-aff7-47f0-ab00-4c90401cf097`（租约会过期，不影响后续用例）。

## 构建与发布

- 镜像：`webots-next-app:m6-31-quote-p1`，
  `sha256:8b0bb3de56407a2817e332ed64d2d3420311c8849b75a9d9b4e5b436f6076d2f`。
- 源目录：`/opt/webots-next-m6/repo-m6-31-quote-p1`。
- 备份：`/opt/webots-next-m6/.env.bak-m6-31-quote-p1-20261209T030517Z`（0600）。
- 只重建 app：`docker compose --env-file .env -f <repo>/deploy/next/compose.yaml
  --profile app up -d --no-deps --force-recreate app`。
- `healthz=200`、`readyz=200`（`health.txt`）。

## 回滚

1. `.env` 恢复上述备份（0600）。
2. `WEBOTS_APP_IMAGE=webots-next-app:m6-30-attachment-outbox`，
   `WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-30-attachment-outbox`。
3. 同一条 compose `up -d --no-deps --force-recreate app`。
4. 无迁移，无需降级 schema。

## 边界与剩余

- 只改 V2；V1 `/Users/konghayao/code/ai/agent-network` 未改动；未改权限模型；
  未打印 secret。
- Q-02 只在客户端 prune；服务端仍允许 Agent 显式 invoke 而正文无 `@`（V1 服务端
  也不校验正文 token；“请求处理”和 Agent 工具调用依赖这一点）。
- Q-05 是最小路径：未实现 V1 的“无显式 claim 时自动挂接当前 claimed delivery”，
  Agent 必须显式传 claim。`delivery_finish.final_body` 不接收附件/mentions/invoke。
- Q-06 P2 只做了 120 字符预览与撤回提示；quote 卡片仍在气泡内、文案仍为
  “回复 X”、附件消息 quote 仍为兜底文案、只读房间仍显示回复入口。
- Q-07 anchor API 未实现。
