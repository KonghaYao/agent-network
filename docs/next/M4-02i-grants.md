# M4-02i · Library ACD Grant 对账

日期：2026-11-04
状态：**PASS（本任务范围）**
范围：Library ready 后新成员/Coordinator 的 ACD Grant 补发，成员移除/角色降级/Coordinator binding 撤销/项目归档时的回收；Coordinator `file_*` 与固定 `file_ref` 的真实可用性。不含 M5/PWA/管理 UI/Worker UI/10k。

## 问题与边界

M3-03a 只在 Library provisioning 时给当时的项目成员授权；ready 后新增成员或新建 Coordinator 没有 ACD Grant，文件调用会被 ACD 以 `NOT_FOUND` 拒绝。M4-02i 不新增 `file_grant` 本地表，也不扩大 ACD 权限模型：ACD 的 `GET/PUT/DELETE /v2/spaces/{space}/grants/{actor}` 已支持按 `wb_<user_id>` 查询、写入与撤销，直接以 ACD Grant 为唯一权威做 desired-state 对账。

没有新增迁移；`0001–0007` 未改。ACD 不需要补丁。

## 实现

### 对账器

`FileSpaceService.ensureProjectLibraryGrants(project_id)`：

1. 读取项目、`file_spaces` 与 active `project_members`；`users.kind='agent'` 且存在 Coordinator binding、但所有 binding 都是 `revoked` 的成员不进入 desired 集（binding 行保留为历史）。
2. 角色映射固定为 `viewer → reader`，`owner/admin/member → writer`；不扩大范围。
3. `projects.status <> 'active'` 时 desired 集为空，撤销该空间全部 `wb_<uuid>` Grant。
4. 通过 ACD `listGrants` 读取实际 Grant，只处理 `wb_<uuid>`：缺失则授权、角色不同则改授权、未在 desired 中的则撤销；service owner 等非 `wb_` actor 不触碰。
5. 按项目串行化（进程内 keyed lock），ACD 调用不放进 DB 事务；重复执行只产生 diff，不重复写。
6. 不修改 `status='ready'`。ACD 失败时把不含凭据的摘要写入 `file_spaces.last_error`（如 `ACD grant sync failed (unavailable)`），成功对账后清除；`ensureReady` 在 ready 且 `last_error` 非空时惰性重试，`POST /api/files/projects/:id/library/retry` 也会在 ready+error 时重试。

### 触发点

- **Provisioning**：创建/复用 ACD Space 后，先按当前成员执行 Grant diff；全部成功后才 `ready`。标记 ready 后再对账一次，关闭“快照后、ready 前新增成员”的竞态。
- **成员新增**：`acceptInvitation` 提交后触发。
- **角色变更**：`changeMemberRole` 提交后触发；同角色重复 PATCH 也会对账。
- **成员移除**：`removeMember` 提交后触发；本地权限已先撤销。
- **Coordinator**：`ensureBinding`（含 replay）、`resumeBinding`、`revokeBinding` 提交后触发；`pause` 仍保留 Grant。
- **Coordinator binding revoke 对外入口**：新增 `DELETE /api/projects/:projectId/coordinator`，仅绑定请求者、`network:write` scope 可用；本地撤销先提交，ACD 清理失败由 Files 记录并可重试。
- **项目归档**：M4 尚无公开归档 API；若 `projects.status` 变为 `archived`，对账器在下次触发时撤销全部 `wb_` Grant。

### Coordinator 文件路径

Coordinator 的 `file_list/file_search/file_read/file_write/file_move/file_history` 复用现有 Files 工具与代表权限交集（`min(Coordinator 角色, 发起者角色)`）。ACD Grant 按 Coordinator 自身项目角色发放；本地有效角色仍先执行。`viewer` Coordinator 只有 `reader` Grant，且 token 只注册只读工具。`file_write text` 返回固定 `file_ref_id`，`file_read {file_ref_id}`、HTTP `/api/files/projects/:id/refs/:fileRefId` 与 `task_update.result_file_ref_id` 均可回读同一固定版本。

## 真实验收

环境：`wbnext-m1` app（18090）、PostgreSQL、Logto、ACD（18082）、独立 Swarm；真实 Logto Agent B 与两个 demo human 的 web session。脚本 `scripts/m4-02i/verify.ts`。

最近一次运行 `run_id=475f5ed1d7cc`：**47/47 PASS**。

| 场景 | 结果 |
|---|---|
| 新建项目 → Library ready，owner + 初始 Agent 为 writer | PASS |
| ready 后创建 Coordinator binding → writer Grant | PASS |
| 真实 Coordinator Swarm run 调用 `file_list/file_write/file_search` 并成功 | PASS |
| `file_write text` 产生唯一固定 `file_ref` | PASS |
| `file_history` / `file_move` 真实可用；移动后固定 ref 仍读同一版本 | PASS |
| `file_read {file_ref_id}`、HTTP ref 端点、`task_update.result_file_ref_id` / `task_read` / HTTP task 回读 | PASS |
| ready 后邀请成员 → writer Grant；可列目录 | PASS |
| 降级 viewer → reader Grant；写返回 `FORBIDDEN` | PASS |
| 同角色重复 PATCH 两次对账，Grant 集合不变 | PASS |
| 移除成员 → Grant 撤销；旧 human session 404、旧 Agent token 失败 | PASS |
| Coordinator 跨项目 `file_list` → `FORBIDDEN` | PASS |
| viewer Coordinator → reader Grant，可读、写工具不可用 | PASS |
| binding revoke → Coordinator Grant 撤销，旧 token 403 | PASS |
| ACD 停机时新增成员：本地提交成功、Library 保持 ready、`last_error` 标记待重试、无半套 Grant | PASS |
| ACD 停机时新建项目：Library `error`，无 acd_space_id/ready_at，不误报 ready | PASS |
| ACD 恢复后 retry：补 Grant、清 `last_error`、Library ready | PASS |
| 停机项目恢复后 retry：ACD 仅 1 个 Space、每人 1 条 Grant | PASS |
| 第二次 retry 幂等，Grant 集合不变 | PASS |
| app `/healthz`、`/readyz` 200 | PASS |

## 回归与检查

- `bun run typecheck`：PASS。
- `bun run test`：142 pass / 113 skip / 0 fail（无 `TEST_DATABASE_URL`）。
- 目标机隔离 PostgreSQL（app 容器内）：
  - Files 10、Project 6、Board 15、Network 32、Coordinator 14、Representative 15、Task tools 5；合计 **97 pass / 0 fail**。
- app 重建/重启后 `/healthz`、`/readyz` 200；ACD `/healthz`、`/readyz` 200。
- `git diff --check`：PASS。
- 旧 8792 `agent-network.service` 保持 active；未改旧服务/旧库/旧端口；未 `down -v`。

## 已知限制

- 对账器用进程内锁串行化单实例；若未来多 app 副本，需要 PostgreSQL advisory lock（或单写者队列）。
- `last_error` 在 ready Library 上表示“最近一次 Grant 同步失败”，不是 ACD Space 不可用；文件调用会按本地权限先执行，缺失 Grant 的新成员仍会被 ACD 拒绝，直到重试成功。
- 项目归档尚无公开 API；对账器只在状态已变为 `archived` 后被调用时回收。
- ACD 仍有短期 JWT 语义：撤 Grant 后旧 token 在 `exp` 前仍能通过认证，但无 Grant 返回 404。
- Viewer Coordinator 的写工具不注册（只读 scope 子集），不是返回 `FORBIDDEN`；普通 human/Agent viewer 写仍由 Files 本地校验返回 `FORBIDDEN`。
- 未新增 ACD 共享宽 Grant 或 service 代写；所有用户读写仍用用户 JWT。

## 边界声明

未提交、未推送、未部署旧服务；未修改旧 8792/systemd/旧 SQLite；未 `down -v`；未改 `0001–0007`。
