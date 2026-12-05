# M2-04b · Web 消息界面

状态：工作区完成，未提交。日期：2026-12-05。

## 范围

在 V2 Web 上提供私聊/群聊消息界面，复用 M2 Network HTTP 路由与 Logto human session。未新增消息后端、未改 0001/0003/0004、未接入 PWA/文件/Board/Coordinator。

## 前端

- `/messages` 会话列表；`/messages/<roomId>` 聊天页。桌面双栏，`<760px` 单栏。
- `apps/web/src/messages/MessagesPage.tsx`：路由、加载、轮询补读、已读、发送、收件箱状态。
- 列表：`RoomList.tsx`，显示 direct/group、名称/首字头像、最后消息、未读、时间；加载/空/错误/重试。
- 时间线：`MessageList.tsx`，按 `network_read` 的 `beforeSeq` 加载更早、`afterSeq` 补读更新；未知引用只显示“更早消息”，不泄露正文。
- 输入区：`Composer.tsx`，支持 Markdown/纯文本、回复、`@` 提醒、显式“请求处理/派活”、发送目标预览、IME 与 Enter/Shift+Enter、失败草稿与同键重试。
- 安全渲染：`SafeBody.tsx` 用小 Markdown 子集转换为 React 节点，不写 `innerHTML`；链接仅允许 http(s)。
- 收件箱：`InboxPanel.tsx`，通知/待处理/回执/全部，只读展示，不代替 Agent 宿主 claim/finish。
- 共享头部：`components/AppHeader.tsx`；首页与消息页共用导航和用户区。

## 只读适配（未改表）

1. `GET /api/network/rooms` / `GET /api/network/rooms/:id` 的 `RoomSummary` 增加 `lastMessagePreview`、`lastMessageSenderName`，按 `readable_from_seq` 和 tombstone 过滤，不扩大可见性。
2. `GET /api/network/rooms/:roomId/sent-deliveries` 返回**调用者自己发出消息**的 Delivery 状态；查询同时校验当前房间成员与 `readable_from_seq`，不向其他成员暴露 recipient 投递状态。
3. `GET /api/network/inbox` 支持既有 `category` 参数（notification/pending/receipt/all）。
4. `GET /messages`、`GET /messages/*` 仅返回静态 SPA 空壳；房间数据与权限仍在 `/api/network/*`。

## 验证

- `bun run typecheck`：通过。
- `bun run test`：本地 104 pass / 36 skip / 0 fail（无 TEST_DATABASE_URL）；app 容器内真实 PostgreSQL 全套 136 pass / 0 fail。
- `bun run build:web`：通过。
- 真实 app（app 18090、Logto、PostgreSQL）重建/重启；`/healthz`、`/readyz` 200。
- Playwright 真实 Logto 登录：52/52 断言，覆盖 mention-only 无 Delivery、显式 invoke 待处理/领取/完成/失败、回复、幂等重试、错误目标、未加入房间 404、older/newer 分页、未读/已读、断流补读、app 重启、1440×900 与 390×844 无横向溢出。
- 证据：`evidence/m2-04b/result.json`、`evidence/m2-04b/screenshots/`、`evidence/m2-04b/m1-regression.txt`。

## 已知限制

- 没有“新建会话/联系人目录”UI；direct/group 由现有路由或测试夹具创建。联系人目录涉及新的可见性语义，未在本轮引入。
- 收件箱只读；人类没有 claim/finish UI。投递处理仍由 Agent 宿主/SDK 完成。
- 发送方按房间读取最近 200 条 Delivery 状态；更早的已加载消息显示“状态未知”，不猜测为待处理。
- 未实现 PWA、文件、任务、Board、Coordinator；未做 10k/故障压测（M2-05）。
- 页面轮询补读（成功后 2s，断线指数退避到 30s）而非 SSE；PostgreSQL 中的 Network 事件与消息仍是权威。
