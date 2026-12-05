# evidence/m5/m5-12-13 · MCP 目录与故障矩阵

状态：**W19 PASS / W20 PARTIAL / W23 PARTIAL**
详细叙述：`docs/next/M5-12-13-evidence.md`
验收行：`docs/next/acceptance-m5.csv`（只填 W19/W20/W23，其余 PENDING）

## 文件

| 文件 | 内容 |
|---|---|
| `catalog.json` | 143 行旧工具映射、默认 17 / manual 20 / 只读 11、CSV SHA-256 |
| `client-matrix.json` | 8 个真实客户端/token 组合、14 个负例、业务行数前后对比 |
| `fault-matrix.json` | 22 项故障断言、隔离夹具、命令与限制 |
| `fault-commands.txt` | `faults.ts` 实际执行的 Docker/Worker/重试命令 |
| `fixture-setup.txt` | 隔离 PostgreSQL、数据克隆、新 app、代理、主 app 重建命令 |
| `worker-swarm-down.log` | Swarm 断开时 Worker 失败轨迹 |
| `worker-model-rejected.log` | 无效模型失败轨迹 |
| `worker-recovered.log` | 有效模型恢复、文件/Todo/回执/Task 完成轨迹 |
| `legacy-scan.txt` | Memory/Focus/旧工具/万能 call 扫描（0 命中） |
| `environment.json` | 镜像 ID、端口、依赖、边界与限制 |
| `health.txt` | 主 app `/healthz`、`/readyz` 与隔离 app `/healthz` |

## 关键结果

- 143 行：默认 17 共 22 行、仅 manual 3 行、非 MCP 88 行、删除 30 行。
- Memory 26、Focus 生命周期 3、旧秘书/万能 call 不注册；14 个负例全部 blocked，业务行数不变。
- 8 个真实组合：Agent A/B default 17、manual 20、只读 11、裸 JSON-RPC 17、Coordinator 代表 17。
- 故障 22/22：DB 不可用返回 503 `UNAVAILABLE`（不是 500），readyz 503、healthz 200，恢复无丢失；ACD 不可达/5s 超时/恢复；Swarm 断开/恢复；Worker Swarm 失败、模型失败、retry 后真实模型完成；事件长轮询中断后同游标恰好补 1 条；非法游标 RESET_REQUIRED。
- 真实 Worker 最终任务：Task `done`，Delivery `completed`，文件/Todo/回执均由真实 MCP 工具产生；同一 Task 只有 1 条 assignment delivery。

## 复现

```bash
bun scripts/m5/mcp-catalog.ts
APP_BASE=http://127.0.0.1:18090 RUNTIME_DIR=/opt/webots-next-runtime bun scripts/m5/w20-client.ts
APP_BASE=http://127.0.0.1:18095 RUNTIME_DIR=/opt/webots-next-runtime bun scripts/m5/faults.ts
```

`w20-client.ts` 需要 `network-test.env`、`app-secrets.env`、`runtime-migrate.env`；`faults.ts` 需要 `fixture-setup.txt` 中的隔离夹具。两者都不打印 token。

## 边界与限制

- 未停止主 PostgreSQL/Logto/ACD/Swarm、旧 peri-swarm 或旧 8792；故障只作用于一次性容器与代理。
- W20 未做 8 类提示 × 5 轮与 token 开销对比；W23 的模型故障是 provider 拒绝无效模型名，不是 provider 网络分区，因此两项为 PARTIAL。
- 未做 M5-14 清理/M6；未提交、未推送、未部署通知；未执行 `down -v`。
