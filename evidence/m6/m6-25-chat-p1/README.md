# m6-25 chat P1 验收

对象：`webots-next-app:m6-25-delivery-reply-p1`，M6 栈 `wbnext-m6`。
日期：2026-12-08（目标机 UTC）。

## 结果

- `acceptance.json`：真实 BFF + Logto（m6_jia/m6_yi）与 `/mcp/manual`（Worker B）：
  G11 历史 `deliveryStates.recipients`、G15 Agent 回复 root/hop/quote、G12
  report/claim/retry/cancel（最终恢复 pending）、G18 inbox 邀请事件。
- `ui-acceptance.json` + `ui/`：真实 Chromium：
  - `ui-01` 历史消息回执 chip（来自消息视图，不再依赖 `/sent-deliveries` 窗口）；
  - `ui-02` 回复 Agent 自动补 `@名字` 并登记 invoke（未发送）；
  - `ui-03a/03b` 发送方在 chip 上取消/重试；
  - `ui-04` SSE 断开期间创建邀请，恢复后出现在收件箱（全部）。
- `db.txt`：迁移 0014、`messages.root_id/hop`、delivery 最终状态与
  `delivery.progress/retried/cancelled` 事件、群聊 head 未因回执推进。
- 群聊 `user-test 项目群` head 保持 17；本轮未发送任何群消息。

## 运行环境修复（非代码）

M6 Logto 公网入口迁移到 `https://auth.peri-code.dev/oidc` 后，
`identity_bindings` 中两条 `m2m_app` 仍指向旧 issuer
`https://webots.hpxing.com.cn:18444/oidc`，导致 Agent MCP 返回
`FORBIDDEN identity_*`。本轮把这**两条绑定**的 issuer 更新为当前 issuer：

```sql
update identity_bindings
set issuer = 'https://auth.peri-code.dev/oidc'
where binding_type = 'm2m_app'
  and issuer = 'https://webots.hpxing.com.cn:18444/oidc';
```

回滚（仅在恢复到旧 Logto 入口时）：把同一个 `where` 条件的 issuer 改回
`https://webots.hpxing.com.cn:18444/oidc`。未改任何权限规则、scope 或 V1。
