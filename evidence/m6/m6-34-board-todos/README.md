# m6-34 Board 列表行内 Todo

日期：2026-12-10（目标机 UTC）
对象：`webots-next-app:m6-34-board-todos`，M6 栈 `wbnext-m6`
范围：V2 Board 分组列表；未改 V1、未改权限模型、未新增迁移、未发群消息。

## 需求与结果

用户反馈 Todo 只在任务详情里，检查困难。现在 Board 分组列表的每个任务行
在标题下直接显示 Todo 清单（复选框 + 标题 + 可选负责人），可在行内完成，
不必打开详情；原有进度徽标、回执、状态原因和 `…` 菜单全部保留。

## 后端列表投影

- `TaskView` 新增 `todos: TodoView[]`；详情仍为详情，`TaskDetailView` 继续
  继承该字段，原有 HTTP/MCP 详情响应形状不变（只多出列表也会返回的字段）。
- `taskViews` 在原有计数查询之后增加 **一次** 批量查询：
  `todos where task_id = any(taskIds)`，左连 `users` 取负责人显示名，按
  `task_id, sort_key, id` 排序后在内存分组。任务数 1 或 200 都只有这一条
  Todo 查询，没有 N+1。
- `taskDetail` 直接复用同一投影，不再单独查一次 Todo。
- 权限沿用列表已有的项目成员校验；非成员仍拿不到项目任务。200 条上限仍由
  `BOARD_LIMITS.listMax` 控制；空项目返回 `[]`，无 Todo 的任务返回 `todos: []`。
- 没有迁移；`todos` 表与索引未改。

主要文件：

- `packages/board/src/contracts.ts`
- `packages/board/src/views.ts`
- `packages/board/src/board.integration.test.ts`
- `apps/web-next/src/lib/api/types.ts`
- `apps/web-next/src/lib/mock/project-state.ts`

## 前端列表行

- 新增 `TaskRowTodos`（`task-row-todos.tsx`）：行内 `<ul>`，每条 Todo 一个
  复选框、标题、可选负责人；完成态删除线，受阻/已关闭保留小标签。
- 默认显示前 3 条；超过 3 条显示 `展开更多（+N）` / `收起`，状态保存在
  行组件内。没有 Todo 的任务不渲染任何空块。
- 行结构调整为：任务标题/元数据仍是 `<Link>`，Todo 清单是它的兄弟节点，
  因此 **勾选不会打开详情**；点击标题行仍进入详情。
- 勾选复用既有 `PATCH /api/tasks/:taskId/todos/:todoId`：
  - `onMutate` 取消查询并乐观更新项目任务列表的 todo 状态、`progress`、
    `todoCount`、`doneTodoCount`，复选框与 `2/3 → 3/3` 徽标同时变化；
  - `onError` 回滚整个列表快照并 toast（`STALE_REVISION` 使用现有中文提示）；
  - `onSettled` 失效任务列表/详情缓存，服务端为最终权威。
- 有写权限判定复用 `canWriteTodo`：项目 viewer、无 `task:write`、任务已完成/
  已关闭、或与该任务无关的成员都会看到禁用复选框，并在行内显示只读原因
  （例如“任务已关闭，Todo 只读”）。
- 520px 右栏与 390px 移动端：Todo 行 `min-w-0` + 标题 `truncate`，负责人
  最宽 38%；暗色沿用现有主题 token；无横向溢出。
- 旧看板卡片保持不变（需求允许），本轮未同步 Todo 到卡片。

主要文件：

- `apps/web-next/src/features/tasks/components/task-row-todos.tsx`（新增）
- `apps/web-next/src/features/tasks/hooks/use-board-todo-toggle.ts`（新增）
- `apps/web-next/src/features/tasks/components/task-list.tsx`
- `apps/web-next/src/features/tasks/lib/task-cache.ts`
- `apps/web-next/src/features/tasks/lib/task-rules.ts`
- `apps/web-next/src/features/tasks/pages/board-page.tsx`
- `apps/web-next/src/features/tasks/pages/board-page.test.tsx`
- `apps/web-next/src/features/tasks/components/todo-list.tsx`（复用共享的
  `nextTodoStatus`，详情行为不变）

## 测试

- web-next：`typecheck` / `lint` / `format:check` / `build` 通过；
  vitest **65 files / 378 tests / 0 failed**（原 371 + 本轮 7）。
- 覆盖：行内渲染与进度、乐观勾选不跳转、失败回滚 + toast、刷新后持久、
  已关闭只读原因、可见但无写权限原因、>3 折叠/展开、无 Todo 空块、
  390px 渲染、既有筛选/列表↔看板/200 上限/新建/移动/隐藏。
- 根 `typecheck` 通过；无 DB 的根测试 194 pass / 302 skip / 0 fail。
- DB 集成：Board 18 pass / 0 fail（新增列表 todos 字段、批量、权限、
  200 行上限、空列表）；MCP task tools 5 pass / 0 fail。
- 详见 `tests.txt`。

## 真实 UI（m6_jia）

- 项目：`App Shell 验收`（`11fd4659-323c-40c8-a630-e376f01dd62e`，m6_jia owner）。
- 任务：`P2 验收：Board 与任务详情`（`eeea0580-e51b-4ba0-a155-4e1e81b0aaec`），
  3 个 Todo，其中 2 个已完成。
- `ui-acceptance.json` 13/13：
  - 列表行显示 3 条 Todo 与 2/3；
  - 点击待办复选框不离开 `/board`，立即变为 3/3；
  - 刷新后服务端保持 3/3，再回退到 2/3；
  - 通过详情表单临时新增第 4 条 Todo → 列表默认 `展开更多（+1）` →
    展开显示 4 条 → 删除临时 Todo，恢复 3 条；
  - 390px 移动端 `document` 与 520px 右栏均无横向溢出；
  - 暗色截图；未发送任何群消息。
- 截图：
  - `ui/ui-01-inline-todos-1440.png`
  - `ui/ui-02-toggled-1440.png`
  - `ui/ui-03-collapsed-1440.png`
  - `ui/ui-04-expanded-1440.png`
  - `ui/ui-05-inline-todos-dark-1440.png`
  - `ui/ui-06-mobile-390.png`
- 脚本：`scripts/m6/accept-board-todos-ui.py`（真实登录；仅 Todo 勾选/回退、
  临时 Todo 新增/删除、导航与截图，不发消息）。
- DB 复核：验收窗口内群消息 0；任务仍 pending；Todo 恢复 3 条（2 done /
  1 pending）；活动仅 Todo completed/reopened/created/deleted（`db.txt`）。

## 构建与发布

- 镜像：`webots-next-app:m6-34-board-todos`，
  `sha256:be17872faa2096f64a7d9279a3a7d04f68e06def1e887f83038971862ee5f772`。
- 源目录：`/opt/webots-next-m6/repo-m6-34-board-todos`。
- `.env` 备份：
  `/opt/webots-next-m6/.env.bak-m6-34-board-todos-20261210T021046Z`（0600）。
- 只重建 app（未动 postgres/logto/acd/swarm，未跑迁移）：
  `docker compose --project-name wbnext-m6 --env-file .env
  -f repo-m6-34-board-todos/deploy/next/compose.yaml
  -f compose.acd.override.yaml --profile app
  up -d --no-deps --force-recreate app`，
  并显式 `WEBOTS_APP_IMAGE=webots-next-app:m6-34-board-todos`、
  `WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-34-board-todos`。
- `healthz=200`、`readyz=200`（`health.txt`）；无迁移。

## 回滚

1. `.env` 恢复
   `/opt/webots-next-m6/.env.bak-m6-34-board-todos-20261210T021046Z`（0600）。
2. `WEBOTS_APP_IMAGE=webots-next-app:m6-33-board-list`，
   `WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-33-board-list`。
3. 同一条 compose `up -d --no-deps --force-recreate app`。
4. 本轮无迁移，无需 schema 降级；列表多出的 `todos` 字段对旧镜像无影响。

## 边界与剩余

- 旧 V1（`/Users/konghayao/code/ai/agent-network`）未改。
- 未新增群消息、未新增父子任务、标签、优先级等 V2 不存在的数据。
- 看板卡片未同步 Todo；如需要可后续复用同一 `TaskView.todos`。
- 行内勾选串行：某一行 Todo 请求未完成时，该行复选框暂时禁用，避免并发
  覆盖同一列表快照。
- 列表接口现在为每个 TaskView 附带 todos；MCP `task_list` 的对外 JSON 未
  增加 `todos`（`task_read` 仍返回完整 todos），避免 Agent 列表响应膨胀。
