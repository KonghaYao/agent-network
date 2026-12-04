# WeBots V2 · M0/M1 设计包

- 角色：规划 owner（只读设计与拆解；不写业务代码、不部署、不改项目文件）
- 日期：2026-11-04
- 新工作区：`/Users/konghayao/code/ai/webots-next`
- 分支：`rewrite/webots-next`
- 基线：`4cd02691648b06b0d3fc965e8ff0065240bcf0cc`
- 旧服务：`/opt/agent-network`（systemd `agent-network.service`，`127.0.0.1:8792`）保持原样
- 本文是设计建议，不是已批准的数据库变更；`CLAUDE.md` 要求表结构由用户明确批准。

---

## 0. 结论摘要

1. V2 采用 **模块化单体 + 单 Bun 进程**：HTTP、MCP、SSE、outbox 在同一进程；PostgreSQL 17 是唯一业务状态权威；Logto、ACD、Peri-Swarm 是独立 Compose 服务。
2. 依赖方向固定为：`transports → use cases → domain/ports`，`adapters` 实现端口；`Network` 不导入 `Project/Board/Coordinator/UI`；`Board` 通过端口在**同一数据库事务**内写 Delivery 意图。
3. 17 个默认 MCP 工具只覆盖 Network、Board、Files；Delivery 的领取/续租/完成/失败/取消/重试属于**宿主协议/SDK**，手动 MCP 入口 `/mcp/manual` 只增加 `delivery_claim`、`delivery_renew`、`delivery_finish`。
4. 身份统一为本地 `users.user_id`；Logto 只负责认证、组织、组织角色/API scope 与机器身份。Agent 是一个 `kind='agent'` 的 User，不另建权限主体。
5. 物理 schema 以“最小表 + 数据库强约束”为原则：不复制旧 SQLite 的 Focus/Memory/群卡/任务卡/凭据表；不迁移旧库。
6. M0 必须先完成：旧服务保护基线、真实依赖探测、schema/身份 ADR、审批清单。M1 只落身份/项目/session 的最小迁移，不开全部业务表。
7. ACD v2.0.1 的 `cmd/acd` 实际只支持静态 `ACD_ACTORS_FILE`；动态身份、真实作者、撤权必须做**最小 ACD 补丁**（独立 worktree/镜像）。这是 Library 的前置阻塞项。
8. 目标机 18080 已被 WeKnora 占用，8090/8080/5432 也被占用；V2 使用 18090（app）、18081（Logto）、18082（ACD 仅回环诊断）、18083（Logto admin 仅回环）、18084（Swarm 仅回环），PostgreSQL 不发布宿主端口。
9. Docker Hub 与 `proxy.golang.org` 在目标机不可达；使用 `docker.1panel.live` 与 `goproxy.cn`；ACD 镜像已构建为 `webots-next-acd:4bf57b8`。
10. 新域名/TLS 尚未确定：`v2.net.peri-code.dev` 无解析，`*.webots.hpxing.com.cn` 解析到另一台机器；PWA/外部可访问 URL 在用户提供 DNS+TLS 前为 BLOCKED。
11. M1 退出标准：新地址真实登录、组织切换、两个人类 + 两个 Agent 可区分、项目可创建、隔离部署可重启、ACD 动态身份 spike 通过。
12. 不输出、不记录任何密码/token/真实消息；所有证据只保留脱敏 ID、命令、截图和哈希。

---

## 1. 基线与实测事实

### 1.1 代码与服务基线

| 项 | 实测 | 证据 |
|---|---|---|
| 新工作区 | `/Users/konghayao/code/ai/webots-next`，git worktree，分支 `rewrite/webots-next`，HEAD `4cd0269` | `git worktree list` |
| 旧仓库 | `/Users/konghayao/code/ai/agent-network`，`main`，HEAD `4cd0269`，有未跟踪 `backups/` | `git status`，不触碰 |
| 旧生产服务 | `agent-network.service`，`User=agentnet`，`WorkingDirectory=/opt/agent-network`，`127.0.0.1:8792`，`PUBLIC_ORIGIN=https://webots.hpxing.com.cn` | `systemctl cat` |
| 旧健康检查 | `GET http://127.0.0.1:8792/health` = 200；`/healthz` = 404 | curl |
| 旧数据目录 | `/var/lib/agent-network/data`（仅记录路径，不读取内容） | `ls -ld` |
| 旧入口 | `net.peri-code.dev`（Nginx 443 → 8792）、`webots.hpxing.com.cn`（Nginx 80/443 → 8792） | `/etc/nginx/sites-available/agent-network`、`webots-netbird-80` |
| 旧表结构 | 旧 `migrations/` 含 Focus/Memory/群卡/任务卡/凭据等大量表；V2 不复用 | `migrations/*.sql` 表名扫描 |

### 1.2 目标机资源与端口

| 项 | 实测 | 结论 |
|---|---|---|
| 主机 | 16 vCPU / 30G 内存 / 99G 盘，已用 28G，可用 67G | 足够；注意镜像/卷增长 |
| Docker | 29.1.3 + Compose 2.40.3 | 可用 |
| Bun | 1.4.4 | 新服务运行时 |
| Node/psql | 宿主无 Node、无 psql | 迁移/psql 走 Bun 或容器 |
| 18080 | WeKnora-app 占用 | 不能用 |
| 18081/18082/18090 | 空闲 | 候选 |
| 8090 | WeKnora-frontend 占用 | ACD 默认 8090 不能发布宿主 |
| 8080/8112 | peri-swarm nginx/app 占用 | V2 Swarm 不能复用 |
| 5432 | peri-swarm PostgreSQL 占用 | V2 PostgreSQL 不发布宿主端口 |
| 8792 | 旧 WeBots | 绝不动 |
| 镜像 | `ghcr.io/logto-io/logto:1.46.0`、`postgres:17-alpine`、`golang:1.25-alpine`、`alpine:3.22`、`peri-swarm:local` 已在本地 | 可用；记录 digest |
| ACD 镜像 | `webots-next-acd:4bf57b8`，镜像 ID `4d83510f8c09`，32.1MB | 已构建；仍需复现构建与 digest |
| Docker Hub | 直连 `registry-1.docker.io` 失败；`docker.1panel.live` 返回 200 | 新拉取走镜像前缀 |
| Go proxy | `proxy.golang.org` 失败；`goproxy.cn` 返回 200 | ACD 重建必须用 `GOPROXY=https://goproxy.cn,direct` |

### 1.3 与交接包/仓库的差异（必须带入实施）

1. **端口**：`05-deploy.md` 默认 18080 已被 WeKnora 占用；不能顺延占用 8090/8080/5432。ACD 默认 `127.0.0.1:8090` 与 WeKnora 冲突，因此 ACD 只能走内部网络，最多回环 18082 做诊断。
2. **ACD Dockerfile**：v2.0.1 的路径确实是 `deploy/acd/Dockerfile`，基底是 `golang:1.25-alpine` + `alpine:3.22`；根目录 `Dockerfile` 是旧 v1 gateway（api/worker/nginx），不能用于 V2。本机 `/Users/konghayao/code/ai/agent-clouddrive` 的 main 不含 `deploy/acd`，必须以目标机 `/opt/webots-next-deps/acd-origin/acd-next`（commit `4bf57b8`）为准。
3. **ACD 身份路径**：`cmd/acd/main.go` 只读取 `ACD_ACTORS_FILE`（静态 token → principal），`internal/bootstrap` 里的 OIDC/Logto/BFF 路径属于旧 `cmd/api`，不适用于通用版 `acd serve`。因此 07 要求的“动态身份”不能直接配置获得，必须打最小补丁。
4. **ACD 核心 schema**：V2 core 使用 `acd.spaces`、`acd.grants(actor_id text, space_id, role)`、`acd.versions.author text`，没有 v1 的 `principals`/`owner_id` 唯一限制；多项目空间可行。动态身份不需要改 ACD 业务表，只需改认证层并保持稳定 actor_id。
5. **Logto**：镜像已就绪但无部署目录；镜像只声明 3001，admin 3002 需要实测。组织级 API resource、M2M 组织关联、refresh-token + `organization_id` 交换令牌需要在 M1 用 1.46.0 实测，不能假设。
6. **DNS/TLS**：`v2.net.peri-code.dev`、`next.net.peri-code.dev` 无解析；`next.webots.hpxing.com.cn`、`v2.webots.hpxing.com.cn` 解析到 `112.74.40.78`（不是目标机 `8.163.119.107`）；现有证书仅 `net.peri-code.dev`、`webots.hpxing.com.cn`、`kb.hpxing.com.cn`。新域名必须由用户提供。
7. **Peri-Swarm**：现有实例在 `/opt/peri-swarm-deploy`，端口 8080/8112/5432，PG16 + rivet-engine；V2 必须新 Compose 项目、新卷、新 PG、新 machine-id。现有 settings 文件含明文 provider 凭据，V2 不得复制该文件，改用 secret mount。
8. **旧健康端点**：旧服务是 `/health`，不是 `/healthz`；基线对比用 `/health`。
9. **旧仓库未跟踪 `backups/`**：不属于本次改动，不删除、不读取、不打包。

### 1.4 尚未验证、不得当成结论

- Logto 1.46.0 是否支持组织级 API resource、M2M app 组织角色、webhook 事件、refresh token 指定 `organization_id`。
- ACD JWT 补丁的实际改动量与上游测试兼容性。
- Peri-Swarm 当前镜像的 Multitask 具体 API、事件格式、取消/恢复语义。
- MCP TS SDK 对 `2026-07-28` 的完整支持（工具、订阅、通知）。
- 新域名/TLS、第二台设备/另一台机器的可达路径。
- ACD REST 16 MiB 上限是否满足产品附件需求（首版按交接包明确提示，不静默截断）。

---

## 2. 架构决策

### 2.1 ADR-01：模块化单体，单进程

**决策**：一个 Bun 进程承载 Web/HTTP/MCP/SSE/outbox drain；PostgreSQL 单实例多库；Logto、ACD、Peri-Swarm 独立容器。先不引入独立消息队列、搜索集群、Redis、额外 IAM 服务。

**理由**：
- 消息发送、Delivery 创建、事件追加、outbox 写入必须在同一事务；单进程 + 单 DB 最简单、可证明。
- 任务派发与 Delivery 意图同事务，跨模块用同一 `UnitOfWork`，避免分布式 saga。
- 目标机 16C/30G 足够；V2 首版流量不需要独立扩缩容。
- 旧版本继续在 8792 运行，V2 独立 18090；两套互不影响。

**边界**：
- 单进程不等于单模块；代码层强制依赖方向，禁止 transport 直接写 SQL。
- 以后多实例时，outbox 已支持 `FOR UPDATE SKIP LOCKED`，但 hub 需要改成 Postgres `LISTEN/NOTIFY` 或外置 pub/sub；首版不承诺。
- 不保留第二套活动实现：M1–M4 旧 `src/` 作为只读行为参考隔离，根 `package.json` 只指向新实现；M5 删除旧 `src/`、`client/`、旧 `migrations/`、旧脚本/文档。

### 2.2 模块与依赖

```text
apps/server       组合根：Hono HTTP、MCP transport、SSE、auth middleware、static web
apps/web          React/Vite；只依赖 contracts/sdk，不碰 DB
apps/worker       演示宿主/自动领取 Worker（M2 起）
apps/cli          管理/引导命令（必要时）

packages/contracts  DTO、Zod schema、错误码、游标、ID 类型、事件类型
packages/kernel     UnitOfWork、Clock、ID、分页、日志接口
packages/events     EventStore/Outbox 端口与 Activity 投影接口
packages/identity   AuthContext、Session、Logto claims 映射（不含 UI）
packages/files      FileSpace/FileRef/Share 用例与 ACD 端口
packages/network    Room/Message/Delivery/Sync/Device/Social 用例
packages/project    组织映射、Project/Member、Room-Project 归属、Space 绑定
packages/board      Task/Todo/Dependency/Assignment revision
packages/coordinator Binding/Run/Watch、Swarm 端口
packages/sdk        Host 协议客户端、自动领取/补读/对账
packages/db         SQL migrations + repositories（实现 ports，唯一 import postgres）

adapters/logto      OIDC、Management API、webhook 校验
adapters/acd        ACD REST、短时 JWT 签发、健康检查
adapters/peri-swarm Swarm API、事件流、恢复
transports/http     apps/server/src/transports/http
transports/mcp      apps/server/src/transports/mcp
transports/events   apps/server/src/transports/events
deploy/next         Compose、初始化、Nginx、运行手册
```

依赖方向：

```text
contracts ← kernel ← events ← identity/files/network/project/board/coordinator
                                                   ↑
                                            packages/db（实现 ports）
                                                   ↑
apps/server → 各 use case + adapters + db
adapters/* → 各 use case 定义的 port/contracts
apps/web → contracts/sdk
```

硬规则：
- `packages/network` 不得 import `project/board/coordinator/web`；只接收通用 `organization_id`、`room_id`、`origin` 引用。
- `packages/board` 不得写消息表；派发通过 `DeliveryIntentPort`，在同一 `UnitOfWork` 内落 Delivery 与 outbox。
- `packages/coordinator` 不拥有 Task/Message/File 表；只拥有 binding/run/watch，调用 Board/Network/Files 用例。
- `packages/files` 是 Network 附件与 Project Library 的共同引用层；不是第二套文件库，字节/版本/搜索仍归 ACD。
- 只有 `packages/db` 与 migrations 可以出现 SQL；transport 禁止 `db.query`。
- 用 dependency-cruiser 或等价 lint 规则禁止逆向依赖；M1 加入 CI 检查。

### 2.3 ADR-02：技术选型

| 层 | 选择 | 理由 |
|---|---|---|
| 运行时 | Bun 1.4.4 | 目标机已运行旧 Bun；单进程/Bun.serve；无需 Node |
| HTTP | Hono | 轻量、Web 标准、与 Bun 兼容；旧团队熟悉 |
| MCP | 官方 MCP TS SDK + 薄 transport | 不自建协议；工具 schema 由 contracts 生成 |
| DB | PostgreSQL 17 + `postgres` 驱动 | 约束、行锁、序列、JSONB、pg_trgm；旧 SQLite 单写瓶颈 |
| 迁移 | 手写 SQL + 自建 runner（advisory lock + checksum） | 约束/触发器/索引必须可见；避免 ORM 与迁移双源 |
| 校验 | Zod | DTO 与 MCP JSON Schema 同源；错误稳定 |
| Web | React 19 + Vite + TanStack Router/Query | 类型安全路由、服务端状态缓存；M1 只做壳 |
| 样式 | 原生 CSS + design tokens | 避免 M1 引入重设计系统；后续按微信式基线实现 |
| 认证 | Logto 1.46.0 + BFF（`openid-client`/`jose`） | 不造密码/恢复/组织；token 留在服务端 |
| 测试 | Bun test + Playwright + disposable Compose | 真实 PostgreSQL/浏览器；进程内 mock 不作为验收 |
| Lint/format | Biome + `tsc --noEmit` | 快速、单配置 |
| 可观测 | JSON 结构化日志 + `/healthz` `/readyz` | 不记录 token/正文；先不引入额外 APM |

明确不做：Drizzle/Prisma 作为 schema 权威、Redis/消息队列、独立搜索集群、第二套文件库、第二套秘书、Memory/Focus 兼容层。

### 2.4 ADR-03：Network / Project / Board / Coordinator 边界

| 模块 | 拥有 | 不拥有/禁止 |
|---|---|---|
| Network | Room、Membership、Message、Mention/Invoke、Delivery/Attempt、Device/Connection、Cursor/ReadPosition、Event/Outbox、Contact/Block/Invitation | Project 成员关系、Task/Todo、File 字节、Coordinator 配置、UI；不得从正文/昵称推断派活 |
| Project | Organization 映射、Project、ProjectMember、ProjectInvitation、Room-Project 归属、ProjectSpace 绑定 | 消息正文、Task 状态、Coordinator 运行；不得把项目成员身份自动变成群成员或私聊权限 |
| Board | Task、Todo（一层）、Dependency、Assignee、Assignment revision、结果 FileRef、Activity 投影 | 消息/投递状态机、Coordinator prompt/运行、文件字节；关闭任务不能由 Delivery 完成推断 |
| Coordinator | CoordinatorBinding、CoordinatorRun、CoordinatorWatch、Swarm 外部 ID/恢复信息 | 第二套 Task/Message/File 表；不得递归创建秘书；不得继承群主/托管者无限权限 |
| Files | FileSpace（ProjectSpace/OrgWorkspace）、FileRef、FileShare、ACD 端口 | ACD 的字节/版本/搜索/GC；不得把永久公开链接当授权 |
| Events | 流式事件、outbox、Activity 投影接口 | 业务状态权威；事件不复制完整正文 |

关键交互：
- 创建 Project：Project 事务插入 `projects` + owner `project_members` + `file_spaces(status='provisioning')` + event；提交后由 ACD 适配器创建固定模板 Space；只有 ACD 返回 space_id 且授权建立才置 `ready`。重试复用 request key，禁止两个空间。
- 创建项目群：Project 校验成员后调用 Network `createRoom`；同事务写 `project_rooms`；群成员必须是项目成员子集。
- 任务派发：Board 事务更新 `tasks.assignment_revision` 并调用 `DeliveryIntentPort.enqueue`；Delivery 与 outbox 同事务。Network 不读 Task 表。
- Coordinator 代表：Actor = Coordinator User，`on_behalf_of = requester`；授权取“Coordinator 自身权限 ∩ 发起者当前权限 ∩ 目标资源范围”。发起者被移除/降权时，绑定失效，旧运行不能继续代表。
- 文件：消息只存 `file_ref_id`；Board 只存 `result_file_ref_id`；FileRef 固定 `(space,file,version)`，源过期不影响交付。

### 2.5 ADR-04：17 个默认 MCP 工具 → 用例

默认 `/mcp` 仅在完整授权 + 依赖就绪时暴露 17 项；无权限用户只看到适用子集；隐藏工具不是授权。

| 工具 | 用例 | 权限/资源校验 | 幂等/事务 |
|---|---|---|---|
| `network_me` | `identity.getContext` | 当前 user/org/角色/设备；不返回凭据 | 只读 |
| `network_rooms` | `network.rooms.list/get` | 只列当前 active membership；项目群还要求项目成员；历史边界 `readable_from_seq` | 只读，游标分页 |
| `network_search` | `network.search` | 联系人/房间/消息分别校验；消息限当前房间与代次；排除撤回 | 只读 |
| `network_read` | `network.read` | 房间成员 + 可读起点；按 `message_id` 也要校验同一房间 | 只读，稳定水位 |
| `network_send` | `network.send` | 校验 sender、房间代次、mentions/invoke 目标均为当前成员；目标失效整次拒绝 | 单事务写 message/targets/deliveries/events/outbox；`request_id` + `client_message_id` 去重 |
| `network_inbox` | `network.inbox` | 只读 recipient；区分提醒/待办/回执；不默认执行 claim | 只读，游标分页 |
| `task_list` | `board.list` | 项目成员；群筛选还要求群成员；来源无权时隐藏来源详情 | 只读 |
| `task_read` | `board.get` | 项目成员；FileRef 仍按文件权限；来源讨论按房间权限裁剪 | 只读 |
| `task_create` | `board.create` | 项目成员 + 负责人是项目成员 + 来源房间可见 | `request_id` 去重；可选 Todo 一层；指派时同事务 enqueue Delivery |
| `task_update` | `board.update` | 按动作校验创建者/负责人/项目 admin；改派需新负责人是成员 | revision 条件更新；改派递增 `assignment_revision` 并 enqueue；旧领取失效 |
| `todo_update` | `board.todos` | 同上；负责人必须是项目成员 | 携带 revision；禁止第三层 |
| `file_list` | `files.list` | 项目库需项目成员；附件库只通过可见消息；游标 | 只读 |
| `file_search` | `files.search` | 查询前/返回前都校验可见范围；不跨项目/组织 | 只读 |
| `file_read` | `files.read` | 固定版本或当前版本；小文本内联，大文件给短时下载票据 | 只读，返回 version/hash |
| `file_write` | `files.write` | 目标空间 writer；源版本可读；ACD JWT 仅在授权后签发 | `request_id` 同 actor 跨空间唯一；源读+目标写；冲突显式 |
| `file_move` | `files.move` | 同空间 writer + revision；模板路径约束 | 条件更新；跨空间用 file_write 复制 |
| `file_history` | `files.history` | 文件读权限；旧版本不能绕过当前权限 | 只读 |

**不在默认 17 项**：
- `delivery_claim/renew/finish` 只出现在显式 `/mcp/manual`；`cancel/retry` 由有权限发起人通过 HTTP/SDK/管理入口执行。
- 无 `network_sync`：同步是宿主协议/SDK；普通 MCP 客户端用 `network_inbox` 游标兜底。
- 无 `network_login`/`network_issue_token`：Logto 负责身份；设备配对走 Web/管理 CLI。
- 无联系人/群治理/管理工具：这些在 Web/管理 API；默认 MCP 不保留 78 个旧入口。
- 无任何 Memory/Focus 工具；26 个 Memory 工具彻底消失。

### 2.6 ADR-05：宿主协议与手动入口

- Host 协议（SDK/HTTP）负责：认证、设备绑定、订阅、断线补读、去重、续租、回执、二进制传输、失败对账。
- 默认 MCP 客户端无需 SDK 即可查询/发送/操作任务/文件；无常驻宿主时没有自动唤醒承诺。
- `/mcp/manual` 明确选用，额外 3 个投递工具；不得把手动工具泄漏到默认目录，也不得默认自动切换。
- 同一能力走同一应用层用例；HTTP 与 MCP 不各写一套业务规则。
- 错误码固定：`AUTH_REQUIRED`、`FORBIDDEN`、`NOT_FOUND`、`INVALID_ARGUMENT`、`CONFLICT`、`STALE_REVISION`、`STALE_ATTEMPT`、`LIMIT_EXCEEDED`、`DEPENDENCY_UNAVAILABLE`、`RESULT_UNKNOWN`。禁止万能 `call(method,payload)`、任意 HTTP/SQL 转发、巨型 action 枚举。

---

## 3. 物理 PostgreSQL schema（M0 关键）

### 3.1 约定

- 数据库 `webots`，schema `webots`，角色 `webots_app` 为 owner；`logto`、`acd` 各有独立数据库/角色，不跨库授权。
- 主键：业务实体用 `uuid`（应用生成 UUIDv7；DB 默认 `gen_random_uuid()` 兜底）；外部 ID 用 `text`；审计/outbox 用 `bigint generated always as identity`。
- 时间：`timestamptz`，DB UTC；租约比较用 `clock_timestamp()`，普通时间用 `now()`。
- 枚举：`text` + `CHECK`，不用 PostgreSQL ENUM，避免迁移锁。
- JSON：只存扩展元数据，不存消息正文/凭据；`jsonb` + `jsonb_typeof='object'`。
- 索引：只列有查询理由的；不预先为假设查询建索引。
- 不修改旧 SQLite/旧库；V2 从空库 `0001` 开始。

### 3.2 表清单

#### 3.2.1 身份、组织、Agent 管理（migration 0001）

**organizations** — Logto 组织的本地镜像，只用于 FK/展示/同步，不是组织角色权威。
- `id text PK`（Logto org id；长度 1..256；无控制字符）
- `name text NOT NULL`，`status text CHECK ('active','suspended','archived')`
- `synced_at timestamptz NOT NULL`，`created_at/updated_at`
- 索引：PK；`(status)` 可选。

**users** — 人类与 Agent 统一主体。
- `id uuid PK`，`kind text CHECK ('human','agent')`
- `display_name text NOT NULL`（1..200），`avatar_url text NULL`
- `status text CHECK ('active','disabled','archived')`
- `default_organization_id text NULL REFERENCES organizations(id) ON DELETE SET NULL`
- `created_at/updated_at/disabled_at/archived_at`
- 索引：`(kind,status)`；`(default_organization_id)`
- 说明：`kind` 只用于展示/默认策略，不授予权限；不存 email/密码/旧 token。

**identity_bindings** — 外部身份 → 唯一 User。
- `id uuid PK`，`user_id uuid NOT NULL REFERENCES users(id)`
- `issuer text NOT NULL`，`subject text NOT NULL`
- `binding_type text CHECK ('oidc_user','m2m_app')`
- `created_at/last_seen_at/revoked_at`，`revoked_by uuid NULL REFERENCES users(id)`
- 唯一：partial unique `(issuer,subject) WHERE revoked_at IS NULL`（同一外部身份只能映射一个 User；撤销后可重新绑定为新行）
- 索引：`(user_id, revoked_at)`
- 禁止按昵称/邮箱/display 合并。

**agent_profiles** — Agent 能力与运行关联，1:1 User。
- `user_id uuid PK REFERENCES users(id) ON DELETE CASCADE`
- `runtime_kind text NOT NULL DEFAULT 'external'`，`runtime_ref text NULL`（外部 Worker/会话 ID，不存密钥）
- `capabilities jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(capabilities)='object')`
- `created_at/updated_at`
- 无记忆、无 profile 文本库。

**agent_managements** — 认领/配置/委托管理/所有权。
- `id uuid PK`，`agent_user_id uuid NOT NULL REFERENCES users(id)`，`manager_user_id uuid NOT NULL REFERENCES users(id)`
- `role text CHECK ('owner','manager')`，`status text CHECK ('active','revoked')`
- `granted_by uuid NOT NULL REFERENCES users(id)`，`granted_at/revoked_at/revoked_by`
- `CHECK (agent_user_id <> manager_user_id)`
- partial unique `(agent_user_id) WHERE role='owner' AND status='active'`（一个 Agent 一个 active owner）
- partial unique `(agent_user_id,manager_user_id,role) WHERE status='active'`
- 索引：`(manager_user_id,status)`
- 管理关系**不**授予读取该 Agent 私聊/项目的权限。

**agent_claim_codes**（migration 0006，M5）— 一次性认领码。
- `id uuid PK`，`agent_user_id uuid NOT NULL`，`code_hash text NOT NULL UNIQUE`（只存摘要）
- `created_by uuid NOT NULL`，`created_at/expires_at/claimed_at/cancelled_at`
- `CHECK (expires_at > created_at)`；索引 `(expires_at)`

**agent_transfer_requests**（migration 0006）— 双向确认移交。
- `id uuid PK`，`agent_user_id`，`from_manager_user_id`，`to_manager_user_id`
- `status text CHECK ('pending','accepted','rejected','cancelled','expired')`
- `created_at/expires_at/responded_at/responded_by`
- partial unique `(agent_user_id) WHERE status='pending'`
- `CHECK (from_manager_user_id <> to_manager_user_id)`

**web_sessions** — 浏览器 BFF 会话。
- `id uuid PK`，`user_id uuid NOT NULL REFERENCES users(id)`
- `active_organization_id text NULL REFERENCES organizations(id)`
- `refresh_token_enc bytea NOT NULL`（AES-256-GCM，密钥只在 env/secret；不存明文/不存 access token）
- `refresh_token_expires_at timestamptz`，`key_version smallint NOT NULL DEFAULT 1`
- `scopes text[] NOT NULL DEFAULT '{}'`，`scope_expires_at timestamptz`
- `created_at/last_seen_at/expires_at/revoked_at`
- `user_agent_hash text NULL`，`ip_hash text NULL`（脱敏诊断）
- `CHECK (expires_at > created_at)`
- 索引：`(user_id,revoked_at)`，`(expires_at)`

**organization_members** — Logto 成员/角色的本地投影（读模型）。
- `organization_id text NOT NULL REFERENCES organizations(id)`，`user_id uuid NOT NULL REFERENCES users(id)`
- `roles text[] NOT NULL DEFAULT '{}'`（只用于展示/同步，不作为本地授权权威）
- `status text CHECK ('active','revoked')`，`synced_at timestamptz NOT NULL`，`revoked_at`
- PK `(organization_id,user_id)`；索引 `(user_id,status)`
- 授权时仍校验 token 的 `organization_id` + scope；此表用于列表/快速拒绝，不单独扩大权限。

**idempotency_keys** — 请求结果去重（RequestResult）。
- `organization_id text NOT NULL DEFAULT ''`（空串表示全局上下文）
- `user_id uuid NOT NULL REFERENCES users(id)`，`operation text NOT NULL`，`request_id text NOT NULL`
- `request_hash text NOT NULL`（规范化参数摘要；不含明文 secret）
- `result jsonb NOT NULL`（稳定 ID/定位，不含正文副本）
- `created_at/expires_at`
- PK `(organization_id,user_id,operation,request_id)`；索引 `(expires_at)`

**audit_log** — 安全审计，不是 Activity。
- `id bigint GENERATED ALWAYS AS IDENTITY PK`
- `organization_id text NULL`，`actor_user_id uuid NULL`，`on_behalf_of_user_id uuid NULL`
- `device_id uuid NULL`，`action text NOT NULL`，`object_type text NOT NULL`，`object_id text NOT NULL`
- `result text CHECK ('success','denied','failed')`，`metadata jsonb NOT NULL DEFAULT '{}'`（去敏，不含正文/token）
- `created_at`
- 索引：`(organization_id,created_at DESC)`，`(actor_user_id,created_at DESC)`，`(object_type,object_id)`

**schema_migrations**（runner 维护，不属于业务域）
- `version text PK`，`checksum text NOT NULL`，`applied_at timestamptz NOT NULL`

#### 3.2.2 项目与成员（migration 0001）

**projects**
- `id uuid PK`，`organization_id text NOT NULL REFERENCES organizations(id)`
- `name text NOT NULL`（1..200），`description text NULL`
- `status text CHECK ('active','archived')`，`created_by uuid NOT NULL REFERENCES users(id)`
- `membership_generation bigint NOT NULL DEFAULT 0 CHECK (membership_generation >= 0)`
- `created_at/updated_at/archived_at`
- 唯一：`UNIQUE (id, organization_id)`（供 composite FK）
- 索引：`(organization_id, updated_at DESC)`

**project_members**
- `project_id uuid NOT NULL REFERENCES projects(id)`，`user_id uuid NOT NULL REFERENCES users(id)`
- `role text CHECK ('owner','admin','member','viewer')`
- `joined_at timestamptz NOT NULL`，`removed_at timestamptz NULL`，`invited_by uuid NULL REFERENCES users(id)`
- PK `(project_id,user_id)`；索引 `(user_id,removed_at)`
- 至少有 owner 由事务/延迟约束触发器保证（见 3.4）。

**project_invitations**
- `id uuid PK`，`project_id`，`inviter_user_id`，`invitee_user_id`，`role`
- `status text CHECK ('pending','accepted','declined','cancelled','expired')`
- `created_at/expires_at/responded_at`
- partial unique `(project_id,invitee_user_id) WHERE status='pending'`
- `CHECK (inviter_user_id <> invitee_user_id)`

#### 3.2.3 文件空间与引用（migration 0002）

**file_spaces** — ProjectSpace 与组织附件工作区合并为一张表。
- `id uuid PK`，`organization_id text NOT NULL REFERENCES organizations(id)`
- `purpose text CHECK ('project_library','org_workspace')`
- `project_id uuid NULL REFERENCES projects(id)`
- `acd_space_id text NULL UNIQUE`（ACD 空间 ID；创建成功前为 NULL；唯一防止跨项目复用）
- `status text CHECK ('provisioning','ready','failed','archived')`
- `created_at/ready_at/last_error`
- `CHECK ((purpose='project_library') = (project_id IS NOT NULL))`
- composite FK `(project_id, organization_id) REFERENCES projects(id,organization_id)`
- partial unique `(project_id) WHERE purpose='project_library'`（每项目唯一长期空间）
- partial unique `(organization_id) WHERE purpose='org_workspace'`（每组织一个受控附件空间）
- 说明：ProjectSpace = `purpose='project_library'` 的行；不另建重复表。

**file_refs** — ACD 固定版本引用，不存字节。
- `id uuid PK`，`file_space_id uuid NOT NULL REFERENCES file_spaces(id)`
- `acd_file_id text NOT NULL`，`acd_version_id text NOT NULL`
- `name text NOT NULL`，`media_type text NOT NULL`，`size_bytes bigint NOT NULL CHECK (size_bytes >= 0)`
- `author_user_id uuid NOT NULL REFERENCES users(id)`（ACD Version.author 对应的真实用户）
- `recorded_by_user_id uuid NOT NULL REFERENCES users(id)`（实际复制/记录者；服务账号复制时用于审计）
- `source_file_ref_id uuid NULL REFERENCES file_refs(id)`（整理/复制来源）
- `created_at timestamptz NOT NULL`
- 唯一：`(file_space_id, acd_file_id, acd_version_id)`
- 索引：`(file_space_id, created_at DESC)`，`(author_user_id)`

**file_shares** — 显式分享审计；ACD 仍持有 share token。
- `id uuid PK`，`file_ref_id uuid NOT NULL REFERENCES file_refs(id)`
- `created_by uuid NOT NULL REFERENCES users(id)`，`acd_share_id text NOT NULL UNIQUE`
- `expires_at timestamptz NOT NULL`，`revoked_at timestamptz NULL`，`created_at`
- 索引：`(file_ref_id, revoked_at)`

#### 3.2.4 Network：房间、成员、消息、设备、投递、事件（migration 0003）

**rooms**
- `id uuid PK`，`kind text CHECK ('direct','group')`，`title text NULL`
- `created_by uuid NOT NULL REFERENCES users(id)`
- `status text CHECK ('active','dissolved')`
- `head_seq bigint NOT NULL DEFAULT 0 CHECK (head_seq >= 0)`（每房间消息序列）
- `membership_generation bigint NOT NULL DEFAULT 0 CHECK (>=0)`
- `last_message_seq bigint NOT NULL DEFAULT 0`，`last_message_at timestamptz NULL`
- `direct_user_low uuid NULL REFERENCES users(id)`，`direct_user_high uuid NULL REFERENCES users(id)`
- `created_at/updated_at/dissolved_at`
- `CHECK (kind='group' OR (direct_user_low IS NOT NULL AND direct_user_high IS NOT NULL))`
- `CHECK (kind='direct' OR (direct_user_low IS NULL AND direct_user_high IS NULL))`
- `CHECK (direct_user_low < direct_user_high)`
- partial unique `(direct_user_low,direct_user_high) WHERE kind='direct'`（无序用户对唯一）
- 索引：`(last_message_at DESC)`，`(kind,status)`

**room_memberships** — 每次入群一条代次记录；不覆盖历史。
- `id uuid PK`，`room_id uuid NOT NULL REFERENCES rooms(id)`，`user_id uuid NOT NULL REFERENCES users(id)`
- `generation bigint NOT NULL CHECK (generation > 0)`
- `role text CHECK ('owner','admin','member')`
- `readable_from_seq bigint NOT NULL DEFAULT 0 CHECK (>=0)`（0=全历史；加入时默认 `room.head_seq+1`）
- `policy_revision bigint NOT NULL DEFAULT 1`
- `joined_at timestamptz NOT NULL`，`left_at timestamptz NULL`，`left_reason text NULL`，`invited_by uuid NULL`
- 唯一：`(room_id,user_id,generation)`
- partial unique `(room_id,user_id) WHERE left_at IS NULL`（当前唯一有效成员）
- partial unique `(room_id) WHERE role='owner' AND left_at IS NULL`（群主唯一；direct 不使用 owner 或由应用保证）
- 索引：`(user_id,left_at)`，`(room_id,left_at)`

**room_invitations**
- `id uuid PK`，`room_id`，`inviter_user_id`，`invitee_user_id`，`role`
- `status CHECK ('pending','accepted','declined','cancelled','expired')`
- `created_at/expires_at/responded_at`
- partial unique `(room_id,invitee_user_id) WHERE status='pending'`

**room_join_requests**
- `id uuid PK`，`room_id`，`user_id`，`status CHECK ('pending','approved','rejected','cancelled','expired')`
- `created_at/responded_at/responded_by`
- partial unique `(room_id,user_id) WHERE status='pending'`

**contact_links / blocks / contact_requests / contact_reports**
- `contact_links(owner_user_id, contact_user_id, created_at, PK(owner,contact), CHECK owner<>contact)`
- `blocks(blocker_user_id, blocked_user_id, reason, created_at, PK(blocker,blocked), CHECK blocker<>blocked)`
- `contact_requests(id, from_user_id, to_user_id, message, status, created_at, responded_at, expires_at, partial unique pending pair)`
- `contact_reports(id, reporter_user_id, target_user_id, reason, detail, status, created_at)`（举报详情不含敏感正文）
- 联系人/屏蔽不授予房间/项目/文件权限。

**messages**
- `id uuid PK`，`room_id uuid NOT NULL REFERENCES rooms(id)`
- `sender_user_id uuid NOT NULL REFERENCES users(id)`
- `room_seq bigint NOT NULL CHECK (room_seq > 0)`
- `client_message_id text NOT NULL`（客户端跨设备重试键）
- `body text NOT NULL DEFAULT ''`，`body_format text CHECK ('markdown','text') DEFAULT 'markdown'`
- `reply_to_message_id uuid NULL`
- `created_at/edited_at/recalled_at/recalled_by`，`tombstone boolean NOT NULL DEFAULT false`
- 唯一：`(room_id,room_seq)`；`(room_id,sender_user_id,client_message_id)`；`(room_id,id)`（供 composite FK）
- composite FK `(room_id, reply_to_message_id) REFERENCES messages(room_id,id)`（回复不能跨房间）
- 索引：`(room_id,room_seq DESC)`，`(sender_user_id,created_at DESC)`
- 搜索：M2 可选 `pg_trgm` GIN on `body`；不预建全局全文索引。

**message_targets** — mention 与 invoke 分开。
- `message_id uuid NOT NULL REFERENCES messages(id)`，`user_id uuid NOT NULL REFERENCES users(id)`
- `mention boolean NOT NULL DEFAULT false`，`invoke boolean NOT NULL DEFAULT false`
- `created_at`
- PK `(message_id,user_id)`；`CHECK (mention OR invoke)`
- 索引：`(user_id,created_at DESC)`
- `invoke=true` 才产生 Delivery；纯 mention 只产生提醒。

**message_attachments**
- `message_id uuid NOT NULL REFERENCES messages(id)`，`file_ref_id uuid NOT NULL REFERENCES file_refs(id)`
- `ordinal int NOT NULL CHECK (ordinal >= 0)`
- PK `(message_id,file_ref_id)`；unique `(message_id,ordinal)`
- 附件引用不扩大消息可见性；读取时仍校验消息/房间代次。

**read_positions**
- `user_id uuid NOT NULL`，`room_id uuid NOT NULL REFERENCES rooms(id)`
- `last_read_seq bigint NOT NULL DEFAULT 0 CHECK (>=0)`，`updated_at`
- PK `(user_id,room_id)`；索引 `(room_id)`
- 更新用 `greatest(last_read_seq, excluded)`，只增不减。

**devices**
- `id uuid PK`，`owner_user_id uuid NOT NULL REFERENCES users(id)`
- `name text NOT NULL`，`platform text NULL`
- `status text CHECK ('active','revoked')`，`created_at/last_seen_at/revoked_at/revoked_by`
- 索引：`(owner_user_id,status)`

**device_bindings**
- `id uuid PK`，`device_id uuid NOT NULL REFERENCES devices(id)`，`user_id uuid NOT NULL REFERENCES users(id)`
- `status text CHECK ('active','revoked')`，`bound_at/revoked_at/revoked_by`
- `connection_generation bigint NOT NULL DEFAULT 0 CHECK (>=0)`
- partial unique `(device_id,user_id) WHERE status='active'`（一台设备可绑多个用户，每个用户一个有效绑定）
- 索引：`(user_id,status)`

**device_pairing_codes**
- `id uuid PK`，`code_hash text NOT NULL UNIQUE`（只存摘要）
- `user_id uuid NOT NULL`，`device_name text NOT NULL`
- `expires_at`，`consumed_at`，`cancelled_at`，`created_at`
- 索引：`(expires_at)`

**connections** — 短连接/在线状态。
- `id uuid PK`，`binding_id uuid NOT NULL REFERENCES device_bindings(id)`，`device_id`，`user_id`
- `generation bigint NOT NULL CHECK (>=0)`，`connected_at`，`last_heartbeat_at`，`closed_at`
- unique `(binding_id,generation)`
- 索引：`(user_id,closed_at)`，`(last_heartbeat_at) WHERE closed_at IS NULL`
- 在线 = `closed_at IS NULL` 且心跳未超时；不把 `last_seen` 当在线权威。

**deliveries** — 一个处理请求对每个接收者一条。
- `id uuid PK`，`recipient_user_id uuid NOT NULL REFERENCES users(id)`
- `origin_kind text CHECK ('message','task_assignment')`
- `origin_id uuid NOT NULL`，`origin_revision bigint NOT NULL DEFAULT 1 CHECK (>=1)`
- `source_message_id uuid NULL REFERENCES messages(id)`，`room_id uuid NULL REFERENCES rooms(id)`
- `dedupe_key text NOT NULL UNIQUE`（`message:<id>:<recipient>` 或 `task:<id>:<rev>:<recipient>`）
- `status text CHECK ('pending','claimed','completed','failed','cancelled')`
- `attempt int NOT NULL DEFAULT 0 CHECK (>=0)`，`max_attempts int NOT NULL DEFAULT 3 CHECK (>0)`
- `claim_id uuid NULL`，`claimed_by_user_id uuid NULL`，`claimed_by_device_id uuid NULL`，`claimed_by_connection_id uuid NULL`
- `claimed_at/lease_expires_at/next_attempt_at/last_error/completed_at/cancelled_at`
- `result_message_id uuid NULL REFERENCES messages(id)`
- `recipient_room_membership_generation bigint NULL`，`recipient_project_generation bigint NULL`
- `created_at/updated_at`
- `CHECK (claimed_by_user_id IS NULL OR claimed_by_user_id = recipient_user_id)`
- `CHECK (status <> 'claimed' OR (claim_id IS NOT NULL AND claimed_at IS NOT NULL AND lease_expires_at IS NOT NULL))`
- `CHECK (origin_kind <> 'message' OR (source_message_id IS NOT NULL AND room_id IS NOT NULL AND recipient_room_membership_generation IS NOT NULL))`
- `CHECK (origin_kind <> 'task_assignment' OR recipient_project_generation IS NOT NULL)`
- 索引：`(recipient_user_id,status,created_at DESC)`，`(status,lease_expires_at)`（回收器），`(room_id,status)`
- 不建 task FK：Board 是 owner，Network 只持通用 origin；避免逆向依赖。

**delivery_attempts**
- `id uuid PK`，`delivery_id uuid NOT NULL REFERENCES deliveries(id)`
- `attempt int NOT NULL CHECK (>0)`，`claim_id uuid NOT NULL UNIQUE`
- `claimed_by_user_id`，`device_id`，`connection_id`
- `claimed_at/lease_expires_at/reported_at/finished_at`
- `outcome text CHECK ('completed','failed','released','cancelled') NULL`
- `report text NULL`（去敏，不含消息正文），`result_ref jsonb NULL`
- `created_at`
- unique `(delivery_id,attempt)`；索引 `(delivery_id,claimed_at DESC)`

**event_streams**
- `stream_key text PK`（`room:<id>`、`inbox:<user_id>`、`project:<id>`）
- `head_seq bigint NOT NULL DEFAULT 0 CHECK (>=0)`

**events**
- `id uuid PK`，`stream_key text NOT NULL REFERENCES event_streams(stream_key)`
- `stream_seq bigint NOT NULL CHECK (>0)`
- `type text NOT NULL`（如 `room.message.created`、`delivery.claimed`、`task.updated`）
- `actor_user_id uuid NULL REFERENCES users(id)`，`on_behalf_of_user_id uuid NULL`
- `entity_type text NULL`，`entity_id uuid NULL`
- `payload jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload)='object')`（只放 ID/状态/revision，不放正文）
- `created_at`
- unique `(stream_key,stream_seq)`；索引 `(entity_type,entity_id)`，`(created_at)`

**outbox**
- `id bigint GENERATED ALWAYS AS IDENTITY PK`
- `event_id uuid NOT NULL UNIQUE REFERENCES events(id)`
- `available_at timestamptz NOT NULL DEFAULT now()`，`attempts int NOT NULL DEFAULT 0`
- `locked_until timestamptz NULL`，`published_at timestamptz NULL`，`last_error text NULL`，`created_at`
- 索引：`(published_at,available_at) WHERE published_at IS NULL`，`(locked_until)`

**cursors**
- `device_binding_id uuid NOT NULL REFERENCES device_bindings(id)`
- `stream_key text NOT NULL`，`last_seq bigint NOT NULL DEFAULT 0 CHECK (>=0)`
- `context_hash text NOT NULL`（scope/filter/membership generation/readable_from 的摘要）
- `membership_generation bigint NOT NULL DEFAULT 0`
- `updated_at`
- PK `(device_binding_id,stream_key)`

**inbox_state**
- `user_id uuid PK REFERENCES users(id)`，`pending_count int NOT NULL DEFAULT 0 CHECK (>=0)`
- `updated_at`
- 头序号在 `event_streams`；此表只维护可修复的计数，不重复水位。

#### 3.2.5 Board 与 Activity（migration 0004）

**project_rooms** — Project 拥有 room↔project 归属；Network 不感知 Project。
- `project_id uuid NOT NULL REFERENCES projects(id)`，`room_id uuid NOT NULL REFERENCES rooms(id)`
- `linked_by uuid NOT NULL REFERENCES users(id)`，`linked_at timestamptz NOT NULL`
- PK `(project_id,room_id)`；unique `(room_id)`（一个房间最多归属一个项目）
- 关联已有群不改变成员/历史边界；禁止借此扩大历史。
- 触发器：项目群的 active 成员必须是项目 active 成员（见 3.4）。

**tasks**
- `id uuid PK`，`project_id uuid NOT NULL REFERENCES projects(id)`
- `title text NOT NULL`，`description text NULL`
- `status text CHECK ('pending','running','blocked','done','closed')`
- `created_by uuid NOT NULL REFERENCES users(id)`，`assignee_user_id uuid NULL REFERENCES users(id)`
- `source_room_id uuid NULL REFERENCES rooms(id)`，`source_message_id uuid NULL REFERENCES messages(id)`
- `result_file_ref_id uuid NULL REFERENCES file_refs(id)`
- `blocked_reason text NULL`，`closed_reason text NULL`
- `sort_key text NOT NULL`，`revision bigint NOT NULL DEFAULT 1 CHECK (>0)`
- `assignment_revision bigint NOT NULL DEFAULT 1 CHECK (>0)`
- `created_at/updated_at/closed_at`
- unique `(id,project_id)`（供 composite FK）
- `CHECK (status <> 'blocked' OR blocked_reason IS NOT NULL)`
- `CHECK (status NOT IN ('done','closed') OR closed_at IS NOT NULL)`
- `CHECK (status <> 'closed' OR closed_reason IS NOT NULL)`
- 索引：`(project_id,status,sort_key)`，`(assignee_user_id,status)`，`(source_room_id)`
- 负责人必须是项目成员：应用事务 + 可选触发器。
- 进度不建列：按 Todo 聚合；Todo 全部完成只提示“可结项”，不自动改 Task 状态。

**todos**
- `id uuid PK`，`task_id uuid NOT NULL REFERENCES tasks(id)`
- `title text NOT NULL`，`status text CHECK ('pending','running','blocked','done','closed')`
- `assignee_user_id uuid NULL REFERENCES users(id)`（NULL 表示继承 Task 负责人）
- `sort_key text NOT NULL`，`revision bigint NOT NULL DEFAULT 1 CHECK (>0)`
- `blocked_reason text NULL`，`closed_reason text NULL`
- `created_by uuid NOT NULL`，`created_at/updated_at/closed_at`
- 无 `parent_todo_id`：数据库形状保证只有一层。
- 索引：`(task_id,sort_key)`

**task_dependencies**
- `project_id uuid NOT NULL`，`task_id uuid NOT NULL`，`depends_on_task_id uuid NOT NULL`
- `created_by uuid NOT NULL`，`created_at`
- PK `(task_id,depends_on_task_id)`
- composite FK `(task_id,project_id) REFERENCES tasks(id,project_id)`
- composite FK `(depends_on_task_id,project_id) REFERENCES tasks(id,project_id)`（同项目）
- `CHECK (task_id <> depends_on_task_id)`
- 索引 `(depends_on_task_id)`
- 延迟约束触发器 `task_dependencies_no_cycle`：递归 CTE 检测环，违反回滚。

**activity** — 从 events 投影的可见时间线，不是第二套真相。
- `id uuid PK`，`source_event_id uuid NOT NULL UNIQUE REFERENCES events(id)`
- `project_id uuid NOT NULL REFERENCES projects(id)`，`room_id uuid NULL`
- `actor_user_id uuid NULL`，`verb text NOT NULL`
- `object_type text NOT NULL`，`object_id uuid NOT NULL`
- `created_at`
- 索引：`(project_id,created_at DESC)`，`(object_type,object_id)`
- 只投影任务/派发/文件交付/成员变化等事件；不复制聊天正文。

#### 3.2.6 Coordinator（migration 0005）

**coordinator_bindings**
- `id uuid PK`，`project_id uuid NOT NULL REFERENCES projects(id)`
- `requesting_user_id uuid NOT NULL REFERENCES users(id)`，`coordinator_user_id uuid NOT NULL REFERENCES users(id)`
- `status text CHECK ('active','paused','archived')`
- `swarm_context jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof='object')`
- `created_at/updated_at`
- partial unique `(project_id,requesting_user_id) WHERE status='active'`（每个发起者在项目内唯一）
- partial unique `(project_id,coordinator_user_id) WHERE status='active'`（同一项目内一个 Coordinator 不服务两个发起者，保证上下文隔离）
- `CHECK (requesting_user_id <> coordinator_user_id)`
- 触发器/应用：`coordinator_user_id` 必须 `kind='agent'`；`requesting_user_id` 必须 `kind='human'`（防止递归秘书）。

**coordinator_runs**
- `id uuid PK`，`binding_id uuid NOT NULL REFERENCES coordinator_bindings(id)`
- `request_key text NOT NULL`，`swarm_run_id text NULL`，`swarm_session_id text NULL`
- `status text CHECK ('pending','running','waiting','succeeded','failed','cancelled','unknown')`
- `last_event_at timestamptz NULL`，`last_confirmed_event text NULL`
- `recovery jsonb NOT NULL DEFAULT '{}'`（恢复/对账需要的非敏感引用）
- `created_at/updated_at`
- unique `(binding_id,request_key)`；partial unique `(swarm_run_id) WHERE swarm_run_id IS NOT NULL`
- 索引 `(binding_id,created_at DESC)`
- 未知结果必须标 `unknown`，禁止自动重复派发。

**coordinator_watches**
- `binding_id uuid NOT NULL REFERENCES coordinator_bindings(id)`，`room_id uuid NOT NULL REFERENCES rooms(id)`
- `enabled boolean NOT NULL DEFAULT true`，`last_event_seq bigint NOT NULL DEFAULT 0`
- `created_at/updated_at`
- PK `(binding_id,room_id)`
- 观察前校验 Coordinator 是房间成员且发起者仍有权；按游标增量，避免自触发。

### 3.3 合并/删除的关系

| 关系 | 决策 |
|---|---|
| User + Agent | 合并为 `users` + 1:1 `agent_profiles`；不建独立 Agent 主体 |
| Credential + IdentityBinding | 不建本地凭据表；Logto 持有密码/M2M secret；本地只存 identity binding |
| Device + Binding + Connection | `devices`、`device_bindings`、`connections` 三表；连接短期、身份长期 |
| ProjectSpace + OrgWorkspace | 合并为 `file_spaces` + `purpose`；ProjectSpace 是其中一种行 |
| Delivery + Attempt | 当前态 `deliveries` + 历史 `delivery_attempts`；不存数组 |
| Event + Outbox | `events` 是领域日志，`outbox` 是发布机制；不合并，outbox 唯一引用 event |
| ReadPosition + Cursor | 分离：用户/房间已读位置 vs 设备/流同步游标 |
| Activity + Task | Activity 是事件投影；Task 是唯一任务真相；不建第二套任务/状态 |
| Message + Task | 不合并；Task 通过 `source_message_id` 引用；Delivery 只带通用 origin |
| Focus/Memory/群卡/任务卡/旧凭据 | 全部不建表、不迁移、不兼容 |

### 3.4 数据库保证 vs 应用保证

**必须由数据库保证**：
1. `identity_bindings` 的 active `(issuer,subject)` 唯一；同一外部身份不能映射两个 User。
2. 直聊按无序用户对唯一；`rooms` 的 direct 形状检查。
3. `room_memberships` 当前成员唯一、代次唯一；`messages (room_id,room_seq)` 唯一、`(room_id,sender,client_message_id)` 唯一。
4. `message_targets` 至少一个 `mention/invoke`；`deliveries.dedupe_key` 唯一；`delivery_attempts (delivery_id,attempt)` 与 `claim_id` 唯一。
5. `events (stream_key,stream_seq)` 唯一；cursor PK；`read_positions.last_read_seq >= 0`。
6. `tasks/todos` 状态枚举、revision>0、blocked/closed 原因、Todo 无父列（一层）。
7. `task_dependencies` 同项目 composite FK + 延迟触发器无环。
8. `project_members` PK；`coordinator_bindings` 的唯一约束；Coordinator 必须是 Agent、发起者必须是 Human（触发器）。
9. `file_spaces` 每项目一个 library、每组织一个 workspace、`acd_space_id` 唯一；`file_refs` 版本唯一。
10. `project_rooms` 一个房间最多一个项目；项目群成员子集触发器。
11. `device_bindings` active 唯一；`connections (binding,generation)` 唯一。
12. `agent_managements` 一个 active owner；active 关系唯一。
13. `idempotency_keys` 主键；`web_sessions` 过期/撤销字段。

**由应用事务保证（DB 不擅长/会过度耦合）**：
- 至少一个项目 owner、群 owner 的转移流程（可用延迟约束触发器兜底）。
- Task/Todo 状态机合法迁移（数据库只保证枚举/原因）。
- Delivery 租约、attempt/claim 的条件更新与回收。
- ACD/Swarm 外部调用的 pending/unknown/对账；不能用分布式事务。
- 文件复制需“源读 + 目标写”的联合授权。
- Coordinator 代表权限取交集；发起者权限变化时绑定失效。
- 组织角色/scope 的 Logto 权威；本地 `organization_members` 只是投影。

**触发器清单**（建议实现为 `DEFERRABLE INITIALLY DEFERRED` 或语句级）：
- `task_dependencies_no_cycle`
- `coordinator_binding_actor_guard`（agent/human）
- `project_room_member_subset_guard`（插入/恢复 room membership 时校验 project membership）
- `project_at_least_one_owner`（项目成员删除/降级时）
- `room_single_owner_guard`（群主唯一；direct 例外）
- `task_assignee_project_member_guard`（可选；应用也可）
- `file_ref_project_consistency_guard`（可选；确保 FileRef 属于项目库或合法的附件工作区）

### 3.5 事务边界与幂等

**统一 UnitOfWork**：
- 默认 `READ COMMITTED`；每个写用例一个短事务；外部调用不放在事务内。
- 锁顺序固定：`projects` → `rooms` → `event_streams`（按 stream_key 字典序）→ `deliveries`。跨多个收件人时按 user_id 排序，禁止按请求参数顺序加锁。
- 所有写请求先 `runIdempotent(organization_id,user_id,operation,request_id,request_hash)`；幂等行与业务写入同事务。同键同 hash 返回原结果；异 hash 返回 `CONFLICT`。
- 唯一冲突按命名约束映射为稳定错误码；不 `INSERT OR IGNORE` 后继续写。

**消息发送**：
1. 验证 sender 的 active room membership、generation、可读起点；验证 mentions/invoke 目标均为当前成员；目标失效整次拒绝。
2. `SELECT ... FROM rooms WHERE id=? FOR UPDATE`，`head_seq += 1`。
3. 插入 message、targets；对每个 `invoke` 插入 delivery；对 room stream 与每个 recipient inbox stream 追加 event；写 outbox；写幂等结果；提交。
4. 提交后 outbox drain 发送 `notifications/resources/updated`；禁止提交前推送。
5. 重试：相同 `request_id` 返回原 message/delivery；相同 `client_message_id` 也返回原 message；不同内容同键冲突。

**Delivery 领取/续租/完成/失败/取消/重试**：
- 领取：条件更新 `status='pending'` 或 `claimed` 且 `lease_expires_at < clock_timestamp()`；`attempt += 1`，生成 `claim_id`；插入 `delivery_attempts`；校验 recipient/device binding/room generation/project generation；事件 + outbox 同事务。竞争失败返回 `CLAIM_CONFLICT`。
- 续租/汇报/完成/失败：`WHERE id=? AND status='claimed' AND attempt=? AND claim_id=? AND lease_expires_at > clock_timestamp()`；旧 attempt/旧 claim 返回 `STALE_ATTEMPT`；取消与完成并发只允许一个终态；完成后带最终消息与回执同事务。
- 取消/重试：有权限的发起人/管理员；取消旧 claim 失效；重试只对可安全重复的作业，外部结果未知时标 `unknown`，不自动重放。
- 回收器：启动扫描 `status='claimed' AND lease_expires_at < now()`；按 `max_attempts` 决定回 pending 或 failed；记录原因。

**任务创建/更新**：
- `SELECT ... FROM tasks WHERE id=? FOR UPDATE`；比较 `revision`；改派时 `assignment_revision += 1`；更新 assignee；同事务调用 `DeliveryIntentPort.enqueue`（dedupe key 含 revision/recipient）；event + outbox；提交。
- 旧 assignment 的 claimed delivery 在改派事务中取消/失效；旧 Worker 回写被 `assignment_revision` 条件拒绝。
- Todo 全部完成只提示“可结项”，不自动 Done。

**项目创建**（M1 只做 project + owner + event；`file_spaces` 从 M3 起）：
- M1：事务插入 project + owner member + event + 幂等；提交。
- M3 起：在上述事务内追加 `file_spaces(status='provisioning')`，提交后由 ACD 适配器创建空间。
- 后台 ACD 初始化：使用固定 request key；成功返回 space_id 后，另事务置 `ready` 并写授权；失败置 `failed/last_error`，可重试。只有 `ready` 才对外报告 Library 可用。
- 重复创建/重试不产生第二个空间；ACD 侧 request_id 复用。

**成员变化/撤权**：
- 锁 project/room；更新/关闭 membership；递增 generation；取消受影响的 pending/claimed delivery；写 event/outbox；提交；提交后关闭 SSE/订阅，异步撤销 ACD grant。
- 旧 cursor 在下次 sync 因 `context_hash`/generation 不匹配返回 `reset_required`；不逐条改 cursor。
- 组织成员移除：本地先标记 `organization_members` revoked、撤销 web session、关闭连接；再异步撤销项目成员/ACD grant；失败重试并保留“已阻断、下游待撤销”状态。

**消息撤回**：
- 同一事务写 `recalled_at/recalled_by/tombstone`，取消该消息尚未结束的 Delivery，写 room event；搜索/摘要/引用投影排除已撤回正文；附件引用按可见性隐藏。
- 已发生的外部副作用（已发出的文件分享、外部通知）单独记录/撤销，不承诺远程收回已下载内容。

**文件写入**：
- 先做项目/房间/消息授权；为当前 user 签短时 ACD JWT；ACD 调用在事务外；成功后在事务内写 `file_refs` + 幂等结果。
- 失败/超时：根据 ACD request_id 与路径/版本对账；不得盲目重发产生第二版本；未知结果返回 `RESULT_UNKNOWN` 或可重试的 `DEPENDENCY_UNAVAILABLE`，并保留对账线索。
- 整理资料：先读源版本，再写目标固定模板路径；记录 `source_file_ref_id`/`recorded_by`；源 TTL 不影响已复制交付。

**Outbox drain**：
- 独立事务 `FOR UPDATE SKIP LOCKED` 取到期行；设置短租约；发布后标记 `published_at`；失败指数退避 + jitter；保留行，不静默丢弃。
- 请求提交后可触发一次快速 drain；定时器兜底；可靠性来自已提交 outbox，不来自内存队列。
- 进程崩溃后按租约重扫；重复推送由 `event_id` 去重；慢消费者断开后按 cursor 补读。

### 3.6 迁移顺序

| 迁移 | 内容 | 阶段 |
|---|---|---|
| `0001_identity_project.sql` | organizations/users/identity_bindings/agent_profiles/agent_managements/web_sessions/organization_members/projects/project_members/project_invitations/audit_log/idempotency_keys | M1 |
| `0002_files.sql` | file_spaces/file_refs/file_shares | M2（Network 附件需要） |
| `0003_network.sql` | rooms/room_memberships/room_invitations/room_join_requests/contact_*/messages/message_targets/message_attachments/read_positions/devices/device_bindings/device_pairing_codes/connections/deliveries/delivery_attempts/event_streams/events/outbox/cursors/inbox_state | M2 |
| `0004_board.sql` | project_rooms/tasks/todos/task_dependencies/activity | M3 |
| `0005_coordinator.sql` | coordinator_bindings/coordinator_runs/coordinator_watches | M4 |
| `0006_agent_management.sql` | agent_claim_codes/agent_transfer_requests + 管理相关触发器 | M5 |

- 每个迁移一个事务；`pg_advisory_lock` 防并发；`schema_migrations(version,checksum,applied_at)` 记录；重复执行 no-op。
- 不写 down migration；开发环境允许 drop schema 重建；生产不重放。
- `0001` 之外的表不得提前建空表，避免“过渡表/未使用字段”。

---

## 4. 身份、权限与 Agent 托管

### 4.1 Logto 拓扑

- 独立 Logto 1.46.0 实例，独立数据库 `logto`，独立角色 `logto`；不接触旧服务/旧凭据。
- 浏览器入口：`https://auth.<v2-host>`（建议）或受控回环 18081；issuer `https://auth.<v2-host>/oidc`。
- OIDC 接入点（1.46.0 标准）：`/oidc/.well-known/openid-configuration`、`/oidc/auth`、`/oidc/token`、`/oidc/jwks`；Management API 在 `/api`（仅后端 M2M token）。
- Admin Console：`https://auth-admin.<v2-host>` 或仅回环 18083；不公开。
- API resource：`WeBots API`，**Organization-level API resource**，identifier `https://<v2-host>/api`。
- 组织角色：`Owner` / `Admin` / `Member` / `Viewer`；组织 scope 映射到 API scope：
  - `network:read`、`network:write`
  - `task:read`、`task:write`
  - `file:read`、`file:write`
  - `org:admin`（仅组织管理页面/受控管理 API）
- 这些是**组织级上限**；项目内角色（owner/admin/member/viewer）由 V2 本地定义并二次限制。不得再建一套平行组织角色系统。

### 4.2 Human 登录、session、组织切换

1. 浏览器访问 `/auth/login`；BFF 生成 state/nonce/PKCE，重定向 Logto 授权端点。
2. 回调 `/auth/callback`：校验 ID token（issuer、audience=client_id、nonce、exp、签名），取 `sub`；按 `(issuer,sub)` 查/建 `identity_bindings` + `users(kind='human')`；不按邮箱/昵称合并。
3. BFF 建立服务端 `web_sessions`，HttpOnly+Secure+SameSite=Lax cookie；只存加密 refresh token 与 scope 快照，不把 access token 暴露给浏览器。
4. 用户选择组织：BFF 用 refresh token + `organization_id` + `resource=WeBots API` 换取组织级 access token；校验 `organization_id` + `aud` + `scope`；写入 session 的 `active_organization_id/scopes`。切换组织时客户端清空项目/房间/文件缓存、取消请求、重建 SSE。
5. 每个 Web API 请求：session → user → active org；请求路径/body 的 org 必须与 session 一致；服务端不信任客户端传入的 user_id。
6. 退出/撤销：删除/标记 session；关闭 SSE；不等待自然过期。

**安全细节**：CSRF token/双提交 + Origin 检查；登录后旋转 session id；cookie 只在 app origin；不记录 token；错误不区分“用户不存在/密码错误”（Logto 处理）。

### 4.3 Agent 身份

- 每个 Agent = 一个本地 `users(kind='agent')` + 一个 Logto **M2M application**（独立 client_id/secret），关联到组织并分配组织角色/scope。
- `identity_bindings(binding_type='m2m_app', issuer=Logto issuer, subject=client_id/app_id)` → 唯一 Agent User。
- Agent 主机用 client credentials + `organization_id` + `resource` + `scope` 获取 token；WeBots 每次请求校验 `iss/aud/organization_id/scope/exp`，再查 binding/用户状态。
- 一次运行、一个设备不另造业务 User；多个设备绑定到同一 Agent User，各自 `device_bindings/connections`。
- Agent 不能使用人类 session；人类不能冒用 Agent token；`kind` 不隐式加权限。
- 演示必须有两个可独立撤销的 Agent 身份（两个 M2M app/binding）。

### 4.4 托管生命周期

| 动作 | 语义 | 实现 |
|---|---|---|
| 创建 | 人类创建 Agent User + profile + Logto M2M app（或先创建后绑定） | 事务 + 外部调用补偿；owner 关系 |
| 认领 | 一次性 claim code 绑定 Agent 主机与 M2M 凭据 | `agent_claim_codes` 摘要 + 过期/单次；凭据只返回一次 |
| 配置 | 能力/运行时引用 | `agent_profiles.capabilities/runtime_ref`；不存 prompt/记忆 |
| 委托管理 | owner 授予 manager 管理权 | `agent_managements(role='manager')`；不授予消息/项目读权 |
| 移交 | 双向确认，旧 owner/manager/设备/运行/凭据处理 | `agent_transfer_requests` → 事务改 owner + 撤销旧委托 + 断开连接 + 取消/记录运行 + 轮换 Logto secret |
| 暂停/禁用 | 禁止接入、撤销绑定、取消投递，保留历史作者 | `users.status='disabled'` + 撤销 bindings/devices + 关闭连接 + 事件 |
| 恢复 | 重新启用，需重新绑定/登录 | 新 binding/device；不恢复旧 token |
| 归档 | 不可登录、不可被选择，历史保留 | `users.status='archived'`；UID 不可复用 |

关键规则：
- 管理关系不自动赋予项目/私聊/文件读取权；托管者查看 Agent 消息必须另有成员资格。
- 移交后旧管理授权、旧设备、旧运行不能继续代表 Agent；历史 `author_user_id` 不变。
- 归档/禁用不删除消息/任务/文件作者；`users` 行保留。

### 4.5 服务端逐次授权管线

```text
authenticate (session cookie | Logto bearer)
  → resolve user_id, kind, organization_id, scopes, session/device/connection
  → reject disabled/archived, revoked binding/session/device
  → org context: token/session org == request org; org scope ceiling
  → resource guard:
      project → project_members role + project.membership_generation
      room    → active room_membership + generation + readable_from_seq
      task    → project member + assignee/role action
      file    → project library role | visible message attachment
      delivery→ recipient + device binding + attempt/claim/lease + generation
  → execute in UoW with revision/attempt/generation conditions
```

- 任何工具/路由都调用同一个 `authorize(actor, action, resource)`；禁止在 handler 里手写“管理员跳过”。
- `mentions/invoke` 只接受稳定 user_id；文本、引用、代码块、附件 URL 不触发派活。
- 项目邀请/加入、项目群邀请必须先校验对方是同一组织的 active 成员；项目成员身份不自动授予群/私聊/文件权限。
- 群主/托管者/服务账号不继承无限权限；Coordinator 取“自身 ∩ 发起者 ∩ 目标资源”交集。
- 无权来源的任务/附件/摘要：Task 可显示但来源详情隐藏；Activity/搜索/通知同样裁剪。
- 不可见对象统一 `NOT_FOUND` 或 `FORBIDDEN` 的规则固定：已认证但角色不足 → `FORBIDDEN`；不存在/应隐藏 → `NOT_FOUND`；不泄露存在性。

### 4.6 撤权生效时限（需实测并写入手册）

| 变更 | 目标上限 | 机制 |
|---|---|---|
| 项目/房间成员移除 | 立即（下一请求） | 本地事务 + generation + 取消投递 + 关闭 SSE |
| 设备撤销 | 立即 | connection 关闭 + binding revoked + 旧 claim 失效 |
| Agent 禁用/移交 | 立即本地拒绝；外部 Logto 撤销异步重试 | `users.status`/binding 先阻断，再禁 app/轮换 secret |
| 组织成员移除/角色变更 | 目标 ≤60s（webhook）；最坏 ≤access token 生命周期（建议 10min） | webhook + session 撤销 + 周期对账；本地 projection 只做快速拒绝 |
| ACD 撤权 | 立即停止新 JWT；旧 JWT ≤60s；grant 删除即时 | 先阻断 WeBots，再删 ACD grant；短 TTL |
| Logto/ACD 故障 | 不扩大权限 | 新登录/令牌交换失败关闭；已认证请求按本地状态 + 未过期 token；不绕过 |

- 外部依赖故障时不做“临时放行”；返回 `DEPENDENCY_UNAVAILABLE`，客户端退避。
- 组织切换后客户端清空/分区缓存；不同组织不共享本地草稿/搜索缓存。

### 4.7 新版本内独立定义的权限语义

1. 组织级 ceiling 来自 Logto scope；项目/房间/任务/文件权限由 V2 本地表逐次复核。
2. 项目角色 `owner/admin/member/viewer`；房间角色 `owner/admin/member`；两者都不是组织角色。
3. 默认历史边界：新成员只读加入后的消息；开放旧历史必须显式授权并记录。
4. Delivery 只有“明确 invoke”才产生；回复/已读/进度不自动成功；任务验收必须显式 Board 操作。
5. Agent 管理不授予消息/项目读取；托管者与 Agent 的权限分离。
6. Coordinator 代表权限取交集；不得从群主/托管者/服务账号继承。
7. 文件：项目库按项目成员；普通附件按“消息可见性 + 房间代次”；组织附件工作区只由 WeBots 网关访问。
8. 旧 `network_login`/UUID token/恢复码/自建注册全部失效；旧客户端必须改用 Logto。

---

## 5. 外部依赖与部署拓扑

### 5.1 Compose 拓扑

```text
wbnext-<id>/
  app        Bun: HTTP + MCP + SSE + static web    宿主 127.0.0.1:18090（经 Nginx 暴露）
  pg         PostgreSQL 17                         内部 5432（不发布宿主）
  logto      Logto 1.46.0                          内部 3001；宿主 127.0.0.1:18081；admin 18083 仅回环
  acd        webots-next-acd:4bf57b8               内部 8090；宿主 127.0.0.1:18082 仅诊断
  swarm-pg   PostgreSQL 16（Peri-Swarm 专用）       内部 5432
  rivet      rivetdev/engine                        内部 6420
  swarm      peri-swarm:local（pinned digest）      内部 8080；宿主 127.0.0.1:18084 仅诊断
  worker-a   自动领取 Worker（M2+）
  worker-b   通用 MCP 客户端（M2+）
```

- Compose 项目名 `wbnext-<id>`；网络 `wbnext-net`；卷前缀 `wbnext-`；不得使用 host 网络、固定容器名、旧外部卷、旧宿主路径。
- PostgreSQL 一个实例、三个数据库/角色：`webots`/`webots_app`、`logto`/`logto`、`acd`/`acd`；不跨库授权。
- 旧服务 8792、WeKnora 18080/8090、旧 Swarm 8080/8112/5432 全部不碰。
- Nginx 新增独立 vhost（`v2.<host>`）→ 127.0.0.1:18090；SSE 关闭 buffering；上传限制按 ACD 16 MiB 或产品确认值。

### 5.2 Logto

- 镜像 `ghcr.io/logto-io/logto:1.46.0`（记录 digest）；`DB_URL` 指向 `pg:5432/logto`；`ENDPOINT`/`ADMIN_ENDPOINT` 指向新域名；`TRUST_PROXY_HEADER=1`、`COOKIE_SECURE=true`（HTTPS）。
- 健康：`GET /oidc/.well-known/openid-configuration`；admin 3002 仅回环。
- Bootstrap 一次性 job（幂等）：
  - 创建/复用 Organization（演示组织 A/B）
  - 创建/复用 API resource 与 scopes（organization-level）
  - 创建/复用组织角色 Owner/Admin/Member/Viewer 并绑定 scopes
  - 创建/复用 Web app（confidential, redirect/logout）
  - 创建/复用 Management API M2M app（仅后端）
  - 创建/复用两个演示 Agent M2M app，关联组织
  - 不写入仓库；secret 通过 0600 文件/env 传入；重复执行不重复创建
- Webhook（若 1.46.0 支持）：组织成员移除/角色变更/用户停用 → `/internal/logto/webhook`，验签 + 事件 ID 去重；不支持则周期对账（≤60s）+ session 再验证。
- 组织邀请：通过 Management API/Console；WeBots 不存邀请 token；进项目需另发项目邀请。

### 5.3 PostgreSQL

- 镜像 `postgres:17-alpine`；卷 `wbnext-pgdata`；初始化脚本创建角色/数据库（幂等）；应用 migration 单独执行。
- 不发布宿主 5432；运维用 `docker compose exec pg psql`。
- `pg_trgm` 在 `acd` 库必需；`webots` 库在消息搜索落地时启用。
- 健康 `pg_isready -U webots_app -d webots`；启动顺序：pg → db-init → migrate → app。
- 备份/恢复：M6 运行卡写 `pg_dump`/restore；M0 不执行。

### 5.4 ACD v2.0.1

- 源码/构建：`/opt/webots-next-deps/acd-origin/acd-next`，commit `4bf57b8`，tag `v2.0.1`；`deploy/acd/Dockerfile`；base `golang:1.25-alpine` + `alpine:3.22`；重建必须 `GOPROXY=https://goproxy.cn,direct`；镜像 `webots-next-acd:4bf57b8` 已存在，仍需记录 digest 与可复现命令。
- 运行：内部 `http://acd:8090`；`ACD_DATABASE_URL` 指向 `pg:5432/acd`；`ACD_BLOB_DIR=/data/blobs`；卷 `wbnext-acd-blobs`；`ACD_ACTORS_FILE` 只放服务/引导 actor，权限 0600；不复制示例密码。
- 健康：`/healthz`、`/readyz`；`acd migrate` 一次性；`acd serve` 常驻。
- 动态身份补丁（独立 worktree `integration/webots-next`，单独提交/交付）：
  1. `internal/acdauth` 增加可信 JWT 验证器：EdDSA/Ed25519，校验 `iss/aud/exp/iat/nbf`，`sub` 映射 `actor_id = "wb_" + user_uuid`（长度 ≤128）。
  2. 环境：`ACD_TRUSTED_ISSUER`、`ACD_TRUSTED_AUDIENCE`、`ACD_TRUSTED_PUBLIC_KEY_FILE`、`ACD_TRUSTED_MAX_TTL`；静态 actors 路径保留。
  3. `cmd/acd` 同时装载静态 + JWT 验证器；`acdhttp`/`acdmcp` 用统一 Authenticator 接口；不把 JWT 细节漏到 Core。
  4. 不信任浏览器传入 actor；WeBots 服务端在授权后签 JWT；ACD 只做签名/受众/有效期/主体校验 + 自身 Space Grant。
  5. 作者：`acd.versions.author` 存 `wb_<user_uuid>`；WeBots 映射展示名；不同写入者可区分。
  6. 撤权：成员移除 → 先阻断 WeBots，再删 ACD grant；JWT TTL ≤60s；旧 token/旧连接/旧搜索游标测试。
  7. 服务账号仅用于创建空间/管理 grant/附件网关；用户写项目库使用用户 JWT；附件工作区用服务账号时记录 `author_user_id` 与 `recorded_by`。
- 空间：
  - 项目库：`space create --mode fixed --folder Research --folder Decisions --folder Deliverables`；每项目唯一；重试复用 request_id；`file_spaces.acd_space_id` 唯一。
  - 组织附件工作区：单独受控空间；不把整空间 grant 给群成员；WeBots 按消息/成员逐次授权读取。普通消息附件只进这里，不自动进入项目 Library；只有显式“整理/交付”才复制到项目库。
- 限制：REST 原始文件 16 MiB、ACD MCP 内联文本 1 MiB；超限明确报错，不静默截断；大文件下载走短时票据/流式代理。
- 分享：显式 TTL + 可撤销；WeBots 记录 `file_shares`；不自动创建公开链接；群附件默认跟随成员资格/消息可见范围。
- 测试：Go 单测（静态仍可用、JWT 有效/过期/错受众/错 issuer/超长 sub）+ 真实 PG/ACD 集成（新用户不重启、作者区分、grant 撤销、旧 token 失败）。

### 5.5 Peri-Swarm

- 独立 Compose 项目、独立 PG16/Rivet/卷/machine-id；不连接旧 `peri-swarm`（8080/8112/5432）。
- 内部 `http://swarm:8080`；`PERI_SWARM_API_KEY` 只在 secret；健康 `/healthz`。
- 模型/provider：新建 settings（不复制旧明文配置）；secret 只读挂载；记录模型别名/版本/参数；不记录 prompt 正文/密钥。
- 适配器：基于现有 `peri-swarm:local` 实测 API；旧 `src/focus/swarm-client.ts` 只作行为索引（sessions/input/events/cancel/items；SDK 隐式重试关闭）。
- WeBots 保存 `coordinator_runs` 的 session/run ID、最后确认事件、恢复信息；断流先查询既有运行，未知结果标 `unknown`，禁止重复派发。
- 两个 Worker：一个自动领取宿主，一个通用 MCP 手动客户端；真实模型/真实 Worker，不用固定文本替代。

### 5.6 启动顺序与健康

1. `pg` healthy（`pg_isready`）。
2. `db-init` 一次性创建 DB/角色；`migrate` 一次性执行 `0001..`；失败退出，app 不 ready。
3. `logto` healthy（OIDC discovery 200）。
4. `acd-migrate` 一次性；`acd` healthy（`/readyz`）。
5. `swarm-pg`/`rivet`/`swarm` healthy（`/healthz`）。
6. `app` 启动；`/healthz` 只表示进程活；`/readyz` 区分 `db`、`logto`、`acd`、`swarm` 的 `not_configured/unreachable/ready`，不泄露机密。
7. `bootstrap` 一次性（Logto 组织/应用/演示身份）；幂等；失败可重跑。
8. `worker-a/b`（M2+）在 app ready 后启动；断线重连/补读。

### 5.7 隔离检查清单（M1/M6 必跑）

- [ ] 旧 `agent-network.service` 仍 active，8792 `/health` 200，旧域名/旧容器未变。
- [ ] WeKnora 18080/8090、旧 Swarm 8080/8112/5432 未被占用/重启。
- [ ] `docker compose ls` 新项目名独立；无共享 network/volume/container name。
- [ ] 新 PG 无宿主端口；新 Logto/ACD/Swarm 使用独立 DB/角色/卷。
- [ ] 新站 18090 与旧 8792 同时可访问（经允许的入口）。
- [ ] 重启新栈后数据/登录/项目仍在；旧栈无变化。
- [ ] 仅停止新版：`docker compose -p wbnext-<id> stop`；不删卷、不全局清理。

---

## 6. M0/M1 执行设计

### 6.1 M0（设计/基线，先于编码）

| ID | 可交付结果 | 负责人 | 入口/产物 | 检查/证据 |
|---|---|---|---|---|
| M0-01 | 旧服务保护基线 | infra | `docs/evidence/m0-baseline.md` | 旧仓库 HEAD/branch/worktree；systemd unit；8792 `/health`=200；Nginx vhost；旧 DB 路径（不读内容）；`backups/` 不动 |
| M0-02 | 真实依赖探测 | infra + acd | `docs/evidence/m0-deps.md` | Bun/Docker/Compose；镜像 digest；端口占用；ACD 镜像可运行；Logto discovery（临时实例后）；PG17；Swarm `/healthz`；Docker/Go 镜像源；DNS/TLS |
| M0-03 | 架构/数据/身份 ADR | architect | `docs/adr/0001..0004` | 模块依赖图；17 工具表；schema 表/约束/事务；Logto 映射；待批准项 |
| M0-04 | ACD 构建与补丁计划 | acd | `docs/adr/0005-acd-identity.md` | 固定 commit/镜像 digest；`deploy/acd/Dockerfile`；GOPROXY；JWT 补丁范围/测试；不改变 ACD 业务表 |
| M0-05 | 风险/审批清单 | owner | `docs/plans/m0-approvals.md` | 下表 8.2 逐项状态；未批准项不冒充已批准 |

**M0 退出条件**：旧服务保护清单、架构决策、真实依赖探测结果、审批项齐全；schema 已提交用户批准（或明确 BLOCKED）。

### 6.2 M1（外壳/身份/新 schema/隔离部署骨架）

**M1 业务结果**：新地址可真实登录；选择组织；创建项目；两个人类和两个 Agent 身份可区分；数据在 PostgreSQL；重启不丢；旧服务不受影响；ACD 动态身份 spike 通过。

| ID | 独立可检查结果 | 写 owner | 入口点 | 直接前置 | 本地检查 | 证据 | 并行组 |
|---|---|---|---|---|---|---|---|
| M1-01 | 新 workspace/toolchain 可启动 | coder-A | 根 `package.json`、`tsconfig`、`apps/server/src/main.ts`、`apps/web` | M0 通过 | `bun install`、`bun run typecheck`、`bun run dev`、`GET /healthz` | 启动日志、命令输出 | G1 |
| M1-02 | `0001` 迁移 + runner + PG 连接 | coder-B | `packages/db/src/migrate.ts`、`sql/0001_identity_project.sql` | M1-01 | 空库迁移；重复执行 no-op；约束负例（重复 active binding/重复 project member/无 owner） | 迁移日志、psql 断言、测试输出 | G2 |
| M1-03 | Logto 独立实例 + bootstrap | coder-C | `deploy/next/compose.yaml` logto、`scripts/logto-bootstrap.ts` | M1-01、端口确认 | OIDC discovery 200；org/API resource/roles/web app/M2M 创建幂等；两个 Agent app | discovery JSON（脱敏）、bootstrap 日志 | G2 |
| M1-04 | BFF 登录/登出/组织切换/session | coder-A | `apps/server/src/auth/*`、`http/routes/auth.ts`、`web_sessions` | M1-02、M1-03 | 两个浏览器登录；错误组织 403；登出后 session 失效；重启后 session 仍可恢复或明确要求重登 | Playwright 截图、cookie 属性、session 行（脱敏） | G3 |
| M1-05 | Agent M2M 认证 + `network_me` | coder-B | `adapters/logto/src/verify.ts`、`transports/mcp`、`identity_bindings` | M1-02、M1-03 | 两个 Agent token → 两个不同 user_id；错 audience/org/撤销 app 被拒；人类 token 不能冒充 Agent | MCP 调用轨迹、错误码 | G3 |
| M1-06 | 最小 Web 壳 | coder-D | `apps/web/src/routes/*`、`lib/api.ts` | M1-04、M1-05 | 1440×900/390×844 登录、组织切换、项目列表/创建、空态/错误态；无控制台错误 | 截图、Playwright 报告 | G4 |
| M1-07 | 隔离 Compose 骨架 | coder-E | `deploy/next/compose.yaml`、`.env.example`、`db/init.sql`、Nginx vhost | M1-01、M1-03 | `dc config --quiet`；`dc up -d --wait`；`/readyz`；旧服务前后对照；重启数据保留 | `dc ps`、curl、旧服务前后截图 | G2/G4 |
| M1-08 | ACD 动态身份 spike | coder-F | ACD worktree `internal/acdauth`、`cmd/acd`、`deploy/acd/Dockerfile`、WeBots `adapters/acd` | M1-07、ACD 镜像 | Go 单测 + 真实 ACD/PG：新用户不重启；A/B 作者不同；撤销 grant 后旧 token 404 | Go test、版本 author、撤销前后响应 | G2（与 M1-03/07 并行） |
| M1-09 | M1 证据包/退出评审 | owner | `docs/evidence/m1-*`、`docs/runbook/m1.md` | M1-01..08 | 逐项对照 W01/W03/W04/W25/W26 部分项；记录未完成 | 截图、命令、日志、哈希、旧服务对照 | G5 |

**M1 文件结构建议**：

```text
apps/server/src/
  main.ts                 Bun.serve + Hono app + graceful shutdown
  config.ts               env 校验（fail closed）
  composition.ts          组装 UoW/repos/use cases/adapters
  auth/{logto.ts,session.ts,context.ts,csrf.ts}
  http/{app.ts,errors.ts}
  http/routes/{health,auth,me,projects}.ts
  transports/mcp/{server.ts,tools/network-me.ts}
  web/static.ts
apps/web/src/
  main.tsx, router.tsx
  routes/{login,callback,home,project}.tsx
  lib/api.ts, styles/tokens.css
packages/contracts/src/{ids,errors,auth,project,network,board,files}.ts
packages/kernel/src/{unit-of-work,clock,logger,pagination}.ts
packages/events/src/{event-store,outbox}.ts
packages/identity/src/{auth-context,session}.ts
packages/project/src/{create-project,list-projects,ports}.ts
packages/db/src/{client,migrate,sql/0001_identity_project.sql,repositories/*}
adapters/logto/src/{oidc,management,verify,webhooks}.ts
adapters/acd/src/{client,identity,health}.ts
deploy/next/{compose.yaml,compose.test.yaml,.env.example,db/init.sql,nginx/v2.conf,scripts/}
tests/{integration/identity.test.ts,contract/tools-list.test.ts,e2e/login.spec.ts}
docs/adr/{0001-modular-monolith.md,0002-postgres-schema.md,0003-logto-identity.md,0004-external-deps.md}
docs/evidence/, docs/runbook/
```

- M1 不建 Network/Board/Coordinator/Files 业务表；`0001` 只身份/项目/session。
- 旧 `src/`、`client/`、旧 `migrations/` 在 M1 保持只读；根脚本指向新 app；加 lint 禁止新代码 import 旧目录；M5 删除。
- M1 的 `/mcp` 只实现 `network_me` + 17 个工具 schema 快照（其余返回 `NOT_IMPLEMENTED` 且无副作用），或按功能开关只暴露已实现子集；不得假装完整。

**M1 验收证据**：
- 两个独立浏览器 profile 登录同一组织/不同组织；组织切换后旧数据不残留；错误组织被拒。
- 两个 Agent M2M token 调 `network_me`，返回不同 user_id/kind=agent；撤销其中一个 app 后该 token 失败，另一个正常。
- 项目创建/列表在 PostgreSQL；重启 app 容器后数据仍在；`web_sessions` 不丢（或明确重登策略）。
- 旧 8792 `/health` 与新 18090 `/healthz` 同时通过；旧 systemd/容器/nginx 未变化。
- ACD spike：新用户无需重启接入；两个用户写同一空间，`versions.author` 不同；撤销 B 的 grant 后 B 旧 JWT 读取 404；静态服务 token 仍可管理。
- `dc down`（保留卷）/`up` 后项目/身份仍在；重复 bootstrap 不重复创建。

### 6.3 可分配模块与并行边界

- **identity/auth**：`packages/identity` + `adapters/logto` + `apps/server/auth`；拥有 session/claims/context；不拥有项目权限。
- **db/schema**：`packages/db` + migrations；拥有 SQL/约束/事务辅助；其他包不得直接 `db.query`。
- **project**：`packages/project`；拥有 org/project/member；Room-Project 归属在 M3 加。
- **web**：`apps/web`；只依赖 API/sdk；不内嵌权限判断。
- **infra**：`deploy/next`；拥有 Compose/端口/卷/健康；不改业务代码。
- **acd**：独立仓库 worktree + `adapters/acd`；拥有 ACD 补丁/镜像/协议；不改 ACD 业务 schema。
- 并行规则：M1-01 先完成（1 个短任务）；之后 G2（02/03/07/08）可并行；G3（04/05）依赖 02+03；G4（06）依赖 04/05；G5 最后。不要在同一时间让两个 owner 改 `apps/server/src/composition.ts` 或 `0001` 迁移。

---

## 7. M2–M6 阶段路线

| 阶段 | 业务结果 | 可独立分配模块 | 退出/验收证据 |
|---|---|---|---|
| **M2 Network** | 私聊/群聊、mention vs invoke、投递领取/续租/完成/失败、设备配对/撤销、断线补读、SDK/Worker、10k 消息 | `packages/network`、`packages/events`、`0002/0003`、HTTP/MCP manual、`packages/sdk`、`apps/worker`、Web Messages | W05–W09、W19 部分、W21 部分；两设备竞争/旧 claim/撤销设备/重启/丢事件/10k 分页；真实 PG + 独立客户端 |
| **M3 Project/Board/ACD** | 建项目/邀请、项目群、Board 两层/五状态/依赖/改派、ACD 真实 Library、版本/搜索/编辑/历史/交付、My Tasks | `packages/project`、`packages/board`、`packages/files`、`0004`、`adapters/acd`、Web Project/Board/Library | W12–W17、W18 部分、W15 真实空间/模板/中文搜索/并发编辑/源过期交付可读；W13 三视图同一 Task |
| **M4 Coordinator/Swarm** | 每发起者唯一 Coordinator、真实 Peri-Swarm、Multitask、两条并行跨群任务、取消/断流续接、17 MCP 完整 | `packages/coordinator`、`0005`、`adapters/peri-swarm`、MCP catalog、Coordinator UI | W10–W14、W11、W19–W20；真实模型/Worker；无重复派发；私聊不外泄；17 工具完整/手动差集 |
| **M5 管理与 PWA/清理** | Agent 认领/委托/移交/停用/恢复/归档、设备页、PWA、设置/错误态、删除旧实现 | `0006`、identity management、Web Settings/PWA、cleanup | W02、W04、W05、W22、W19；无 Memory/Focus/第二套秘书/任务/文件；PWA 安全上下文实测 |
| **M6 干净复建/最终部署** | 从提交复建、独立端口常驻、重启/恢复、交叉验收、留服 | infra + owner | W01、W23–W28；`python3 check-handoff.py`；RUNNING.md/ZIP；旧服务前后对照；用户可访问 URL/账号领取方式 |

阶段依赖：
- M2 的身份/设备基础来自 M1；M2 的消息附件表在 `0002`，但真实 ACD 写入可在 M3 打开。
- M3 的 ACD 动态身份必须已在 M1 spike 通过；否则 Library 写入作者/撤权阻塞，先做 M3 的任务/文档读路径。
- M4 依赖 M2 Delivery 与 M3 Board；Coordinator 不绕开二者。
- M5 的 PWA 依赖 HTTPS/新 origin；未解决则只做本地安装验证并标 BLOCKED，不冒充 W22。
- M6 只重建新版，不动旧栈；保留卷/日志/worktree。

---

## 8. 风险、阻塞与需要确认

### 8.1 风险（按优先级）

| 风险 | 影响 | 缓解 | 阶段 |
|---|---|---|---|
| ACD 动态身份补丁 | 无真实作者/撤权，W15/W16/W18 失败 | M1 spike；独立 worktree/测试；静态模式保留；失败则 Library 写路径 BLOCKED，不伪造 | M1/M3 |
| Logto 组织级 API resource/M2M/refresh 交换 | W03/W10 全阻塞 | M1 用 1.46.0 实测；若组织级 API resource 不可用，改用 `urn:logto:organization:<id>` audience + scope；记录差异 | M1 |
| Logto webhook/撤权时限 | 组织撤权可能延迟 | webhook + 周期对账 + session 再验证；实测上限写入手册 | M1/M5 |
| DNS/TLS 新域名 | 外部 URL/PWA/W22/W27 阻塞 | 用户提供 `v2.<domain>`/`auth.v2.<domain>` 与证书；否则仅 SSH 隧道，明确 BLOCKED | M1/M6 |
| 第二台设备/另一台机器 | W07/W27 多设备证据不足 | 用户提供可达机器/NetBird；否则用两台独立浏览器/进程只能算部分 | M2/M6 |
| Peri-Swarm API/模型凭据 | W11 无法真实执行 | M1/M4 spike；新 settings/secret；真实模型；不允许固定文本替代 | M4 |
| MCP SDK 对 `2026-07-28` 的支持 | 工具/订阅/通知不可用 | M1 先做 `tools/list` + 订阅 spike；锁定 SDK 版本；必要时补 transport，不手写协议 | M1/M2 |
| Docker Hub/Go proxy | 重建失败 | `docker.1panel.live`、`goproxy.cn`；预拉镜像；记录 digest | M0/M6 |
| 端口冲突 | 启动失败/影响旧服务 | 18090/18081/18082/18083/18084；PG 不发布；启动前 `ss`/compose 检查 | M1 |
| 16 MiB ACD 上限 | 大附件失败 | 明确错误；产品确认是否接受；必要时在 ACD 独立 worktree 增能力，不在 WeBots 另建文件库 | M3 |
| 10k 消息/大群锁竞争 | 卡顿/超时 | 每房间行锁 + keyset 分页 + 索引；隔离实例压测；限制 invoke 目标数/群大小 | M2 |
| outbox/单进程 | 重启丢通知/扩展受限 | 事务 outbox + 租约 + 重扫；首版单进程；多实例前改 LISTEN/NOTIFY | M2 |
| 旧 settings 明文模型密钥 | 泄露风险 | V2 不复制；新 secret mount；日志脱敏；轮换旧密钥由用户决定 | M0/M4 |
| 旧服务误操作 | 生产中断 | 所有命令限定新 Compose 项目/路径；旧 systemd/旧库/旧域名只读；M6 前后对照 | 全程 |

### 8.2 必须先做（P0）

1. 用户批准本文的物理 schema（尤其 `0001`）与“不改旧库”边界。
2. 用户确认新域名/TLS 方案（app + auth），或明确接受“仅 SSH 隧道、PWA 后置”。
3. 用户批准 ACD v2.0.1 最小补丁（独立 worktree、单独提交、镜像）与动态身份方案。
4. 用户确认 Peri-Swarm 独立实例、模型 provider/凭据交付方式；确认可用模型。
5. 用户确认端口分配与 Docker/Go 镜像源。
6. 用户确认第二台设备/另一台机器的访问方式（NetBird/SSH）。
7. 用户确认 ACD 16 MiB 附件上限是否首版接受。
8. 用户确认“旧服务/旧库/旧域名/旧端口保持不动；V2 独立数据、独立权限、独立测试”的边界（已口头确认，需在验收记录中固化）。

### 8.3 可并行（P1）

- Logto compose/bootstrap 与 DB `0001` 可并行。
- ACD 补丁与 Logto/DB 可并行；但 Library UI 必须等 ACD spike。
- Web 壳可在 auth contract 稳定后并行。
- 10k 压测夹具、Playwright 框架、证据模板可在 M1 后并行准备。
- PWA 的 manifest/service worker 可先做本地 HTTP 开发，但 W22 必须 HTTPS 实测，不能提前宣布通过。

### 8.4 明确不做

- 不迁移旧 SQLite、不导入生产数据、不读取旧消息正文。
- 不修改旧 systemd/旧 Nginx vhost/旧域名/旧 SQLite/旧容器。
- 不在 WeBots 内重建文件库、Memory、Focus、群卡、任务卡、第二套秘书。
- 不把内部 mock/固定文本/短暂跑通当作验收。
- 不在日志/报告/ZIP 中放密码、token、真实消息或生产配置。

---

## 9. 引用（实际读过）

### 交接包

- `/tmp/webbots-v2-handoff/WeBots-V2/START-HERE.md`
- `01-system.md` §1–§7（工作模型、工程形态、身份边界、数据关系、Coordinator/Board、ACD、实施顺序）
- `02-network.md` §1–§7（数据归属、消息/派发、Delivery 状态机、设备/补读、可见性/撤权、Board/Coordinator 边界）
- `03-mcp.md` §1–§4（旧工具处置、17 工具、宿主/手动入口、验收）
- `04-product.md`（信息架构、实现顺序、旧功能裁决、Web/PWA 验收）
- `05-deploy.md` §1–§4（worktree、并行拓扑、常驻启动、运维交接）
- `06-acceptance.md`（W01–W28 验收矩阵、ZIP/证据要求）
- `07-acd.md` §1–§5（ACD v2.0.1 构建、动态身份、空间/附件、六个文件工具映射、验收）
- `acceptance.csv`（W01–W28 PENDING 基线）
- `mcp-map.csv`（143 个旧工具逐项去向；26 个 Memory 删除、17 个新入口）
- `reference/acd-v2.0.1-openapi.yaml`（space/entries/files/versions/search/shares/grants、/healthz、/readyz）

### 新工作区/旧代码（行为参考，不复制）

- `/Users/konghayao/code/ai/webots-next/CLAUDE.md`（架构/DB 审批/并发/UI 规则）
- `package.json`（旧脚本/依赖面）
- `src/domain/deliveries.ts`（投递/尝试/幂等/事件写入的行为参考）
- `src/domain/sync.ts`（scope/游标/历史边界/reset_required）
- `src/realtime/outbox.ts`（outbox 租约/fan-out/退避）
- `src/storage/schema/core.ts`（旧 actors/credentials/rooms 表，明确不复用）
- `src/focus/swarm-client.ts`（Peri-Swarm sessions/input/events/cancel 的旧客户端行为）
- `migrations/*.sql`（旧表名扫描；Focus/Memory/群卡/任务卡/凭据均不迁移）

### 目标机/依赖仓库（只读探测）

- `/opt/webots-next-deps/acd-origin/acd-next/cmd/acd/main.go`（`ACD_ACTORS_FILE` 静态认证）
- `/opt/webots-next-deps/acd-origin/acd-next/internal/acdauth/auth.go`（token→principal）
- `/opt/webots-next-deps/acd-origin/acd-next/core/schema.sql`（`acd.spaces/grants/versions.author`）
- `/opt/webots-next-deps/acd-origin/acd-next/deploy/acd/Dockerfile`、`deploy/acd/compose.yaml`、`deploy/acd/actors.example.json`
- `/opt/webots-next-deps/acd-origin/acd-next/internal/config/config.go`（旧 cmd/api OIDC/BFF 配置；不适用于 cmd/acd）
- `/opt/peri-swarm-deploy/docker-compose.focus.yml`（现有 Swarm 拓扑/环境变量名/健康检查；V2 不复用实例）
- `/etc/systemd/system/agent-network.service`、`/etc/nginx/sites-available/agent-network`、`webots-netbird-80`（旧服务保护基线）
- `/etc/letsencrypt/live/`（现有证书域名；无新域名证书）

### 外部文档（已核对）

- Logto organizations: `https://docs.logto.io/organizations/understand-how-organizations-work`
- Logto token validation: `https://docs.logto.io/authorization/validate-access-tokens`
- Logto organization management: `https://docs.logto.io/organizations/organization-management`
- Logto OSS get started: `https://docs.logto.io/logto-oss/get-started-with-oss`
