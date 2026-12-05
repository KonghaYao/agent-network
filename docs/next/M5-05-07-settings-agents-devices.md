# M5-05/06/07 · 设置壳、Agent 生命周期与设备管理 UI

日期：2026-11-04（运行时快照为 2026-12-05 CST）
仓库：`/Users/konghayao/code/ai/webots-next`，分支 `rewrite/webots-next`
范围：M5-05（Agent UI）、M5-06（设备 UI）、M5-07（设置壳）；不含 M5-05b（Coordinator watch）、PWA、社交、附件、虚拟列表与旧实现清理。

## 1. 结果

- `/settings`、`/settings/agents`、`/settings/agents/:id`、`/settings/devices`、`/settings/organization` 已接入真实 V2 Web 与真实 API。
- 真实 Logto 双人类登录、真实 Agent M2M 认领与真实 PostgreSQL；Playwright **99/99** 断言通过，0 未预期页面运行时异常，0 未预期控制台错误（预期的 401/403/404/409/503 已单独归类）。
- 22 张 1440/390 截图；一次性认领码/配对码截图在截图前做 CSS 模糊，不落明文到证据。
- 未提交、未推送、未部署；旧 8792、旧库、旧服务未动。

## 2. 路由与权限

| 路由 | 内容 | 权限 |
|---|---|---|
| `/settings` | 设置概览、当前身份、真实 `/healthz` + `/readyz` | 登录人类 |
| `/settings/agents` | Agent 列表、范围筛选、搜索、待我确认移交、创建 | 仅返回 owner/manager 关系的 Agent |
| `/settings/agents/:id` | 配置、管理关系、认领码、暂停/恢复、禁用/恢复、归档、移交、设备、审计 | owner/manager；归档只读 |
| `/settings/devices` | 人类设备配对/列表/活动/撤销；Agent 设备选择/列表/撤销 | 人类设备仅本人；Agent 设备仅 owner/manager |
| `/settings/organization` | 组织、角色、scopes、登录会话只读 | 登录人类；无写入口 |

- Manager 只看到允许动作：配置、认领码、暂停、禁用；看不到归档、恢复、发起移交、增删 Manager。
- Owner 行不可移除；移除 Manager 仅 Owner 且需确认。
- 禁用/归档/移交确认对话框说明旧 token、旧设备、连接、活动认领码与未完成投递失效。
- 认领码明文只在创建响应显示一次；列表只含状态/到期/使用/撤销时间，刷新后不回显。配对码同理。
- 403/404/409/503 在列表、详情、操作区显示明确文案；非 owner/manager 直接访问详情显示权限错误而不泄露数据。

## 3. 组件

- `apps/web/src/settings/SettingsShell.tsx`：设置侧栏、导航、离线提示、响应式壳。
- `settings/SettingsOverviewPage.tsx`：概览、身份、健康状态。
- `settings/agents/AgentsPage.tsx`：列表、筛选、空/错误/权限态、待确认移交、创建入口。
- `settings/agents/AgentDetailPage.tsx`：详情编排与只读/禁用/暂停/归档横幅。
- `settings/agents/AgentConfigSection.tsx`、`ManagerSection.tsx`、`ClaimCodesSection.tsx`、`LifecycleSection.tsx`、`TransferSection.tsx`、`AgentDevicesSection.tsx`、`AuditSection.tsx`、`AgentCreateDialog.tsx`。
- `settings/devices/DevicesPage.tsx`、`HumanDevicesSection.tsx`、`AgentDevicesPanel.tsx`、`DeviceCard.tsx`、`PairingDialog.tsx`。
- `components/ErrorBoundary.tsx`：全局渲染异常兜底，`main.tsx` 包裹 `App`。
- `components/OfflineBanner.tsx`：`online`/`offline` 事件驱动。
- `lib/agent-api.ts`、`lib/device-api.ts`、`lib/agent-rules.ts`（含 `agent-rules.test.ts`）。
- `settings/settings.css`、`settings/devices/devices.css`；桌面/390 响应式。

## 4. 最小后端补齐

现有 Agent/设备 API 缺少 UI 必需的只读/状态端点，新增：

- `GET /api/agents/people`：当前组织活跃人类成员，供 Manager/移交目标选择；不返回其他组织。
- `GET /api/agents/transfers/incoming`：当前人类作为目标、待接受的移交；目标在接受前不是 Manager，无法读取 Agent 详情。
- `GET /api/agents/:agentId/claim-codes`：仅 owner/manager 可见的认领码元数据；不返回明文或摘要。
- `GET /api/agents/:agentId/devices`：仅 owner/manager 可见的 Agent 设备清单。
- `DELETE /api/agents/:agentId/devices/:deviceId`：仅 owner/manager；归档 Agent 返回 409；只能撤销属于该 Agent 的设备。
- `DeviceService.listDevicesForUser` / `revokeDeviceForUser`：路由先由 Agent 域校验管理关系，再按 owner 范围读写设备。
- `AgentsService.listOrganizationPeople` / `listIncomingTransfers` / `listClaimCodes`。
- `web.ts` 为 `/settings` 与 `/settings/*` 返回 SPA 壳；HTML 不校验成员资格，权限仍全部在 JSON API。

没有新增迁移，未改 `0001–0008`；没有前端假数据或假按钮。

## 5. 真实验收

脚本：`evidence/m5/m5-05-07/playwright.cjs`；结果：`evidence/m5/m5-05-07/result.json`。

覆盖：

- 真实 Logto 人类 A（Owner）/ B（Member）登录；真实组织投影 `WeBots V2 Demo`。
- A 通过 UI 创建/配置 Agent；B 在成为 Manager 前 403，成为 Manager 后可读、可配置、可发认领码，但看不到 Owner 动作；移除后恢复 403/404。
- 认领码 #1 明文只显示一次；真实 Agent A M2M 认领设备 #1；UI 手动撤销设备；设备数 0，身份仍有效。
- M2M 主体 B 认领设备 #2；暂停/恢复；禁用撤销设备 #2 与身份（摘要显示设备 1、身份绑定 1）；旧 token 失效；恢复后未认领。
- M2M 主体 C 认领设备 #3；活动认领码手动撤销成功；已使用认领码撤销返回 409。
- 人类设备：A 生成配对码，第二浏览器上下文（同一 A）确认配对；复用码 409；建立并关闭连接后显示最近活动；UI 撤销后状态 revoked；B 看不到 A 的设备。
- 移交：发起→取消；再发起→B 拒绝；再发起→B 接受。接受后 B 为 Owner，旧 Owner 403、列表不再显示，旧设备与活动认领码 revoked，旧 M2M token 失效；B 可生成新认领码。
- 归档：B 通过确认对话框归档；页面只读，生命周期按钮消失，配置/认领码按钮禁用，活动认领码 revoked。
- 离线横幅；`/api/me` 注入畸形响应触发真实渲染异常，全局 ErrorBoundary 兜底；组织只读页；项目/Board/Coordinator/Messages smoke。
- 390：Agents 列表、Agent 详情、设备页均无横向溢出，截图 3 张。

## 6. 限制

- 本次 UI 栈的 ACD/Swarm 为 `not_configured`；Coordinator 只做页面 smoke，不验证真实 run。M5-05b Coordinator watch 不在本轮范围。
- 未实现 PWA、联系人/社交、聊天附件、虚拟列表、旧实现清理；未调用 MCP/capability token。
- 真实 Logto 用户/应用由 `scripts/logto-bootstrap.mjs`、`scripts/logto-web-bootstrap.mjs` 与一次性 Management API 脚本创建；凭据只存在 0600 临时 env，不入库、不入证据。
- 设备页的 Agent 设备按选中 Agent 逐个读取，无新增聚合端点；当前 Agent 数量上限 100，满足现有产品范围。
