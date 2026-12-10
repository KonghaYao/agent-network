# 会议 dogfood（2026-12-10）

真实账号 `m6_jia` 在 `user-test 项目群` 完成：

1. 群聊头部「会议」→ 一键创建（随机名，初始仅创建者）。
2. 输入框 @ `Coordinator · konghayao`（Agent）与 `乙`（人类），发送成功。
3. 参与者从 1 变为 3；Agent 产生 invoke delivery。
4. 结束会议 → 归档、输入框消失、纪要 ready；390px 无横向溢出。

截图：`01-active-desktop.png`、`02-archived-desktop.png`、`03-archived-mobile.png`。
登录前 `/api/me` 401 属预期引导请求，控制台无业务错误。

> 后续独立验收（m6-41）修正：本轮只验证到发送与入会，未验证 Agent 回复；Agent 回复由 `verification/` 中的新会议 `51786356…` 验证（3.4 秒，run 成功）。
