# WeBots V2 · M5/M6 收口规划（只读规划稿）

日期：2026-11-04
范围：`/Users/konghayao/code/ai/webots-next`（HEAD `b9326f4`，分支 `rewrite/webots-next`）
边界：本文件只做规划，不改代码、不部署、不删除、不输出 secret。

## 0. 结论摘要

1. M1–M4 已真实跑通的主干是：Logto 双人类/双 Agent、Network 消息与投递、Board、ACD Library、Coordinator + 真实 Swarm + 两 Worker 跨群。对应 W10/W12/W15/W25 可判 PASS（本任务范围），但 W11 仍缺“一个 Coordinator 需求产生两条并行任务”的端到端证据。
2. 当前最大缺口不是“再写一个功能”，而是三类收口：
   - **Agent 托管生命周期完全未实现**：`agent_managements` 只有 Coordinator 写入，Worker A/B 连 owner 行都没有；没有 claim code、委托、移交、暂停/禁用/恢复/归档、Agent 设备管理。
   - **W05 社交/群治理大部分未实现**：`contact_links`/`contact_blocks`/`room_invitations`/`room_join_requests` 只有表，没有服务/API/UI；转让、解散、置顶、撤回、拉黑、审批均缺。
   - **PWA、设置/错误态、设备页、旧实现清理未开始**：V2 Web 没有 `/settings`、`/contacts`、manifest、service worker；根目录仍有旧 `src/`、`client/`、旧 `migrations/`、旧 scripts/tests/public/reports/spec 和旧 README/CLAUDE。
3. **聊天附件不能复用现有 org workspace**：ACD Grant 是空间级；若全组织共用一个 workspace，所有成员会看到彼此附件。W06/W16 需要新增“每 Room 一个 workspace + 成员 Grant 对账”（或等价隔离），这是 schema/文件边界决策，必须在 M5 前确认。
4. **凭据撤销的正确做法是“换 Logto M2M app subject”，不是轮换 secret**：禁用/移交时撤销旧 `identity_bindings`，新 owner 用新的 M2M app（新 client_id）重新 claim；服务端拒绝复用任何已撤销的 subject。这样旧 token 即使未过期也无 active binding，不依赖 Management API 轮换 secret。代价是每次移交/恢复需要运维创建一个新的 Logto app。
5. PWA 可以在 `http://127.0.0.1`（浏览器认可的安全上下文）完成安装/更新/离线实测；但 W22/W27 的最终验收仍依赖域名/TLS/用户可达 URL。`check-handoff.py` 要求 W01–W28 全部 PASS，W27 为 BLOCKED 时最终 ZIP 必然检查失败。
6. W05/W06 附件/W21 虚拟列表属于 M2/M3 遗留，不在原 M5 字面范围，但它们是 W 门槛；本规划把它们作为 M5 的“遗留补缺”工作流，若不接受扩容，必须明确降级为 PARTIAL 并协商验收。
7. 建议 M5 分 15 个可独立验收的 assignment；M6 分 9 个。schema/迁移、Agent service、claim/transfer 必须串行；社交、附件、PWA、设置可并行；旧实现清理必须等新路径稳定后单独提交。
8. 最终 M6 建议用新的 `wbnext-m6` Compose 项目、新卷、新端口（app 18091、Logto 18085/18086、ACD 18087、Swarm 18088）做干净复建，保留 `wbnext-m1` 作为对照，旧 8792 全程只读。

## 1. 核对方法与事实基础

- 交接包逐条读了 `START-HERE.md`、`01-system.md`（§1–§7，重点 §6–§7）、`02-network.md`（§1–§7）、`03-mcp.md`（§1–§4）、`04-product.md`（管理/PWA、旧功能裁决）、`05-deploy.md`（§1–§4）、`06-acceptance.md`、`acceptance.csv`、`mcp-map.csv`、`check-handoff.py`。
- V2 逐项读了 `docs/next/PROGRESS.md`、`acceptance-m1.csv`、`M0-baseline.md`、`m0-m1-design.md`（§3–§8）、M1/M2/M3/M4 的实现文档与 `evidence/m4-02ef`、`m4-02g`、`m4-02h` 的原始 JSON。
- 代码以实际文件为准，不把文档中的“计划”当“已实现”。例如：`agent_managements` 只在 `packages/coordinator/src/bindings.ts` 插入 owner；`provision-agents.ts` 不创建 owner 行；`apps/web/src/App.tsx` 只有 projects/tasks/messages 三类路由。
- 状态判定标准：PASS = 验收行全部子项有实测证据；PARTIAL = 主干可用但至少一个必需子项缺证据/缺实现；PENDING = 未实现或未执行；BLOCKED = 受外部条件（域名/TLS、第二台机器、凭据）阻塞。

## 2. W01–W28 当前状态表

| ID | 状态 | 缺什么 | 现有证据 | 补的阶段 |
|---|---|---|---|---|
| W01 | PASS | 无；M6 需再次前后对照 | `evidence/m1/W01-boundary.txt` | M6 复核 |
| W02 | PENDING | 旧 `src/` 576 文件、`client/` 40、旧 `migrations/` 54、旧 `scripts/` 215、旧 `tests/` 72、`public/` 34、`reports/` 89、`spec/` 2 仍在；根 README/CLAUDE/drizzle/vite/playwright 配置仍是旧实现；无“功能裁决逐项证据” | 代码树扫描；`docs/next/M4-02-design.md` 只声明“M5 清理” | M5-14 |
| W03 | PARTIAL | 组织邀请/角色变更的端到端 UI 或受控 Management API 证据；admin tenant 与 default tenant 的边界未在验收中固化 | `evidence/m1/W03-logto-user2.txt`、`W03-human-login.json`、`W03-agent-network-me.json`；`docs/next/M1-04-bff.md` | M5-07 + M6 |
| W04 | PARTIAL | Worker A/B 没有 active owner；无 claim code、委托、移交、暂停/禁用/恢复/归档；无 Agent 设备页；历史作者保留未实测；管理关系不继承私聊未实测 | `evidence/m1/W04-local-identities.txt`；`packages/coordinator/src/bindings.ts` 仅 Coordinator 写 owner | M5-01..05 |
| W05 | PENDING | 联系人、拉黑、群邀请、审批、群主转让、离开、解散、置顶、撤回均无服务/API/UI；只有 direct/group 创建、成员增删、`readable_from_seq` 历史边界 | `packages/db/src/sql/0003_network_core.sql` 有表；`room-service.ts` 无对应方法；无证据 | M5-09 |
| W06 | PARTIAL | 聊天附件完全未实现；发送超时对账/重试已有 Web/SDK 幂等键；同名消歧靠 MemberPicker 的 short id，未做同名实测 | `evidence/m2-04b/result.json`；`evidence/m2-05/`；`Composer.tsx` | M5-09/10 + M6 |
| W07 | PENDING（第二台机器 BLOCKED） | 无设备管理页；无真实两台机器；设备 API 已有配对/列表/撤销/连接 | `packages/network/src/device-service.ts`；`apps/server/src/http/routes/network.ts`；无 UI/证据 | M5-06 + M6-05（第二台机器） |
| W08 | PARTIAL | 并发 claim、`CLAIM_CONFLICT`、lease 过期接管、旧 attempt `STALE_ATTEMPT` 已测；显式取消、同一 Worker 两设备真实竞争、断电容灾未完整 | `evidence/m4-02g/verify.json`（PASS，含 B 被 kill 后 attempt 2 接管） | M5-03/06 + M6 |
| W09 | PARTIAL | 游标失效/丢事件/离线补读已有；退群重入、跨身份切换、权限变化后的重放未与 W05 一起测 | `evidence/m2-05/fault-reset.json`、`fault-catchup.json`、`fault-slow.json` | M5-09/11 + M6 |
| W10 | PASS | 并发唯一、跨项目隔离、重启不重复、双 human 各自 binding 已测 | `evidence/m4-02ef/verify.json`（25/25）、`evidence/m4-02h/result.json`、`packages/coordinator/src/coordinator.integration.test.ts`（10 并发） | M6 复核 |
| W11 | PARTIAL | 真实模型、两 Worker 跨群、取消、重启恢复均有；但“一个 Coordinator 需求产生两条并行 Task”未在一次真实 run 中完成；Multitask 是否接受核心 Agent fork 未确认；Coordinator 文件 ref 的 UI 在 M4-02h 时因 grant 缺口未验，M4-02i 只修了后端 | `evidence/m4-01/`、`evidence/m4-02g/verify.json`、`evidence/m4-02ef/verify.json`；`docs/next/M4-02h/README.md` 的 file gap | M6-05；必要时 M5 小改 |
| W12 | PASS | 两层 Task→Todo、五状态、依赖环、改派、阻塞、重开、revision 冲突、结果/Activity 已测 | `evidence/m3-04a/result.json`；`packages/board/src/*.integration.test.ts`；`evidence/m4-02i`（result_file_ref） | M6 复核 |
| W13 | PARTIAL | 无“个人隐藏”数据/API/UI；My Tasks/群筛选/Board 同一 Task 已有；“Delivery 完成不误结项”未单独断言 | `evidence/m3-04a/result.json`；`BoardView.tsx` 的 roomFilter；无 hide | M5-01/09 + M6 |
| W14 | PARTIAL | `coordinator_watches` 只有只读展示，无启用/停用 API/UI；私聊不外泄、重复观察不重复建卡/开板无实测证据；跨 binding 去重未做 | `evidence/m4-02h/result.json`；`CoordinatorView.tsx` 明确写“只读、不提供假开关” | M5-05b + M6 |
| W15 | PASS | 真实 ACD Space/模板/建空间重试/中文文件名与正文/目录树/下载/模板外拒绝已测 | `evidence/m3-03a/`、`evidence/m3-04b/result.json`、`docs/next/M4-02i-grants.md` | M6 复核 |
| W16 | PARTIAL | 普通聊天附件/room workspace 未实现；固定版本跨空间复制已有；源过期后固定交付仍可读未实测；分享撤销已测 | `evidence/m3-03a/`、`evidence/m3-04b/result.json` | M5-10 + M6 |
| W17 | PARTIAL | 两个人类冲突/合并、viewer 只读、历史固定版本已测；两人 + Agent 同一文档、旧版本哈希一致未完整 | `evidence/m3-04b/result.json`、`evidence/m4-02i-grants.md` | M6-05 |
| W18 | PARTIAL | 组织/项目/群/任务/文件逐次校验已有；组织角色撤销到生效的时间未测；无周期身份对账；PWA/浏览器缓存隔离未验 | `evidence/m3-04a/`、`evidence/m4-02i-grants.md`、`packages/*/access.ts` | M5-07b/08 + M6 |
| W19 | PARTIAL | 17/20/11 工具数已测；143 个旧工具的逐项去向文档/负例调用未形成证据；Memory 26 消失只做了代码扫描声明 | `evidence/m4-02g/verify.json`；`mcp-map.csv` 143 行 | M5-12/14 |
| W20 | PARTIAL | 自动宿主（Worker）与 `/mcp/manual` 通用客户端已完成真实任务；8 类提示 × 5 轮、工具开销/token 对比、失败修复复验未做 | `evidence/m4-02g/verify.json`；`apps/worker/`；`scripts/m4-02g/verify.ts` | M5-12 + M6 |
| W21 | PARTIAL | 消息/项目/Board/Library/Coordinator 有桌面/移动截图；设置、设备、Agent、联系人、PWA 安装无；万条只测到 180 条滚动，未做虚拟列表/全量 10k 交互 | `evidence/m2-05/`、`m3-04a/`、`m3-04b/`、`m4-02h/screenshots/` | M5-05..11 + M6 |
| W22 | PENDING（最终 HTTPS BLOCKED） | 无 manifest、service worker、安装/更新/离线/退出；无新 origin 缓存隔离；最终域名/TLS 未定 | 无 | M5-08 + M6 |
| W23 | PARTIAL | DB 短时不可用、ACD 停机/恢复已有；模型断连、事件断连的完整矩阵未做；DB 错误当前是 500 而非 503 | `evidence/m2-05/db-outage.json`、`evidence/m3-03a/`、`docs/next/M4-02i-grants.md` | M5-13 + M6 |
| W24 | PENDING | 无 `db:migrate` 入口（迁移只在测试/一次性命令里跑）；无全新卷复建、镜像 digest、无本机隐式依赖验收 | `packages/db/src/migrate.ts` 有 runner，但根脚本/Compose 未接 | M5-01 + M6-02 |
| W25 | PASS | 独立 Compose/卷/库/凭据/端口，旧 8792 未动，镜像/绑定已记录 | `evidence/m1/W25-deployment.txt`、`checks.txt` | M6-03 复核 |
| W26 | PARTIAL | app 重启/重建/session 保留、重复 bootstrap 无副作用已测；最终“关闭终端→新会话登录→再次派活→留服”未做 | `evidence/m1/W26-*`、`evidence/m4-02ef`（重启恢复） | M6-06 |
| W27 | BLOCKED | 无用户可访问 URL/TLS；账号领取方式未定；PWA 不能最终验收 | 无 | M6 域名/隧道决策 |
| W28 | PENDING | 无最终 RUNNING.md/ZIP/旧服务前后对照/只停新版命令 | 只有 W01/W25 的局部基线 | M6-07/08 |

> 说明：W10/W12/W15/W25 的 PASS 是“本任务范围”已有真实证据；M6 仍要在最终栈复跑，不能拿 M1–M4 的旧环境直接代替最终验收。

## 3. 关键缺口（按主题）

### 3.1 Agent 托管生命周期

- 现状：`agent_managements` 表存在（`0001`），但只有 `packages/coordinator/src/bindings.ts` 在创建 Coordinator 时插入 owner；`apps/server/src/cli/provision-agents.ts` 创建 Agent A/B 时不写 owner。因此 W04 的“托管”对 Worker 实际不成立。
- 缺：
  - 一次性 claim code（只存摘要、单次、过期、可取消、失败计数）。
  - 认领：Agent 主机同时出示 Logto M2M token + claim code，服务端绑定新 subject + device；旧 subject 不得复用。
  - 配置：`agent_profiles.capabilities/runtime_ref` 的可编辑 API/UI（不存 prompt/记忆）。
  - 委托管理：owner 授予 manager；manager 可配置/发 claim code/看设备，但不能移交/禁用/归档，也不能读私聊/项目/文件。
  - 移交：当前 owner 发起、目标人类接受；事务内改 owner、撤销旧委托、撤销设备/连接、取消 open delivery、撤销旧 M2M binding、要求新 subject 重新 claim。
  - 暂停：不接新 task_assignment，但保留身份/设备；现有 `users.status` 没有 paused，需要 `agent_profiles.suspended_at` 或等价字段。
  - 禁用：`users.status='disabled'` + 撤销设备/连接/binding + 取消 delivery；恢复需要新 subject 重新 claim；旧 token 不恢复。
  - 归档：`users.status='archived'`，终态，不可登录/不可选，历史作者保留。
  - 历史作者：不删 `users` 行；消息/任务/文件 author_user_id 不变。
- 证据缺口：没有 claim/transfer/disable 的任何真实记录；没有“管理关系不继承私聊”的负例。

### 3.2 设备与多端

- 现有：`devices`、`device_bindings`、`device_pairing_codes`、`connections`、`DeviceService` 的 create/confirm/cancel/list/get/revoke/open/close/heartbeat；SDK `ensureDevice` 对任何身份都走“自己生成 pairing code 再自己 confirm”。
- 缺：
  - 人类设备页：配对码生成/确认/取消/过期、设备列表、最近活动、逐端撤销、当前设备标记。
  - Agent 设备页：owner/manager 可列出/撤销 Agent 的设备；不能通过“调用者自己的设备列表”绕过管理权。
  - Agent 认领不能沿用 SDK 的自配对，否则任何持有 Agent token 的人都能自绑设备；必须改为 claim code。
  - 真实第二台机器（W07）未完成；可先用开发机 + SSH 隧道作为第二台设备，需确认允许。

### 3.3 社交/群治理（W05 遗留）

- 表已存在：`contact_links`、`contact_blocks`、`room_invitations`、`room_join_requests`；`rooms.status='dissolved'`、`messages.recalled_at/tombstone` 列已存在。
- 缺服务/API/UI：联系人增删/拉黑、群邀请/审批、群主转让、离开、解散、置顶、撤回；`room_pins` 表也没有。
- 缺测试：非项目私聊、邀请后历史边界（`readable_from_seq`）、退群重入、拉黑后 direct 发送拒绝、转让后旧 owner 权限消失、解散后订阅/投递失效。

### 3.4 消息附件与 W16

- `message_attachments` 表存在，`file_refs`/`file_spaces` 有 `purpose='workspace'`，但代码没有 workspace provisioning；`file_spaces_organization_workspace_key` 只允许每组织一个 workspace。
- 关键发现：ACD Grant 是**空间级**（`/v2/spaces/{space}/grants/{actor}`）。若全组织一个 workspace，所有被 Grant 的成员会看到彼此附件。W06/W16 必须选择：
  - **推荐**：每 Room 一个 workspace（`file_spaces.room_id`，唯一 `(room_id)`），按 active room membership 对账 Grant；成员移除即撤 Grant；项目 Library 仍是独立 space。
  - 备选：每人一个 workspace，发送时复制到共享位置；但“群附件跟随成员资格”更难做，且 direct/group 体验差。
- 需要新增：room workspace 初始化/重试、上传、`attachment_ref_ids` 校验、消息事务写入 `message_attachments`、ACD Grant 对账、16 MiB 明确错误、UI 附件选择/下载。
- W16 的“源过期后固定交付仍可读”需要把 room workspace 的固定版本复制到项目 Library `Deliverables`，再让源 workspace 过期/删除；仅测“源文件更新后固定版本可读”不够。

### 3.5 PWA / 设置 / 错误态

- 无 `manifest.webmanifest`、无 service worker、无安装/更新/离线 UI；`index.html` 没有 manifest/theme/icon。
- 无 `/settings`、`/settings/devices`、`/settings/agents`、`/contacts` 路由；`web.ts` 只返回 `/`、`/messages*`、`/projects*`、`/tasks*` 静态壳。
- 无全局 ErrorBoundary；`App` 只有 loading/error screen；无 `offline` 事件提示；静态资源无 cache-control。
- PWA 边界：只缓存静态壳/静态资源，不缓存 `/api/*`、`/auth/*`、`/mcp*`、`/files/*`；cache 名含 origin + build id；logout 清 cache；旧站/新站不同 origin。
- 最终 W22 需要安全上下文；`127.0.0.1` 可做本地实测，但最终用户 URL/TLS 未定。

### 3.6 旧实现清理

- 旧目录/文件仍在工作树，`tsconfig`/workspaces/Dockerfile 虽只引用新目录，但 W02 要求“新分支只有一套活动实现”，且旧文档/配置会误导后续维护者。
- 删除前必须先把 V2 脚本迁出旧 `scripts/`，否则会误删 `logto-bootstrap.mjs`、`logto-web-bootstrap.mjs`、`m2-05`、`m3-03a`、`m4-02a`、`m4-02ef`、`m4-02g`、`m4-02i`。
- 旧 `src/` 里有旧 claim/lifecycle 行为参考（`src/domain/agent-lifecycle.ts`、`migrations/0012_identity_management_devices.sql`），删除前记录行为差异（旧 token 模型 vs V2 Logto M2M）。
- `evidence/` 必须保留；旧实现删除要在单独 commit，并在 `docs/next/W02-cleanup.md` 记录删除文件数、保留清单、扫描命令、commit SHA。

## 4. M5 任务拆解

### 4.1 Assignment 总表

| ID | 可独立验收结果 | 写 owner | 入口/文件 | 直接前置 | 本地检查/证据 | W |
|---|---|---|---|---|---|---|
| M5-01 | `0008` Agent 管理 schema + `db:migrate` 入口；全新库 0001–0008 可重复迁移 | db owner | `packages/db/src/sql/0008_agent_management.sql`、`packages/db/src/migrate.test.ts`、`apps/server/src/cli/migrate.ts`、`package.json` | 无 | 全新 PG 跑两次；8 行 `schema_migrations`；约束/唯一键负例；`evidence/m5/m5-01/` | W04/W24 |
| M5-02 | `packages/agents` 服务：list/get/create/configure/delegate/disable/restore/archive；Worker A/B 回填 owner | agents owner | `packages/agents/src/*`、`apps/server/src/main.ts`、`apps/server/src/cli/provision-agents.ts`、`packages/coordinator` 只读接口 | M5-01 | 隔离 PG 集成：owner/manager、非管理者 403、disabled 立即拒绝、archive 终态、作者保留；`evidence/m5/m5-02/` | W04/W18 |
| M5-03 | Claim code + Agent 设备认领；SDK/Worker 用 claim code，不再自配对 | agents + network owner | `packages/agents/src/claim.ts`、`packages/network/src/device-service.ts`、`packages/sdk/src/client.ts`、`apps/worker/src/{config,main}.ts`、`apps/server/src/http/routes/agents.ts` | M5-02 | 单次/过期/错 Agent/复用 subject 拒绝；新 device 可连接；旧 device 401；Worker A 用 claim code 上线；`evidence/m5/m5-03/` | W04/W07/W08 |
| M5-04 | 双向移交 + 暂停/禁用/恢复/归档的清理语义 | agents owner | `packages/agents/src/transfer.ts`、`service.ts`、`apps/server/src/http/routes/agents.ts`、`main.ts` | M5-02/03 | 旧 owner 403、旧 device 401、旧 token 401、旧 delivery cancelled、历史 author 不变、新 subject 重新 claim；`evidence/m5/m5-04/` | W04/W08/W18 |
| M5-05 | `/settings/agents` 与 `/settings/agents/:id`：创建/配置/claim code/委托/移交/暂停/禁用/恢复/归档/审计 | web owner | `apps/web/src/settings/AgentsPage.tsx`、`AgentDetailPage.tsx`、`lib/agent-api.ts`、`agent-rules.ts`、`agents.css`、`App.tsx`、`AppHeader.tsx`、`http/routes/web.ts` | M5-02/03/04 | Playwright 1440/390；空/加载/403/404/409/503；code 只显示一次；无假按钮；截图；`evidence/m5/m5-05/` | W04/W21 |
| M5-05b | Coordinator watch 启用/停用 API + UI；私聊不外泄/重复观察去重证据 | coordinator + web | `packages/coordinator/src/watches.ts`、`controller.ts`、`apps/server/src/http/routes/coordinator.ts`、`CoordinatorView.tsx` | M5-05 可并行 | 开关立即生效；关闭后不再 run；同 request_key 只 1 run/1 task；私聊唯一串不出现在群/Task/Activity；`evidence/m5/m5-05b/` | W14 |
| M5-06 | `/settings/devices`：配对/列表/最近活动/撤销；Agent 设备管理 | web + network | `apps/web/src/settings/DevicesPage.tsx`、`lib/device-api.ts`、`App.tsx`、`http/routes/network.ts`（如需 agent 设备端点） | 现有 device API；M5-03 可并行 | 生成/确认/取消/过期；两浏览器上下文；撤销后 stream 断开/401；Agent 设备 owner 可见、非 owner 404；截图；`evidence/m5/m5-06/` | W07/W08/W21 |
| M5-07 | `/settings` 设置壳：资料、组织/角色、切换、Logto 管理入口、PWA 安装入口、版本/健康 | web | `apps/web/src/settings/SettingsPage.tsx`、`components/ErrorBoundary.tsx`、`OfflineBanner.tsx`、`App.tsx`、`AppHeader.tsx`、`web.ts` | 无 | 1440/390；空/错误/重试；ErrorBoundary 捕获页面异常；404；离线提示；截图；`evidence/m5/m5-07/` | W03/W21/W23 |
| M5-07b | 组织成员/角色对账：60s 周期或登录后刷新；撤销到生效时间可测 | identity owner | `apps/server/src/auth/service.ts`、`store.ts`、`packages/identity/src/logto.ts`、`main.ts` | M5-07 | 角色/成员撤销后 ≤60s 本地拒绝；session 撤销；测量记录；`evidence/m5/m5-07b/` | W03/W18 |
| M5-08 | PWA：manifest/SW/install/update/offline/logout 清缓存；静态资源 header | web + server | `apps/web/public/manifest.webmanifest`、`sw.js`/build plugin、icons、`src/pwa/register.ts`、`InstallPrompt.tsx`、`index.html`、`vite.config.ts`、`http/routes/web.ts`、`app.ts` | M5-07 | `127.0.0.1` 安全上下文安装；standalone 启动/回调；新 build 更新提示；离线壳；退出清 cache；18090/18091 origin 隔离；截图；`evidence/m5/m5-08/` | W22/W21/W23 |
| M5-09 | W05 社交/群治理：联系人/拉黑/邀请/审批/转让/离开/解散/置顶/撤回 | network owner | `packages/network/src/contact-service.ts`、`room-service.ts`、`message-service.ts`、`contracts.ts`、`views.ts`、`apps/server/src/http/routes/network.ts`、`apps/web/src/contacts/*`、`projects/GroupsView.tsx`、`messages/*`、`0009_social.sql` | M5-01（仅 pins/hides 表） | 每项 W05 子项两人类 + Agent 实测；邀请后历史边界；拉黑拒绝；转让/解散/撤回/置顶；截图；`evidence/m5/m5-09/` | W05/W06/W09/W13 |
| M5-10 | Room workspace + 消息附件：上传、引用、成员 Grant、16 MiB、固定版本复制 | files + network owner | `packages/files/src/space-service.ts`、`service.ts`、`contracts.ts`、`apps/server/src/http/routes/files.ts`、`packages/network/src/message-service.ts`、`contracts.ts`、`views.ts`、`apps/web/src/messages/Composer.tsx`、`lib/network-api.ts`、`0009_social.sql`（room_id） | M5-01；与 M5-09 共享 message-service，需串行或同 owner | 普通附件不进 Library；room 成员可读、移除后 404；源复制到 Library 固定版本后过期仍可读；撤销分享 404；17 MiB 明确错误；`evidence/m5/m5-10/` | W06/W16/W18 |
| M5-11 | 万条消息窗口化/虚拟列表；滚动/搜索/切换/重连测量 | web owner | `apps/web/src/messages/MessageList.tsx`、`merge.ts`、`messages-chat.css`、`scripts/m5/m2-05` 复用 | M5-10（消息形状）可并行 | 10k 数据集；DOM 保留窗口；新消息不抢滚动；搜索定位；切会话/重连；p95；`evidence/m5/m5-11/` | W21/W09 |
| M5-12 | W19/W20：143 工具映射、17/20/11 负例、8 类提示 × 5 轮、token 开销、失败复验 | acceptance owner | `docs/next/W19-mcp-catalog.md`、`scripts/m5/mcp-catalog.ts`、`scripts/m5/w20-client.ts`、`evidence/m5/m5-12/` | MCP 目录稳定；W11 真实模型可用 | 17/20/11 快照；Memory/Focus 负例无副作用；143 行映射；真实模型 8×5；tiktoken 同编码对比；失败修复复验；`evidence/m5/m5-12/` | W19/W20 |
| M5-13 | W23 故障矩阵：DB/ACD/模型/事件断连；错误码与重试 | server + acceptance | `apps/server/src/app.ts`（DB 错误→503）、`readiness.ts`、`scripts/m5/faults.ts` | M5-10/12 可并行 | 隔离夹具；DB 503、ACD 降级、模型 unknown/retry、事件断连重放；无静默丢失；`evidence/m5/m5-13/` | W23 |
| M5-14 | 旧实现清理 + 文档/部署修正 + 功能裁决表 | cleanup owner | `docs/next/W02-cleanup.md`、`scripts/m5/scan-legacy.ts`、`scripts/next/*`、根 `README.md`、`CLAUDE.md`、`deploy/next/{README.md,.env.example}`、`.dockerignore`、删除旧目录 | 所有新路径稳定（M5-01..13 后） | 扫描 0 旧 import/旧表/旧工具；Docker build；`typecheck`/`test`；旧服务未动；删除 commit；`evidence/m5/m5-14/` | W02/W19/W24 |
| M5-15 | M5 证据/验收表收口（只填实际 PASS/PARTIAL，不虚报） | acceptance owner | `docs/next/acceptance-m5.csv`、`docs/next/M5-*.md`、`evidence/m5/README.md` | M5-01..14 | 每行 command/observed/evidence；PASS 有实测；PARTIAL/BLOCKED 写原因；`check-handoff.py` 此时不应全 PASS，不得伪造 | W01–W28 |

### 4.2 最小 schema/API/UI

**Schema（`0008_agent_management.sql`）**
- `agent_claim_codes`：`id`、`agent_user_id`、`code_hash`（唯一，域分隔 SHA-256 摘要）、`created_by`、`created_at`、`expires_at`、`claimed_at`、`cancelled_at`、`attempts`、`max_attempts`；`expires_at > created_at`；`claimed_at`/`cancelled_at` 互斥；一个 Agent 同时只有一个 pending code 的部分唯一索引。
- `agent_transfer_requests`：`id`、`agent_user_id`、`from_manager_user_id`、`to_manager_user_id`、`status`（pending/accepted/rejected/cancelled/expired）、`created_at`、`expires_at`、`responded_at`、`responded_by`；`from <> to`；一个 Agent 一个 pending 的部分唯一索引。
- `ALTER TABLE agent_profiles ADD COLUMN suspended_at timestamptz, suspended_reason text`（暂停与禁用分离；暂停不撤身份/设备，只阻止新 task_assignment）。
- 不新增 `agent_runs`：Worker 模型会话在外部 Swarm；生命周期只撤销 WeBots 可见的 delivery/connection/coordinator binding，并在 audit 记录 `runtime_ref` 失效。

**Schema（`0009_social.sql`）**
- `room_pins(room_id, message_id, pinned_by, created_at)`，PK `(room_id,message_id)`，FK `(room_id,message_id) → messages(room_id,id)`。
- `task_personal_hides(user_id, task_id, hidden_at)`，PK `(user_id,task_id)`，FK task；只影响 My Tasks。
- 若采用 room workspace：`ALTER TABLE file_spaces ADD COLUMN room_id uuid`，删除 `file_spaces_organization_workspace_key`，新增 `UNIQUE (room_id) WHERE purpose='workspace'`，并调整 `file_spaces_project_purpose_check`（library ⇔ project_id，workspace ⇔ room_id）。

**API（人类 session，除 claim confirm 外）**
- `GET /api/agents`、`POST /api/agents`、`GET/PATCH /api/agents/:id`。
- `POST /api/agents/:id/claim-codes`、`DELETE /api/agents/:id/claim-codes/:codeId`。
- `POST /api/agents/:id/delegations`、`DELETE /api/agents/:id/delegations/:managerId`。
- `POST /api/agents/:id/transfers`、`POST /api/agents/:id/transfers/:transferId/{accept,reject,cancel}`。
- `POST /api/agents/:id/{pause,resume,disable,restore,archive}`。
- `GET /api/agents/:id/devices`、`DELETE /api/agents/:id/devices/:deviceId`。
- `GET /api/agents/:id/audit`。
- `POST /api/agent-claims/confirm`：**Agent bearer + claim code**，独立认证中间件，只验证 Logto 签名/aud/org/scope，不要求 active binding；事务内绑定新 subject + device；拒绝已撤销 subject 复用。
- `POST /api/network/deliveries/:deliveryId/cancel`（有权限的 origin owner/recipient），W08。
- 社交：`/api/network/contacts`、`/api/network/blocks`、`/api/network/rooms/:id/invitations`、`/join-requests`、`/transfer`、`/dissolve`、`/pins`、`/messages/:id/recall`。
- 文件：`POST /api/files/rooms/:roomId/writes`、`GET /api/files/rooms/:roomId/entries`（或等价 room workspace 端点）。

**UI**
- 新路由：`/settings`、`/settings/devices`、`/settings/agents`、`/settings/agents/:id`、`/contacts`；`web.ts` 只返回静态 SPA 壳，权限仍在 API。
- 导航：`AppHeader` 增加“联系人”“设置”；桌面/移动都可见；移动端设置页单列。
- 组件：`ErrorBoundary`、`OfflineBanner`、`InstallPrompt`、`ClaimCodeDialog`（只显示一次）、`TransferDialog`、`DevicePairingDialog`、`DangerConfirm`。
- 错误态：403/404 不泄露对象存在性；409 提示重读；503 重试；空态/加载态/重复点击禁用。

### 4.3 Claim/移交的关键规则（必须写进实现与测试）

1. 一个 Agent 同时只有一个 active owner（已有部分唯一索引）；manager 可多个。
2. 管理关系**不**授予消息/项目/文件读取；Agent 设备列表只返回设备元数据，不返回消息。
3. Claim code 只存摘要；明文只在创建响应出现一次；不写日志/审计/幂等结果。
4. Claim confirm 必须同时满足：有效 Logto token（签名/iss/aud/org/scope）、未过期未使用的 code、Agent active、code 属于该 Agent、subject 未绑定到其他 active user、该 subject 未在“已撤销 binding”中复用。
5. 移交/禁用时撤销旧 `m2m_app` binding；新 owner/恢复必须使用**新的 Logto app subject**（新 client_id），服务端拒绝复用旧 subject。这样不依赖 Management API 轮换 secret，也能让旧 token 立即失效。
6. 移交接受事务：撤销旧 owner/manager → 插入新 owner → 撤销设备/连接 → 取消 open delivery → 撤销旧 binding → 记录 audit；`users.id` 不变，历史作者保留。
7. 暂停：`suspended_at` 非空时，`task_assignment` 不创建新 delivery，返回明确 `AGENT_UNAVAILABLE`；已 claimed 的 delivery 必须由宿主 finish/fail；resume 清除 `suspended_at`。
8. 禁用/归档：`users.status` 分别 `disabled`/`archived`；所有认证路径（MCP/HTTP/device）逐次检查；`archived` 终态。

## 5. M6 部署/验收清单

### 5.1 部署拓扑（建议）

| 组件 | 建议 | 隔离验收 |
|---|---|---|
| Compose 项目 | `wbnext-m6`（保留 `wbnext-m1` 对照） | 独立网络/卷/容器/凭据；不碰旧 8792/systemd/旧 SQLite |
| app | `127.0.0.1:18091` | 真实登录、MCP、Web、PWA 同源 |
| Logto | `127.0.0.1:18085`，admin `18086` | 新 issuer/redirect/resource；default tenant 组织/用户/Agent app 重新 bootstrap |
| ACD | `127.0.0.1:18087` | 新库/卷/签名 key；固定模板、Grant、下载 |
| Swarm | nginx `127.0.0.1:18088`，副本 `18100-18199` | 新 namespace/pool/machine-id/卷；真实模型 |
| PostgreSQL | 无宿主端口 | `webots`/`logto`/`acd` 三库三角色；新卷 |
| Worker | `worker-a`、`worker-a2`（同 Agent 第二设备）、`worker-b` | restart unless-stopped；state 卷；关闭终端仍接单 |

如用户不接受新端口/新 Logto，可改为“停 `wbnext-m1` 后同端口重建”，但必须保留旧卷/证据，且 W24 的“全新卷”只能用一次性夹具证明。

### 5.2 M6 assignment

| ID | 结果 | 前置 | 检查/证据 |
|---|---|---|---|
| M6-01 | 冻结最终 SHA，记录旧服务/旧仓库/W25 基线 | M5-15 | `git rev-parse`；旧 `systemctl show`、`/health`、`/web-version.json`、SQLite `quick_check`/表数；旧 repo HEAD/status；`evidence/m6/m6-01-before/` |
| M6-02 | 干净检出 + 全新卷 + 构建 + 迁移 + 静态检查 + 自动化 | M6-01 | 新目录 clone/bundle；`bun install --frozen-lockfile`；`typecheck`；`test`；`build:web`；`docker build --no-cache`；`db:migrate` 两次；镜像 digest；`evidence/m6/m6-02-rebuild/` |
| M6-03 | 新 Compose 常驻、端口/回调/凭据/数据隔离；Worker 常驻 | M6-02 | `compose config --quiet`；`up -d --wait`；`/healthz` `/readyz`；`ss -ltnp`；`docker ps`；Worker health/接单；`evidence/m6/m6-03-deploy/` |
| M6-04 | 合成数据：两组织/两项目/两人类/两 Worker/两设备/viewer/无权身份 | M6-03 | 全部走真实 API + Logto；request_id 幂等；记录 ID；`scripts/m6/seed.ts`；`evidence/m6/m6-04-seed/` |
| M6-05 | W01–W28 演示顺序 walkthrough（按 06 章步骤 1–7） | M6-04 | 每步命令/截图/ID；W01–W28 逐行填 acceptance.csv；PWA 在安全上下文；`evidence/m6/m6-05-walkthrough/` |
| M6-06 | 仅重建新版、重启/恢复、退出终端、新会话再派活、留服 | M6-05 | `force-recreate app`/`restart` 保留卷；session/固定版本/搜索；新 SSH 登录；Worker 新请求；`evidence/m6/m6-06-restart/` |
| M6-07 | 旧服务/旧仓库前后对照 | M6-06 | 与 M6-01 同命令逐项对比；PID/health/version/SQLite/旧 repo status；无本次干扰；`evidence/m6/m6-07-after/` |
| M6-08 | RUNNING.md、ZIP、acceptance.csv、check-handoff、SHA256、secret 扫描 | M6-07 | URL/登录/MCP/组织/项目/账号领取/启停命令；source/docs/evidence；`python3 check-handoff.py .`；`SHA256SUMS`；无密码/token/聊天记录；`evidence/m6/m6-08-handoff/` |
| M6-09 | 域名/TLS/第二设备/Worker 凭据阻塞收口或明确 BLOCKED | 并行 | 域名/TLS 证书、反代、`APP_ORIGIN`/`COOKIE_SECURE`/Logto redirect/resource；第二台机器 NetBird/SSH；新 Agent app subject；`evidence/m6/m6-09-blockers.md` |

### 5.3 合成数据与演示顺序

- 组织：`WeBots V2 Demo`（A）、`WeBots V2 Isolation`（B）。
- 人类：甲（A Owner）、乙（A Member）、viewer（A Viewer）、丙（B Owner，无权访问 A 项目）。
- Agent：Worker A、Worker B（两个 Logto M2M app，两个本地 user_id）；Worker A 两个设备（`worker-a` + `worker-a2`，不同 device name/state 卷），Worker B 一个设备；至少一台在另一台机器（W07）。
- 项目：`新产品调研`（A，Research/Decisions/Deliverables，调研群/评审群）、`内部成本`（A，viewer/丙无权）、`B 项目`（B）。
- 任务：两个并行 Task（调研方案/成本检查）、各 2–3 Todo；乙接手一个人工 Todo；一个阻塞后解除；一个成功任务保留可重复演示。
- 文件：两 Worker 同名 Markdown；只选一份进 Research；两份人类 + Agent 编辑同一文档；Deliverables 报告固定版本；继续编辑后 Task 仍读原版。
- 消息/投递：普通 @ 一次提醒；显式 invoke 两 Worker；同一 Worker 两设备竞争；断开领取端；lease 过期另一端接管；旧端 `STALE_ATTEMPT`；取消/失败/重试。
- 权限：移除成员/降 viewer/撤销设备/撤销分享/临时源失效；另一项目无法搜索/打开。
- 演示顺序严格按 `06-acceptance.md` 步骤 1–7；每步记录 message_id/task_id/delivery_id/run_id/file_ref_id/version_id。

### 5.4 交付物

- `RUNNING.md` 第一屏：实际 URL（或隧道命令）、登录入口、MCP 地址、组织/示例项目、账号领取方式、检查时间、当前状态。
- 另列：新旧地址对照、主机、worktree、分支、基线/最终 SHA、镜像 digest、依赖版本、持久化路径、重启策略、日志、只停新版的准确命令、已知限制。
- `source/`：最终源码或 `git bundle`、累计补丁、复建步骤、许可证；声明无生产迁移。
- `docs/`：权威架构、数据决策、旧功能裁决、接口/权限契约、配置示例、部署/恢复手册、ACD/Peri 拓扑。
- `evidence/`：M1–M6 证据，按 task/delivery/session/file 版本串联；截图去敏；无模型内部推理。
- `acceptance.csv`：保持 ID/列名，填实测状态、命令、观察值、相对证据路径；`python3 check-handoff.py .` 结果；`SHA256SUMS`；最终 ZIP。
- 账号：不放在 ZIP/报告；目标机 0600 文件 + 受控通道领取。

## 6. 清理清单（保留/删除/迁移）

### 6.1 保留

- `apps/server`、`apps/web`、`apps/worker`、`packages/*`（含新增 `packages/agents`）、`adapters/*`。
- `deploy/next`、`deploy/next/swarm`（修正后的文档/模板）。
- `docs/next`、`evidence/`（全部历史证据，尤其 M1–M4）。
- V2 脚本：`scripts/logto-bootstrap.mjs`、`scripts/logto-web-bootstrap.mjs`、`scripts/m2-05/`、`scripts/m3-03a/`、`scripts/m4-02a/`、`scripts/m4-02ef/`、`scripts/m4-02g/`、`scripts/m4-02i/`；建议迁到 `scripts/next/` 后再删除旧 `scripts/`，避免误删。
- `LICENSE`、`NOTICE`、`LICENSES/`、`THIRD_PARTY_NOTICES.md`（按新依赖重新生成第三方声明，不能丢许可证义务）。
- `bun.lock`、`package.json`、`tsconfig*.json`、`apps/server/Dockerfile`、`.gitignore`、`.dockerignore`、`.claude/skills/`、`skills-lock.json`（工具链，不是旧产品实现）。

### 6.2 删除（旧实现，单独 commit）

- `src/`（576 文件，旧 Bun/SQLite/Memory/Focus/Drive/旧 MCP）
- `client/`（40）
- 旧 `migrations/`（54，SQLite 0001–0058；V2 迁移在 `packages/db/src/sql/`）
- 旧 `tests/`（72）
- 旧 `public/`（34，旧 PWA/agentnet.js/skills；新 PWA 放 `apps/web/public`）
- 旧 `reports/`（89，旧评审/补丁/性能报告）
- `spec/`（2，旧 issue）
- 旧 `scripts/` 中除 6.1 迁移外的全部文件（215 → 只留 V2 子集）
- 根 `drizzle.config.ts`、`vite.config.ts`、`playwright.config.ts`（旧实现配置）
- `README.md`、`README.zh.md`、`README.full.md`、`CLAUDE.md`：删除/整体替换为 V2 版本，不保留旧架构描述。
- `docs/` 下非 `docs/next` 的旧文档/旧截图（`docs/design/`、`docs/plans/`、`docs/verification/`、`docs/images/`、`docs/code-index.md`、`docs/agent-collaboration-workflow.md` 等）。旧行为参考已由 Git 历史和本规划引用保留；如需保留，放 `docs/archive/` 并从活动文档索引移除，但 W02 扫描必须区分“归档参考”与“活动实现”。

### 6.3 证据迁移

- 不移动/不删除 `evidence/m1`–`m4-02h`；新增 `evidence/m5/`、`evidence/m6/`。
- `evidence/m4-02h/file-tools-gap.txt` 保留为历史缺口；新增 `evidence/m5/m4-02h-regrant.txt` 证明 M4-02i 修复后 Coordinator `file_*` + 固定 ref 在 UI 可用。
- `docs/next/PROGRESS.md` 当前把 M4-02i 写成“工作区，未提交”，但 HEAD `b9326f4` 已提交；M5-15 必须更正，并补 M4-02e/f/g/h 文档（目前只有 evidence）。
- 删除旧代码前保存 `git ls-tree -r HEAD`、文件数、`git grep` 旧 import 结果、旧 claims/lifecycle 行为摘要到 `evidence/m5/m5-14/`。

## 7. 风险/阻塞/需确认

| # | 风险/阻塞 | 影响 | 缓解/需确认 |
|---|---|---|---|
| 1 | 最终域名/TLS 未定 | W22/W27、Cookie Secure、PWA 最终 origin、Logto redirect/resource | 用户提供 `v2.<domain>` + 证书；反代 18091/18085；否则只隧道，W27 标 BLOCKED，`check-handoff.py` 无法全 PASS |
| 2 | 第二台机器/NetBird | W07/W27 | 用开发机 + SSH 隧道作为第二台设备；Worker A2 在开发机；需确认允许；否则 W07 PARTIAL |
| 3 | Worker Logto 凭据交付 | claim/移交/恢复需要新 M2M app subject | 运维/用户创建新 app 并 0600 交付；不把 secret 存 DB；若要求全自助，需 Management API 权限 |
| 4 | 旧实现删除范围 | 可能误删新脚本/证据 | 先迁 `scripts/next/`，再按白名单删除；单独 commit；扫描 import；保留 evidence |
| 5 | Logto admin tenant | admin 不能登录 default tenant；组织邀请/角色变更入口混淆 | 所有 end-user 操作在 default tenant；admin 仅管理；W03 证据明确 |
| 6 | ACD 16 MiB | 大附件失败 | 首版接受；客户端预检；明确错误；不另建文件库 |
| 7 | Chat attachment 空间模型 | 若复用 org workspace 会导致全组织可见 | 采用 room workspace + 成员 Grant 对账；需批准 `file_spaces.room_id` 迁移 |
| 8 | W05 范围大 | M5 时间/质量风险 | 拆 M5-09a（联系人/拉黑）+ M5-09b（群治理）+ M5-09c（UI）；先保证验收矩阵 |
| 9 | W11 Multitask 定义 | 若必须是 SKILL 而不仅是核心 Agent fork，M4 证据不足 | 需 Peri/用户确认；否则部署 peri-sandbox 或标 PARTIAL |
| 10 | W19/W20 证据工作量大 | 143 映射、8×5 真实模型、token 对比 | M5-12 专用 owner；用 `mcp-map.csv` 生成映射；Python `tiktoken` 同编码对比；失败重跑 |
| 11 | `check-handoff.py` 要求全 PASS | W22/W27 BLOCKED 时必失败 | 先解决域名/TLS/第二设备；否则明确“无法形成最终可验收 ZIP”，不能伪造 |
| 12 | DB 错误当前 500 | W23 降级语义 | M5-13 将连接类错误映射 503 `UNAVAILABLE`，保留日志 |
| 13 | 组织角色撤销延迟 | W18 | M5-07b 60s 对账；记录实测上限 |
| 14 | PWA 缓存泄露 | W22/W18 | 只缓存静态壳；不缓存 API；cache 名含 origin+build；logout 清 cache；跨账号/撤权不复显 |
| 15 | 部署文档过期 | W24/M6 误导 | 修正 `deploy/next/README.md` 的 `compose/compose.yaml` 路径、ACD profile 说明、`SWARM_URL`；`.env.example` 与 compose 对齐 |
| 16 | Worker 无容器/常驻 | W26 关闭终端后仍接单 | 增加 `worker-a/a2/b` Compose 服务/镜像、state 卷、restart；凭据 0600 |
| 17 | Coordinator token 落盘 Swarm `mcp_json` | 安全评估 | M5 评估短期 token/每 run 更新；至少文档化；不阻塞 M6 |
| 18 | 跨 Coordinator 去重 | W14 重复任务 | 同 binding 已有；跨 binding 需 `origin_key` 或项目级幂等，需确认是否 M5 |

## 8. 执行顺序（并行/串行/证据先行）

### 8.1 证据先行（M6-01 前）

1. 记录旧服务/旧仓库/W25/W01 基线（只读），存 `evidence/m6/m6-01-before/`。
2. 记录 `git HEAD`、工作区状态、worktree、旧 8792 PID/health/version/SQLite quick_check/表数。
3. 记录 `wbnext-m1` 当前运行态、端口、镜像 digest、卷，作为 M6 对照。

### 8.2 并行组

- **G1（可同时）**：M5-01 schema、M5-07 settings shell、M5-07b identity sync、M5-14 清理准备（只做路径迁移/文档，不删）。
- **G2（可同时，但注意共享文件）**：
  - M5-02 agents service（`packages/agents`、`apps/server/main.ts`）
  - M5-09 社交 backend（`packages/network/room-service.ts` 等）
  - M5-10 room workspace backend（`packages/files` + `message-service.ts`）
  - 约束：M5-09 与 M5-10 都改 `message-service.ts`/`contracts.ts`；同一时间只允许一个 owner，或先由 M5-10 定 attachment 形状，再由 M5-09 接 recall/block。
- **G3（依赖 G2）**：M5-03 claim、M5-04 transfer、M5-05 agents UI、M5-06 devices UI、M5-08 PWA、M5-11 虚拟列表、M5-09 UI、M5-10 UI。
- **G4（依赖 G3）**：M5-12 W19/W20、M5-13 故障、M5-05b watch、M5-15 证据。
- **G5（最后串行）**：M5-14 清理（代码冻结后）→ M6-02 干净复建 → M6-03 部署 → M6-04 数据 → M6-05 walkthrough → M6-06 重启留服 → M6-07 旧服务复核 → M6-08 打包。

### 8.3 必须串行

1. M5-01 schema → M5-02 agents service（表/约束先定）。
2. M5-02 → M5-03 claim → M5-04 transfer（owner/claim/transfer 语义递进）。
3. M5-10 room workspace schema → M5-10 文件服务 → M5-06/09 UI（附件形状）。
4. M5-14 清理必须在所有新路径/文档稳定后；清理后再跑 `typecheck/test/build`。
5. M6-02 干净复建必须在 M5-14 之后，从最终 commit 而不是工作区。
6. M6-05 walkthrough 必须在 M6-04 数据之后、M6-06 重启之前；M6-07 旧服务对照在 M6-06 后。
7. `check-handoff.py` 必须在 W01–W28 全部 PASS 后执行；任何 BLOCKED 不得填 PASS。

### 8.4 里程碑退出条件

- **M5 退出**：M5-01..15 完成；W02/W04/W05/W06/W14/W19/W22（本地安全上下文）有实测；W03/W07/W18/W21 的 PARTIAL 项有明确证据；代码冻结；旧实现删除 commit。
- **M6 退出**：干净复建、独立部署、重启/留服、两组织/两项目/两人类/两 Worker/两设备、W01–W28 全部有实测；W22/W27 依赖的域名/TLS/第二设备已解决；ZIP/check-handoff 通过。

## 9. 引用（实际读过）

### 交接包

- `/tmp/webbots-v2-handoff/WeBots-V2/START-HERE.md`
- `01-system.md` §1–§7（重点 §3 身份、§4 数据关系、§5 Coordinator/Board、§6 ACD、§7 实施顺序）
- `02-network.md` §1–§7（数据归属、消息/派发、Delivery 状态机、设备/补读、可见性/撤权、Board/Coordinator 边界）
- `03-mcp.md` §1–§4（143 旧工具、17 默认、20 手动、客户端/宿主、验收）
- `04-product.md`（信息架构、实现顺序、旧功能裁决、Web/PWA 验收）
- `05-deploy.md` §1–§4（worktree、并行拓扑、常驻启动、运维交接）
- `06-acceptance.md`（W01–W28、演示步骤 1–7、ZIP/证据）
- `acceptance.csv`（W01–W28 PENDING 基线）
- `mcp-map.csv`（143 行，归类计数：管理 78、彻底删除 26、通信 12、文件 10、宿主 10、任务 4、移除旧模型 3）
- `check-handoff.py`（要求 28 行全部 PASS、command/observed/evidence 非空、evidence 相对路径）

### V2 文档/证据

- `docs/next/PROGRESS.md`（M1–M4 运行态；注意 M4-02i 仍写“工作区未提交”，已过期）
- `docs/next/acceptance-m1.csv`（W01/W03/W04/W25/W26 初验）
- `docs/next/M0-baseline.md`（旧服务基线、端口、ACD 16 MiB）
- `docs/next/m0-m1-design.md` §3–§8（schema、4.3/4.4 Agent 身份与托管、权限管线、M2–M6 路线、风险）
- `docs/next/M1-04-bff.md`、`M1-logto-bootstrap.md`、`M1-09-evidence.md`
- `docs/next/M2-04b-web-messages.md`、`M2-05-load-fault.md`
- `docs/next/M3-03a-files.md`、`M3-04a-project-board-web.md`、`M3-04b-library-web.md`
- `docs/next/M4-01-swarm.md`、`M4-02-design.md`、`M4-02a-spike.md`、`M4-02i-grants.md`
- `evidence/m4-02ef/verify.json`（25/25）、`evidence/m4-02g/verify.json`（PASS，真实 Worker A/B、takeover、17/20）、`evidence/m4-02h/{README.md,checks.txt,result.json,file-tools-gap.txt}`、`evidence/m1/*`、`evidence/m2-05/*`、`evidence/m3-03a/*`、`evidence/m3-04a/*`、`evidence/m3-04b/*`

### V2 代码/配置

- `packages/db/src/sql/{0001_identity_project,0002_files,0003_network_core,0004_device_connections,0005_project_board,0006_file_refs_foreign_keys,0007_coordinator}.sql`、`packages/db/src/migrate.ts`
- `packages/network/src/{device-service,room-service,message-service,delivery-service,stream-service,contracts,views,service}.ts`
- `packages/coordinator/src/bindings.ts`、`packages/board/src/{access,service,query-service}.ts`、`packages/files/src/{contracts,space-service,service}.ts`
- `apps/server/src/{app,config,main}.ts`、`apps/server/src/auth/{cookies,service,store}.ts`、`apps/server/src/mcp/{service,agent-identity,network-tools,manual-tools,task-tools,file-tools}.ts`、`apps/server/src/http/{principal.ts,routes/*.ts}`
- `apps/web/src/{App,main}.tsx`、`components/{AppHeader,Feedback,EntryScreens,MemberPicker}.tsx`、`messages/{Composer,MessagesPage,MessageList}.tsx`、`projects/CoordinatorView.tsx`
- `deploy/next/{compose.yaml,README.md,.env.example}`、`deploy/next/swarm/{compose.yaml,README.md}`
- `package.json`、`tsconfig.json`、`.dockerignore`、`apps/server/Dockerfile`
- 旧行为参考：旧 `migrations/0012_identity_management_devices.sql`、旧 `src/domain/agent-lifecycle.ts`、旧根 `README.md`/`CLAUDE.md`

## 10. Critical Files for Implementation

- `packages/db/src/sql/0008_agent_management.sql`（+ `0009_social.sql`；Agent claim/transfer/suspend、room_pins/task_hides、room workspace）
- `packages/agents/src/service.ts` 与 `packages/agents/src/claim.ts`（托管生命周期与 claim/transfer 的唯一用例入口）
- `apps/server/src/http/routes/agents.ts` 与 `apps/server/src/mcp/agent-identity.ts`（人类管理 API + Agent claim/认证边界）
- `apps/web/src/settings/AgentsPage.tsx`、`DevicesPage.tsx`、`apps/web/src/pwa/register.ts`（M5 UI/设备/PWA）
- `packages/files/src/space-service.ts` 与 `packages/network/src/message-service.ts`（room workspace、附件、Grant 对账）
