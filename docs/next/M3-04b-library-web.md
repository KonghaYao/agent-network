# M3-04b · Library 文件界面（ACD）

日期：2026-12-05
状态：**PASS（本任务范围）**
范围：在现有 V2 Web 项目壳内实现 ACD Library 文件界面，复用 M3-03a 的文件 HTTP/MCP 契约；新增一个最小分享 HTTP 入口。未做 Coordinator/Swarm/PWA，未改旧服务、旧库或旧端口。

## 路由与组件

| 路由 | 内容 |
|---|---|
| `/projects/:id/library` | Library 根目录、固定模板树、面包屑、文件列表、搜索 |
| `/projects/:id/library?path=/Research` | 固定模板目录；支持任意子目录 |
| `/projects/:id/library?path=/Research&file=<id>` | 当前版本文件详情 |
| `/projects/:id/library?path=/Research&file=<id>&version=<id>` | 固定版本读取 |

- `apps/web/src/library/LibraryView.tsx`：目录树、面包屑、列表、搜索、新建、上传、分页与路由状态。
- `apps/web/src/library/FilePanel.tsx`：预览/原文、下载、历史、固定版本、恢复、移动与分享入口。
- `apps/web/src/library/FileEditor.tsx`：基于 `base_version` 的编辑、冲突对比与合并保存。
- `apps/web/src/library/MarkdownPreview.tsx`：不经过 HTML 字符串的安全 Markdown 子集（标题、列表、引用、表格、代码块、链接）。
- `apps/web/src/library/{NewFileDialog,MoveDialog,ShareDialog}.tsx`。
- `apps/web/src/lib/library-api.ts`：文件 DTO、CSRF 变更请求、UTF-8/base64 与浏览器文件读取。
- `apps/web/src/library/library.css`、`library-markdown.css`：1440/390 布局与安全内容样式。
- `apps/web/src/projects/ProjectPage.tsx`：Library 从占位切换为真实界面；Coordinator 仍为明确占位。

## HTTP 契约

复用：

- `GET /api/files/projects/:id/entries`、`GET .../search`、`GET .../files/:fileId`、`GET .../versions`。
- `POST /api/files/projects/:id/writes`（`request_id`、`path` 或 `file_id + base_version`、`data_base64`）。
- `PATCH /api/files/projects/:id/files/:fileId`（`expected_revision`、同空间 `path`）。
- `POST /api/files/projects/:id/library/retry`、`DELETE /api/files/shares/:shareId`。
- `GET /files/download?ticket=...`。

最小补充：

- `POST /api/files/projects/:id/files/:fileId/shares`（可选 `version_id`）调用现有 ACD share 能力，返回 5 分钟临时下载 URL、`shareId` 与到期时间；要求 `file:write` 与项目 writer 角色。没有新增表或迁移。
- `FileReadResult` 增加 `revision`（从 ACD file 直接映射），用于移动/重命名的 `expected_revision`，避免额外猜测或列目录。MCP `file_read` 同步输出该字段。
- 修正 `file_read` 作者显示名查表参数（传入 ACD actor 而非已解析的 userId），文件详情与列表作者一致。

## 行为约束

- 列表列：名称、大小、作者、版本、更新时间；桌面表格、手机卡片，长文件名/中文换行，不产生页面横向滚动。
- Markdown/纯文本 ≤256 KiB 内联；Markdown 安全渲染与原文切换。二进制或大文件只提供临时下载链接，不伪造预览。
- 编辑保存始终追加新版本；`STALE_REVISION` 显示远端最新内容并保留本地输入，可选择采用远端、基于最新继续编辑或直接保存本地合并结果。
- 历史版本按 ACD 顺序列出；固定版本使用 `version_id` 读取，源文件继续更新后仍可读；恢复固定版本会基于当前 head 追加新版本。
- 中文文件名、正文与 metadata 精确筛选复用 `file_search`；分页使用服务端 cursor。
- 移动/改名仅同空间，使用 revision 条件；目标冲突显示错误并刷新。
- 分享标题明确“5 分钟临时下载能力”，撤销后旧链接立即 404；UI 不把临时 URL 当作固定交付。
- viewer 只读：隐藏新建/上传/编辑/移动/分享；服务端仍复核并返回 403。模板外路径在 UI 显示明确错误，服务端拒绝写入。
- ACD 停止时 Library 显示“Library 暂时不可用”与重试/重试初始化；恢复后普通重试即可重新加载，不创建第二个 Space。

## 真实验收

环境：目标机 `wbnext-m1` app 18090、PostgreSQL、Logto、ACD `wbnext-m1-acd-1`；两个真实人类 Logto 身份（Owner / Member）。

Playwright：**63/63 断言，0 未预期控制台错误，0 页面异常**，13 张 1440×900 / 390×844 脱敏截图。覆盖：

- 真实双人登录、项目创建、Library 就绪与固定模板。
- A 新建长中文 Markdown（表格/代码块），B 读取。
- A 保存 v2，B 基于 v1 保存触发冲突；显示 v2、保留 B 输入，采用远端合并后保存 v3。
- 历史 v1/v2/v3；固定 v1 在 A 更新 v4 后仍可读；恢复 v1 生成 v5。
- 中文正文/文件名搜索、metadata 精确筛选。
- 同空间移动/改名；UI 上传文本与 300 KiB 二进制；二进制下载票据与撤销 404。
- 显式分享链接下载 200、撤销 404。
- viewer 只读 UI；viewer 直写 403；不存在项目 404；模板外 UI 错误与服务端拒绝。
- ACD 停止错误/重试，恢复后重新加载。
- 1440 与 390 无横向溢出；390 单栏、目录树在文件详情隐藏；Board/Messages 回归 smoke。

证据：`evidence/m3-04b/`（`result.json`、`screenshots/`、`README.md`、`checks.txt`、`health.txt`）。

## 验证

- `bun run typecheck`：通过。
- `bun run test`：108 pass / 65 skip / 0 fail（无 `TEST_DATABASE_URL`）。
- `bun run build:web`：通过。
- app 重建/重启后 `/healthz`、`/readyz` 200；ACD `/healthz`、`/readyz` 200；旧 8792 systemd active、未改。
- `git diff --check`：通过。

## 已知限制

- 内联编辑仅限服务端可内联的文本版本（≤256 KiB）；更大文本或二进制只能下载。
- 临时分享固定 5 分钟，没有组织级分享列表/审计 UI。
- 没有文件删除、复制、实时协同、PWA、Coordinator 或 Swarm 改动。
- 目录树只显示固定模板顶层；子目录通过列表和面包屑进入，未做懒加载计数。
- 分页按钮复用服务端 cursor；本轮验收数据量未覆盖 10k 文件。
- 未提交、未推送、未部署旧服务；未修改旧库/旧端口，未 `down -v`。
