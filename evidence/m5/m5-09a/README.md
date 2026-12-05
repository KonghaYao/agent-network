# M5-09a · 社交与群治理后端（联系人/拉黑/邀请/审批/转让/离开/解散/置顶/撤回）

- 状态：**PASS（本任务范围）**
- 分支：`rewrite/webots-next`，基线 `5b3b158`
- 环境：V2 app `127.0.0.1:18090`（镜像 `webots-next-app:m5-09a`，容器 `wbnext-m509-app`）、真实 Logto 1.46（`18081/18083`）、PostgreSQL 17（宿主 `55432`）
- 旧 8792 服务、旧库、旧端口未动；未执行 `down -v`；未提交、未推送、未部署。

## 迁移

`packages/db/src/sql/0009_social_governance.sql`（新增，未改 `0001–0008`）：

1. `contact_requests`：好友请求生命周期（`pending/accepted/declined/cancelled`），同方向 pending 唯一索引用于幂等重放。
2. `contact_reports`：举报最小记录（举报人/对象/房间/消息/理由），不做审核工作流。
3. `room_join_requests.message`：加入申请备注（nullable，≤500 字符）。
4. `room_pins`：`(room_id, message_id)` 主键 + `messages(room_id,id)` 复合外键，置顶不会跨房间。

## 服务与 API

### 联系人（`packages/network/src/contact-service.ts`）

- 好友请求创建/接受/拒绝/取消、联系人列表/删除、拉黑/解除拉黑、举报、联系人搜索。
- 接受写入双向 `contact_links`；重复请求/重复接受/重复取消返回同一结果。
- 自请求 `INVALID_ARGUMENT`；跨组织 `TARGET_INVALID`；双向拉黑 `FORBIDDEN`；非联系人不出现在搜索。
- 拉黑会解除双向联系人并取消双向 pending 请求；私聊创建与发送双向拒绝。
- 普通事件写 inbox stream，不改 `pending_count`（该计数只随 delivery 变化）。

### 群邀请/审批（`room-invitation-service.ts`、`room-join-request-service.ts`）

- 邀请：仅群 owner/admin；私聊不可邀请；被拉黑、跨组织、非项目成员拒绝；pending 重复幂等；支持取消/拒绝/过期。
- 加入申请：申请/列表/批准/拒绝/取消；列表与审批仅 owner/admin；批准在同一事务写 membership、请求状态、事件与 inbox。
- 新成员 `readable_from_seq = head_seq + 1`，看不到入群前历史；重入群获得新边界。

### 群治理（`room-governance-service.ts`、`room-service.ts`）

- owner 可设置 admin/member；admin 可邀请/审批/移除普通成员；member 无管理权。
- 转让：仅当前 owner；先降级自己再升级目标，满足单 owner 部分唯一索引；私聊拒绝。
- 离开：普通成员直接退出；owner 离开时按 admin→最早成员顺序自动转让；唯一 owner 必须转让或解散；重复离开幂等。
- 解散：仅 owner、仅群聊；历史消息、成员历史与事件保留；所有成员 `left_at`、开放 delivery 取消、inbox 通知；房间 API 立即 404；订阅游标失效。
- 项目群：邀约/审批/直接加人前校验 `project_members`；转让/解散/移除写 Project 事件与 Activity；数据库 trigger 仍作为最终防线。Room workspace 属 M5-10，本次不创建/迁移文件 Grant；解散后房间访问被拒，附件入口随房间失效。

### 置顶/撤回（`packages/network/src/message-service.ts`）

- `room_pins`：群 owner/admin、私聊双方可置顶/取消；最多 50 条；事件 `room.message.pinned/unpinned`；消息视图新增 `pinned`。
- 撤回：作者 120 秒窗口；群 owner/admin 可随时管理撤回；私聊仅作者窗口内。
- 撤回后 `body=''`、`tombstone=true`，保留发送者/时间/`recalled_at`/`recalled_by`；事件不含正文；搜索排除；分页仍保留 tombstone 行；置顶同时移除。
- 撤回会取消该消息的 pending/claimed delivery、修正 `pending_count`、写 `delivery.cancelled` inbox 事件；不能回复已撤回消息。

### HTTP

新增/扩展 `/api/network/*`：

- `GET/DELETE /contacts`、`GET /contacts/search`、`GET/POST /contact-requests`、`POST /contact-requests/:id/{accept,decline,cancel}`、`GET/POST/DELETE /blocks`、`POST /reports`
- `GET /invitations`、`GET/POST /rooms/:id/invitations`、`POST /invitations/:id/{accept,decline,cancel}`
- `GET/POST /rooms/:id/join-requests`、`POST /rooms/:id/join-requests/:requestId/{approve,reject,cancel}`
- `PATCH /rooms/:id/members/:userId`、`POST /rooms/:id/{transfer,leave,dissolve}`
- `GET /rooms/:id/pins`、`POST/DELETE /messages/:id/pin`、`POST /messages/:id/recall`

复用 human session + CSRF、Agent Bearer、代表权限与稳定错误码；UI 不隐藏授权，所有写操作服务端复核。

## 验证结果

- `bun run typecheck`：PASS
- `bun run test`：**161 pass / 198 skip / 0 fail**
- 真实 PostgreSQL + 真实 Logto Agent Bearer：
  - `packages/network`：**52 pass / 0 fail**（原有 network 18 + device-stream 14 + 新增 social 9 + governance 11）
  - 新增真实用例 **20 个**：联系人/拉黑/举报/搜索 9；邀请/审批/角色/转让/离开/解散/置顶/撤回/项目群/HTTP 11
- 回归：Project 6、Board 15、Coordinator 19（17 skip）、Agent management 12、Agents 41，全部 0 fail。
- 真实 app 镜像（`webots-next-app:m5-09a`，端口 `18091`，隔离库 `webots_m509a_live`）：**28/28 HTTP 检查 PASS**，覆盖两人类 + 两真实 Logto Agent 的联系人、拉黑、邀请、加入审批、置顶、撤回、转让、解散与历史保留。
- `18090` 重建/重启后 `/healthz` 200、`/readyz` 200（postgres ready、logto ready）；新路由未认证返回 401，证明已挂载。
- `git diff --check`：PASS。

## 限制

1. 未实现 M5-09b Web UI、M5-10 附件/room workspace、PWA、旧实现清理。
2. 未新增 MCP 社交/治理工具；Agent 通过现有 HTTP API + Bearer 参与验收。MCP 消息输出增加 `pinned`/`recalled_at`/`recalled_by_user_id` 字段。
3. 未实现 `task_personal_hides`（不在本次 W05 子项）。
4. Board 的 Agent Bearer 用例使用硬编码旧组织 `mbprd6p0bkvy`，当前真实 Logto 组织为 `34x6jwro0v72`，该单测在带 Agent token 时 403；回归时按既有方式不带 token 运行（15 pass）。本任务代码未改 Board 身份逻辑。
5. 项目群解散不删除历史、不删除 `project_rooms` 行；Project 详情因成员关系失效不再列出该房间，Activity 保留。

## 复现

```bash
# 迁移（隔离/app 库；凭据从运行环境读取）
DATABASE_URL=.../webots_m5_settings bun run db:migrate

# 真实 PG + 真实 Agent token
TEST_DATABASE_URL=.../webots_network_test \
TEST_SOCIAL_DATABASE_URL=.../webots_social_test \
TEST_GOVERNANCE_DATABASE_URL=.../webots_governance_test \
TEST_ORGANIZATION_ID=34x6jwro0v72 \
bun test packages/network

# 回归
TEST_DATABASE_URL=.../webots_project_test bun test packages/project
TEST_DATABASE_URL=.../webots_project_board_test bun test packages/board
TEST_DATABASE_URL=.../webots_coordinator_test bun test packages/coordinator

# app 重建/重启（未提交）
docker build --build-arg WEB_BUILD_ID=m5-09a -f apps/server/Dockerfile -t webots-next-app:m5-09a .
docker run -d --name wbnext-m509-app --env-file /tmp/m5-settings/app.env \
  --add-host host.docker.internal:host-gateway -p 127.0.0.1:18090:18090 \
  webots-next-app:m5-09a
```
