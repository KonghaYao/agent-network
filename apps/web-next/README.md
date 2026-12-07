# @webots/web-next

WeBots V2 前端的全量重写基线，当前完成 **Shell、消息 Phase 1、项目详情 / 成员 / Activity、Board / 任务 / 我的任务，以及 Library 资料库**。

本应用只负责前端。后端、旧 `apps/web`、部署与线上环境均未修改。

## 当前范围

- React 19 + Vite 7 + TypeScript strict 的可构建工程。
- Tailwind CSS v4 + shadcn/ui（Radix primitives）+ CSS 变量主题。
- React Router v7 路由与 TanStack Query v5 数据层。
- 真实 `/api/me` 登录守卫；401 跳转 `/auth/login`，退出使用 `/auth/logout`。
- 三栏 Shell：导航 / 项目群聊工作区 / 项目上下文窗格。
- 项目、会话列表读取真实 API；MSW mock 仅用于本地开发和测试。
- 项目工作区：中间是群聊多 tab（项目群 + Coordinator），右侧固定 Board / 资料库 / 成员 / 活动窗格；旧 `/board|library|members|activity|groups|coordinator` 链接继续可用。
- 新建项目默认建立以项目名命名的群聊，并自动启用 Coordinator；Coordinator 启用失败不阻塞项目，可在项目内重试。
- Vitest + React Testing Library + MSW 测试。
- **消息 Phase 1**：房间详情、30 条首屏 / 50 条向上分页、虚拟化只读时间线、未读分隔、`?message=` 深链、3 秒可见性感知增量同步、移动端列表与返回、已读上报。Composer、附件、置顶、撤回、搜索、Inbox、治理不在本阶段。
- **Library（P3）**：文件树 / 列表、排序、搜索、游标分页、Markdown/文本查看与编辑、版本历史与文本恢复、XHR 上传进度、移动、5 分钟临时分享/撤销、viewer 只读、初始化 503 重试。

**明确未实现：** Library 删除（后端无删除端点）、房间附件复制的 Library 入口（无附件列表端点）、联系人备注/标签、项目编辑/归档、实时订阅（SSE/WebSocket）、OAuth 自研、服务端改造。

## 技术栈

| 层             | 选择                                                         |
| -------------- | ------------------------------------------------------------ |
| UI             | React 19、Tailwind CSS v4、shadcn/ui、Radix primitives、CVA  |
| 构建           | Vite 7、TypeScript 5.9（strict）                             |
| 路由           | `react-router-dom` v7、`createBrowserRouter`                 |
| 数据           | `@tanstack/react-query` v5                                   |
| 表单           | `react-hook-form` + `zod` + `@hookform/resolvers`            |
| 图标/通知/日期 | `lucide-react`、`sonner`、`date-fns`                         |
| 测试           | Vitest、React Testing Library、MSW                           |
| 质量           | ESLint 9 flat config、typescript-eslint typed lint、Prettier |

## 目录

```text
apps/web-next/
├── public/
│   ├── favicon.svg
│   └── mockServiceWorker.js      # MSW 浏览器 worker（仅 mock 模式注册）
├── src/
│   ├── app/
│   │   ├── providers/            # QueryClient、Tooltip、Toaster
│   │   ├── router.tsx            # createBrowserRouter 路由表
│   │   └── route-error-page.tsx
│   ├── components/
│   │   ├── layout/               # BrandMark、页面骨架、API 状态
│   │   └── ui/                   # shadcn/ui 组件
│   ├── features/
│   │   ├── auth/                 # /api/me 守卫、登录跳转、退出路径
│   │   ├── shell/                # 三栏 Shell、侧栏、右栏、上下文标题
│   │   ├── projects/             # 项目列表/详情占位
│   │   ├── messages/             # 只读时间线、分页、同步（Phase 1）
│   │   ├── tasks/                # 任务占位
│   │   ├── contacts/             # 联系人占位
│   │   └── settings/             # RHF + zod 示例表单
│   ├── lib/
│   │   ├── api/                  # fetch 客户端与 DTO
│   │   ├── query/                # QueryClient 与 query key 规范
│   │   ├── mock/                 # fixtures、handlers、browser/server
│   │   └── utils/                # cn、初始化字符、时间格式
│   ├── styles/globals.css        # Tailwind v4 主题与暗色变量
│   └── main.tsx
├── eslint.config.js
├── vite.config.ts
├── vitest.setup.ts
└── README.md
```

## 脚本

在仓库根执行：

```bash
bun run --cwd apps/web-next dev
bun run --cwd apps/web-next typecheck
bun run --cwd apps/web-next lint
bun run --cwd apps/web-next test
bun run --cwd apps/web-next build
bun run --cwd apps/web-next format:check
```

也可以进入 `apps/web-next` 后直接执行 `bun run <script>`。

- 开发端口：`127.0.0.1:5175`
- 构建输出：`apps/web-next/dist`
- `build` 先跑 `tsc --noEmit`，再执行 Vite 构建。
- ESLint 使用 typed lint，`--max-warnings=0`。

## 登录与接口

- 守卫在 `src/features/auth/components/require-auth.tsx`。
- 成功：`GET /api/me` 返回 `MeResponse` 后渲染 Shell。
- 401：整页跳转 `/auth/login?return_to=<当前路径>`，由服务端完成 OIDC，不在前端实现 OAuth。
- 其他错误：展示重试卡片，不降级为假登录。
- 退出：账号菜单中的 `<a href="/auth/logout">`，由 BFF 清理会话。
- 所有请求使用 `credentials: 'same-origin'`，不在浏览器存储令牌。
- 非 `GET`/`HEAD` 请求自动读取 `webots_csrf` cookie 并发送 `x-csrf-token`；缺失时返回本地 `CSRF_MISSING`，服务端判定 CSRF 失败时会先刷新 `/api/me` 再重试一次。
- Query key 集中在 `src/lib/query/keys.ts`；401 不重试，网络错误/5xx 最多重试 2 次。

开发代理默认指向 `http://127.0.0.1:18090`，可通过 `WEBOTS_SERVER_URL` 或 `VITE_API_PROXY_TARGET` 覆盖：

```bash
VITE_API_PROXY_TARGET=http://127.0.0.1:18090 bun run --cwd apps/web-next dev
```

## Library（P3）

- 路由 `/projects/:projectId/library`，URL 状态为 `?path=/Research&file=<fileId>&version=<versionId>`，刷新可恢复目录与文件。
- 数据读取 `/api/files/projects/:projectId/entries|search|files/:fileId|versions`；写操作复用同一 `request_id` 做幂等，保存/恢复带 `base_version`，移动带 `expected_revision`。
- 写入限制在 `Research`、`Decisions`、`Deliverables` 三个模板目录；根目录只读浏览。上传单文件 ≤16 MiB，使用 XHR 暴露进度、取消与重试，并复用 `webots_csrf`。
- Markdown 使用 `react-markdown` + `remark-gfm`，`skipHtml`、仅允许 http(s) 链接、远程图片不自动加载；文本保留换行。
- 版本冲突展示冲突面板，可选择重读、采用远端或基于最新版本保存，不静默覆盖。
- 分享是 5 分钟临时下载能力，不是长期交付链接；关闭聊天后不保存分享列表，撤销需在对话框内完成。
- viewer 只读；Library 初始化 503 / `UNAVAILABLE` 时，owner/admin 可触发初始化重试。
- **不提供删除按钮**：`/api/files` 没有删除端点，前端不伪造成功入口。右栏资料库页面与独立页面共享 `library` query key 前缀，文件变更后一起失效。

## 消息模块（Phase 1–4）

时间线、发送、附件、置顶/撤回、搜索、Inbox、群治理与我的邀请已接入，目录在 `src/features/messages/`：

- **API**：`GET /api/network/rooms/:id`、`GET /api/network/rooms/:id/messages?beforeSeq|afterSeq&limit=`、`POST /api/network/rooms/:id/read`、`GET /api/network/inbox`、房间邀请与入群申请、成员角色/移除/转让/离开/解散。写请求自动带 CSRF 头。
- **查询**：`useInfiniteQuery` 的 `pages[0]` 是最新一页（首屏 30 条），`fetchNextPage` 只向更早翻页（每次 50 条）。新消息按 `afterSeq` 拉取后合并进 `pages[0]`，**不 invalidate 时间线**，保留已加载历史与滚动位置。
- **虚拟化**：`@tanstack/react-virtual` 聊天模式（`anchorTo: 'end'`、`followOnAppend: true`、`scrollToEnd()`），行 key 使用消息/日期/未读分隔的稳定标识，动态测量行高。向上加载历史时保持当前阅读位置；位于底部时跟随新消息。
- **未读**：`unreadFromSeq = headSeq - unreadCount + 1`，打开房间时锁定分隔线；已读只前进、不超过 head，并本地 patch 房间列表未读数。
- **同步**：页面可见时每 3 秒增量拉取，失败退避 3→6→12→24→30 秒；`visibilitychange`/`online` 立即补读；隐藏时暂停。当前没有 SSE/WebSocket，UI 文案使用“同步/补读”。
- **跳转**：支持 `?message=<messageId>`；目标未加载时连续向更早翻页（最多 50 页），找到后居中并高亮 1.5 秒；找不到只提示“可能已超出可读历史”。Inbox 事件与搜索结果复用同一跳转。
- **搜索（Phase 4）**：聊天头搜索按钮扫描当前已加载消息，再用独立 `beforeSeq` 游标向更早历史读取（200 条/页，最多 20 条结果、10,000 条、50 页）。扫描**不写入时间线缓存**；点击结果走 `useTimelineJump`。没有服务端全文搜索。
- **Inbox（Phase 4）**：聊天头与 `/messages` 页都有入口，显示 `pendingCount` 徽标。面板按 通知/待处理/回执/全部 分类，`afterSeq` 自动翻页到 head（最多 10 页/2,000 条）后倒序展示；事件可打开对应会话或 `?message=`。人类只读，不提供 claim/report/complete。附近有“我的邀请”入口。
- **群治理（Phase 4）**：群聊头部“成员”打开成员/邀请/申请三 tab。成员列表保留备注与标签；owner 可改角色、转让、解散；owner/admin 可移除；所有人可离开。邀请复用联系人/目录 `MemberPicker`，申请可批准/拒绝。失败以 toast 说明，成功后失效 `rooms` 详情与列表。V2 成员契约没有在线状态字段，列表不伪造在线。
- **我的邀请（Phase 4）**：Inbox 内列出待处理邀请，接受后失效房间列表并打开群聊，拒绝后从列表移除；空态与错误态齐全。
- **移动端**：`/messages` 显示单栏会话列表，`/messages/:roomId` 显示单栏聊天并带返回；消息路由隐藏全局 `ContextHeader`，`<main>` 改为内部滚动，避免双层头。Inbox/治理使用响应式 Dialog，窄屏可滚动。

## Mock 模式

```bash
VITE_USE_MOCKS=1 bun run --cwd apps/web-next dev
```

启用后，`src/lib/mock/enable-mocking.ts` 会动态启动 MSW，拦截：

- `GET /api/me`
- `GET /api/projects`
- `GET /api/network/rooms?limit=50`
- `GET /api/network/rooms/:roomId`
- `GET /api/network/rooms/:roomId/messages?beforeSeq|afterSeq&limit=`
- `POST /api/network/rooms/:roomId/read`
- `GET /api/network/inbox?category&afterSeq&limit`
- 房间邀请、我的邀请与入群申请
- 成员角色、移除、转让、离开与解散

fixtures 与状态化消息数据位于 `src/lib/mock/fixtures.ts`、`src/lib/mock/network-state.ts`。主房间生成 120 条历史，支持分页、未读边界和已读更新；mock 模式会种下 `webots_csrf` cookie 以支持写请求。mock 数据只用于本地截图、组件测试和演示，不代表真实业务数据。

生产构建在 `VITE_USE_MOCKS` 不为 `1` 时不会注册 MSW，fixtures 与浏览器 mock 代码会被 tree-shake；`public/mockServiceWorker.js` 会作为静态文件留在 `dist`，但不会被注册，属于惰性资源。后续可把 worker 移到仅开发环境插件中，以彻底移出构建产物。

## 响应式与布局

| 宽度       | 布局                                                        |
| ---------- | ----------------------------------------------------------- |
| ≥1280px    | 左栏 276px + 群聊工作区 + 右侧项目窗格 520px（≥1500 560px） |
| 900–1279px | 左栏 + 群聊工作区，项目窗格收进右侧抽屉                     |
| <900px     | 左栏收进 Sheet 抽屉，群聊工作区单栏，项目窗格为右侧抽屉     |

项目窗格只在 `/projects/:projectId` 内渲染，包含 Board、资料库、成员、活动四个 Tab；非项目路由不显示第三窗格，避免出现双右栏。旧 `/groups` 路由仍渲染项目群列表，供旧链接和「项目群列表」入口使用。

暗色跟随 `prefers-color-scheme`，同时保留 `.dark` 类入口。主题 token 全部在 `src/styles/globals.css`。

## 路由

| 路径                                        | 当前行为                                                |
| ------------------------------------------- | ------------------------------------------------------- |
| `/`                                         | 重定向 `/projects`                                      |
| `/projects`                                 | 项目总览 + 真实项目统计                                 |
| `/projects/:projectId`                      | 重定向到 `/board`，中间群聊工作区                       |
| `/projects/:projectId/board`                | Board 在右侧窗格，中间群聊 tab                          |
| `/projects/:projectId/library`              | 资料库在右侧窗格                                        |
| `/projects/:projectId/members`              | 成员在右侧窗格                                          |
| `/projects/:projectId/activity`             | 活动在右侧窗格                                          |
| `/projects/:projectId/groups`               | 项目群列表（旧链接兼容）                                |
| `/projects/:projectId/coordinator`          | 重定向到 `?room=coordinator`，中间 Coordinator tab      |
| `/projects/:projectId?room=<id>&pane=<tab>` | 群聊 tab / 右侧窗格 URL 状态；`pane` 会重定向到对应路径 |
| `/messages`                                 | 桌面会话空态；移动端完整会话列表                        |
| `/messages/:roomId`                         | 可发送消息的虚拟化时间线 + 已读/同步                    |
| `/tasks`                                    | 任务泳道                                                |
| `/contacts`                                 | 联系人分组                                              |
| `/settings`                                 | 设置页 + RHF/zod 示例表单                               |
| 其他                                        | Shell 内 404 页面                                       |

## 测试

```bash
bun run --cwd apps/web-next test
```

当前覆盖：

- `cn` 合并与中文/Latin 头像缩写。
- 登录 return_to 安全校验与 URL 编码。
- zod 资料表单 schema。
- Button 点击与 `asChild` 链接。
- MSW mock 下的 Shell 渲染、项目群聊 tab 开关/切换、右侧窗格、移动端 Sheet、消息路由整高布局。
- 消息 seq 大整数比较、分页合并/去重、未读边界、5 分钟分组、日期分隔与深链翻页。
- CSRF 读取/发送/缺失快速失败/403 重试一次；消息分页参数与已读请求体。
- 房间页首屏 30 条、向上加载 50 条、未读分隔、空态与 404。
- 搜索扫描更早历史但不改时间线、无结果/错误态与结果跳转。
- Inbox 分类、pending 徽标、自动翻页、打开会话/消息、空态/错误重试。
- 我的邀请接受/拒绝、空态与导航。
- 群治理 owner/member 权限、邀请、移除、转让、离开、解散确认、入群申请审批与失败 toast。

测试使用 `src/lib/mock/server.ts` 的 MSW Node server，`vitest.setup.ts` 统一管理生命周期、RTL cleanup 与 jsdom 缺失的布局 API。

## 工程集成

- 根 `bun` workspace 的 `apps/*` 自动包含本包，`bun.lock` 已更新。
- 本包使用 TypeScript 5.9 与 Vitest；根仓库使用 TypeScript 7 和 `bun test`。为避免工具链冲突：
  - 根 `tsconfig.json` 的 `exclude` 增加 `apps/web-next`；
  - 根 `test` 脚本使用 `--path-ignore-patterns 'apps/web-next/**'` 排除 Vitest 测试。
- 根 `bun run typecheck`、`bun run check` 保持可用。

## 下一阶段建议

1. **消息 Phase 2**：Composer、IME、发送幂等重试、回复、@ 与显式 invoke、附件上传与预览。
2. **消息 Phase 3+**：置顶、撤回、搜索、Inbox、群治理；Markdown 渲染（`react-markdown` + GFM，Phase 2 接入）。
3. **房间实时**：若产品要求秒级更新，需要后端新增 SSE/WebSocket；当前 3 秒轮询不宣称“实时连接”。
4. **项目详情**：项目成员、设置、活动时间线；补权限与 CSRF 处理。
5. **任务看板**：状态泳道、负责人、依赖、revision 冲突与回滚。
6. **资料库**：Library API 文件树、版本历史、搜索与分享。
7. **联系人**：成员目录、直接会话、邀请与安全边界。
8. **可访问性与性能**：Playwright E2E、焦点管理、axe 检查与 Lighthouse 预算。

## 已知限制

- 消息模块当前只读：不能发送、回复、上传附件、置顶、撤回、搜索或处理 Inbox。
- 没有 SSE/WebSocket，房间更新最多延迟约 3 秒；隐藏标签页暂停轮询。
- Markdown 消息暂按纯文本显示；不做语法高亮、GFM 表格或链接转换。
- 所有业务模块是占位，不包含任务、文件的实际读写。
- 登录成功后的回跳由服务端 `return_to` 完成；前端不处理 OAuth 回调。
- 未接入 PWA、Service Worker 缓存、实时通知或部署。
- mock 模式依赖浏览器 Service Worker，首次加载需要允许 worker 注册；测试环境使用 Node MSW server，不依赖 worker。
