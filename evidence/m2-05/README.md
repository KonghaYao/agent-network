# M2-05 证据索引

合成数据、隔离库、脱敏截图。没有 token、密码、session id、真实聊天内容。

| 文件 | 内容 |
|---|---|
| `environment.json` | 提交、环境、隔离边界 |
| `dataset.json` / `messages.csv` | 10,000 条合成消息的组成与逐条元数据 |
| `mcp-results.json` | `network_read`（limit 50/200）、长文分块、`network_rooms` 耗时 |
| `http-results.json` | BFF 首屏、older/newer 分页、摘要预览、页大小上限 |
| `browser-results.json` | 1440/390 Web 首屏、DOM、older、切会话、离线重连 |
| `fault-snapshot.json` / `fault-publish.json` | 重启前游标与离线写入 |
| `fault-catchup.json` | app 重启后 stream/消息补读对账 |
| `fault-reset.json` | 成员代次变化 → `RESET_REQUIRED` → 新快照恢复 |
| `fault-slow.json` | 5,000 条慢读、水位稳定、2s 长轮询 |
| `db-outage.json` | 隔离 PostgreSQL 停止/恢复、`UNAVAILABLE`、写后对账 |
| `summary.csv` | 关键指标汇总 |
| `screenshots/` | 5 张脱敏截图 |
| `raw/` | 原始命令输出（seed、measure、fault、build、test、health、curl） |

复现脚本在工作区 `scripts/m2-05/`，本轮未提交。
