# M1-09 · M1 证据包与第二个人类

日期：2026-12-05（目标机 CST）
分支：`rewrite/webots-next` · 工作区 `/Users/konghayao/code/ai/webots-next`
代码基线：`681d8fa`（已跟踪代码改动仅 `scripts/logto-web-bootstrap.mjs` 参数化；本任务文档与证据为未跟踪新增）
状态：**M1 部分通过**（独立栈、两个人类、两个 Agent、隔离与重建已实测；W03/W04/W26 因 M2 功能缺失为 PARTIAL）

## 1. 环境与版本

| 项 | 实测 |
|---|---|
| Compose 项目 | `wbnext-m1`（独立网络 `wbnext-m1_backend`、独立卷） |
| app | `webots-next-app:dev`，`sha256:4f4b2667...`，Bun 1.4.2，`127.0.0.1:18090` |
| Logto | `ghcr.io/logto-io/logto:1.46.0`，`sha256:d5e208ce...`，`18081` OIDC / `18083` admin，均回环 |
| PostgreSQL | `postgres:17-alpine`，`sha256:f9cf3e1f...`，无宿主端口 |
| ACD spike | `webots-next-acd:4bf57b8-wb1`，`sha256:791657bb...`，`127.0.0.1:18082` |
| 旧服务 | `agent-network.service`，`127.0.0.1:8792`，MainPID `235233`，`/opt/agent-network`，`agentnet` |

`/healthz` 200、`/readyz` 200；ACD `/healthz` 与 `/readyz` 均 200。`/readyz` 中 `acd`、`swarm` 为 `not_configured` 是 M1 设计：ACD 只做独立 spike，M3 才接入业务。

## 2. 第二个人类

通过 Logto Management API（M2M app）和现有 bootstrap 脚本的真实流程创建，未绕过 Logto 登录、组织或角色分配：

- `webots_demo_2`（显示名 `WeBots Demo 2`）创建于 `default` tenant。
- 加入组织 `WeBots V2 Demo`（`mbprd6p0bkvy`），分配 `Member`（User 类型，role id `3qjm4xieqv2723o70pthk`）。
- 口令由脚本生成，只写入目标机 `/opt/webots-next-runtime/logto-web-user2.env`（0600）；命令与输出不含口令。
- 既有 `webots_demo` 仍为 `Owner`；`logto-web.env`、`logto-web-user.env` 的 sha256 在创建前后未变化。
- 脚本参数化：`DEMO_USER_ID`、`DEMO_USERNAME`、`DEMO_USER_EMAIL`、`DEMO_USER_NAME`、`ORG_ROLE_NAME`；默认值保持原 M1-04 行为。

真实浏览器（Playwright 1.64.1，Chromium，SSH 隧道 `18090/18081`）：

- 独立浏览器上下文登录 `webots_demo_2`，回调成功，首页显示 `WeBots Demo 2`、`WeBots V2 Demo`、`成员`。
- `/api/me` 200：本地 `user_id=047a4641-cf6c-4232-91ac-f464f474a6af`，org `mbprd6p0bkvy`，roles `["Member"]`，6 个 scope。
- session Cookie `webots_session`：HttpOnly、SameSite=Lax、Path=/；`webots_csrf` 可读。
- 当前组织 token 交换 200，返回 6 个 scope；非成员组织 `zzzzzzzzzzzz` 403；缺少 CSRF 403。
- 退出后回到登录页，`/api/me` 401；新匿名上下文 `/api/me` 401。
- `webots_demo` 同步复验：`user_id=37645266-da7f-438e-b7df-66e25da3e192`，roles `["Owner"]`。

## 3. 四个 user_id 对照

| 身份 | Logto subject | 本地 user_id | kind | org | roles |
|---|---|---|---|---|---|
| 人类 1 | `webots_demo` | `37645266-da7f-438e-b7df-66e25da3e192` | human | `mbprd6p0bkvy` | Owner |
| 人类 2 | `webots_demo_2` | `047a4641-cf6c-4232-91ac-f464f474a6af` | human | `mbprd6p0bkvy` | Member |
| Agent A | `h2rw9p9pkhdl2drh8zduh` | `e8232878-b287-4594-9dbe-fe5fabe45b1b` | agent | `mbprd6p0bkvy` | Agent |
| Agent B | `6hfmdditv80yikntexo3h` | `84ebf2e2-eada-42fb-9305-b84e004737f7` | agent | `mbprd6p0bkvy` | Agent |

库内计数：`human=2`、`agent=2`、`organization_members=4`；四个 binding 均 active。人和 Agent 共用 `users` / `organization_members` 模型。

Agent M2M（真实 Logto token，官方 `@modelcontextprotocol/client@2.3.1`，pin `2026-07-28`）：

- A/B `tools/list` 均为 `["network_me"]`（M1 只注册已实现工具，不列 stub）。
- A `network_me.user_id=e8232878-...`，B `84ebf2e2-...`；`kind=agent`，roles `["Agent"]`，6 scopes；无 token/secret 返回。
- 重建 app 后再次调用，A/B user_id 不变。

## 4. 隔离、重启与重建

- 两个人类在独立浏览器上下文登录；Agent A/B 使用独立 M2M app；四个本地身份不同。
- 错误组织 403（人类）、未登录 401、退出后 401、匿名 401 均已抽样。
- app 重启（`docker restart wbnext-m1-app-1`）后 `/healthz`/`/readyz` 200；重启前保存的 member session 在重启后仍 200，user_id/org/role 不变。
- app 重建（`docker compose --profile app build app` + `up -d app`）后镜像 digest 更新，容器重建；PostgreSQL 卷未重建。重建后同一 session 仍 200，Agent A/B 身份不变。
- 重建后再次用 `webots_demo_2` 完成一次全新浏览器登录（非仅复用 session），首页、`/api/me`、组织 token 与退出 401 均通过。
- 重复执行 user2 bootstrap：web/env 文件 sha256 前后一致；用户数仍 2 human / 2 agent，角色无重复。
- 证据截图：member 首页可见 `WeBots Demo 2` 与 `成员`；登录页/Logto 登录页/退出页/重建后页面均无密码或 token。

## 5. 旧服务对照

- 旧 `8792/health` 200，`agent-network.service` active，MainPID `235233`、`User=agentnet`、`WorkingDirectory=/opt/agent-network` 未变。
- 旧工作区 `/Users/konghayao/code/ai/agent-network`：branch `main`，HEAD `4cd0269`，tracked 修改 0；仅有一个 2026-11-06 的既有未跟踪文档。
- V2 app 容器 Mounts 为空；V2 compose/.env 中没有 `/var/lib/agent-network` 引用；旧 SQLite 未挂载、未读取、未导入、未修改。旧 SQLite 的 mtime 随旧服务自身正常写入变化，与 V2 无关。
- 未执行 `down -v`；未修改旧 systemd/Nginx/端口/镜像。

## 6. 验收矩阵进度

| ID | 状态 | 摘要 |
|---|---|---|
| W01 | PASS | 原工作区/旧服务/旧数据目录未被本次改动；新工作区/基线/分支/独立实例可定位 |
| W03 | PARTIAL | 两个人类真实登录/退出/组织 token/错误组织 403、Agent A/B M2M 通过；邀请与角色变更 UI 未实现 |
| W04 | PARTIAL | 4 个不同 user_id，同组织不同角色；托管/移交/禁用/恢复/归档与任务/文件授权未实现 |
| W25 | PASS | 独立端口/容器/网络/卷/凭据/数据库；旧 8792 不受影响；版本与 digest 已记录 |
| W26 | PARTIAL | 重启/重建后数据与 session 保留，重复引导无副作用；`再次派活` 依赖 M2 Network/Coordinator，未实现 |
| 其余 | PENDING | 未执行，不宣称通过 |

`docs/next/acceptance-m1.csv` 已按交接包列名与 ID 填写上述 5 行，其余保持 PENDING。

## 7. 代码检查

- `bun run typecheck`：exit 0。
- `bun run test`：88 pass / 0 fail，330 expect，11 files。
- `git diff --check`：exit 0（无输出）。
- 未提交、未推送、未部署旧服务；只重建/重启了独立 `wbnext-m1-app-1`。

## 8. 已知限制

1. 邀请成员、角色变更 UI、任务/文件统一授权、托管/移交/禁用/恢复/归档属于 M2+，W03/W04 只能 PARTIAL。
2. “再次派活”依赖 M2 Network/Coordinator，W26 只能 PARTIAL。
3. 无最终域名/TLS，只能 SSH 隧道访问；Cookie 未设 Secure，W27 仍 BLOCKED。
4. BFF 的 `/readyz` 未配置 ACD/Swarm；ACD 只以独立 spike 验证健康，M3 接入。
5. Agent 撤权的即时性仍受 Logto access token TTL（3600s）限制；本地 `identity_bindings.revoked_at` / membership 状态是即时闸门，详见 `M1-05-mcp.md`。

## 9. 证据索引

所有路径相对仓库根目录：

- `evidence/m1/W01-boundary.txt`：工作区、旧仓库、旧服务、端口与挂载边界。
- `evidence/m1/W03-logto-user2.txt`：第二人类创建、组织/角色、凭据文件权限与哈希。
- `evidence/m1/W03-human-login.json`：Owner/Member 真实浏览器登录、`/api/me`、Cookie、组织 token、负例。
- `evidence/m1/W03-agent-network-me.json`、`W03-agent-network-me-after-rebuild.json`：Agent A/B `tools/list` 与 `network_me`。
- `evidence/m1/W04-local-identities.txt`：四个 user_id、binding、组织成员与计数。
- `evidence/m1/W25-deployment.txt`：容器、镜像 digest、端口、健康、隔离。
- `evidence/m1/W26-restart-rebuild.txt`：重启/重建、session 保留、重复引导。
- `evidence/m1/W26-session-after-restart.json`：重建后 `/api/me` 与截图路径。
- `evidence/m1/screenshots/`：脱敏浏览器截图（登录页、Logto 登录页、member 首页、退出页、重建后页面）。
- `evidence/m1/checks.txt`、`typecheck.txt`、`test.txt`：静态检查与测试输出。
