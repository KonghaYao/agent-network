# m6-33 Board 分组列表视图

日期：2026-12-10（目标机 UTC）
对象：`webots-next-app:m6-33-board-list`，M6 栈 `wbnext-m6`
范围：只改 V2 前端与测试；未改后端、权限、数据库；未改 V1；未发群消息。

## 实现

- Board 默认视图改为按状态分组的分组列表（pending / running / blocked /
  done / closed），旧 5 泳道 Kanban 保留为顶部“看板”切换项。
- 组头：chevron、状态图标、名称、计数；按钮带 `aria-expanded`，可折叠，
  默认全部展开；空分组隐藏。
- 行（`min-h-12`，约 48px）：状态图标、单行省略标题、负责人、来源群、
  Todo `done/total`、更新时间、回执、`…` 菜单。blocked/closed 原因以
  次要小标签显示；390px 下来源与回执让位，原因与负责人/时间保留。
- 行整体是任务详情链接，支持鼠标与键盘 Enter；菜单保留“打开详情 /
  移动到…”，新增“仅自己隐藏”（复用现有 `/api/tasks/:id/hide` 与撤销 toast）。
- 顶部保留搜索、负责人、来源筛选、刷新、新建任务；新增“列表 / 看板”
  分段切换，默认列表。列表和看板共用同一份筛选结果、菜单动作和隐藏动作。
- 容器查询（`@container` / `@min-[400px]`）适配 520px 右栏与 390px 抽屉；
  颜色全部使用现有主题 token，暗色跟随 `prefers-color-scheme`。

主要文件：

- `apps/web-next/src/features/tasks/components/task-list.tsx`（新增）
- `apps/web-next/src/features/tasks/pages/board-page.tsx`
- `apps/web-next/src/features/tasks/components/task-card.tsx`
- `apps/web-next/src/features/tasks/components/board-lane.tsx`
- `apps/web-next/src/features/tasks/components/board-dnd.tsx`
- `apps/web-next/src/lib/mock/project-state.ts`（mock 任务的来源群）
- `apps/web-next/src/features/tasks/pages/board-page.test.tsx`
- `apps/web-next/src/features/projects/pages/project-detail-page.test.tsx`

## 测试

- web-next `typecheck` / `lint` / `format:check` / `build` 通过。
- vitest：65 files / 371 tests / 0 failed（原 365 + 新增/改写 6）。
- 覆盖默认分组与计数、折叠、行字段、行点击/键盘、菜单移动/隐藏、
  负责人/来源/搜索筛选、空分组隐藏、列表↔看板共享筛选、200 上限、
  新建、项目空态与筛选空态。
- 详见 `tests.txt`。

## 真实 UI（m6_jia）

- 项目：`App Shell 验收`（`11fd4659-323c-40c8-a630-e376f01dd62e`，m6_jia owner）。
  该项目有 pending / running / blocked / done 四组；closed 分组行为由单测
  fixture（`prj_peri_close`）覆盖。
- `ui-acceptance.json` 7/7：
  - 默认列表、组头计数、列表/看板 aria 状态；
  - 1440 页面与 519px 右栏 `scrollWidth == clientWidth`；
  - pending 组折叠后 `aria-expanded=false` 且行数为 0，计数保留；
  - 行菜单包含打开详情、进行中、受阻、已完成、已关闭、仅自己隐藏；
  - 390px 抽屉 `document.scrollWidth=390`、`innerWidth=390`；
  - 暗色主题截图。
- 截图：`ui/ui-01-panel-list-1440.png`、`ui-02-panel-collapsed-1440.png`、
  `ui-03-row-menu-1440.png`、`ui-04-kanban-view-1440.png`、
  `ui-05-panel-list-dark-1440.png`、`ui-06-mobile-390.png`。
- 脚本：`scripts/m6/accept-board-list-ui.py`。仅导航、折叠、开菜单、切视图；
  DB 复核最近 2 小时群消息 0、任务更新 0（`db.txt`）。

备注：m6_jia 在公网 Logto issuer 下的 `users.id` 与旧 loopback issuer
（`webots.hpxing.com.cn:18444`）不同，所以旧数据里由 loopback 身份拥有的
“新产品调研”当前账号看不到；证据使用当前账号 owner 的 `App Shell 验收`。

## 构建与发布

- 镜像：`webots-next-app:m6-33-board-list`，
  `sha256:0647446f6452b6856738efed733f25e18642ab291a45953c73ae9f8a62bb104e`。
- 源目录：`/opt/webots-next-m6/repo-m6-33-board-list`。
- `.env` 备份：
  `/opt/webots-next-m6/.env.bak-m6-33-board-list-20261210T013214Z`（0600）。
- 只重建 app：
  `docker compose --project-name wbnext-m6 --env-file .env
  -f repo-m6-33-board-list/deploy/next/compose.yaml
  -f compose.acd.override.yaml --profile app
  up -d --no-deps --force-recreate app`。
- `healthz=200`、`readyz=200`（`health.txt`）；无迁移。

## 回滚

1. `.env` 恢复
   `/opt/webots-next-m6/.env.bak-m6-33-board-list-20261210T013214Z`（0600）。
2. `WEBOTS_APP_IMAGE=webots-next-app:m6-32-msgops`，
   `WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-32-msgops`。
3. 同一条 compose `up -d --no-deps --force-recreate app`。
4. 本轮无迁移，无需 schema 降级。

## 边界与剩余

- 列表只使用 TaskView 现有字段；没有父子任务、标签、PR、优先级等参考图
  中 V2 不存在的数据，未伪造。
- blocked/closed 原因在行内截断显示，完整文本在 `title` 与任务详情中。
- 列表视图不提供拖拽；状态变更通过 `… → 移动到…`，与看板共用同一 mutation。
- 隐藏动作只影响当前用户；撤销依赖现有 unhide API，未新增后端能力。
- 旧 V1 `/Users/konghayao/code/ai/agent-network` 未改动。
