# M5-11 · 消息时间线窗口化/虚拟列表

- 状态：**PASS（本任务范围）**
- 日期：2026-11-04
- 分支：`rewrite/webots-next`，基线 `e8aceab`
- 环境：V2 app `127.0.0.1:18090`（容器 `wbnext-m511-app`，镜像 `webots-next-app:m5-11`）、隔离测试库 `webots_m5_settings`（PostgreSQL 17 / 55432）、真实 Logto、真实 ACD（18082）
- 边界：未改后端契约、权限、迁移或旧服务；未提交、未推送、未部署；未执行 `down -v`；旧 8792 全程未动

## 结论

消息时间线已改为窗口化渲染。首屏只加载最近 30 条并仅挂载视口附近 14 条消息行（全页 808 个 DOM 节点），滚动、older 分页、置顶/搜索/`?message=` 定位、切换会话、新消息和断流重连均保持滚动锚点与去重。最终验收 **45/45 PASS**（`result.json`、`checks.txt`）。

## 实现

| 文件 | 作用 |
|---|---|
| `apps/web/src/messages/timeline-math.ts` | 纯几何：高度估算、累计偏移、可视窗口、滚动锚点 |
| `apps/web/src/messages/useVirtualTimeline.ts` | 窗口 hook：视口窗口 + 上下 spacer、`ResizeObserver` 实测高度、锚点恢复、跳转居中、`bottomToken` |
| `apps/web/src/messages/MessageList.tsx` | 只渲染窗口切片；保留时间胶囊、发送者/kind、Markdown、引用、附件、置顶、撤回、未读分隔、发送状态、未读/连接提示 |
| `apps/web/src/messages/MessagesPage.tsx` | 统一 older 游标、连续按需加载、`?message=` 聚焦、置顶跳转、搜索接线 |
| `apps/web/src/messages/useMessageSearch.ts`、`MessageSearch.tsx` | 客户端逐页搜索与结果跳转（复用既有 `beforeSeq`，未新增 API） |
| `apps/web/src/messages/messages-chat.css` | `.timeline-body` / `.timeline-window` / `.timeline-item` 与搜索面板样式 |
| `apps/web/src/messages/timeline-math.test.ts` | 窗口、偏移、prepend 锚点单测 |
| `scripts/m5/m5-11/seed.cjs` | 真实 BFF/ACD 路径生成独立 10k 房间 |
| `scripts/m5/m5-11/acceptance.cjs` | 真实浏览器验收入口（45 项） |

没有引入虚拟列表依赖。窗口外的消息不渲染，只有上下 spacer 维持滚动高度；所有已挂载行都由 `ResizeObserver` 实测，测量变化、older 前插和搜索/置顶跳转后按消息 id 恢复锚点。搜索是前端逐页扫描现有分页，不改 MCP/HTTP 契约。

## 10k 数据集

- 房间：`M5-11 10k 20261205141815`（`72d873ea-adb4-413d-aa41-bcdb926fbd06`），独立于既有 demo 房间
- 总数：**10,000**；head `10000`；写入耗时 **29,220 ms**（9980 条人类 + 20 条真实 Agent MCP 发送）
- 混合内容：100 条回复、20 条附件引用（8 个固定版本文件）、39 条长文、5 条置顶、4 条撤回、Markdown/代码块、人类/Agent 两种发送者
- 验收自身追加 4 条消息（1 条“新消息不抢滚动”+ 3 条断流补读），最终 head `10004`；数据集基线仍为 10,000

## 验收结果

### 首屏与 DOM

| 指标 | 1440×900 |
|---|---|
| 首条消息渲染 | **780 ms**（导航开始到首屏可见） |
| 首屏已加载 | 30 条（`limit=30`，仅 1 个消息请求） |
| 首屏挂载消息行 | **14**（远低于 300） |
| 全页 DOM 节点 | **808** |
| 全页横向溢出 | 0 |
| spacer 几何误差 | 0.08 px |
| seq 连续性 | `9971..10000`，无缺页 |

### 滚动、锚点与跳转

| 场景 | 结果 |
|---|---|
| 连续滚顶 6 次 | 加载到 210 条，耗时 1,066 ms；挂载 23 行；DOM 仍受控 |
| 手工加载 older（prepend） | 240 条；锚点消息位移 **0 px** |
| 滚动到中段 | 窗口移动，21–23 行，横向溢出 0 |
| 置顶跳转（seq 1003） | 按需加载到 9,040 条（状态），目标居中偏差 **0.88 px**，高亮 |
| `?message=` 聚焦 Agent 消息 | 定位并显示 Agent 发送者 kind |
| 搜索历史锚点（seq 4,229） | 扫描 **10,000** 条，**126 ms**，命中 1 条；目标居中偏差 **0.28 px** |
| 搜索/置顶后窗口 | 挂载 21–23 行，仍 < 300 |
| 新消息追加（用户上滚） | 加载 +1；滚动锚点位移 **0 px**，`scrollTop` 变化 **0** |
| 断流恢复 | 服务端写入 3 条，页面补读恰好 3 条；末 seq `10001 → 10004`，无重复 |

### 390 窄屏

- 首屏仍只加载 30 条，挂载 **15** 行，全页 **812** DOM 节点
- 横向溢出 0；只显示聊天单栏（`.room-column` 为 `none`）

### 功能回归

回归房间验证了同一 `MessageList` 虚拟路径：引用、附件卡、撤回 tombstone、置顶、派活 delivery chip（含 Agent kind）、Markdown 列表/代码块、长文（>300 px 行高）、Composer 真实发送、未读分隔。10k 数据集本身也包含回复/附件/长文/置顶/撤回混合。

## 命令与检查

| 命令 | 结果 |
|---|---|
| `bun run typecheck` | PASS |
| `bun run test` | 169 pass / 210 skip / 0 fail（379 tests / 40 files） |
| `bun run build:web` | PASS（Vite 生产构建） |
| `docker build` + 重启 `wbnext-m511-app` | PASS |
| `GET /healthz` / `GET /readyz` | 200 / 200 |
| `git diff --check` | PASS |
| `node scripts/m5/m5-11/seed.cjs` | PASS（10,000 条） |
| `node scripts/m5/m5-11/acceptance.cjs` | **PASS 45/45** |

断流测试期间浏览器会打印 `ERR_INTERNET_DISCONNECTED`，属于故意离线产生的预期网络错误；验收只过滤该预期错误。

## 文件

| 文件 | 内容 |
|---|---|
| `dataset.json` | 房间、消息组成、搜索/置顶/撤回/Agent 样本、写入耗时 |
| `result.json` | 45 项断言、指标、截图清单、页面异常 |
| `checks.txt` | 逐项断言 |
| `environment.json` | 环境、基线、数据集摘要 |
| `screenshots/` | 1440 首屏/滚顶/锚点/置顶/搜索/回归/重连、Agent 聚焦、390、未读分隔 |
| `SHA256SUMS` | 证据校验 |

## 已知限制

- 搜索会按需把最多 10k 条消息放入前端状态；DOM 仍只挂载窗口，但如果未来规模再上一个量级，应改为服务端消息搜索或更细的索引；本轮按“不改后端契约”约束保持前端扫描。
- 置顶/`?message=` 跳转使用 200 条/页的连续向前加载，最坏会把接近目标前的历史放入状态（本例 9,040 条），DOM 不受影响。若需要更小内存占用，可把跳转分页调到 30–50 条，但会增加请求数。
- 未做 M5-12/13 证据、M5-14 清理或 M6；未删除已有测试房间/消息。迭代与重跑在隔离测试库 `webots_m5_settings` 内留下了若干 M5-11 合成房间/回归房间，未触碰 demo 组织或旧服务。
