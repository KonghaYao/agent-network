# M3-04a · 项目、Board 与 My Tasks Web

日期：2026-12-05
状态：**PASS（本任务范围）**
范围：在现有 V2 Web 上接入真实 Project/Board HTTP API 与 Logto 会话，交付项目列表/详情、Board、Task/Todo、依赖、Activity、成员与 My Tasks。只做前端与静态 SPA 壳路由；未新增后端契约、迁移、权限语义或旧服务改动。

## 路由

| 路由 | 内容 |
|---|---|
| `/`、`/projects` | 当前组织项目列表、搜索、最近访问、空态/加载/错误/重试、创建项目 |
| `/projects/:id` | 项目壳，默认 Board；固定导航 Coordinator / Groups / Board / Library |
| `/projects/:id/board` | 五态分组、状态/负责人/来源群筛选、创建任务 |
| `/projects/:id/activity` | 项目 Activity（任务/依赖/成员/群事件，按权限裁剪来源） |
| `/projects/:id/members` | 成员列表、邀请、角色变更、移除、待接受邀请链接 |
| `/projects/:id/groups` | 项目群只读列表与消息跳转 |
| `/projects/:id/coordinator`、`/library` | 明确占位，不伪造功能 |
| `/tasks` | My Tasks：分配给我 / 我创建 / 受阻 / 结束 |
| `/tasks/:id` | 任务详情：编辑、Todo、依赖、revision 冲突、任务 Activity |

`/projects`、`/projects/*`、`/tasks`、`/tasks/*` 在 `apps/server/src/http/routes/web.ts` 只返回静态 SPA 壳；项目/任务存在性与权限仍由 `/api/projects/*`、`/api/tasks/*` 判定，HTML 不泄露对象是否存在。

## 前端结构

- `apps/web/src/App.tsx`：极简路径匹配（无新增路由依赖），保留登录/加载/错误壳。
- `lib/project-api.ts`：Project/Board DTO 与全部现有 HTTP 调用；变更请求带 CSRF。
- `lib/board-rules.ts`：状态图标/标签、服务端状态机允许的迁移、角色与任务/Todo 写权限、格式化。
- `projects/ProjectsPage.tsx`：列表/搜索/最近访问（按 user 存储 localStorage）。
- `projects/CreateProjectDialog.tsx`：名称、描述、可选成员、可选项目群；`requestId` 幂等且重复点击禁用。
- `projects/ProjectPage.tsx`：项目壳、导航、404/403、邀请接受链接。
- `projects/BoardView.tsx` + `CreateTaskDialog.tsx`：五列分组、筛选、来源/负责人/进度/Todo 数。
- `projects/ActivityView.tsx`、`MembersView.tsx`、`GroupsView.tsx`、`ProjectPlaceholder.tsx`。
- `tasks/TaskDetailPage.tsx`：任务表单、快速完成/关闭/重开、revision 冲突与最新值。
- `tasks/TodosSection.tsx`：Todo 增删改、负责人/状态/原因、进度、Todo 冲突。
- `tasks/DependenciesSection.tsx`：依赖增删、环/重复错误映射。
- `tasks/MyTasksPage.tsx`：跨项目四类筛选与同一 task_id 跳转。
- `components/MemberPicker.tsx`：从共同会话成员选择，或手动输入组织 User ID；没有新增用户目录 API。
- `workspace.css` / `projects.css` / `tasks.css`：共享壳与页面样式；所有 TSX/CSS 文件均 <1000 行。

## 行为约束

- 权限完全依赖服务端：非项目成员的 `/api/projects/:id` 与任务深链接返回 404；Board/Task 的只读判断仅用于隐藏无效操作，服务端仍复核。
- 来源会话：`TaskView.sourceHidden` 显示“来源会话不可见”；Activity 只渲染白名单字段，来源不可见时不显示房间/消息 ID。
- revision 冲突（409 `STALE_REVISION`）刷新服务器最新值，但保留表单中未提交输入；可“采用最新值”或显式用最新 revision 重试。
- 受阻/关闭必须填写原因；完成状态仍由服务端校验 Todo 与依赖。
- 关闭/重开、改派、Todo 负责人、依赖环拒绝均使用现有 API，无新契约。
- 邀请不新增收件箱契约：管理员生成邀请链接 `/projects/:id?invitation=<id>`，受邀者用被邀请账号打开并接受。
- 明确未实现：Coordinator 会话/运行 UI、Library 文件树/编辑/搜索 UI、ACD UI、PWA、虚拟列表、10k 压测。

## 真实验收

- 目标机 app 18090 + 真实 Logto + PostgreSQL；两个人类真实登录且 user_id 不同。
- 创建合成项目、可选成员、项目群；五态切换、Todo 增删改、改派、依赖环、revision 冲突、My Tasks 同一 task_id、Activity、邀请接受、角色 viewer 只读、移出项目 404、非成员项目/任务深链接 404、Board 错误重试、重复点击幂等、弹窗键盘、深链接登录回跳。
- Playwright：28/28 断言、0 控制台错误、15 张 M3-04a 脱敏截图；另加 M2 桌面/移动消息回归截图。1440×900 与 390×844 无横向溢出，390 下 Board 单列。
- M1 登录/退出与 M2 消息页回归包含在同一脚本。
- 证据：`evidence/m3-04a/`。

## 验证

- `bun run typecheck`：通过。
- `bun run test`：108 pass / 65 skip / 0 fail（无 TEST_DATABASE_URL）。
- 目标机隔离测试库：Project 6、Board 12、Network 32、Files 5，共 55 pass / 0 fail；未使用 app 数据库。
- `bun run build:web`：通过。
- app 重建/重启后 `/healthz`、`/readyz` 200；旧 8792 仍 200 未动。
- `git diff --check`：通过。
- 未提交、未推送、未部署旧服务；未 `down -v`。

## 已知限制

- 没有组织级用户目录；成员选择来自共同会话成员或手动 User ID。
- 邀请接受依赖管理员转发带 `invitation` 的链接，没有邀请收件箱。
- Board 一次性读取最多 200 条任务；更多任务需按状态/负责人/来源筛选。
- 页面无实时推送，权限变化在刷新/下一次请求时生效。
- Library/Coordinator 只有固定入口与占位说明。
