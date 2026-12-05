# M3-03a · 项目 Space、`0002_files` 与六个文件工具

日期：2026-12-05
状态：**PASS（本任务范围）**
范围：独立 V2 栈接入 ACD v2.0.1 动态身份；项目 Library 模板、固定版本引用、分享审计与六个 Files MCP/HTTP 工具。不含 Library Web UI、聊天附件、Coordinator/Board UI。

## 交付

### 迁移

- `0002_files.sql`：`file_spaces`、`file_refs`、`file_shares`。
  - `file_spaces`：`organization_id`、`project_id`、`purpose(library|workspace)`、`acd_space_id`、`template text[]`、`status(provisioning|ready|error)`、`request_key`、`last_error`、`ready_at`、时间戳。
  - 每项目一个 library、每组织一个 workspace、`acd_space_id` 唯一、`request_key` 唯一；`ready` 必须同时有 ACD space id 与 `ready_at`。
  - `file_refs`：固定 `(space, acd_file, acd_version)`，保存 path/name/mime/size/author/version_seq/sha256/metadata/source_ref；唯一 `(space_id, acd_file_id, acd_version_id)`。
  - `file_shares`：space/file/version、ACD share id、scope、expires、revoked_at、created_by。
- `0006_file_refs_foreign_keys.sql`：补上 `message_attachments.file_ref_id` 与 `tasks.result_file_ref_id` 的外键。
  - 原因：全新库按文件名先执行 `0002`，此时 `0003/0005` 尚未建表；把跨表外键放到 `0006` 可同时满足全新库与已应用 0003/0005 的目标库。

首次、重复迁移与负例已在目标库验证：重复迁移 `applied=[]`；重复 library、重复 ACD space、重复 version ref、`ready` 缺 ACD id、非法 purpose 均被约束拒绝。

### ACD 适配器

- `adapters/acd`：
  - EdDSA/Ed25519 短期 JWT：`iss/aud/sub=user_id/iat/nbf/exp`，默认 45s，硬限制 60s；ACD 忽略客户端自报作者。
  - 用户读写只用用户 JWT；服务 token 仅用于建 Space、Grant、Share 管理。
  - 超时/瞬时故障返回 `UNAVAILABLE`；写入超时先按路径/头部 hash + author 对账，不盲目重发。
  - 错误映射：404 → `NOT_FOUND`，403 → `FORBIDDEN`，409 `version_conflict` → `STALE_REVISION`，`request_conflict`/`path_conflict` → `CONFLICT`，413 → `INVALID_ARGUMENT`。
- 运行配置只从目标机 env/文件读取：
  - `ACD_URL`、`ACD_SERVICE_TOKEN`、`ACD_TRUSTED_ISSUER`、`ACD_TRUSTED_AUDIENCE`
  - `ACD_SIGNING_PRIVATE_KEY_FILE`（只读挂载）、`ACD_TIMEOUT_MS`、`ACD_TOKEN_TTL_SECONDS`
- app 未配置或签名密钥不可读时不注册文件工具/路由，`/readyz` 的 ACD 检查不通过，不伪造可用性。

### 项目 Space

- 创建项目事务内插入 `file_spaces(status='provisioning', request_key=uuid)`；提交后由 Files 创建固定模板 Space。
- Space 名 `WeBots project <projectId>`，固定目录 `/Research`、`/Decisions`、`/Deliverables`；ACD 固定模板拒绝模板外写入。
- 每个当前项目成员按角色授予 ACD Grant（viewer→reader，其余→writer）；服务 actor 保持 owner。
- 只有 ACD 返回 space id 且全部 Grant 成功后才置 `ready`；失败置 `error` 并保留 `last_error`，可重试。
- 重试复用同一 `request_key`；ACD 超时时按唯一 Space 名对账，不创建第二个 Space。
- 旧项目（0002 之前创建）首次访问文件工具时补建 provisioning 行并初始化。

### 六个工具

| MCP | HTTP | 语义 |
|---|---|---|
| `file_list` | `GET /api/files/spaces`、`GET /api/files/projects/:id/entries` | 列可访问 library 或目录；返回稳定文件/版本 ID、path、author |
| `file_search` | `GET /api/files/projects/:id/search` | 名称/路径/正文/metadata；查询前后复核成员资格 |
| `file_read` | `GET /api/files/projects/:id/files/:fileId` | 当前或固定版本；≤256 KiB UTF-8 文本内联，否则 5 分钟下载票据 |
| `file_write` | `POST /api/files/projects/:id/writes` | 新建 path 或 `file_id+base_version`；`data_base64`/`source` 二选一；request_id 幂等 |
| `file_move` | `PATCH /api/files/projects/:id/files/:fileId` | 同空间移动/改名，`expected_revision` 条件 |
| `file_history` | `GET /api/files/projects/:id/files/:fileId/versions` | 版本/作者/固定版本 ID；历史读取仍走当前权限 |

附加内部/管理 HTTP：`POST /api/files/projects/:id/library/retry`、`DELETE /api/files/shares/:id`、`GET /files/download?ticket=...`。
下载票据是 ACD 短时 share；票据放在 query，app 请求日志只记录 path，不记录凭据。

## 真实验收

环境：目标机 `wbnext-m1` app（18090）、PostgreSQL、Logto、ACD spike `wbnext-m1-acd-1`（`webots-next-acd:4bf57b8-wb1`，`acd:8090`）。脚本 `scripts/m3-03a/acceptance.ts` 在 `wbnext-m1_backend` 网络内用真实 Agent A/B Logto token 调用。

| 场景 | 结果 |
|---|---|
| 建项目 → 3 个模板目录；重复 request → 1 个 library | PASS |
| Library ready 前有 ACD space id + Grant；失败保留 error | PASS |
| A 写 v1、B 写 v2；author 分别 A/B | PASS |
| 固定 v1 在 v2 后仍可读；当前读 v2 | PASS |
| 旧 `base_version` → `STALE_REVISION`，含 current head | PASS |
| `file_history` 顺序、作者、分页 | PASS |
| 中文文件名/正文搜索 | PASS |
| 同空间 move；固定 ref 路径不因移动改写 | PASS |
| 同 actor 重放同 request → 同 version；不同输入 → `CONFLICT` | PASS |
| 300 KiB 文件 → ticket；下载 200；撤销 share 后 404 | PASS |
| 跨项目/未授权 → `NOT_FOUND` | PASS |
| 删除 B 的 ACD Grant 后旧 token 读取 → `NOT_FOUND`；恢复 Grant 后可读 | PASS |
| 跨空间复制使用 `source`，`source_file_ref_id` 记录 | PASS |
| 固定模板外写入 → `FORBIDDEN` | PASS |
| ACD 停止时建项目 → `error`，不误报 ready；恢复后 retry → `ready`，ACD 仅 1 个 Space | PASS |
| HTTP list/write/read/versions/search/move | PASS |
| `tools/list` | 6 file + 5 network + `network_me` = 12 |

说明：M1/M2 的 Network 工具实际为 `network_me` + `network_rooms/search/read/send/inbox` 五个，合计六个；加上六个 Files 工具共 12 个。未额外伪造第七个 Network 工具。

## 验证命令

- `bun run typecheck`：PASS。
- `bun run test`：107 pass / 65 skip / 0 fail（无 `TEST_DATABASE_URL`）。
- 隔离 PostgreSQL 集成：Files 5 pass；Network 18 pass；Project 6 pass；Board 12 pass。
- app `/healthz` 200、`/readyz` 200（postgres/logto/acd ready）；ACD `/healthz`、`/readyz` 200。
- ACD 停止期间 app `/readyz` 503（`acd_unreachable`），恢复后 200。
- 旧 8792 服务 `agent-network.service` 保持 active，未修改。

## 已知限制

- 本轮不包含 Library Web UI、聊天附件、Coordinator/Board UI、10k/PWA。
- 项目成员在 Library ready 之后新增时不会自动补 ACD Grant；本地成员校验仍先执行，但文件调用会因 ACD 无 Grant 返回 `NOT_FOUND`。该缺口已由 M4-02i（`docs/next/M4-02i-grants.md`）补齐。
- ACD share 为 5 分钟能力票据；票据泄露在有效期内可被持有者下载，撤销后立即 404。
- 未实现 Service actor 代写的作者追溯（本轮用户写入均用用户 JWT）。
- 未 `down -v`；未提交、推送或部署旧服务。
