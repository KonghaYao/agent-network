# m6-35 Board 精简：移除看板与筛选

日期：2026-12-10（目标机 UTC）
对象：`webots-next-app:m6-35-board-clean`，M6 栈 `wbnext-m6`
范围：V2 Board 前端；未改后端、权限模型、数据库或 V1；未发送群消息。

## 需求与结果

用户要求 Board 不再提供“列表/看板”切换，并删除搜索、负责人、来源筛选
与筛选数量区域。现在：

- Board 永远渲染分组列表：五个状态分组、可折叠组头、组内计数、行内
  Todo（m6-34）、行操作菜单、新建任务、刷新、200 行上限提示全部保留。
- 页面不再渲染视图切换、Kanban、筛选栏、筛选计数或“没有匹配的任务”
  分支；加载、错误、空项目状态保留。
- 列表展示服务端返回的全部任务（`PROJECT_TASKS_LIMIT` 200 上限不变），
  200 上限提示改为“服务端暂未提供游标分页”，不再提示用筛选缩小范围。
- 头部保留总数与“5 个状态分组”，分组计数仍在组头。

## 前端改动

- `features/tasks/pages/board-page.tsx`
  - 删除 `view` 状态、`BoardViewToggle`、`BOARD_VIEW_OPTIONS`、`BoardDnd`
    分支、Kanban 加载骨架和泳道文案。
  - 删除 `filters` 状态、`BoardFiltersBar`、`filtered`/`filtering`、
    “清除筛选”与筛选空态。
  - `lanes` 直接由全部任务分组；空项目走独立空态。
- `features/tasks/components/board-filters.tsx`（删除）：筛选条组件。
- `features/tasks/lib/board-filters.ts`（删除）：筛选类型/过滤函数；
  分组逻辑迁到 `features/tasks/lib/task-groups.ts`（`TaskLanes`、
  `groupTasksByStatus`）。
- `features/tasks/components/task-list.tsx`：只改分组类型导入路径。
- 旧 Kanban 组件 `board-dnd.tsx`、`board-lane.tsx`、`board-collision.ts`
  及其碰撞测试保留文件，但已不被 Board 页面或任何路由引用；本轮未改
  其行为，避免扩大范围。
- 未改后端 API、MCP、权限、迁移；未新增请求参数。

## 测试

- `apps/web-next`：`typecheck` / `lint` / `format:check` / `build` 通过；
  vitest **65 files / 375 tests / 0 failed**（原 378，删除 3 个看板/筛选用例）。
- `board-page.test.tsx`（15 tests）覆盖：分组渲染与计数、折叠、
  **无视图切换**、**无搜索/负责人/来源筛选**、**无泳道**、行内 Todo
  勾选/回滚/只读、长 Todo 折叠、390px、200 上限、新建、移动、隐藏、
  空项目。
- 根 `typecheck` 通过；本轮未改后端，未重复跑 DB 集成。

详见 `tests.txt`。

## 真实 UI（m6_jia）

- 项目：`App Shell 验收`（`11fd4659-323c-40c8-a630-e376f01dd62e`）。
- `ui-acceptance.json` 9/9：
  - 分组列表：待处理/进行中/受阻/已完成，组头计数保留；
  - 视图切换、列表/看板按钮、筛选标题、搜索、负责人、来源控件计数全为 0；
  - 待处理组可折叠，折叠后行隐藏且计数不变；
  - 任务 `P2 验收：Board 与任务详情` 行内 Todo（2/3）仍在；
  - 行菜单仍含打开详情、进行中/受阻/已完成/已关闭、仅自己隐藏；
  - 刷新与新建任务入口仍在；
  - 1440 页面与 519px 右栏、390px 页面与 358px 抽屉均无横向溢出；
  - 暗色截图；只读导航，未发送群消息、未修改任务。
- 截图：
  - `ui/ui-01-grouped-list-1440.png`
  - `ui/ui-02-full-page-1440.png`
  - `ui/ui-03-row-menu-1440.png`
  - `ui/ui-04-grouped-list-dark-1440.png`
  - `ui/ui-05-mobile-390.png`
- 脚本：`scripts/m6/accept-board-clean-ui.py`（真实登录；只读导航/菜单/
  截图，不发消息）。

## 构建与发布

- 镜像：`webots-next-app:m6-35-board-clean`，
  `sha256:c42ceb1d9fbf45d436f2acf4a1fd773a6c1b18f1b01c7df45affbfcfe9f1df47`。
- 源目录：`/opt/webots-next-m6/repo-m6-35-board-clean`（rsync 本工作区）。
- `.env` 备份：
  `/opt/webots-next-m6/.env.bak-m6-35-board-clean-20261210T023645Z`（0600）。
- 只重建 app（未动 postgres/logto/acd/swarm，未跑迁移）：
  `docker compose --project-name wbnext-m6 --env-file .env
  -f repo-m6-35-board-clean/deploy/next/compose.yaml
  -f compose.acd.override.yaml --profile app
  up -d --no-deps --force-recreate --wait app`，
  并显式 `WEBOTS_APP_IMAGE=webots-next-app:m6-35-board-clean`、
  `WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-35-board-clean`。
- 容器 `wbnext-m6-app-1` healthy；`healthz=200`、`readyz=200`（`health.txt`）。

## 回滚

1. `.env` 恢复
   `/opt/webots-next-m6/.env.bak-m6-35-board-clean-20261210T023645Z`（0600）。
2. `WEBOTS_APP_IMAGE=webots-next-app:m6-34-board-todos`，
   `WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-34-board-todos`。
3. 同一条 compose `up -d --no-deps --force-recreate app`。
4. 本轮无迁移，无需 schema 降级。

## 边界与剩余

- 旧 V1（`/Users/konghayao/code/ai/agent-network`）未改。
- 看板组件文件仍在仓库但无引用；如需彻底删除可后续连同 `@dnd-kit`
  依赖一起清理，本轮按需求保留以缩小风险。
- 筛选删除后 200 条上限无法在页内缩小范围；这是用户明确要求的取舍。
