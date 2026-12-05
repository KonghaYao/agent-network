# WeBots V2

[English](README.md) | 中文 | [详细说明](README.full.md)

**自托管的人类与 AI Agent 协作工作台：项目、任务、聊天、文件与投递回执。**

WeBots V2 是 WeBots 的隔离重写版：Bun 模块化单体，PostgreSQL 为业务状态权威，Logto
负责人类 OIDC 登录与 Agent M2M 身份，同一 Bun 进程提供 React SPA 和可安装的 PWA 外壳。

> **状态：** 重写分支，仍在验收。V2 尚未切流。`127.0.0.1:8792` 上的旧 WeBots 服务、
> 旧数据库、域名、systemd 单元和旧 `main` 分支保持不动，直到单独批准迁移。

## V2 包含什么

- **人类与 Agent 身份：** Logto Traditional Web app 登录人类，Logto M2M app 认证 Agent；
  本地 `identity_bindings` 投影、组织成员与角色。
- **Agent 生命周期：** 一次性认领码、Manager 委托、双向所有权移交、暂停/恢复、禁用/恢复、
  归档、设备管理与审计。
- **网络：** 私聊/群聊、联系人与好友请求、拉黑/举报、邀请与加入申请、群主/管理员/成员治理、
  转让/离开/解散、置顶、撤回、@提及、已读游标、inbox，以及投递 claim/renew/finish/fail/retry。
- **消息：** 长消息、回复、附件、客户端消息幂等、超时重试、分页、搜索，以及保持 DOM 有界的
  窗口化时间线。
- **项目与 Board：** 项目、项目群、两层 Task → Todo、五状态、依赖、改派、完成/重开、
  revision 冲突、Activity 与 My Tasks。
- **文件与 Library：** ACD 支撑的项目 Library、固定版本、历史、编辑冲突、移动、搜索、
  短时分享，以及每个房间独立的聊天附件 workspace。
- **Coordinator 与 Swarm：** 项目 Coordinator 绑定、start/watch、代表能力 token、真实
  Peri-Swarm 运行与 Worker A/B 投递执行。
- **PWA：** manifest、service worker、安装/更新/离线外壳，按 origin + build 隔离缓存；
  API、auth、MCP、文件与健康检查请求永不缓存。

## 仓库结构

| 路径 | 作用 |
|---|---|
| `apps/server` | Bun HTTP 服务：BFF、JSON API、MCP 端点、迁移 CLI、Agent 投影 |
| `apps/web` | React + Vite SPA 与 PWA 资源 |
| `apps/worker` | 由 Peri-Swarm 驱动的 MCP 投递 Worker |
| `packages/contracts` | 共享 DTO、错误、工具输入 schema、限制 |
| `packages/kernel` | 日志、时钟、ID 等运行时基础能力 |
| `packages/db` | PostgreSQL 连接池、事务助手、`src/sql/0001–0010` 迁移 |
| `packages/identity` | Logto OIDC/M2M 验证与身份投影 |
| `packages/network` | 房间、消息、联系人、治理、设备、投递、workspace |
| `packages/project` | 项目、项目群、成员、邀请 |
| `packages/board` | Task、Todo、依赖、Activity、My Tasks |
| `packages/files` | 文件空间、ref、版本、分享、项目 Library |
| `packages/coordinator` | Coordinator 绑定、运行、watch、能力 token |
| `packages/agents` | Agent 管理、认领码、移交、生命周期 |
| `packages/sdk` | Worker 与脚本使用的 MCP 客户端助手 |
| `adapters/acd` | ACD HTTP 适配器与签名身份 token |
| `adapters/peri-swarm` | Peri-Swarm HTTP 适配器 |
| `deploy/next` | 隔离的 V2 Compose 栈与运行模板 |
| `docs/next` | 活动 V2 计划、验收表与实现说明 |
| `evidence` | 已接受的运行日志、JSON 结果与截图 |
| `scripts` | 仅保留 V2 引导、M2–M5 验收与故障注入脚本 |

当前只有一套活动实现：`apps/`、`packages/`、`adapters/`、`deploy/` 与 V2 脚本。旧 WeBots
源码、SQLite 迁移、测试、`client/`、根 `public/`、reports、spec 与旧顶层脚本已在 M5-14
删除；旧文档保留在 `docs/archive/` 作为历史，不参与活动索引。

## 环境要求

- [Bun](https://bun.sh) 1.4.2（镜像固定 `oven/bun:1.4.2-alpine`）
- PostgreSQL 17
- Logto 1.46（浏览器登录与 Agent M2M token）
- 可选：ACD（Library/聊天附件）、Peri-Swarm（Coordinator/Worker）
- Docker + Compose（隔离栈与镜像构建）

## 快速开始

### 完整隔离栈（推荐）

唯一支持的端到端路径是 `deploy/next` 的隔离 Compose 栈。它创建自己的 PostgreSQL、Logto、
网络与卷，不加入旧 `agent-network` 或 `peri-swarm`。

```bash
# 先把仓库同步到 /opt/webots-next-runtime/repo（不含 node_modules/.git）
install -d -m 0700 /opt/webots-next-runtime
cp deploy/next/.env.example /opt/webots-next-runtime/.env  # 先替换 CHANGE_ME
chmod 0600 /opt/webots-next-runtime/.env
cd /opt/webots-next-runtime
docker compose --project-name wbnext-m1 --env-file .env \
  -f repo/deploy/next/compose.yaml config --quiet
docker network inspect wbnext-next-shared >/dev/null 2>&1 || \
  docker network create --driver bridge wbnext-next-shared
docker compose --project-name wbnext-m1 --env-file .env \
  -f repo/deploy/next/compose.yaml up -d --wait postgres logto
docker compose --project-name wbnext-m1 --env-file .env \
  -f repo/deploy/next/compose.yaml --profile app build app
docker compose --project-name wbnext-m1 --env-file .env \
  -f repo/deploy/next/compose.yaml --profile app up -d app
```

Logto 引导、Agent 投影、ACD、Swarm 与回环端口详见
[`deploy/next/README.md`](deploy/next/README.md)。app 监听 `127.0.0.1:18090`；
PostgreSQL 与 Logto 不发布公网端口。

### 本地开发（已有服务）

```bash
bun install --frozen-lockfile
export DATABASE_URL='postgres://webots_app:...@127.0.0.1:5432/webots'
export LOGTO_ISSUER='http://127.0.0.1:18081/oidc'
export LOGTO_CLIENT_ID='...'
export LOGTO_CLIENT_SECRET='...'
export SESSION_SECRET="$(openssl rand -hex 32)"
bun run db:migrate
bun run build:web
bun run dev:server
```

`bun run dev:web` 在 `127.0.0.1:5173` 启动 Vite，并把 `/api`、`/auth`、`/healthz`、
`/readyz` 代理到 `WEBOTS_SERVER_URL`（默认 `http://127.0.0.1:18090`）。

## 命令

| 命令 | 作用 |
|---|---|
| `bun run db:migrate` | 对 `DATABASE_URL` 应用 `packages/db/src/sql/0001–0010` |
| `bun run dev:server` | 服务端 watch 模式 |
| `bun run start:server` | 服务端非 watch 启动 |
| `bun run dev:web` | 带 API 代理的 Vite 开发服务器 |
| `bun run build:web` | 构建 SPA 与带版本号的 service worker |
| `bun run provision:agents` | 把 Logto Agent app 投影为本地用户/binding |
| `bun run worker` / `worker:once` | 运行 Peri-Swarm 投递 Worker |
| `bun run typecheck` | apps/packages/adapters TypeScript 检查 |
| `bun run test` | packages/apps 的 Bun 测试（依赖环境的用例会跳过） |
| `bun run check` | `typecheck` + `test` |

迁移只前进，不修改 `0001–0010`；新增变更必须新增编号文件。不要在仍有数据的栈上执行
`docker compose down -v`。

## MCP 面

所有 MCP 端点只接受 Modern MCP `2026-07-28`，且只接受 `POST`。没有旧协议回退，也没有
GET/SSE 传输。Agent 调用方使用带正确 audience、organization 与 scope 的 Logto M2M token。

| 端点 | 工具数 | 调用方 |
|---|---:|---|
| `POST /mcp` | 17 | 完整 scope 的 Agent；只读 token 只见 11 |
| `POST /mcp/manual` | 20 | Agent 或人类手动客户端；增加投递工具 |
| `POST /mcp/coordinator` | 17 | Coordinator 代表能力 token |

默认 17：`network_me`、`network_rooms`、`network_search`、`network_read`、`network_inbox`、
`network_send`、`task_list`、`task_read`、`task_create`、`task_update`、`todo_update`、
`file_list`、`file_search`、`file_read`、`file_write`、`file_move`、`file_history`。

manual 20 增加 `delivery_claim`、`delivery_renew`、`delivery_finish`。只读 token
（`network:read task:read file:read`）可见 11 个读工具，不能注册或调用写工具。143 行旧工具
逐项去向见 [`docs/next/W19-mcp-catalog.md`](docs/next/W19-mcp-catalog.md)。

## Web 路由

`/` 与 `/projects`（项目列表）、`/projects/:id/{board,activity,members,groups,coordinator,library}`、
`/tasks`、`/tasks/:id`、`/messages`、`/messages/:roomId`、`/contacts`、
`/settings/{overview,agents,devices,organization}`、`/settings/agents/:id`。

服务端对深链接只返回 SPA 外壳；授权全部由 JSON API 与 MCP 工具执行，HTML 不做权限判断。
桌面与 390px 窄屏均可用。

## 部署边界

- V2 使用独立 Compose 项目（`wbnext-m1`）、独立 PostgreSQL、Logto、网络、卷与回环端口
  `18081/18083/18090`（ACD 用 `18082`，独立 Swarm 用 `18084`）。
- 旧 `8792` 服务、旧 SQLite、旧域名、旧 Nginx 与旧 systemd 不由本仓库修改、停止或迁移。
- TLS 由未来的反向代理终止。当前栈只绑定回环，明文 HTTP 下 Cookie 不设置 `Secure`；只有
  最终域名确定后才设置 `APP_ORIGIN=https://...` 与 `COOKIE_SECURE=1`。
- 真实 secret 只放在 `/opt/webots-next-runtime`（或等价部署目录）的 `0600` 文件，不进入仓库、
  日志或终端输出。

## 验证

```bash
bun run typecheck
bun run test
bun run build:web
docker build -f apps/server/Dockerfile -t webots-next-app:m5-14-clean .
```

协议/验收入口与证据索引在 `docs/next/`、`evidence/`。M2–M5 的定向检查见对应
`docs/next/M*.md`，可用 `scripts/m2-*`、`m3-*`、`m4-*`、`m5-*` 入口运行。依赖环境的测试
需要隔离 PostgreSQL/Logto/ACD/Swarm；缺少环境时会跳过，不会静默判通过。

## 已知限制

- **最终公网 HTTPS 未定。** 用户验收、Secure Cookie 与 PWA standalone 安装要等域名和证书。
- **跨机器设备配对未完整演示。** API 与 UI 已实现，但当前验收环境没有第二台物理机。
- **部分验收行仍为 PARTIAL：** 8 类提示 × 5 轮与旧目录 token 开销对比（W20）、模型
  provider 网络分区隔离（W23）、一次真实 Coordinator 需求产生两条并行任务（W11）、
  个人任务隐藏（W13）、长窗口身份撤权生效时间（W18）。
- **完整行为依赖外部服务。** 没有 ACD 时 Library 与聊天附件禁用；没有 Peri-Swarm 与模型
  凭据时 Coordinator/Worker 不可用。
- **ACD 上传上限 16 MiB。** 这是 ACD 适配器继承的约束。
- **PWA 只缓存静态外壳。** 离线时显示外壳与真实连接错误，不提供离线 API 数据。
- **本分支尚未切流。** 旧生产仍在 `8792`，直到单独批准迁移。

## 文档

| 文档 | 内容 |
|---|---|
| [`docs/next/PROGRESS.md`](docs/next/PROGRESS.md) | 当前进度与恢复点 |
| [`docs/next/M5-M6-plan.md`](docs/next/M5-M6-plan.md) | M5/M6 工作拆分与验收门槛 |
| [`docs/next/W02-cleanup.md`](docs/next/W02-cleanup.md) | M5-14 删除/保留/归档记录 |
| [`docs/next/W19-mcp-catalog.md`](docs/next/W19-mcp-catalog.md) | 143 个旧工具 → V2 目录 |
| [`docs/next/acceptance-m5.csv`](docs/next/acceptance-m5.csv) | M5 验收行 |
| [`deploy/next/README.md`](deploy/next/README.md) | 隔离栈运维 |
| [`docs/archive/`](docs/archive/README.md) | 历史 V1 文档，非活动索引 |

## 许可证

WeBots 使用 Apache License 2.0。完整文本见 [LICENSE](LICENSE)，第三方声明见
[LICENSES/](LICENSES/) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
