# M4-02a · Peri-Swarm per-session MCP spike 与 app ↔ Swarm 网络

日期：2026-12-05
状态：**PASS（本任务范围；限制见第 6 节）**
基线：`rewrite/webots-next` HEAD `85f913b`；目标机 `webots`。
范围：验证 Swarm session 级 `tools`/`transport.headers` 真实到达 V2 `/mcp`，模型真实调用
`network_me` 并返回对应 Agent 的 `user_id`；打通 `wbnext-m1` app 与 `wbnext-m1-swarm`
的双向网络；记录重启后同一 session 的 attach 结果。未做 Coordinator 表/UI、未注册 17 工具、
未改旧服务/旧库/旧端口，未提交或推送。

## 1. 网络

### 1.1 共享网络

新建独立 external bridge `wbnext-next-shared`（ID `a98a2adc6d43…`，`internal=false`），
只连接以下容器：

| 容器 | 网络别名 | 共享网络 IP（本次观测） |
|---|---|---|
| `wbnext-m1-app-1` | `app` | `172.22.0.2` |
| `wbnext-m1-swarm-peri-swarm-1` | `swarm`、`peri-swarm` | `172.22.0.3` |
| `wbnext-m1-swarm-nginx-1` | `swarm-nginx`、`nginx` | `172.22.0.4` |

旧 `peri-swarm` 的 4 个运行容器只保留 `peri-swarm_default`，未加入该网络；旧容器 ID、
`StartedAt`、端口、卷与 machine-id `e00bf9ae-192c-4c6d-aaf9-45983513ea3e` 前后一致。
新栈 machine-id 仍为 `c8aad027-9719-4ce8-8ce7-b3e43bac05b9`。

### 1.2 地址选择

| 方向 | 地址 | 说明 |
|---|---|---|
| app → Swarm | `http://swarm:8080` | 直连 `peri-swarm`，Bearer 由后续 Coordinator 客户端添加 |
| app → Swarm nginx | `http://swarm-nginx:80` | 可选入口；容器内 nginx 监听 80，`18084` 只是宿主回环映射 |
| Swarm → app MCP | `http://app:18090/mcp` | 本次 session `tools` 使用的地址 |

`SWARM_URL` 已从宿主回环地址改为 `http://swarm:8080`。原 `/readyz` 对已配置的 Swarm
只返回 `probe_not_implemented`，会把 `readyz` 打成 503；本次在
`apps/server/src/readiness.ts` 增加无凭据的 `swarmProbe`，请求 `/healthz`，并在
`main.ts` 仅当 `SWARM_URL` 存在时接线。当前 `/readyz` 的 Swarm 检查为 `ready`。

注意：这与现有 ACD 探针语义一致，配置 Swarm 后它是 `/readyz` 的硬依赖；Swarm 不可达时
app 容器健康检查会失败。M4-02b 若希望聊天/BFF 在 Swarm 故障时继续服务，需要另行决定
是否把 Swarm 降为可选探针或拆分 `/readyz` 检查项。

### 1.3 双向健康

- `wbnext-m1-app-1` → `http://swarm:8080/healthz`：`{"status":"ok"}`
- `wbnext-m1-app-1` → `http://swarm-nginx/healthz`：`{"status":"ok"}`
- `wbnext-m1-swarm-peri-swarm-1` → `http://app:18090/healthz`：200
- `wbnext-m1-swarm-nginx-1` → `http://app:18090/healthz`：200
- 宿主 `18090/readyz`：200，`swarm=ready`；`18084/healthz`：200。

Compose 模板（`deploy/next/compose.yaml`、`deploy/next/swarm/compose.yaml`）已加入
external network，目标机部署副本已同步。网络名可用 `NEXT_SHARED_NETWORK` 覆盖，默认
`wbnext-next-shared`；模板不包含 secret。

## 2. Session payload

实际创建字段（`a-create.json` 中 header 值已脱敏）：

```json
{
  "logicalId": "m4-02a-a-31c23cb221be",
  "cwd": "/var/lib/peri-swarm/workspace",
  "environment": { "type": "none" },
  "metadata": { "probe": "m4-02a", "agent": "a" },
  "input": "Connectivity probe. Call network_me once ...",
  "agent": {
    "model": "deepseek-v4-flash",
    "instructions": "[REDACTED]",
    "tools": [{
      "type": "mcp",
      "server_label": "webots_v2",
      "transport": {
        "type": "http",
        "server_url": "http://app:18090/mcp",
        "headers": [{ "name": "Authorization", "value": "[REDACTED]" }]
      },
      "allowed_tools": ["network_me"],
      "require_approval": "never"
    }]
  }
}
```

- 镜像接受 `transport.headers` 的 `{name,value}` 数组形式；也接受对象形式，本次使用数组。
- `require_approval: "never"` 被接受，两个 Agent 均未出现 `requires_action`。
- `allowed_tools` 使用裸名 `network_me`；实际模型可见名为
  `mcp__webots_v2__network_me`。本次 ToolSearch 仍列出了该 MCP server 的其他工具，
  说明 `allowed_tools` 不能当授权边界；服务端 scope/角色校验仍是唯一边界，和设计 3.2 一致。
- token 只出现在 session 的 MCP header；未进入 `instructions`、`input`、metadata 或日志。

## 3. Agent A 真实调用

| 项 | 值 |
|---|---|
| session `logicalId` | `m4-02a-a-31c23cb221be` |
| `rootSessionId` | `01a24555-a645-7fc3-b298-e08b8eb3dbef` |
| create HTTP | `201`，最终 `idle` |
| turn | `turn_01a24555-a66c-7320-aa86-dd2a6e06950e` |
| 工具调用 | `ToolSearch` → `ToolInvoke` → `mcp__webots_v2__network_me` |
| `call_id` | `call_00_UpBYzdVJCqRlpIoqhFgZ5370` |
| `network_me.user_id` | `e8232878-b287-4594-9dbe-fe5fabe45b1b` |
| 直连 `network_me` 对照 | `e8232878-b287-4594-9dbe-fe5fabe45b1b` |
| 模型最终回复 | `{"probe":"m4-02a","nonce":"1c7b06516654","user_id":"e8232878-b287-4594-9dbe-fe5fabe45b1b"}` |
| app `/mcp` 日志 | 7 次请求，5 × 200，0 × `mcp_auth_denied` |
| token 泄漏检查 | app/swarm 日志均未出现 token |

这是真实模型调用：`ToolSearch` 找到 MCP 工具，`ToolInvoke` 发起
`mcp__webots_v2__network_me`，工具结果是 A 的本地 `user_id` 与 `runtime_ref`；
同时直连 MCP 的对照请求返回同一 `user_id`，排除了共享身份或 B 身份。

全局 `settings.json` 顶层只有 `config`，没有 `mcpServers`（0600、UID/GID 10001），
因此本次工具只能来自 per-session `agent.tools`，不是全局 settings 兜底。

app 日志中每轮另有两个 `POST /mcp` 返回 404；Swarm 日志对应
`resources/list` 返回 `-32601 Method not found`，是 V2 只实现 tools 的能力发现
差异，不是认证失败，也未影响工具调用。`mcp_auth_denied` 为 0。

## 4. 重启与 attach

只重启 `wbnext-m1-swarm` 的 `peri-swarm`（同一容器，不重建、不执行 `down`）：

| 项 | 重启前 | 重启后 |
|---|---|---|
| 容器 ID | `b543f03dedc8…` | `b543f03dedc8…` |
| machine-id | `c8aad027-9719-4ce8-8ce7-b3e43bac05b9` | 同左 |
| StartedAt | `2026-12-05T08:29:26Z` | `2026-12-05T08:33:13Z` |
| 健康 | healthy | healthy |

重启后对同一 `logicalId` 读取 session 并提交新 input：

- `GET /v1/agents/sessions/m4-02a-a-31c23cb221be`：200，`rootSessionId` 不变。
- `POST .../events`：202，`accepted=true`、`disposition=inserted`、`mode=turn`。
- 新 turn `turn_input_01a24556-b500-7c42-a0a7-306dd38a2e03` 再次调用
  `mcp__webots_v2__network_me`（`call_00_p4Y3KSndC9cP6RuvaOHt0659`），返回同一
  A `user_id`；`root_session_stable=true`，item seq 14 → 20。
- app 日志 6 次 `/mcp` 请求、4 × 200、0 × `mcp_auth_denied`；token 未出现在日志。

**结论**：本次镜像在容器重启后继续使用同一持久 session 时，per-session MCP server 与
header 仍可用，无需调用 `sessions.update` 刷新。日志没有直接暴露底层恢复路径是
`session/load` 还是其它机制；本文只记录可观察行为。此结论没有覆盖 token 过期/轮换后的刷新。

## 5. Agent B 身份隔离

| 项 | Agent A | Agent B |
|---|---|---|
| Logto app / token `sub` | `h2rw9p9pkhdl2drh8zduh` | `6hfmdditv80yikntexo3h` |
| session `logicalId` | `m4-02a-a-31c23cb221be` | `m4-02a-b-75c720666801` |
| `rootSessionId` | `01a24555-a645-7fc3-b298-e08b8eb3dbef` | `01a24557-0c30-7a20-9919-eac29e53b191` |
| turn | `turn_01a24555-a66c-7320-aa86-dd2a6e06950e` | `turn_01a24557-0c58-7b41-977c-0bf10dca543e` |
| call ID | `call_00_UpBYzdVJCqRlpIoqhFgZ5370` | `call_00_7aXgHP4PJOVM0xa6Y9tI2238` |
| `network_me.user_id` | `e8232878-b287-4594-9dbe-fe5fabe45b1b` | `84ebf2e2-eada-42fb-9305-b84e004737f7` |

两个 session 使用各自 token、各自 root；B 的工具结果与直连身份一致，未出现 A 的
`user_id`。B 的 app 日志同样为 6 次 `/mcp`、4 × 200、0 × 认证拒绝、无 token。

## 6. 观察与限制

1. **工具命名**：Peri 把 MCP 工具暴露为 `mcp__<server_label>__<tool>`，模型先经过
   `ToolSearch`/`ToolInvoke`。Coordinator prompt 和后续测试不能假设裸名 `network_me`
   出现在模型工具列表里。
2. **`allowed_tools` 不是授权**：本次 ToolSearch 能看到同一 server 的其它工具；即使
   只声明 `network_me`，也不能依赖它裁剪 MCP server 的 `tools/list`。授权必须在 MCP
   server 的 scope/角色层完成（与 M4-02 设计一致）。
3. **Token TTL 未覆盖**：本次使用 Logto client_credentials token（约 3600s）。spike
   只证明 header 注入、身份映射和重启后复用；未验证 token 过期、撤销、轮换。M4-02b
   的本地能力 token 若 TTL 更长，仍需在 run 间处理刷新/重建 session。
4. **未测 `sessions.update`**：本次重启后直接 attach 成功，没有触发刷新路径；旧
   `agent-network` 客户端曾记录 update 可能重启 host 并丢 MCP 注册，M4-02e 需要按真实
   需要决定是否使用。
5. **能力发现差异**：`resources/list` 等能力发现请求返回 404/`-32601`，工具调用正常；
   如果后续 Coordinator 客户端依赖这些资源面，需要另行实现，不能从本次 spike 推断。
6. **范围**：只验证 `network_me`；未注册 Task 5 工具，未做 Coordinator binding/token/
   权限交集/Worker，也未验证 SSE attach 的客户端实现。
7. **网络**：共享网络只用于新栈；旧 `peri-swarm` 未加入。生产仍需在反向代理层控制
   入口，当前 Swarm 仅回环 `18084`，app 仅回环 `18090`。

## 7. 证据与复现

证据：`evidence/m4-02a/`（脱敏 JSON、health、app `/mcp` 日志），说明见其 `README.md`。

脚本（在目标机运行，凭据从 0600 运行文件读取，不打印）：

```bash
# 创建 A/B session；stdout 是脱敏 JSON
python3 scripts/m4-02a/spike.py create --agent a \
  --agents-env /opt/webots-next-runtime/logto-agents.env \
  --swarm-env /opt/webots-next-runtime/swarm/swarm.env

# 重启 peri-swarm 后，对同一 logicalId 追加 input
python3 scripts/m4-02a/spike.py attach --agent a \
  --logical-id m4-02a-a-31c23cb221be \
  --agents-env /opt/webots-next-runtime/logto-agents.env \
  --swarm-env /opt/webots-next-runtime/swarm/swarm.env
```

网络快照与双向检查：`scripts/m4-02a/snapshot.py`、`scripts/m4-02a/netcheck.py`。

## 8. 结论

- per-session `tools`/`transport.headers` 在部署镜像 `57826e18` 上真实生效；模型工具调用
  到达 V2 `/mcp`，`Authorization` 映射到 Agent A/B 各自 `user_id`，两 session 互不串身份。
- app 与 `wbnext-m1-swarm` 已通过隔离的 `wbnext-next-shared` 双向可达，旧栈未改变。
- 重启 `peri-swarm` 后同一 session 仍保留工具与 header；未发现需要重建 session 的证据。
- 验证：`bun run typecheck` PASS；`bun run test` 111 pass/65 skip/0 fail；两份 Compose
  `config --quiet` 通过；`git diff --check` 通过。
- 未提交、未推送、未部署旧服务；M4-02b 可以开始 0007/Coordinator binding 与本地 token。
