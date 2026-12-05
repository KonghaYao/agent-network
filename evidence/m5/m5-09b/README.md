# M5-09b · 社交与群治理 Web UI

- 状态：**PASS（本任务范围）**
- 分支：`rewrite/webots-next`，基线 `4be3bd5`
- 环境：V2 app `127.0.0.1:18090`（镜像 `webots-next-app:m5-09b`，容器 `wbnext-m509-app`）、真实 Logto 1.46（`18081/18083`）、PostgreSQL 17（宿主 `55432`）
- 旧 8792 服务、旧库、旧端口未动；未执行 `down -v`；未提交、未推送、未部署。

## 范围

实现 `M5-09b` 的 Web UI，接通 `M5-09a` 已有 HTTP API：

- 联系人：列表、真实搜索、添加（组织人类列表 + Agent User ID）、收到/发出请求的接受/拒绝/取消、拉黑/解除、举报最小表单、发消息互通。
- 群治理：私聊不渲染群治理；群聊头部入口与侧栏，邀请成员、加入申请审批、成员角色、移除、群主转让、离开、解散；普通成员不渲染越权操作。
- 置顶/撤回：置顶条、全部置顶列表、跳转、取消置顶；消息置顶/取消置顶、作者窗口/管理员撤回、tombstone 与正文不可读。
- 项目群约束：非项目成员邀请返回真实 `TARGET_INVALID` 并在 UI 显示。
- 响应式：1440×900 与 390×844 无横向溢出；键盘可达（消息动作可聚焦后 Enter 触发）。

本轮没有实现附件/room workspace、虚拟列表、PWA 变更或旧实现清理。

## 路由与前端组件

- `/contacts`：`apps/web/src/contacts/ContactsPage.tsx`、`AddContactDialog.tsx`、`contacts.css`。
- 群治理：`apps/web/src/messages/RoomGovernancePanel.tsx`；置顶 UI：`PinnedMessages.tsx`。
- 消息页接线：`MessagesPage.tsx`、`MessageList.tsx`、`messages-governance.css`。
- 导航：`AppHeader.tsx` 新增联系人入口；`App.tsx` 新增 `/contacts` 路由；`apps/server/src/http/routes/web.ts` 返回静态 shell。
- 成员选择器互通：`lib/people.ts` 将联系人合并进 `loadKnownPeople()`，联系人变更后失效缓存。
- 数据层：`lib/network-api.ts` 增加联系人、拉黑、举报、群邀请、加入申请、成员治理、置顶、撤回的 typed client；`lib/network-errors.ts` 统一 403/404/409/TARGET_INVALID 文案。

## 顺带修复

1. **发送成员代数**：消息页原先使用 `RoomSummary.membershipGeneration`（房间级）作为 `senderMembershipGeneration`，与发送接口校验的成员行代数不一致；群成员变化后普通成员会收到 `MEMBERSHIP_GENERATION_STALE`。现改为使用消息页返回的成员代数，治理操作后主动补读刷新。
2. **群治理确认框**：确认框与侧栏同级时，任意 mousedown 会冒泡关闭整个侧栏，导致移除/转让/离开/解散确认无法完成；现在只有点击侧栏遮罩本身才关闭。

## 真实验收

`scripts/m5/m5-09b/acceptance.cjs`：**74/74 断言 PASS**。

- 两真实 Logto 人类（`WeBots 甲/乙`）+ 两真实 Agent（通过 Agent 管理 API 与 Logto Management API 创建并绑定；不是 mock 登录）。
- 联系人：请求创建、拒绝、取消、接受、搜索、发消息、举报、拉黑后发送 403、解除拉黑。
- 群邀请/审批：owner 邀请 Agent、Agent Bearer 接受、邀请 Agent B 后在 UI 取消、Agent B 加入申请批准、普通成员邀请/解散 403。
- 成员治理：普通成员无越权入口；群主在 UI 将成员设为管理员；移除 Agent 后其房间 404；重新加入获得新历史边界，读不到入群前消息。
- 项目群约束：非项目成员邀请被拒绝，服务端无邀请记录。
- 置顶/撤回：键盘触发置顶、置顶条/列表/取消置顶；管理员撤回与成员作者窗口撤回；正文从 UI 与 API 消失，tombstone 保留；置顶已撤回消息 409。
- 转让/离开/解散：A→B 转让、A 以管理员离开、B 解散；离开/解散后成员与 Agent 访问房间 404。
- 响应式：1440/390 联系人、群聊、群治理均无横向溢出；截图见 `screenshots/`（User ID/短 ID 已模糊）。
- 回归 smoke：项目、Board、Coordinator、设置、消息、联系人页面均正常。

## 检查

- `bun run typecheck`：PASS（`typecheck.txt`）
- `bun run test`：**161 pass / 198 skip / 0 fail**（`test.txt`）
- `bun run build:web`：PASS（`build-web.txt`）
- 镜像重建/重启：`webots-next-app:m5-09b`，容器运行中；`/healthz` 200、`/readyz` 200（postgres/logto ready），`/contacts` shell 200、未认证联系人 API 401。
- `git diff --check`：PASS。
- 截图与结果：`result.json`、`screenshots/`。

## 限制

1. 未实现 M5-10 附件/room workspace、M5-11 虚拟列表、PWA 变更、旧实现清理。
2. 联系人搜索只搜索已有联系人（M5-09a 契约）；添加 Agent 需输入 User ID，没有组织级 Agent 目录。
3. 项目群约束只展示服务端真实错误，不提供“先把成员加入项目”的跨页向导。
4. 本机初始 18090 库只有 1 个已撤销绑定的 Agent，验收脚本按真实 Logto Management API + Agent claim 流程创建/绑定了两个测试 Agent；未使用 mock 身份。
5. 未提交、未推送、未部署，未修改旧 8792 服务或旧库。
