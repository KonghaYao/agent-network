# W02 · M5-14 旧实现清理与文档切换

日期：2026-11-04
工作区：`/Users/konghayao/code/ai/webots-next`
分支：`rewrite/webots-next`
基线：`e074371`（`test(v2): M5-12/13 MCP 目录与故障矩阵`）
状态：**工作区完成，未提交、未推送、未部署**

## 1. 结论

- 活动代码树现在只有一套实现：`apps/`、`packages/`、`adapters/`、`deploy/`、`docs/next/`、
  `evidence/` 与 V2 `scripts/`。
- 旧 `src/`、`client/`、SQLite `migrations/`、`tests/`、根 `public/`、`reports/`、`spec/`
  与旧根配置已删除；旧 `docs/` 移入 `docs/archive/`。
- 根 `README.md`、`README.zh.md`、`README.full.md`、`CLAUDE.md` 已整体替换为 V2 版本。
- `deploy/next/README.md` 与 `.env.example` 已按 `deploy/next/compose.yaml` 修正 Compose
  路径、ACD profile、`SWARM_URL`、共享网络与运行时路径。
- 新代码扫描 0 处旧 import、0 处旧工具名、0 处旧 SQLite/D1 运行时引用。
- `typecheck`、`test`、`build:web`、Docker build 与 `git diff --check` 均通过。
- 旧 `main`、旧 `8792` 服务、旧库、旧端口、旧 systemd/Nginx 未动；没有提交、推送或部署。

## 2. 基线证据

删除前证据在 `evidence/m5/m5-14/before/`：

| 文件 | 内容 |
|---|---|
| `head.txt` | HEAD/分支 |
| `git-status.txt` | 删除前工作区干净 |
| `git-ls-tree.txt` | HEAD 全量 1827 个跟踪文件 |
| `old-file-counts.txt` | 各旧目录文件数 |
| `scripts-at-head.txt` | HEAD 的 226 个脚本文件 |
| `docs-at-head.txt` | HEAD 的 19 个非 `docs/next` 文档 |
| `package-at-head.json` | 根 `package.json` |
| `legacy-tool-names.txt` | 旧源码中提取的 149 个工具名 |
| `legacy-import-scan.txt` | 删除前新代码扫描（0 命中） |
| `legacy-behavior-summary.txt` | 旧认领/lifecycle 与 Memory/Focus 耦合摘要 |

删除前 HEAD 文件数：

| 路径 | 文件数 |
|---|---:|
| `src/` | 576 |
| `client/` | 40 |
| `migrations/` | 54 |
| `tests/` | 72 |
| `public/` | 34 |
| `reports/` | 89 |
| `spec/` | 2 |
| `docs/`（含 `docs/next`） | 44 |
| `scripts/` | 226 |

## 3. 删除清单

实际删除 **1068** 个跟踪文件；另有 19 个旧文档移到 `docs/archive/`（Git 显示为删除 +
未跟踪新增，见第 5 节）。`git diff --diff-filter=D` 共 1087 个路径，其中 19 个是归档移动。

| 路径 | 删除文件数 | 理由 |
|---|---:|---|
| `src/` | 576 | 旧 Bun/SQLite/D1 服务、Memory/Focus/旧 Drive/旧 MCP |
| `client/` | 40 | 旧 `agentnet` CLI 与 monitor，V2 不使用 |
| `migrations/` | 54 | 旧 SQLite 0001–0058；V2 迁移在 `packages/db/src/sql/` |
| `tests/` | 72 | 旧测试；V2 测试在 `packages/*` 与 `apps/*` |
| `public/` | 34 | 旧 PWA/agentnet.js/旧 skills；新 PWA 在 `apps/web/public` |
| `reports/` | 89 | 旧评审/补丁/性能报告 |
| `spec/` | 2 | 旧 issue |
| `scripts/` | 198 | 旧脚本；HEAD 的 226 个中保留 28 个 V2 脚本，另新增 `scan-legacy.ts` |
| 根 `drizzle.config.ts` | 1 | 旧 Drizzle/SQLite 配置 |
| 根 `vite.config.ts` | 1 | 旧 Web 构建；V2 用 `apps/web/vite.config.ts` |
| 根 `playwright.config.ts` | 1 | 旧 E2E 配置；V2 验收脚本自带浏览器入口 |
| **合计** | **1068** | |

脚本：HEAD 的 226 个中保留 28 个，另新增 `scripts/m5/scan-legacy.ts`，当前共 29 个：

- `scripts/logto-bootstrap.mjs`、`scripts/logto-web-bootstrap.mjs`
- `scripts/m2-05/`（7）
- `scripts/m3-03a/`（1）
- `scripts/m4-02a/`（3）、`m4-02ef/`（1）、`m4-02g/`（2）、`m4-02i/`（1）
- `scripts/m5/`（11，含新增 `scan-legacy.ts`）、`scripts/m5-03/`（1）

删除前已用 `rg` 检查根 `package.json`、`apps/*/package.json`、`apps/server/Dockerfile` 与
`docs/next` 的引用；删除后 `bun install --frozen-lockfile` 无变化，Docker build 通过。
未发现需要从 HEAD 恢复的脚本。`docs/next` 规划稿中出现的 `scripts/logto-bootstrap.ts`、
`scripts/m4-02-swarm-tool-spike.ts`、`scripts/m6/seed.ts` 等是历史计划名，HEAD 本就没有
这些路径，不是本次删除。

## 4. 保留清单

| 路径 | 理由 |
|---|---|
| `apps/`（183 文件） | V2 server/web/worker |
| `packages/`（145 文件） | V2 领域包与迁移 |
| `adapters/`（9 文件） | ACD、Peri-Swarm |
| `deploy/`（13 文件） | V2 Compose 与 Swarm 模板 |
| `docs/next/`（26 文件） | 活动 V2 计划、验收、实现文档（含本文件） |
| `evidence/` | M1–M5 历史证据；本次新增 `evidence/m5/m5-14/` |
| `scripts/`（29 文件） | V2 引导、验收、故障注入、扫描 |
| `bun.lock`、`package.json`、`tsconfig*.json` | workspaces 与构建 |
| `apps/server/Dockerfile`、`.dockerignore`、`.gitignore` | 镜像与忽略规则 |
| `LICENSE`、`NOTICE`、`LICENSES/`、`THIRD_PARTY_NOTICES.md` | 许可证义务 |
| `.claude/`、`skills-lock.json` | 工具链，不是旧产品实现 |
| 根 `README.md`、`README.zh.md`、`README.full.md`、`CLAUDE.md` | 已替换为 V2 文档 |
| `apps/web/public/` | 新 PWA manifest/SW/icons，与旧根 `public/` 无关 |

## 5. 归档清单

旧 `docs/` 除 `docs/next/` 外全部移到 `docs/archive/`，共 19 个跟踪文件 + 新增
`docs/archive/README.md`：

- 顶层：`2026-10-21-agent-network-plan.md`、`agent-collaboration-workflow.md`、
  `code-index.md`、`feature-matrix.md`、两个 `uiux-*-2026-11-11.md`。
- `design/`（5）、`plans/`（1）、`verification/`（3）、`images/`（4）。

`docs/archive/README.md` 明确标注：归档仅用于历史追溯，不参与活动索引，命令/路径/表名/
工具名不可用于当前代码树。活动链接只从 `README*`、`CLAUDE.md` 与 `docs/next/` 指向
`docs/next/` 或归档说明页，不把旧文档当验收证据。

## 6. 旧功能裁决

| 旧功能/实现 | 裁决 | V2 承接 |
|---|---|---|
| SQLite/D1 内核、旧迁移 0001–0058 | 删除 | PostgreSQL + `packages/db/src/sql/0001–0010`；不做数据迁移 |
| 服务端生成 token、`/mcp?token=` | 删除 | Logto M2M/OIDC + `identity_bindings`；token 不入 URL/库 |
| 旧 Agent 认领/移交/禁用/归档 | 删除旧实现，保留行为参考 | `packages/agents`：claim code、Manager、双向移交、暂停/禁用/恢复/归档、设备 |
| Memory 26 个工具 | 彻底删除 | 无表、服务、路由、UI、存根或隐藏入口 |
| Focus 生命周期 | 合并/删除 | `focus_get/list` → `task_list`/`task_read`；enable/disable/status 删除；个人隐藏未实现（W13 PARTIAL） |
| 旧秘书/switches | 删除 | Coordinator/Worker + 默认 17/manual 20 工具；无 `network_client_guide`、无万能 `call` |
| 群卡/room board job | 删除 | Project Board + 房间筛选 + Coordinator watches；无独立群卡表/任务 |
| 旧 Drive/artifacts | 删除 | ACD 项目 Library + room workspace；旧 `drive_*`/`artifact_*` 按 W19 映射/删除 |
| 旧 PWA/根 `public`/agentnet.js | 删除 | `apps/web/public` manifest/SW/icons + 静态壳缓存 |
| 旧 `client/` CLI/monitor | 删除 | MCP 客户端、`apps/worker`、验收脚本 |
| 旧 reports/spec | 删除 | 新证据在 `evidence/`，新计划在 `docs/next/` |
| 旧文档 | 归档 | `docs/archive/`；活动索引只看 `docs/next/` |

旧工具逐项处置以 `docs/next/W19-mcp-catalog.md` 的 143 行为准；`before/legacy-tool-names.txt`
的 149 个源码字符串仅用于删除后核对“已不存在”，不是 V2 目录。

## 7. 扫描结果

扫描脚本：`bun scripts/m5/scan-legacy.ts`。它扫描 `apps/`、`packages/`、`adapters/`、
`deploy/` 的代码/配置扩展，跳过 Markdown、`node_modules`、`dist`。

```text
legacy scan: PASS (316 code files, 0 hits)
```

| 检查 | 结果 |
|---|---|
| 新代码 import 旧根 `src/`/`client/` | 0 |
| 旧工具名（`network_memory_*`、`network_focus_*`、`network_agent_memory`、`network_client_guide`、`network_message_send`、`network_agent_create`、`room_board`、旧秘书/群卡） | 0 |
| 旧运行时（`D1Database`、`sqlite`、`drizzle`、`FocusService`/`MemoryService`、`agentnet://`） | 0 |
| 旧根路径（`migrations/`、`tests/`、`reports/`、`spec/`） | 0 |
| 归档文档是否被活动代码引用 | 0；仅 README/归档说明页主动链接 |

保留的通用词已人工复核，不是旧功能：

- `MemoryStateStore`：`packages/sdk` 的内存客户端状态，不是旧 Memory 功能。
- `:focus` / `focus-visible` / `element.focus()`：UI 焦点管理。
- `RequestMemory`：React ref 对幂等请求签名的记忆，不是产品 Memory。

`deploy/next/README.md` 中出现的 `agent-network`/`SQLite`/`8792` 是“旧服务不动”的边界
说明，不是实现引用，因此扫描脚本排除 Markdown。

## 8. 文档与部署修正

- `README.md`（英文）、`README.zh.md`（中文）、`README.full.md`（扩展说明）：
  - 项目定位、V2 模块与仓库结构；
  - 启动/构建/迁移命令；
  - 默认 17、manual 20、只读 11 的 MCP 目录；
  - Web 路由与 PWA 缓存边界；
  - 旧服务/旧库/旧端口不动的部署边界；
  - 已知限制（HTTPS、PWA standalone、第二台机器、W11/W13/W18/W20/W23 等）。
- `CLAUDE.md`：V2 架构不变量、命令、迁移、MCP 工具数、PWA、证据与安全边界。
- `deploy/next/README.md`：
  - Compose 路径从 `compose/compose.yaml` 改为 `repo/deploy/next/compose.yaml`；
  - ACD 从“占位 profile”改为真实 `--profile acd` 服务，补齐私钥/服务 token 步骤；
  - `SWARM_URL` 明确为容器内 `http://swarm:8080`，宿主机入口是 `127.0.0.1:18084`；
  - 明确 `/opt/webots-next-runtime` 与 `WEBOTS_REPO_PATH` 等默认路径；
  - 工具目录从“只有 network_me”更新为 17/20/11；
  - 移除“Network/Board/Files 仍待后续里程碑”等过期描述。
- `deploy/next/compose.yaml`：头部命令注释从 `compose/compose.yaml` 改为
  `deploy/next/compose.yaml`，并说明 Swarm 是独立项目。
- `docs/next/M1-04-bff.md`：目标机命令同步为 `repo/deploy/next/compose.yaml`。
- `deploy/next/.env.example`：修正 `SWARM_URL`，补 `COORDINATOR_MCP_URL`、
  `COORDINATOR_POLL_INTERVAL_MS`、`COORDINATOR_RECONCILE_TIMEOUT_SECONDS`、
  `NEXT_SHARED_NETWORK`；组织 id 改为 `CHANGE_ME`，标题/服务注释去掉过期 M1 占位描述。
- `.dockerignore`：移除已删除的 `src/client/migrations/tests/public/reports/spec` 条目，
  增加 `evidence`/`deploy`/`docs`/`scripts` 排除，构建上下文只保留镜像所需内容。
- `.gitignore`：移除旧 `public/skills/agentnet.js` 条目。

## 9. 验证结果

| 检查 | 命令 | 结果 | 证据 |
|---|---|---|---|
| 冻结安装 | `bun install --frozen-lockfile` | PASS，121 installs / 177 packages，无变化 | 终端 |
| 类型检查 | `bun run typecheck` | PASS（exit 0） | `typecheck.txt` |
| 测试 | `bun run test` | **180 pass / 210 skip / 0 fail**，390 tests / 41 files | `test.txt` |
| Web 构建 | `bun run build:web` | PASS；128 modules；chunk 561.99 kB 警告 | `build-web.txt` |
| Docker build | `docker build -f apps/server/Dockerfile -t webots-next-app:m5-14-clean .` | PASS；镜像 `sha256:e07a713c07a0fa67e9be77530890a16187c8866e2d12dc83fd34db3070888eee` | `docker-build.txt` |
| Compose 配置 | `docker compose --project-name wbnext-m1 --env-file deploy/next/.env.example -f deploy/next/compose.yaml config --quiet` | PASS（exit 0） | `compose-config.txt` |
| 空白检查 | `git diff --check` | PASS（exit 0） | `git-diff-check.txt` |
| 旧实现扫描 | `bun scripts/m5/scan-legacy.ts` | PASS，316 代码文件 0 命中 | `scan-legacy.txt` |

测试中的 210 个 skip 是需要真实 PostgreSQL/Logto/ACD/Swarm 的集成用例；没有把它们报告为
PASS。Docker server 版本为 29.4.0，本机 Docker 可用。

## 10. 变更统计与复现

当前 `git diff --stat`（不含未跟踪的 `docs/archive/` 与 `evidence/m5/m5-14/`）：

```text
1097 files changed, 938 insertions(+), 309416 deletions(-)
```

其中 1087 个删除路径 = 1068 个实际删除 + 19 个旧文档归档移动；10 个修改文件为
`.dockerignore`、`.gitignore`、`CLAUDE.md`、三个 README、`deploy/next/README.md`、
`deploy/next/.env.example`、`deploy/next/compose.yaml`、`docs/next/M1-04-bff.md`。新文档
与证据是未跟踪文件。

复现扫描与验证：

```bash
bun scripts/m5/scan-legacy.ts
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run build:web
docker build -f apps/server/Dockerfile -t webots-next-app:m5-14-clean .
git diff --check
```

## 11. 边界与未完成

- 未提交、未推送、未部署；未切换旧服务，未修改旧 `main`、旧库、旧端口、旧 systemd/Nginx。
- 未执行 `docker compose down -v`；未启动/停止旧服务。
- 最终 HTTPS/域名、PWA standalone、第二台物理机、W11 并行任务、W13 个人隐藏、W18 周期
  对账、W20 提示矩阵与 W23 模型网络分区仍是已知限制，见 `README.full.md` §15。
- 本次不修改新代码 API/迁移；`0001–0010` 未改。
- `docs/archive/` 是历史参考，不是活动实现；如未来恢复某文档，必须先确认对应代码仍存在。
