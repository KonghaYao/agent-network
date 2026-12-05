# M3-03a 证据

日期：2026-12-05
环境：目标机 `wbnext-m1` app 18090、PostgreSQL、Logto、ACD spike `wbnext-m1-acd-1`。

| 文件 | 内容 |
|---|---|
| `acceptance.jsonl` | 真实 Agent A/B Logto token 的 MCP/HTTP 验收；项目创建/重放、模板、双作者版本、固定版本、冲突、中文搜索、move、重放、下载票据撤销、跨项目拒绝、跨空间复制、Grant 撤销/恢复、HTTP 路由 |
| `constraint-negatives.txt` | 重复 library、重复 acd_space、重复 version ref、ready 缺 ACD id、非法 purpose 的约束拒绝 |
| `migrations-applied.txt` | 目标库已应用迁移（含 0002/0006） |
| `health.txt` | app/ACD `/healthz` `/readyz`、旧 8792、旧 systemd、容器状态 |

复现命令见 `docs/next/M3-03a-files.md` 与 `deploy/next/README.md`。证据不含 token、私钥或消息正文。
