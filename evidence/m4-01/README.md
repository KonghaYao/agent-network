# evidence/m4-01 · 独立 Peri-Swarm 与真实 Multitask

日期：2026-12-05
目标机：`webots`；新 Compose 项目 `wbnext-m1-swarm`；入口 `127.0.0.1:18084`。
所有文件已脱敏：不含 API key、Rivet token、Postgres 密码、settings 正文或真实私有 prompt。

## 结果

- 独立栈：Postgres 16 两库、Rivet 3.1.1 独立 pool/namespace、peri-swarm、nginx；四个新卷与新网络。
- 真实模型：`deepseek-v4-flash`，session `agent-m401-real-f3c5f9ff577a`，turn completed，输出 `{"probe":"m4-01","sum":95,"word":"ready"}`。
- 两项并行：session `agent-m401-mt-2528b3e3b10b`，2 个不同 `Agent` call id、2 条子线程均 `closed`，结果 `A=391` / `B=899`；按线程与 receipt 判定无重复派发。
- 断流：SSE 读 64 字节后客户端关闭；随后 session/turns/items 可查询。
- 恢复：`force-recreate peri-swarm` 与全栈 `restart` 后，root ID、状态、item 数、子线程与结果均保持；machine-id 不变。
- Rivet bootstrap：临时 probe namespace 验证了 `POST /namespaces` 新命名空间创建；主 namespace 复跑返回 409 后继续 pool ready。probe namespace 无 pool/session，保留作复现记录。
- 旧栈：容器 ID、StartedAt、端口、卷、网络、machine-id 前后一致，未修改。

## 文件

| 文件 | 内容 |
|---|---|
| `summary.json` | 机器可读总览：栈、会话、Multitask、恢复、限制 |
| `real-run.raw.json` | 真实模型创建/完成/items 摘要 |
| `real-run-after-trim.raw.json` | settings 收敛为仅 `config` 后的再次真实模型调用 |
| `multitask-run.raw.json` | 两项并行派发、SSE 关闭、subagents |
| `verify-before-restart.json` | 派发核对与重启前状态 |
| `verify-after-restart.json` | 只重建 peri-swarm 后状态 |
| `verify-after-full-restart.json` | 全栈 restart 后状态；`duplicate_check` |
| `verify-after-settings-trim.json` | settings 收敛为仅 `config` 后再次重建网关的状态 |
| `recovery.json` | machine-id、root、turn、item、子线程结果对照 |
| `disconnect.json` | SSE 断流后查询 |
| `isolation.json` | 新/旧项目、卷、网络、端口、machine-id、DB/表 |
| `old-stack-before.json` | 部署前旧栈基线 |
| `health.txt` | `/healthz`、容器健康、Rivet node |
| `logs-startup.txt` | 服务列表与启动/恢复日志（已过滤 secret/模型正文） |
| `probe.py` | 创建真实模型/ Multitask 会话并读取结果 |
| `verify.py` | 只读核对 session/turns/items/subagents 与重复派发 |
| `disconnect.py` | SSE 提前关闭后读回 |
| `isolation.py` | 采集新旧栈隔离事实 |

## 限制（详见 `docs/next/M4-01-swarm.md`）

- `agent.model` 不解析 `sonnet` alias；本轮使用 `deepseek-v4-flash`。
- `environment.type=none` 关闭 builtin workspace MCP：无 Bash/Read/Write、无技能目录、`multitask` SKILL.md 未加载；使用核心 `Agent` 并行 fork 复现派发语义。
- `Agent.cwd` 不支持逐子线程重绑；两项任务以目标/线程区分，共享父 cwd。
- 无 peri-sandbox；未做文件型 Worker。
- 仅回环 + Bearer，无 TLS/公网入口。
