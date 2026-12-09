# m6-32 消息操作与 V1 对齐的 Quote UI

日期：2026-12-09（目标机 UTC）
对象：`webots-next-app:m6-32-msgops`，M6 栈 `wbnext-m6`
依据：`.peri/plans/v1-v2-message-quote-comparison.md` Q-06/Q-08、O-01~O-05
权威文档：`docs/v2/chat-authoritative.md` §10.6

本轮只改 V2 前端与测试，未改 V1、服务端权限、消息结构或数据库。

## 引用视觉（Q-06 / Q-08）

- Quote 卡片移到气泡外、正文下方，保留 V1 的“气泡 → 引用 → 操作按钮”层级；
  自己的父消息显示“我：…”，他人的父消息显示“发送者：…”。
- 已加载父消息统一取 120 字符单行摘要并 CSS 截断；未加载父消息使用服务端
  有界 `quote`（最多 120 UTF-8 bytes）；两者不再出现 80/120 混用。
- 附件父消息：正文为空时显示 `[图片] 文件名` / `[文件] 文件名`，多个附件显示
  “（等 N 个）”，不再空白。
- 已撤回父消息显示“发送者：此消息已撤回”；`message.recalled` 后父消息不在
  窗口时沿用 `quoteRecalled` 标记。
- 只读/发言受限房间（group + `memberMessage=owner_admin` + 普通成员）隐藏
  回复图标和菜单里的“回复”；复制、转发仍可用。发送权限仍由服务端最终判定。
- 点击引用保留定位行为：已加载目标居中高亮，未加载目标继续走逐页回溯。
- 卡片使用 `min-w-0 max-w-full truncate`，390px 移动端无横向溢出。

## 消息操作（O-01 / O-05）

- 每条非撤回消息始终渲染 `···` 菜单，不再依赖 hover、置顶或撤回权限；
  普通成员的旧消息同样可以复制/引用/转发。
- 菜单项：回复（有发言权限时）、复制、转发、置顶/取消置顶（群主）、撤回
  （作者 120s / 群主）。右键消息打开同一菜单；菜单按钮可 Tab 聚焦并用
  键盘操作，移动端常显。
- 复制使用 Clipboard API，失败回退到临时 textarea；成功 `toast.success('已复制')`，
  失败给出可操作错误。附件-only 消息复制附件摘要，不会得到空字符串。
- V2 没有删除消息 API，也没有独立“更多”面板；菜单本身按能力展示，未伪造
  删除操作。Agent 记忆入口不在 V2 消息区，未实现。

## 转发（O-02）

- 菜单“转发”打开对话框：会话列表 + 搜索 + 可选说明 + 转发正文预览。
- 选中目标后发送纯文本，`bodyFormat=text`、不传 targets，因此不会唤醒 Agent。
- 正文格式：可选说明 + `【转发消息】sender：` + 原消息正文 + 安全引用摘要
  （仅发送 displayName 和 quote preview，不含 message/file/room ID）。
- 附件不能跨房间复制：对话框显示“本次只转发文本”，正文追加“原消息含 N 个
  附件……附件未转发”，不伪造附件成功。
- 403/404/网络/超长在对话框内提示；失败保留对话框，便于换目标或重试。

## 撤回后再次编辑（O-03）

- 发送成功时按 actor + message 将正文写入本地撤回原文缓存（单条 16KB、最多
  30 条/actor、128KB、7 天 TTL）。
- 本人已撤回消息且本地确有缓存时，菜单显示“再次编辑”，回填 Composer 并聚焦；
  没有缓存时不显示入口，不读取服务端已清空正文，不伪造。
- 退出登录同时清理当前 actor 的草稿与撤回原文缓存。

## 草稿持久化（O-04）

- key：`webots:web-next:composer-draft:v1:<actorId>:<roomId>`，保存正文、格式、
  targets、reply、发送身份。
- 7 天 TTL；每个 actor 最多 30 个房间；写入时清理过期/超限项。
- 损坏 JSON、actor/room 不匹配、字段缺失：删除并安全回退为空草稿。
- 恢复时按当前成员表刷新 displayName/kind，移除非成员 target，人类 target 不
  恢复 invoke；发送成功、清空正文、退出登录删除。
- 验证：卸载重挂、刷新页面、发送后删除；见 `composer.test.tsx` 与
  `composer-draft.test.ts`。

## 测试与构建

- web-next `typecheck` / `lint` / `format:check` / `build` 通过。
- web-next `bun run test`：65 files / 365 tests / 0 failed（原 329+ 无回归）。
- 真实 UI：`ui-acceptance.json` 17/17；`forward-acceptance.json` 3/3。
- 镜像：`webots-next-app:m6-32-msgops`，
  `sha256:04216e9c31af25f8a8bbd18429e8bb627de2d713551c57fe50efcc10aa31a803`。
- 源目录：`/opt/webots-next-m6/repo-m6-32-msgops`。
- 只重建 app：`docker compose --env-file .env -f <repo>/deploy/next/compose.yaml
  -f /opt/webots-next-m6/compose.acd.override.yaml --profile app
  up -d --no-deps --force-recreate app`。
- `.env` 备份：`/opt/webots-next-m6/.env.bak-m6-32-msgops-20261209T032742Z`（0600）。
- `healthz=200`、`readyz=200`（`health.txt`）；无新迁移。

## 真实验收数据

- 仅使用 direct 房间：
  - `124366c4-9fa4-4747-acb4-bf0f466f39f5`（m6_jia / m6_yi）：两组引用
    fixture、两条本人发送后撤回的填充消息（tombstone）。
  - `ba25c7d4-c346-498c-adc3-ddef2c84b15c`（m6_jia / Worker B）：一条文本转发。
- 未向任何 group 发送消息：DB 校验 `group + m6-32` 计数为 0。
- 转发/引用 fixture 均无 targets、无 attachments、无 delivery（DB 计数 0）。
- 脚本：`scripts/m6/accept-msgops-ui.py`、`scripts/m6/accept-msgops-forward.py`；
  密码只从目标机 0600 env 读取，未打印。

## 回滚

1. `.env` 恢复
   `/opt/webots-next-m6/.env.bak-m6-32-msgops-20261209T032742Z`（0600）。
2. `WEBOTS_APP_IMAGE=webots-next-app:m6-31-quote-p1`，
   `WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-31-quote-p1`。
3. 同一条 compose `up -d --no-deps --force-recreate app`。
4. 本轮无迁移，无需 schema 降级。

## 边界与剩余

- 未加载且正文为空的附件父消息：服务端 quote 投影仍跳过空正文，只能显示
  “引用消息 · 查看上下文”；已加载父消息已显示附件摘要。补齐需要服务端 quote
  投影为附件生成摘要（本轮按要求未改后端）。
- 引用定位仍无 anchor API，深链/超远引用保留 50 页回溯上限（Q-07）。
- 只读房间隐藏回复/再次编辑入口，但 Composer 仍渲染；普通成员发送会由服务端
  403 拒绝。本轮未改 Composer 的只读禁用策略，避免扩大产品改动面。
- 转发只支持文本；附件/画板不跨房间复制，正文会明确说明。
- 再次编辑只对“本机有正文缓存”的消息出现；换设备/清缓存后不提供。
- V1 `/Users/konghayao/code/ai/agent-network` 未改动（`main` @ `050c676`）。
