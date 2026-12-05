# Task Focus 发布范围决定（2026-11-30）

- 决策人：用户（KonghaYao），本对话明确指示
- 范围：WeBots v4.0 Task Focus 双人灰度、单副本 Peri-Swarm 部署
- 状态：已接受范围外风险，不阻断本期发布

## 1. 决定

1. **同根撤权后的模型输入过滤不在本期范围。** 产品原话：`同根撤销的问题，不需要管，swarm 都是追加状态的`。
2. Swarm 会话是追加状态；私群撤回/失去权限后，旧内容仍可能留在模型会话、恢复或压缩输入中。WeBots 仍会遮蔽证据、卡面、搜索与通知，但不声称模型历史已剔除。
3. 该风险由用户明确接受，不再作为发布阻断；PR 与验收记录保留说明，避免后续误判为已实现过滤。本决定不是模型输入过滤的技术实现，也不改变 WeBots 证据遮蔽。
4. **语义泄漏边界**：模型生成的卡片标题/摘要不做来源回溯过滤。撤权后模型若把旧内容写进由另一条可读证据支撑的新卡，WeBots 无法识别；产品接受该风险。

## 2. 本期部署

1. 单副本 `peri-swarm`，1 个 nginx，1 个 PostgreSQL，1 个 Rivet。
2. 不启用 OpenObserve 与 peri-sandbox；秘书使用 `environment.type=none`。
3. 本地镜像使用最新 GHCR `peri-swarm:main`（当前 amd64，在 arm64 主机模拟运行）；生产应使用原生/多架构镜像。
4. TLS、反向代理、密钥托管、备份/恢复与监控告警仍由部署方负责，不在本 PR 内。

## 3. 凭据轮换

`FocusSwarmClient.ensureSession` 在恢复已有会话时调用官方 `sessions.update` 刷新 MCP 工具声明与 `Authorization`。轮换 `WEBOTS_FOCUS_SERVICE_TOKEN` 后，新 token 在下次派发前生效，不需要重建会话；旧凭据在服务启动时撤销。

## 4. 上线前部署检查（部署方）

1. 生产 DB/卷快照 + 在副本上执行 `bun scripts/verify-focus-backup.ts`（本地 11 项已通过）；记录 RPO/RTO。
2. TLS 终止、域名、`PUBLIC_ORIGIN` 与 `WEBOTS_FOCUS_MCP_URL` 对 Swarm 容器可达；MCP 回调只走受信网络。
3. 最小告警：WeBots/Swarm `/health`、进程重启、`focus_jobs` 失败/积压、outbox 滞后、HTTP 5xx；日志轮转。未启用 OpenObserve，不依赖遥测栈。
4. 单副本接受停机；镜像按 digest 固定（当前 `ghcr.io/konghayao/peri-swarm@sha256:52c0423a…`），amd64 镜像在 arm64 主机模拟时确认 CPU/内存余量。
5. 轮换 `WEBOTS_FOCUS_SERVICE_TOKEN` 后，`ensureSession` 会调用 `sessions.update` 刷新既有会话；无需重建会话。

## 5. 仍不阻断但需上线后观察

1. 日 100 万、60 组模型评测、生产 P95/token 未测；10 万事件业务负载已用确定性秘书通过。
2. 单副本无 HA；进程/主机故障时服务中断，重启后依赖持久卷恢复。
3. P1 UI 来源筛选、超过 50 件列表翻页未做。
4. 旧 Task 受管备份/快照/外部记忆库投影需按部署清单核销。
5. 仓库无 CI/CodeRabbit；合并前由人工复核。

## 6. 复核条件

若产品改变决定，必须二选一：

1. 上游 Peri-Swarm 提供按来源撤回/过滤模型历史的公开 API，并由运行时证明下一轮、恢复与压缩输入均剔除已撤权来源；
2. 重新评估并书面接受新的风险范围，更新本决定与验收记录。
