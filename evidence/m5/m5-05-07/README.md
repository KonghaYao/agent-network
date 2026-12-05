# M5-05/06/07 · 设置 / Agent / 设备 UI 证据

- 结果：`result.json` — **99/99 PASS**，0 failure，0 未预期页面运行时异常，0 未预期控制台错误（预期的 401/403/404/409 与 Coordinator 未配置 503 单独归类）。
- 环境：V2 app `127.0.0.1:18090`（容器 `wbnext-m505-app`，镜像 `webots-next-app:m5-05-final`）、真实 Logto 1.46（`18081/18083`）、PostgreSQL 17（`webots_m5_settings`）。
- 人类：真实 Logto `WeBots 甲`（Owner）、`WeBots 乙`（Member）；三个真实 Agent M2M app 作为认领主体。
- 浏览器：Playwright Chromium headless，1440×900 与 390×844；22 张截图。
- 一次性认领码/配对码截图在截图前用 CSS `blur(7px)` 处理；`result.json` 不记录 token、client secret、认领码或配对码。
- 运行：`bun run typecheck` PASS；`bun run test` 155 pass / 174 skip / 0 fail；agents 真实 PG 41 pass / 0 fail；network 真实 PG 32 pass / 0 fail；`bun run build:web` PASS；`git diff --check` PASS。
- 健康：`/healthz` 200、`/readyz` 200（postgres ready、logto ready；ACD/Swarm 在本 UI 栈为 `not_configured`）。

## 截图

1. `01-settings-overview-1440.png` — 设置概览、真实健康状态
2. `02-agents-empty-1440.png` — Agent 空态
3. `03-agent-manager-1440.png` — Manager 视角（隐藏 Owner 动作）
4. `04-claim-code-visible-1440.png` — 认领码一次性明文（已模糊）
5. `05-agent-claimed-1440.png` — 认领后设备与状态
6. `06-agent-device-revoked-1440.png` — 手动撤销 Agent 设备
7. `07-agent-paused-1440.png` — 暂停
8. `08-agent-disabled-1440.png` — 禁用与撤销摘要
9. `08-pairing-code-visible-1440.png` — 人类配对码（已模糊）
10. `09-human-devices-activity-1440.png` — 人类设备、连接活动
11. `10-agent-devices-page-1440.png` — 设备页 Agent 视图
12. `11-transfer-confirm-1440.png` — 发起移交确认
13. `12-incoming-transfer-1440.png` — 目标人类待确认移交
14. `13-agent-new-owner-1440.png` — 移交后新 Owner、旧设备/认领码撤销
15. `14-offline-1440.png` — 离线提示
16. `15-error-boundary-1440.png` — 全局 ErrorBoundary 真实渲染异常兜底
17. `16-organization-1440.png` — 组织只读页
18. `17-agents-390.png` — 390 Agent 列表
19. `18-agent-detail-390.png` — 390 Agent 详情
20. `19-devices-390.png` — 390 设备页
21. `20-archive-confirm-1440.png` — 归档确认
22. `21-agent-archived-1440.png` — 归档后只读

## 复现

```bash
# 目标机 app/Logto/PostgreSQL 已运行时：
NODE_PATH=<playwright node_modules> \
CHROME_PATH=<chromium headless shell> \
node evidence/m5/m5-05-07/playwright.cjs
```

脚本从 0600 env 读取：

- `/tmp/m5-settings/app.env`（app 运行配置，非证据）
- `/tmp/m5-settings/agents.env`（三个 Agent M2M app）
- `/tmp/m5-settings/user-a.env`、`/tmp/m5-settings/user-b.env`（两个人类）

可用 `M5_APP_ENV`、`M5_AGENTS_ENV`、`M5_USER_A_ENV`、`M5_USER_B_ENV` 覆盖。凭据不在仓库。

## 覆盖与断言

- 真实 Logto 双人类登录、组织投影；设置壳导航、健康、组织只读页。
- UI 创建/配置 Agent；B 未授权 403 错误页与列表隔离；Manager 增删与动作裁剪；Owner 不可移除。
- 认领码一次性明文、刷新不回显、列表只元数据、已使用码撤销 409、活动码手动撤销。
- 真实 M2M 认领三次（A/B/C 主体）；手动撤销设备；禁用撤销设备+身份；恢复；移交后旧设备/身份/活动码失效。
- 暂停/恢复、禁用/恢复、归档确认与只读态。
- 移交取消、拒绝、接受三种终结状态。
- 人类配对码、二次使用 409、第二浏览器上下文配对、连接活动、撤销、跨用户不可见。
- 设备页 Agent 选择器与详情设备数一致（活跃 1 台）。
- 离线横幅、真实渲染异常的 ErrorBoundary、390 无横向溢出、项目/Board/Coordinator/Messages smoke。

## 限制

- ACD/Swarm 在本 UI 栈未配置，Coordinator 只做页面 smoke；M5-05b Coordinator watch 不在范围。
- 未实现 PWA、联系人、附件、虚拟列表、旧实现清理；未调用 MCP/capability token。
- 未提交、未推送、未部署；未 `down -v`；未修改旧服务、旧库、旧端口 8792；未修改 `0001–0008` 迁移。
