# WeBots V2 · 进度与恢复点

更新时间：2026-12-05
分支：`rewrite/webots-next` · 工作区：`/Users/konghayao/code/ai/webots-next`
基线：`4cd0269`（旧 main 未动）
旧服务：`https://webots.hpxing.com.cn` · systemd/8792 · 旧 SQLite 未动

## 已提交

| 提交 | 内容 |
|---|---|
| `4c1712c` | M1-01：Bun workspaces、server `/healthz` `/readyz`、contracts/kernel、最小 Web、Compose 骨架；22 tests |
| `c73142a` | M1-03/07：独立 `wbnext-m1` PostgreSQL 17 + Logto 1.46；OIDC discovery 200；数据卷重启保留 |
| `2b7d829` | M1-02：`0001` 13 表/59 约束/31 索引 + 迁移 runner；已在 V2 库验证 |
| `1b55854` | M1-03：Logto 管理员/M2M/WeBots API/组织/两 Agent app 的文档与无 secret bootstrap 脚本 |
| `592c205` | M1-04/06：Logto Web app、BFF 登录/组织切换、最小 Web、app 容器、真实 `/readyz`；17 项 Playwright |
| `aa869d8` | M1-05：Agent M2M JWT、两 Agent 身份投影、`/mcp` `network_me`、正负例与重启复验 |
| `36e637f` | M1 进度与恢复点（后续持续更新） |

## M1-04/05/06/08/09 已完成（工作区，未提交）

- Logto Traditional Web app `WeBots V2 Web`（id `53rpvjwigmbon1fczpmij`）、redirect/post-logout、`alwaysIssueRefreshToken`。
- `default` tenant 两个人类：`webots_demo`（Owner）与 `webots_demo_2`（Member）；管理员在 `admin` tenant，不能用于 end-user 登录。
- BFF：`/auth/login`、`/auth/callback`、`/auth/logout`、`/api/me`、`/api/projects`、`/api/org/switch`；`packages/identity`。
- 最小 Web：登录/加载/错误/首页/空项目/占位新建/退出，1440×900 与 390×844。
- app 镜像 `apps/server/Dockerfile`、Compose app profile、真实 `/readyz`。
- M1-05：Agent A/B 本地身份投影脚本、Logto 资源 token 验证、`/mcp` modern-only 与 `network_me`；真实 token 正负例、容器重启复验。
- M1-09：第二人类 `webots_demo_2` 经 Management API 创建并真实登录；两个小时 + 两个 Agent = 4 个不同本地 user_id；独立部署、错误组织/未登录/退出 401、重启/重建 session 保留、重复引导无副作用。
- 验证：typecheck、88 个单元测试、真实 Playwright 登录/回调/组织 token/退出、容器重启/重建 session 恢复、真实 Logto MCP 正负例、`git diff --check`。
- 详见 `docs/next/M1-04-bff.md`、`docs/next/M1-05-mcp.md`、`docs/next/M1-09-evidence.md`；验收行见 `docs/next/acceptance-m1.csv`。

## 目标机运行态（独立）

- Compose 项目：`wbnext-m1`；容器 `wbnext-m1-postgres-1`、`wbnext-m1-logto-1`、`wbnext-m1-app-1` healthy；spike 另有 `wbnext-m1-acd-1`（18082 回环，healthy）。
- 运行目录：`/opt/webots-next-runtime`（0700）；凭据文件 `logto-admin.env`、`logto-m2m.env`、`logto-agents.env`、`logto-web.env`、`logto-web-user.env`、`logto-web-user2.env`、`app-secrets.env`（0600 root），不进入仓库/报告/群。
- Postgres：库 `webots`（schema `webots`）、`logto`、`acd`；角色 `webots_app`、`logto`、`acd`；无宿主端口。
- Logto：`127.0.0.1:18081` OIDC，`127.0.0.1:18083` admin；issuer `http://127.0.0.1:18081/oidc`。
- 端口：app `127.0.0.1:18090` 已运行；18080 被 WeKnora 占用；旧 8792 未动。
- 构建上下文：`/opt/webots-next-runtime/repo`；镜像 `webots-next-app:dev`。
- 镜像：Logto `ghcr.io/logto-io/logto:1.46.0`，Postgres `postgres:17-alpine`，ACD 动态身份补丁 `webots-next-acd:4bf57b8-wb1`。

## M4-01 独立 Swarm 运行态（新，与 M1 栈分离）

- Compose 项目 `wbnext-m1-swarm`；容器 `wbnext-m1-swarm-{postgres,rivet-engine,rivet-init,peri-swarm,nginx}-1`。nginx `127.0.0.1:18084`，网关副本仅在 `127.0.0.1:18100-18199` 内由 Docker 分配；Postgres/Rivet 无宿主端口。
- 运行目录 `/opt/webots-next-runtime/swarm`（0700）；`swarm.env` 与 `settings.json` 均 0600（settings 属主 10001:10001），不进入仓库/报告。
- Postgres 16：`peri_session` + `peri_swarm_state`（6 张 `swarm_*` 表）；Rivet 3.1.1：pool/namespace `wbnext-m1-swarm`；machine-id `c8aad027-9719-4ce8-8ce7-b3e43bac05b9`（旧栈为 `e00bf9ae-…`）。
- 新卷 `wbnext-m1-swarm_swarm-*`；旧 `peri-swarm_*`、旧 8080/8112/5432、旧容器 ID/StartedAt/卷均未变。

## Logto 当前对象

详见 `docs/next/M1-logto-bootstrap.md`。摘要：

- 管理员用户 id `770upbas9pjz` 位于 `admin` tenant（凭据在运行目录）。
- Web app `WeBots V2 Web` id `53rpvjwigmbon1fczpmij`；default tenant 人类 `webots_demo`（Owner）与 `webots_demo_2`（Member）。
- Management API app `WeBots V2 Automation`（id `bj25c3ufsi7y75osbsp7b`）；`/api/organizations`、`/api/applications` 200。
- API resource `WeBots API`（id `06npvrbol3qoxhthlftr7`），indicator 占位 `https://v2.net.peri-code.dev/api`；6 scopes。
- 组织 `WeBots V2 Demo`（id `mbprd6p0bkvy`）。
- 人类角色 Owner/Admin/Member/Viewer（User 类型）；Agent 角色 `Agent`（MachineToMachine，6 scopes）。
- Agent app A/B 已加入组织并绑定 `Agent` 角色；token 的 aud/org/scope 已验证。

## 待办（M1 剩余）

1. ~~**M1-04** Logto Web app + BFF 登录/登出/组织切换/session~~：工作区完成，未提交。
2. ~~**M1-05** Agent M2M JWT 验证、统一调用上下文、`/mcp` 的 `network_me`；错误 audience/org/撤权拒绝~~：工作区完成，未提交；撤销语义见 `docs/next/M1-05-mcp.md`。
3. ~~**M1-06** 最小 Web 壳~~：工作区完成，未提交。
4. ~~**M1-07 剩余** app 镜像/Dockerfile、app 容器、`/readyz` 真实探测~~：工作区完成；Nginx/外部域名/TLS 仍待定。
5. ~~**M1-08** ACD v2.0.1 动态身份补丁 spike~~：PASS；ACD worktree commit `6617079`、镜像 `webots-next-acd:4bf57b8-wb1`；详见 `docs/next/M1-08-acd.md`。
6. ~~**M1-09** M1 证据包（W01/W03/W04/W25/W26 部分）~~：完成；第二人类与 4 个 user_id 已实测；详见 `docs/next/M1-09-evidence.md`、`docs/next/acceptance-m1.csv`。

## M1 结论

- **M1 部分通过**：独立栈、两个人类、两个 Agent、隔离、错误组织/未登录/退出 401、重启/重建 session 保留均已实测。
- W01、W25 为 PASS；W03、W04、W26 为 PARTIAL，原因是邀请/角色变更、托管/移交/禁用/恢复/归档、任务/文件授权、再次派活属于 M2+。
- 其余 W02/W05–W24/W27/W28 仍 PENDING，未执行、不宣称通过。
- 未提交、未推送、未部署旧服务；旧 8792、旧 systemd、旧 SQLite 未动。

## M3-03a · 项目 Space、文件表与六个文件工具（工作区，未提交）

- 状态：**PASS（本任务范围）**；详见 `docs/next/M3-03a-files.md`。
- 迁移：`0002_files.sql`（file_spaces/file_refs/file_shares）；`0006_file_refs_foreign_keys.sql` 补 message_attachments/tasks 外键（解决全新库 0002 早于 0003/0005 的顺序问题）。
- ACD：`adapters/acd` EdDSA 短期 JWT、用户/服务身份分离、超时对账、错误映射；只从目标机 `acd.env` 与只读私钥挂载读取凭据。
- 项目 Library：固定模板 Research/Decisions/Deliverables；只有 ACD space id + 全部 Grant 成功才 ready；request_key 重试不重复。
- 工具：`file_list/search/read/write/move/history` + HTTP 路由；`tools/list` 实际 6 file + 5 network + `network_me` = 12。
- 真实验收：真实 Logto A/B token、真实 ACD、PostgreSQL；作者/版本/固定版本、冲突、中文搜索、move、跨空间复制、下载票据撤销、跨项目与 Grant 撤销、ACD 停机/恢复重试全部通过。
- 验证：typecheck PASS；`bun run test` 107 pass/65 skip/0 fail；隔离 PostgreSQL 集成 Files 5、Network 18、Project 6、Board 12；app/ACD healthz/readyz 200；旧 8792 未动。
- 未提交、未推送、未部署旧服务；未 `down -v`。

## M3-04a · 项目、Board 与 My Tasks Web（工作区，未提交）

- 状态：**PASS（本任务范围）**；详见 `docs/next/M3-04a-project-board-web.md`。
- 路由：`/projects`、`/projects/:id`（Coordinator/Groups/Board/Library）、`/projects/:id/{board,activity,members,groups}`、`/tasks`、`/tasks/:id`；服务端只为这些深链接返回静态 SPA 壳。
- 项目：列表/搜索/最近访问、创建（名称、成员、项目群）、邀请链接接受、角色变更、移除；Coordinator/Library 明确占位。
- Board：五态分组与筛选、Task 创建/编辑、Todo 两层增删改、负责人/状态/进度、依赖增删与环拒绝、改派/完成/关闭/重开、revision 冲突保留输入；My Tasks 跨项目四类筛选共用 task_id；Activity 按权限隐藏来源。
- 真实验收：真实 Logto 两个人类、PostgreSQL；Playwright 28/28、0 控制台错误、15 张脱敏截图；1440/390 无横向溢出、390 Board 单列；M1/M2 回归通过。
- 验证：typecheck PASS；本地 `bun run test` 108 pass/65 skip/0 fail；目标机隔离测试库 Project 6、Board 12、Network 32、Files 5（共 55 pass/0 fail）；`build:web` PASS；app 重建/重启 healthz/readyz 200；旧 8792 未动。
- 未提交、未推送、未部署旧服务；未新增后端契约或迁移，未 `down -v`。

## M2-05 · 万条消息与故障验收（工作区，未提交）

- 结果：**PASS（本任务范围）**；真实验收细节见 `docs/next/M2-05-load-fault.md`。
- 隔离数据：一次性 PostgreSQL 容器 `webots_m205`，10,000 条合成消息（4 发送者、909 回复、894 mention、240 invoke、11 条约 4,028 字符中文长文）；未触碰 demo/主库/旧 8792。
- `network_read`：limit 50/200 读完全部 10k，0 重复、0 缺页、seq 连续；总耗时 392/142 ms，单页 p95 2.9/3.3 ms；长文 1,000 字符分 5 段完整。
- Web `/messages/<room>`：首屏只加载 30 条，`.message-row` 30、全页 576 DOM 节点、117 ms 到首条；older 每次 30 条约 106–114 ms，180 条时 2,378 节点；1440 与 390 均无横向溢出；切会话/长消息/离线重连均通过。
- 故障：app 重启后 25 条离线消息恰好补读一次（0 丢失/重复）；成员代次变化旧 cursor 返回 `RESET_REQUIRED`，重新快照后恢复；5,000 条慢读连续且水位稳定；长轮询 429 ms 唤醒；DB 容器短时停止返回 `UNAVAILABLE`，恢复后 head/messages 对账无丢失。
- 未执行/限制：未接真实 Logto（只用 discovery stub 与 seeded session）；未做 TCP 级断网；全页 DOM 576（30 条）按“消息节点 <300”达标，按“全页 DOM <300”不达标；`network_rooms` MCP 未输出摘要预览；DB 不可用为 HTTP 500 + `UNAVAILABLE` 而非 503。
- 证据：`evidence/m2-05/`（dataset/mcp/http/browser/fault/db-outage/summary/screenshots/raw）。
- 验证：`typecheck` 通过；无 DB 104 pass/36 skip；隔离 `webots_network_test` 136 pass/0 fail；`build:web` 通过；`/healthz`、`/readyz` 200；`git diff --check` 通过。
- 未提交、未推送、未部署；旧服务/旧库/主栈未动。

## M3-04b · Library 文件界面（工作区，未提交）

- 状态：**PASS（本任务范围）**；详见 `docs/next/M3-04b-library-web.md`。
- 路由：`/projects/:id/library` 支持固定模板树、面包屑、列表、中文/元数据搜索、分页、新建/上传、预览/下载、编辑冲突、历史/固定版本/恢复、移动/改名与临时分享。
- 后端：复用六个 Files HTTP/MCP 契约；新增一个最小 `POST .../files/:fileId/shares`（5 分钟 ACD 下载票据，无新表/迁移）；`file_read` 增加 `revision` 并修正作者显示名。
- 真实验收：真实 Logto 两个人、真实 ACD/PostgreSQL；Playwright **63/63**、0 未预期控制台错误、0 页面异常、13 张 1440/390 脱敏截图；ACD 停止/恢复重试通过；viewer 只读 403、不存在项目 404、模板外路径明确错误。
- 验证：typecheck 通过；`bun run test` 108 pass/65 skip/0 fail；`build:web` 通过；app `/healthz`、`/readyz` 200；ACD 健康；旧 8792 systemd active 未动；`git diff --check` 通过。
- 明确未做：Coordinator、Swarm、PWA、10k 文件压测、文件删除/复制/实时协同。未提交、未推送、未部署旧服务，未 `down -v`。

## M4-01 · 独立 Peri-Swarm 栈与真实 Multitask（工作区，未提交）

- 状态：**PASS（本任务范围；含已记录限制）**；详见 `docs/next/M4-01-swarm.md`。
- 栈：`deploy/next/swarm/` 独立 Compose 项目 `wbnext-m1-swarm`；Postgres 16 两库、Rivet 3.1.1、`peri-swarm:local`（revision `57826e18…`）、nginx；新卷/新网络/新 API key/Rivet token/机器 ID；入口 `127.0.0.1:18084`，副本 `18100-18199`。settings 仅复制 `config`（providers/profiles），省略旧 `mcpServers.emdash`。
- Rivet bootstrap：`init/rivet-init.py` 先幂等 `POST /namespaces {name}` 再 `PUT /pools/{pool}`；临时 probe namespace 验证新建路径，主 namespace 复跑返回 409 后继续 `pool ready`。
- 真实模型：`deepseek-v4-flash`，session `agent-m401-real-f3c5f9ff577a`，turn completed，输出 `{"probe":"m4-01","sum":95,"word":"ready"}`；usage input 6295/output 18。settings 收敛后再次调用 session `agent-m401-real-ebd161b858f3`，输出 `{"probe":"m4-01","sum":95,"word":"ok"}`。
- 两项并行：session `agent-m401-mt-2528b3e3b10b`，2 个不同 `Agent` call id、2 条子线程均 closed，结果 `A=391` / `B=899`；按 distinct call id + 子线程 + `subagent_stopped` receipt 判定无重复派发（items 投影可能重复同一 call id 的进行中/完成帧）。
- 断流：SSE 读 64 字节后客户端关闭；随后 session/turns/items 查询仍返回 idle/completed/14 items。
- 恢复：`force-recreate peri-swarm`、全栈 `docker compose restart`、以及 settings 收敛后再次 `force-recreate` 后，root ID、状态、item 数、子线程与结果保持；machine-id 不变；冷读出现 actor read-only restore。
- 隔离：旧 `peri-swarm` 容器 ID/StartedAt/8080/8112/5432/卷/`default` namespace/machine-id 均未变；未写旧库、未 stop/down 旧栈。
- 验证：`bun run typecheck` 通过；`bun run test` 108 pass/65 skip/0 fail；两侧 `config --quiet` 通过；`git diff --check` 通过；`/healthz` 200，容器健康，Rivet node `connected: true`。
- 限制：`agent.model` 不解析 `sonnet` alias，需用实际模型 ID；`environment.type=none` 关闭 builtin workspace MCP（无 Bash/Read/Write、无技能目录、`multitask` SKILL.md 未加载，本次用核心 `Agent` 并行 fork 复现派发语义）；`Agent.cwd` 不支持逐子线程重绑；无 peri-sandbox，未做文件型 Worker。证据：`evidence/m4-01/`。
- 未提交、未推送、未部署旧服务；未 `down -v`。

## M4-02a · per-session MCP spike 与 app ↔ Swarm 网络（工作区，未提交）

- 状态：**PASS（本任务范围；限制见文档）**；详见 `docs/next/M4-02a-spike.md`、`evidence/m4-02a/`。
- 网络：新建 external bridge `wbnext-next-shared`，只连接 `wbnext-m1-app-1`（别名 `app`）、`wbnext-m1-swarm-peri-swarm-1`（`swarm`，8080）、`wbnext-m1-swarm-nginx-1`（`swarm-nginx`，80）；旧 `peri-swarm` 未加入。`SWARM_URL=http://swarm:8080`；新增无凭据 `swarmProbe`，`/readyz` 的 swarm 为 ready。app→swarm 与 swarm→app `/healthz` 均 200。
- Spike：真实 Swarm session `m4-02a-a-31c23cb221be`（root `01a24555-a645-7fc3-b298-e08b8eb3dbef`）带 `agent.tools` MCP `http://app:18090/mcp` + `Authorization` header；真实模型经 `ToolSearch`/`ToolInvoke` 调用 `mcp__webots_v2__network_me`（call `call_00_UpBYzdVJCqRlpIoqhFgZ5370`），返回 A `user_id=e8232878-…`；app 日志 5×200、0 认证拒绝、无 token。
- 重启：`restart peri-swarm` 后同容器/同 machine-id，同 session 追加 input（202）再次调用 `network_me`，root 不变（14→20 items），A `user_id` 不变；无需 `sessions.update`。
- 隔离：Agent B session `m4-02a-b-75c720666801`（root `01a24557-…`）返回 B `user_id=84ebf2e2-…`，与 A 不同 session/root/身份。
- 观察：工具名为 `mcp__<server_label>__<tool>`；`allowed_tools` 未裁剪感知到的 server 工具列表，不能当授权；`resources/list` 等能力发现请求返回 404 但工具调用正常；Logto token TTL/轮换未覆盖。
- 验证：`bun run typecheck` PASS；`bun run test` 111 pass/65 skip/0 fail；两侧 `docker compose config --quiet` 通过；`git diff --check` 通过；`/healthz`、`/readyz`、Swarm `/healthz` 均 200。
- 未提交、未推送、未部署旧服务；未 `down -v`。

## M4-02i · Library ACD Grant 对账（工作区，未提交）

- 状态：**PASS（本任务范围）**；详见 `docs/next/M4-02i-grants.md`。
- 对账：`FileSpaceService.ensureProjectLibraryGrants(project_id)` 以 ACD Grant 为唯一权威，`GET/PUT/DELETE /v2/spaces/{space}/grants/{actor}` 做 desired-state diff；viewer→reader、其余→writer；撤销不在 desired 集的 `wb_<uuid>`，不碰 service owner；无新迁移/无 ACD 补丁。
- 触发：provisioning 先授权后 ready（ready 后再对账关闭竞态）、成员邀请接受/角色变更/移除提交后、Coordinator ensure/resume/revoke 后；新增 `DELETE /api/projects/:projectId/coordinator`。ACD 失败写 `file_spaces.last_error`，ready 状态不误改，下个文件调用或 library retry 惰性重试。
- Coordinator：真实 Swarm run 调用 `file_list/file_write/file_search`；另用真实 coordinator token 验证 `file_read/file_history/file_move`、固定 `file_ref_id`、`task_update.result_file_ref_id` 与 HTTP ref/task 回读。
- 真实验收：真实 ACD + PostgreSQL + app + Swarm；`scripts/m4-02i/verify.ts` 47/47 PASS，覆盖 ready 后加成员、移除、viewer 降级、binding revoke、跨项目拒绝、ACD 停机/恢复重试、重复对账幂等；ACD 停机时新项目保持 `error` 不误报 ready，恢复后仅 1 个 Space。
- 回归：`typecheck` PASS；`bun run test` 142 pass/113 skip/0 fail；目标机隔离 PG Files 10、Project 6、Board 15、Network 32、Coordinator 14、Representative 15、Task tools 5（97 pass/0 fail）；app/ACD `/healthz`、`/readyz` 200；`git diff --check` PASS。
- 未提交、未推送、未部署旧服务；旧 8792 systemd active、旧库未动；未 `down -v`；未改 `0001–0007`。

## M5-05/06/07 · 设置壳、Agent 生命周期与设备管理 UI（工作区，未提交）

- 状态：**PASS（本任务范围）**；详见 `docs/next/M5-05-07-settings-agents-devices.md`、`evidence/m5/m5-05-07/`。
- 路由：`/settings` 概览/健康/身份；`/settings/agents` 与 `:id` 配置、Manager、认领码、暂停/恢复、禁用/恢复、归档、移交取消/拒绝/接受、审计与 Agent 设备；`/settings/devices` 人类配对/活动/撤销与 Agent 设备选择/撤销；`/settings/organization` 只读组织/角色/scopes。
- 最小后端补齐：`GET /api/agents/people`、`GET /api/agents/transfers/incoming`、`GET /api/agents/:id/claim-codes`、`GET/DELETE /api/agents/:id/devices`；`DeviceService.listDevicesForUser`/`revokeDeviceForUser` 只经 Agent 域鉴权后使用；无新迁移，未改 `0001–0008`。
- 真实栈：app 18090、Logto 1.46（18081/18083）、PostgreSQL 17 `webots_m5_settings`；真实人类 A（Owner）/B（Member）与三个真实 Agent M2M 认领主体；ACD/Swarm 在本 UI 栈为 `not_configured`。
- 验收：Playwright **99/99 PASS**，22 张 1440/390 截图；0 未预期 console/page error。覆盖一次性认领码/配对码、三次真实 M2M 认领、手动设备撤销、禁用撤销设备与身份、暂停/恢复、恢复、移交取消/拒绝/接受、归档只读、403/404/409、离线、真实渲染异常 ErrorBoundary、390 无横向溢出、项目/Board/Coordinator/Messages smoke。
- 验证：`typecheck` PASS；`bun run test` 155 pass/174 skip/0 fail；agents 真实 PG 41 pass、network 真实 PG 32 pass；`build:web` PASS；app `/healthz`、`/readyz` 200；`git diff --check` PASS。
- 未提交、未推送、未部署；旧服务/旧库/旧端口 8792 未动；未 `down -v`；未改旧迁移；未实现 PWA/社交/附件/虚拟列表/旧清理；未调用 MCP/capability token。

## 下一步（M2 剩余 / M3 / M4）

1. **M4-02b**：`0007_coordinator.sql` 三表/唯一键/状态机、binding 并发幂等、本地能力 token mint/verify；M4-02a 已确认 per-session MCP header 与 app↔swarm 网络可用。随后 M4-02c 代表权限交集、M4-02d Task 5 工具、M4-02e run/controller/watch。注意工具名前缀与 `allowed_tools` 非授权边界。
2. 补 M2 的跨身份/双设备并发与真实 Logto 登录下的 10k 复验；若验收要求全页 DOM <300，另行做虚拟列表/保留窗口。
3. M3 Project/Board/ACD：项目创建/邀请、项目群、Board 两层/五状态/依赖/改派、ACD 真实 Library、版本/搜索/编辑/历史/交付、My Tasks；对应 W12–W17 与 W18 部分。
4. 统一授权继续覆盖任务/文件与组织/项目/群角色；补验 W03/W04/W18。
5. 让 Agent 可再次派活并保留 Coordinator 运行卡，补验 W26。

## 阻塞 / 需用户提供

- 最终 V2 域名/TLS（外部 URL、PWA、W27）；当前只能 SSH 隧道，Cookie 未设 Secure。
- 第二组织/邀请流程未接入；当前组织切换 UI 显示单组织说明，非成员组织返回 403（M2 实现）。
- 第二台设备/另一台机器的访问方式（W07/W27）。
- ACD 动态身份补丁的最终确认；ACD 16 MiB 原始文件上限是否接受。
- ~~Peri-Swarm 独立实例是否复用现有模型 provider 凭据~~：M4-01 已按受控复制验证（secret mount，不进仓库/群）；实际模型 ID `deepseek-v4-flash`，`sonnet` alias 不被 Swarm 解析。
- M4-02 需决定是否部署 peri-sandbox/workspace MCP；否则无文件型 Worker、无 `multitask` 技能面与逐子任务 cwd。
- API resource indicator 占位；域名确定后可能需重建 resource。

## 保护边界

- 不合并 `main`、不切流、不停旧服务、不导入旧库、不修改旧域名/旧 Nginx/旧 systemd。
- 旧服务基线：HEAD `4cd0269`，deployment `r1796370424411-30e44935`，SQLite `quick_check ok`。
- V2 验收 W01/W03/W04/W25/W26 已初验（W03/W04/W26 为 PARTIAL）；其余 PENDING；M1 部分通过，不得宣布整体完成。
