# WeBots V2 · 详细说明

本文件是 [`README.md`](README.md) 的扩展版，面向需要部署、验收或继续开发 V2 的工程师。
它描述当前 `rewrite/webots-next` 代码树，不描述旧 WeBots 实现。旧实现文档已归档到
[`docs/archive/`](docs/archive/README.md)。

## 1. 定位与边界

WeBots V2 是自托管的人类 + Agent 协作工作台。一个 Bun 进程同时提供：

- React SPA 与 PWA 静态资源；
- 人类登录 BFF（Logto OIDC + 服务端 session）；
- 面向 Web/Worker 的 JSON API；
- 面向 Agent 的 Modern MCP 端点；
- 迁移 CLI、Agent 投影与健康检查。

V2 与旧生产完全隔离：旧服务在 `127.0.0.1:8792`，V2 默认在 `127.0.0.1:18090`，使用独立
PostgreSQL、Logto、Compose 项目、网络与卷。V2 尚未切流；旧服务、旧库、旧域名、旧
systemd、旧 Nginx 不由本仓库修改。

## 2. 架构与依赖方向

```text
apps/server ──► packages/{identity,network,project,board,files,coordinator,agents}
     │                    │
     │                    ├──► packages/db ──► PostgreSQL
     │                    ├──► packages/contracts
     │                    └──► packages/kernel
     ├──► adapters/acd
     └──► adapters/peri-swarm

apps/web ──► HTTP/JSON API + MCP（不直接访问数据库）
apps/worker ──► MCP（Agent Bearer / 设备连接）
```

- `packages/contracts` 是跨层 DTO、错误码、工具输入 schema 和限制的唯一来源。
- `packages/db` 持有连接池、事务助手与所有迁移；领域包不自行建连接。
- `packages/identity` 只做 token 验证与本地身份投影；授权由各领域服务按组织/项目/房间
  成员关系执行。
- `adapters/acd` 与 `adapters/peri-swarm` 封装外部 HTTP 差异；业务规则不进入 adapter。
- `apps/web` 只通过 BFF/API 读写；HTML 深链接不校验权限，避免通过页面泄露资源存在性。

## 3. 数据库与迁移

迁移位于 `packages/db/src/sql/`，当前为 `0001–0010`：

| 迁移 | 内容 |
|---|---|
| `0001_identity_project` | 组织、用户、身份绑定、Agent profile/管理、Web session、项目、成员、邀请、幂等键、审计 |
| `0002_files` | 文件空间、文件 ref、分享 |
| `0003_network_core` | 房间、成员、消息、目标、附件、已读、设备、投递、事件流、outbox、游标、inbox、连接 |
| `0004_device_connections` | 设备连接生命周期补齐 |
| `0005_project_board` | 项目群、Task、Todo、依赖、Activity |
| `0006_file_refs_foreign_keys` | `message_attachments`/`tasks` 外键补齐 |
| `0007_coordinator` | Coordinator 绑定、运行、watch |
| `0008_agent_management` | Agent 管理生命周期补齐 |
| `0009_social_governance` | 联系人请求、举报、加入申请备注、置顶 |
| `0010_room_workspace` | `file_spaces.room_id` 与 room purpose |

规则：

1. 已应用迁移不可修改；新增变更必须新增编号文件。
2. `bun run db:migrate` 读取 `DATABASE_URL`，按 `schema_migrations` 记录顺序执行。
3. 失败时不要手工删卷；先查迁移记录与约束错误。
4. 禁止在有数据的栈上执行 `docker compose down -v`。

## 4. 身份与 Agent 生命周期

### 人类

- Logto Traditional Web app 走 `/auth/login` → `/auth/callback` → 服务端 session。
- session 存 PostgreSQL，Cookie 为 HttpOnly/SameSite；HTTPS 下由 `COOKIE_SECURE=1` 强制
  Secure。
- `/api/me` 返回当前用户、组织、角色与 scopes；组织切换走 `/api/org/switch`。

### Agent

- Agent 在 Logto 中是 M2M app；`apps/server/src/cli/provision-agents.ts` 把 app id/issuer/
  organization 投影为本地 `users(kind='agent')`、`identity_bindings`、`agent_profiles` 和
  organization membership。
- `/mcp` 只接受 `binding_type='m2m_app'` 且未撤销的 binding；同时要求 user、organization
  membership 与 organization 都为 active。
- Agent 生命周期由 `packages/agents` 管理：创建、配置、Manager 委托、一次性认领码、
  双向移交、暂停/恢复、禁用/恢复、归档、设备管理、审计。认领码明文只显示一次，数据库
  只存摘要。
- 禁用/移交会撤销旧设备、连接、活动认领码与未完成投递；历史作者保留，不删除用户行。

### 设备

- 人类设备通过配对码建立；Agent 设备通过 Agent claim code 绑定。
- `devices`、`device_bindings`、`device_pairing_codes`、`connections` 记录设备与连接生命周期。
- 撤销设备后旧连接立即失效；连接流用于投递唤醒与心跳。

## 5. 网络、消息与投递

### 房间

- direct 房间由双方成员关系唯一确定；group 房间有 owner/admin/member 角色。
- 群治理：邀请、加入申请审批、角色变更、移除、群主转让、离开、解散。
- 新成员 `readable_from_seq = head_seq + 1`，看不到入群前历史；重入群获得新边界。
- 解散保留历史消息与事件，但成员访问立即 404，开放投递取消。
- 联系人、好友请求、拉黑、举报与房间邀请/申请分开建模；拉黑会阻止私聊创建与发送。

### 消息

- 消息写入与事件、outbox、附件引用在同一事务提交。
- `client_message_id` 用于客户端幂等；超时重试不会重复创建消息。
- 撤回：作者窗口或群管理员；正文清空，保留 tombstone、发送者、时间与撤回人；搜索排除。
- 置顶：群 owner/admin 或私聊双方，最多 50 条；撤回会同时移除置顶。
- 消息附件走 room workspace；普通附件不会自动进入项目 Library。

### 投递

- `@mention` 或显式 `invoke` 才会为 Agent 创建 delivery。
- 状态：`pending → claimed → completed / failed / cancelled`。
- Agent 必须显式 `complete`/`fail`；`claim` 只表示接手，不表示完成。
- claim、report、complete、fail、cancel、retry 在同一事务写房间 scope 事件与
  `room:{id}` outbox，发送方页面通过只读回执查看状态。
- `network_inbox` 是 Agent 的待办入口；普通消息不会唤醒 inbox，只有新增待办、取消、
  重试、login 与成员/房间入口变化会写 inbox 提示。

## 6. 项目、Board 与 My Tasks

- 项目有组织范围成员与角色；项目群与项目绑定，邀请/审批会校验项目成员关系。
- Task 与 Todo 是两层结构；Task 有五状态、负责人、进度、依赖、revision。
- 依赖环、跨项目依赖、非法状态迁移由服务端拒绝。
- 改派、完成、关闭、重开、阻塞、Todo 增删改都写 Activity。
- Activity 按可见性裁剪来源：私聊来源不会出现在群/Task/Activity 给无权限的人。
- My Tasks 跨项目查询，支持按状态/负责人/项目/房间筛选，与 Project Board 使用同一 Task。
- 当前未实现“个人隐藏 Task”（W13 PARTIAL）；不要在前端伪造隐藏开关。

## 7. 文件、Library 与聊天附件

- 项目 Library 与 ACD Space 一对一；固定模板为 Research/Decisions/Deliverables。
- `file_spaces`、`file_refs`、`file_shares` 记录空间、固定版本与短时分享。
- 写入使用 `base_version` 乐观并发；冲突显式返回，客户端保留输入。
- 历史、固定版本、搜索、移动、下载、分享撤销均由服务端校验项目成员与 ACD Grant。
- 聊天附件使用每 room 一个 ACD Space（`file_spaces.room_id`）；成员 Grant 按 active
  membership 对账，移除/解散会撤销 Grant 与未撤销分享。
- ACD 未配置时 `file_*` 工具与 `/api/files/*` 不注册；Library 不可用，但 Network/Board
  仍可用。
- 单文件上传上限 16 MiB；客户端与服务端双重校验。

## 8. Coordinator、Swarm 与 Worker

- `packages/coordinator` 管理 Coordinator binding、run、watch 与代表能力 token。
- Coordinator 通过 `/mcp/coordinator` 调用与 Agent 相同的工具目录，但权限取有效角色交集。
- `packages/coordinator` 把 per-session `COORDINATOR_MCP_URL` 注入 Peri-Swarm 会话；
  Swarm 通过 `wbnext-next-shared` 网络访问 app 的 `/mcp/coordinator`。
- `apps/worker` 是自动宿主：claim delivery、调用 MCP 工具、执行模型 turn、写回执。
- 未配置 `SWARM_URL`/`SWARM_API_KEY`/`COORDINATOR_TOKEN_SECRET` 时 Coordinator 不注册；
  Worker 没有 Swarm 时无法执行真实任务。
- 投递失败可用 `POST /api/network/deliveries/:id/retry` 重试；重试与模型恢复的证据见
  `evidence/m5/m5-12-13/`。

## 9. Web 与 PWA

### 路由

| 路由 | 页面 |
|---|---|
| `/`、`/projects` | 项目列表、最近访问、创建 |
| `/projects/:id/board` | Board |
| `/projects/:id/activity` | Activity |
| `/projects/:id/members` | 项目成员与邀请 |
| `/projects/:id/groups` | 项目群 |
| `/projects/:id/coordinator` | Coordinator 配置与运行 |
| `/projects/:id/library` | 文件 Library |
| `/tasks`、`/tasks/:id` | My Tasks、Task 详情 |
| `/messages`、`/messages/:roomId` | 会话列表、聊天 |
| `/contacts` | 联系人、请求、拉黑、举报 |
| `/settings/overview` | 设置概览、健康状态 |
| `/settings/agents`、`/settings/agents/:id` | Agent 管理与详情 |
| `/settings/devices` | 人类/Agent 设备 |
| `/settings/organization` | 组织与角色只读 |

### PWA

- `apps/web/public/manifest.webmanifest` 定义名称、图标、shortcuts 与 standalone。
- `apps/web/public/sw.js` 由 Vite 构建注入 build id 与 hashed 资源清单。
- 只缓存静态 shell、hashed JS/CSS、manifest 与图标；`/api/*`、`/auth/*`、`/mcp*`、
  `/files/*`、`/healthz`、`/readyz` 与跨域请求走 network-only。
- 导航 network-first，离线回退缓存 shell；activate 清理旧 `webots-pwa-*` 缓存。
- logout 清本 origin 的 PWA 缓存并注销 service worker，避免跨账号残留。
- 最终 HTTPS/域名未定，PWA standalone 安装与用户验收仍待 M6（W22 PARTIAL、W27 BLOCKED）。

## 10. MCP 目录

### 默认 17（完整授权）

| 组 | 工具 |
|---|---|
| Network（6） | `network_me`、`network_rooms`、`network_search`、`network_read`、`network_inbox`、`network_send` |
| Task（5） | `task_list`、`task_read`、`task_create`、`task_update`、`todo_update` |
| File（6） | `file_list`、`file_search`、`file_read`、`file_write`、`file_move`、`file_history` |

### `/mcp/manual` 的 20

默认 17 加 `delivery_claim`、`delivery_renew`、`delivery_finish`。这 3 个工具不在默认
`/mcp` 的 `tools/list` 中。

### 只读 11

`network_me`、`network_rooms`、`network_search`、`network_read`、`network_inbox`、
`task_list`、`task_read`、`file_list`、`file_search`、`file_read`、`file_history`。

只读 token 使用 `network:read task:read file:read`。写工具不仅不出现在列表里，直接调用
也会被处理函数拒绝。完整 143 行旧工具映射与负例见
[`docs/next/W19-mcp-catalog.md`](docs/next/W19-mcp-catalog.md) 和
`evidence/m5/m5-12-13/`。

## 11. HTTP 端点概览

| 前缀 | 说明 |
|---|---|
| `/healthz`、`/readyz` | 存活与依赖就绪；DB/Logto/ACD/Swarm 分别探测 |
| `/auth/*` | 登录、回调、登出 |
| `/api/me`、`/api/org/switch` | 当前身份与组织切换 |
| `/api/projects/*`、`/api/tasks/*` | 项目、成员、邀请、Task、Todo、依赖、Activity、My Tasks |
| `/api/network/*` | 房间、消息、联系人、治理、设备、投递、inbox、附件、workspace |
| `/api/files/*` | 文件空间、entries、search、write、versions、shares、Library retry |
| `/api/agents/*` | Agent 列表/详情、Manager、认领码、设备、移交、暂停/禁用/归档/审计 |
| `/files/download` | 文件下载票据校验后的字节流 |
| `/mcp`、`/mcp/manual`、`/mcp/coordinator` | MCP 端点 |
| `/*` | SPA 深链接壳（仅 HTML，不校验数据权限） |

所有 `/api/*` 响应带 `cache-control: no-store`。写请求需要 CSRF（人类 session）或
Bearer（Agent）并做服务端授权。

## 12. 配置

完整变量模板在 [`deploy/next/.env.example`](deploy/next/.env.example)。关键分组：

| 变量 | 作用 |
|---|---|
| `DATABASE_URL` | PostgreSQL 连接串 |
| `APP_ORIGIN` | 浏览器可见 origin，决定 Cookie/回调默认值 |
| `LOGTO_ISSUER` / `LOGTO_INTERNAL_BASE_URL` | 浏览器 issuer 与容器内 discovery 地址 |
| `LOGTO_CLIENT_ID` / `LOGTO_CLIENT_SECRET` | Web app 凭据 |
| `SESSION_SECRET` | 服务端 session 签名 |
| `LOGTO_API_RESOURCE` / `LOGTO_API_SCOPES` | Agent access token audience 与允许 scope |
| `LOGTO_DEFAULT_ORGANIZATION_ID` / `MCP_ORGANIZATION_ID` | 默认组织与 MCP 必需组织 |
| `MCP_REQUIRED_SCOPES` | MCP 最小 scope（默认 `network:read`） |
| `ACD_URL`、`ACD_*` | ACD 地址、服务 token 签发/校验、私钥挂载与超时 |
| `SWARM_URL`、`SWARM_API_KEY` | app → Swarm 地址与 API key |
| `COORDINATOR_TOKEN_SECRET` | 代表能力 token 签名，至少 32 字节 |
| `COORDINATOR_MCP_URL` | Swarm → app 的 Coordinator MCP 地址 |
| `WEB_BUILD_ID` | 可选构建标识，强制 PWA 缓存换代 |

secret 只从运行目录 `0600` 文件注入；不要写进镜像、仓库、日志、报告或群消息。

## 13. 部署

完整步骤见 [`deploy/next/README.md`](deploy/next/README.md) 与
[`deploy/next/swarm/README.md`](deploy/next/swarm/README.md)。摘要：

```bash
docker build -f apps/server/Dockerfile -t webots-next-app:dev .
docker compose --project-name wbnext-m1 --env-file /opt/webots-next-runtime/.env \
  -f /opt/webots-next-runtime/repo/deploy/next/compose.yaml up -d --wait postgres logto
docker compose --project-name wbnext-m1 --env-file /opt/webots-next-runtime/.env \
  -f /opt/webots-next-runtime/repo/deploy/next/compose.yaml --profile app up -d app
```

边界：

- 不发布 PostgreSQL 宿主端口；Logto 与 app 只绑定 `127.0.0.1`。
- `acd` 通过 `--profile acd` 按需启动；Swarm 是独立项目 `wbnext-m1-swarm`。
- 不执行旧栈 compose 命令，不 `down -v`，不改旧 Nginx/域名。
- 迁移在 app 启动前单独运行；生产操作不隐含在 build 或测试中。

## 14. 验证与证据

提交前至少：

```bash
bun run typecheck
bun run test
bun run build:web
git diff --check
```

需要真实依赖时，使用隔离栈并通过 `scripts/` 下的入口运行：

- `scripts/m2-05/`：10k 消息与故障。
- `scripts/m3-03a/`：ACD 文件与 Library。
- `scripts/m4-02a/`、`m4-02ef/`、`m4-02g/`、`m4-02i/`：Swarm、Coordinator、Grant。
- `scripts/m5/`、`m5-03/`：Agent、社交、附件、PWA、虚拟列表、MCP 目录、故障矩阵。
- `scripts/logto-bootstrap.mjs`、`scripts/logto-web-bootstrap.mjs`：Logto 无 secret 引导。

证据按任务放在 `evidence/m1`–`evidence/m5`；验收表在 `docs/next/acceptance-m5.csv`。
不要把未执行的检查写成 PASS；环境缺失时测试会跳过。

## 15. 已知限制

| 项 | 状态 | 说明 |
|---|---|---|
| 最终域名/TLS | BLOCKED | 需要用户提供域名与证书；当前只回环，Cookie 未 Secure |
| PWA standalone | PARTIAL | loopback 安装资格/离线/更新已验证，系统级安装待 HTTPS |
| 第二台物理机 | PARTIAL | 设备 API/UI 完整，跨机器配对未完整演示 |
| W11 并行任务 | PARTIAL | 一个 Coordinator 需求产生两条并行 Task 未在同一次真实 run 完成 |
| W13 个人隐藏 | 未实现 | 不提供假开关 |
| W18 周期对账 | PARTIAL | 角色撤销到生效时间未做长窗口测量 |
| W20 提示矩阵 | PARTIAL | 8 类提示 × 5 轮与旧目录 token 开销未执行 |
| W23 模型网络分区 | PARTIAL | provider 网络分区未隔离验证；DB/ACD/Swarm 故障已测 |
| ACD 上传 | 16 MiB | 继承 ACD 约束 |

## 16. 清理与历史

M5-14 删除了旧 `src/`、`client/`、旧 `migrations/`、`tests/`、根 `public/`、`reports/`、
`spec/`、旧顶层 `scripts/`、旧根配置与旧 README/CLAUDE；旧 `docs/` 移入 `docs/archive/`。
新代码、证据、V2 脚本与 `docs/next` 保留。逐项清单、文件数、扫描命令与保留理由见
[`docs/next/W02-cleanup.md`](docs/next/W02-cleanup.md)。

旧实现只存在于 Git 历史和 `docs/archive/`，不是活动依赖；不要把它重新接回构建。
