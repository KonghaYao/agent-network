# m6-36 消息搜索：日期范围 + 发言人过滤

日期：2026-12-10（目标机 UTC）
对象：`webots-next-app:m6-36-search-filters`，M6 栈 `wbnext-m6`
范围：V2 消息搜索（服务端 + `apps/web-next`）；未改 V1、未改权限模型、未新增迁移、
未发送群消息。

## 需求与结果

在既有 `GET /api/network/rooms/:roomId/messages/search`（q、exact/fuzzy、
scope=room|all、cursor、limit）上增加日期范围与发言人过滤，并在搜索面板提供控件。
两者可以与 q/mode/scope/cursor 任意组合，翻页期间过滤条件与快照绑定。

## 服务端

- 入参：`from`、`to`、`senderUserIds`（HTTP 也接受 `sender` 别名，可重复或用逗号分隔）。
- 语义：
  - `from` **包含**：`messages.created_at >= from`；`to` **不包含**：
    `messages.created_at < to`。
  - `YYYY-MM-DD` 视为该日 **UTC 00:00**；带时间但无偏移视为 UTC；带 `Z` 或
    `±HH:MM` 按该偏移解析。内部统一规范化为 UTC ISO（毫秒精度，超出部分截断），
    游标指纹与 SQL 都使用规范化值。
  - `from >= to` 返回 `INVALID_ARGUMENT`；非法日期同样 400。
  - 前端不是发送日期字符串，而是把所选本地日历日换算成绝对时刻：
    `from` = 本地 00:00，`to` = 结束日的次日本地 00:00；因此“同一天开始=结束”
    正好覆盖一个本地自然日，夏令时由运行时处理。
- 发言人：
  - 去重、排序、最多 `NETWORK_LIMITS.messageSearchSenderMax = 50`；
  - 空数组/缺省表示全部发言人；
  - `scope=room` 校验为路径房间的**在群成员**；`scope=all` 校验为
    “调用者可读房间中的在群成员”（同时要求 principal 与代表 requester 的成员资格，
    与列表查询一致）。越界 id 一律 `INVALID_ARGUMENT`，不静默返回空集。
- SQL：4 条取数语句（room/all × exact/fuzzy）都加了
  `created_at` 范围与 `sender_user_id = any(...)` 条件；`scope=all` 仍以
  `snapshotAt`/`headSeq` 为快照边界，`readable_from_seq` 与撤回（tombstone）语义不变。
- 游标：`CURSOR_VERSION` 升到 2，指纹覆盖 `[q, from, to, senderUserIds]`。
  换任意过滤条件重放旧游标都会返回 `INVALID_ARGUMENT`；旧版本游标同样失效
  （游标只存在于前端内存，刷新即丢弃）。
- 索引评估：无新迁移。`db.txt` 的 `EXPLAIN (ANALYZE, BUFFERS)` 显示
  - `scope=room`：`messages_search_created_idx (created_at DESC, id DESC)` +
    `messages_client_message_key (room_id, sender_user_id)` 位图合并后按
    `room_seq` 排序；
  - `scope=all` + 单发言人：直接走既有的
    `messages_sender_created_idx (sender_user_id, created_at DESC)`。
  当前数据量（该直聊房间 1028 条）均为毫秒级。只有当“多发言人过滤 + 全库扫描”
  成为热点时才需要新索引，本轮不无谓迁移。

## 前端（apps/web-next）

- `features/messages/components/message-search-panel.tsx`
  - 新增日期范围（原生 `<input type="date">` 开始/结束）、发言人选择
    （房间成员 + Agent，多选，“全部发言人”）、清除筛选按钮。
  - 结果显示“筛选：YYYY-MM-DD ~ YYYY-MM-DD · 发言人：…”，与表单不同时提示
    “筛选已修改，点击搜索后生效”。
  - 开始晚于结束时内联报错并禁用搜索按钮；清除筛选会重置表单并在已有结果时
    以相同 q/mode/scope 重新查询，避免“表单空了但结果仍是过滤态”。
  - 发言人列表**内联展开**而非浮层：聊天区裁切溢出，浮层会被时间线盖住
    （真实验收发现并修正）。
  - 移动端：筛选行 `flex-wrap`，日期输入 `min-w-0` 自适应，390px 无横向滚动。
- `hooks/use-message-search.ts`：`submit` 接收 `filters`，`done`/`busy` 状态回传
  filters，`loadMore` 复用同一组过滤条件；离线回退扫描同样按日期与发言人过滤。
- `api/messages.ts` / `api/types.ts`：序列化 `from`/`to` 与重复的 `senderUserIds`。
- `lib/search-date-range.ts`：本地日 ↔ 绝对时刻换算、倒序校验、已应用条件文案。
- dev mock（`lib/mock/*`）同步支持过滤与游标绑定。
- 精确/模糊、本会话/全部会话、跳转、分页、无结果、错误、不推进已读全部保留。

## 测试

本地（`tests.txt`）：

- `apps/web-next`：`typecheck` / `lint` / `format:check` / `build` 通过；
  vitest **66 files / 388 tests / 0 failed**（原 65/375，新增 1 个文件 13 个用例）。
- 新增前端用例：日期换算与倒序校验（5）；日期/发言人参数序列化（1）；
  面板日期+发言人+摘要、清除并重查、倒序拦截、翻页保持过滤、离线回退过滤、
  结束日早于历史时的空结果、390px 结构（7）。
- 根 `typecheck` 通过；根 `bun run test` **194 pass / 306 skip / 0 fail**
  （无 `TEST_DATABASE_URL` 时 DB 集成按设计 skip）。
- 网络真实 PostgreSQL：`TEST_DATABASE_URL=…/webots_network_test bun test
  packages/network/src` → **85 pass / 43 skip / 0 fail**，其中
  `network.integration.test.ts` 覆盖：日期包含/排他边界、`+08:00` 与时区等价、
  非法日期与倒序、sender 单个/多个/重复/空/越界/超上限、`scope=all` 的可读成员校验、
  q+日期+发言人+scope 组合、游标与过滤绑定及翻页不重复、HTTP 参数解析与 400。
- `git diff --check` 通过。

## 构建与发布

- 镜像：`webots-next-app:m6-36-search-filters`，
  `sha256:c717e9f426ab4c9410f06d24421a9afffacdfa0a7b6d63ea3357582a2b2b0a07`。
- 源目录：`/opt/webots-next-m6/repo-m6-36-search-filters`（rsync 本工作区）。
- `.env` 备份：`/opt/webots-next-m6/.env.bak-m6-36-search-filters-20261210T025940Z`
  （0600，内容未改）。
- 只重建 app（未动 postgres/logto/acd/swarm，未跑迁移）：
  `docker compose --project-name wbnext-m6 --env-file .env
  -f repo-m6-36-search-filters/deploy/next/compose.yaml
  -f compose.acd.override.yaml --profile app
  build app` 与同一条 compose 的
  `up -d --no-deps --force-recreate --wait app`，并显式
  `WEBOTS_APP_IMAGE=webots-next-app:m6-36-search-filters`、
  `WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-36-search-filters`。
- 容器 `wbnext-m6-app-1` healthy；`healthz=200`、`readyz=200`（`health.txt`）。

## 真实证据（m6_jia / m6_yi）

`ui-acceptance.json` **22/22 PASS**，房间为甲乙直聊
`124366c4-9fa4-4747-acb4-bf0f466f39f5`（1028 条，2026-12-07..09 UTC）。
搜索词 `验收` 在本地日 2026-12-07 共 15 条（乙 13、甲 2），2026-12-08 为 0 条。

- API：日界恰好 15 条且全部落在区间内；相邻日 0 条；`sender=乙` 13 条；
  日期+发言人交集 13 条；`limit=5` 游标续页不重复；换发言人重放游标 400；
  `from=2026-13-40` 400。
- UI（m6_jia，1440）：日期筛选“找到 15 条”、摘要“筛选：2026-12-07”；
  加发言人后“找到 13 条”、摘要“筛选：2026-12-07 · 发言人：乙”、13 行全部为乙；
  切到 2026-12-08 显示“没有匹配消息”；清除筛选后恢复 15 条且摘要消失；
  搜索前后 `unreadCount` 均为 0（不推进已读）；`m6` + 日期 + 发言人分页
  20 → 40 行且仍全为乙；点击命中跳转到该消息。
- 移动端 390：同样 13 条，`scrollWidth - innerWidth = 0`。
- m6_yi：同一筛选同样 13 条。
- 截图：`ui/ui-01-search-date-desktop.png`、
  `ui/ui-02-search-date-sender-desktop.png`、`ui/ui-03-search-pagination-desktop.png`、
  `ui/ui-04-jump-desktop.png`、`ui/ui-05-search-mobile-390.png`、
  `ui/ui-06-search-yi-desktop.png`。
- 脚本：`scripts/m6/accept-search-filters-ui.py`（真实登录，只读搜索/跳转/截图，
  不发消息、不改房间状态）。

## 回滚

1. `.env` 恢复 `/opt/webots-next-m6/.env.bak-m6-36-search-filters-20261210T025940Z`
   （0600）。
2. `WEBOTS_APP_IMAGE=webots-next-app:m6-35-board-clean`，
   `WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-35-board-clean`。
3. 同一条 compose `up -d --no-deps --force-recreate app`。
4. 本轮无迁移，无需 schema 降级；旧镜像 `m6-35-board-clean` 仍在本机。

## 边界与风险

- 旧 V1（`/Users/konghayao/code/ai/agent-network`，另有 `apps/web`）未改；新参数只
  存在于 V2 路由与 V2 前端。
- 发言人过滤只认**当前在群成员**：已退群成员的历史消息仍可被“全部发言人”搜到，
  但不能单独按该成员过滤。这是需求给定的“仅允许当前可读成员”取舍。
- 日期按绝对时刻存储与比较；前端按浏览器本地时区把自然日换算为时刻，
  因此同一份数据在不同时区的浏览器里“同一天”的边界不同（符合直觉，但需知晓）。
- 游标版本升级后，部署前生成的游标全部失效；游标只存在前端内存，影响面为一次刷新。
- 50 人上限、20 条默认页、扫描预算等限制沿用 `packages/network/src/limits.ts`。
