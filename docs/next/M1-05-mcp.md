# M1-05 · Agent M2M JWT 与 `/mcp network_me`

日期：2026-12-05
范围：`rewrite/webots-next` 工作区 + 独立 `wbnext-m1` 栈；不涉及旧服务、旧库、旧端口。
状态：工作区完成，**未提交、未推送**；仅重建/重启独立 `wbnext-m1-app-1`。

## 结论

- 两个真实 Logto Agent M2M app（A/B）已投影为两个不同的本地 `kind='agent'` user，并写入
  `identity_bindings`、`agent_profiles`、`organization_members`。
- `/mcp` 使用官方 MCP TS SDK `@modelcontextprotocol/server@2.3.1` 的 modern-only 路径
  （`legacy: 'reject'`），只接受 `2026-07-28`。M1 的 `tools/list` 只列出已实现的
  `network_me`；17 工具目录在后续里程碑逐步注册，不以 stub 冒充。
- Agent access token 必须通过 Logto JWKS 的签名、`iss`、`aud`、`exp`/`nbf` 校验，并带
  `organization_id=mbprd6p0bkvy`、`network:read` scope；随后映射到本地 active
  `m2m_app` 绑定、active organization membership 与 `kind='agent'` user。
- 真实 A/B token 调用 `network_me` 返回不同 `user_id`；错误 audience/org/scope、撤销绑定、
  人类 token、过期 token 均被拒绝。
- 重启 app 容器后身份映射和 user_id 保留，`/healthz`/`/readyz` 仍为 200。
- Logto access token 是无状态 JWT；Logto 1.46 的 discovery 没有 introspection endpoint。
  删除 client secret/app **不会**追溯作废已签发 token；立即撤权由本地
  `identity_bindings.revoked_at` / `organization_members.status` / `users.status` 在每次
  请求时执行，资源 TTL（3600s）是上限。详见“撤销语义”。

## 身份投影

脚本：`apps/server/src/cli/provision-agents.ts`（root 命令 `bun run provision:agents`）。

输入只包含 app id、issuer、organization id、显示名；不读取也不写入 client secret。
组织必须已由 BFF 登录投影到本地 `organizations`，否则脚本 fail closed。每个 Agent 在一个
事务内完成：

- 按 `(issuer, subject)` 查 active `identity_bindings`；没有则复用/创建本地 user，并插入
  `binding_type='m2m_app'` 的 active binding。
- `users.kind='agent'`、`status='active'`、`default_organization_id=mbprd6p0bkvy`。
- `agent_profiles.runtime_kind='logto_m2m'`、`runtime_ref=<Logto app id>`、
  `capabilities={"mcp_protocol":"2026-07-28","mcp_tools":["network_me"]}`。
- `organization_members.roles={Agent}`、`status='active'`、`synced_at=now()`。
- 已存在且无差异时输出 `unchanged`，不写业务表。唯一索引
  `identity_bindings_active_identity_key`、`agent_profiles` PK、
  `organization_members` PK 保证重复运行不重复创建。

本地投影结果（脱敏）：

| Agent | Logto app id / token `sub` | 本地 user_id | kind | org | roles |
|---|---|---|---|---|---|
| A | `h2rw9p9pkhdl2drh8zduh` | `e8232878-b287-4594-9dbe-fe5fabe45b1b` | agent | `mbprd6p0bkvy` | `{Agent}` |
| B | `6hfmdditv80yikntexo3h` | `84ebf2e2-eada-42fb-9305-b84e004737f7` | agent | `mbprd6p0bkvy` | `{Agent}` |

第二次运行输出 `action: "unchanged"`；库内计数保持 `agent=2`、active `m2m_app=2`、
`agent_profiles=2`、`organization_members` 两个 `Agent` + 一个 `Owner`。

## JWT 验证与本地映射

`packages/identity/src/agent-token.ts`：

- `LogtoResourceVerifier` 从内部 Logto discovery 读取 JWKS，`jwtVerify` 校验签名、issuer、
  audience、exp、nbf；clock tolerance 默认 30s，可用
  `MCP_CLOCK_TOLERANCE_SECONDS` 调整。
- 必须存在 `sub`、`exp`、`organization_id`；`organization_id` 必须等于
  `MCP_ORGANIZATION_ID`；`scope` 必须包含 `MCP_REQUIRED_SCOPES`（默认 `network:read`）。
- 未验证的 claims 只用于错误分类，不用于授权。

`apps/server/src/mcp/agent-identity.ts`：

- 只接受 `binding_type='m2m_app'`、`revoked_at IS NULL` 的 active binding。
- 同时要求 user `kind='agent'`、`status='active'`、organization `status='active'`、
  `organization_members.status='active'`。
- 返回 user_id、展示名、组织 id/name、本地 roles、token scopes、
  `agent_profiles` 的 runtime 关联；M1 没有 device/session 表，`agent_session` 与
  `device` 明确为 `null`。
- 不返回 token、client secret、refresh token 或任何凭据。

`apps/server/src/http/routes/mcp.ts` 的错误策略：

| 情况 | HTTP | code | 备注 |
|---|---|---|---|
| 缺少/格式错误 Bearer | 401 | `UNAUTHORIZED` | `WWW-Authenticate: Bearer error="invalid_token"` |
| 签名/issuer/audience/exp/nbf 失败 | 401 | `UNAUTHORIZED` | 不返回具体失败原因 |
| 错误 org | 403 | `FORBIDDEN` | 不泄漏期望 org |
| 缺少 scope | 403 | `FORBIDDEN` | `error="insufficient_scope"` |
| 未投影/已撤销/非 agent/非成员 | 403 | `FORBIDDEN` | 统一消息 |
| Logto discovery/JWKS 不可达 | 503 | `UNAVAILABLE` | fail closed |
| 非 POST `/mcp` | 405 | `INVALID_ARGUMENT` | `Allow: POST` |
| 旧版 MCP（非 2026-07-28） | 400 | JSON-RPC `-32022` | `legacy: 'reject'` |

## 真实 token 验收

Agent token 必须显式带 `organization_id`；实测不带时 Logto 不返回
`organization_id`/`scope`，服务端会拒绝。A/B 均以
`resource=https://v2.net.peri-code.dev/api`、
`organization_id=mbprd6p0bkvy`、6 个 scope 换取 token。

`tools/list`（A、B 相同）：

```json
["network_me"]
```

`network_me`（A，脱敏）：

```json
{
  "user_id": "e8232878-b287-4594-9dbe-fe5fabe45b1b",
  "kind": "agent",
  "name": "WeBots V2 Agent A",
  "organization": { "id": "mbprd6p0bkvy", "name": "WeBots V2 Demo" },
  "roles": ["Agent"],
  "scopes": ["network:read", "network:write", "task:read", "task:write", "file:read", "file:write"],
  "agent_profile": { "runtime_kind": "logto_m2m", "runtime_ref": "h2rw9p9pkhdl2drh8zduh" },
  "agent_session": null,
  "device": null
}
```

B 返回 `user_id=84ebf2e2-eada-42fb-9305-b84e004737f7`、`runtime_ref=6hfmdditv80yikntexo3h`；
其余字段相同。

### 负例（真实 Logto token，不伪造）

| 用例 | 实际结果 | 说明 |
|---|---|---|
| 错误 audience | 401 `UNAUTHORIZED` | Management API token，`aud=https://default.logto.app/api`；日志 reason `audience_mismatch` |
| 错误 org | 403 `FORBIDDEN` | 临时组织 `virzbevmgtjo` 的真实 token；期望 `mbprd6p0bkvy`；日志 reason `organization_mismatch` |
| 缺 scope | 403 `FORBIDDEN` | Agent A token 只请求 `task:read`；`error="insufficient_scope"`；日志 reason `scope_missing` |
| 撤销本地绑定 | 403 `FORBIDDEN` | 临时 Agent C 先 `network_me` 成功，`identity_bindings.revoked_at=now()` 后同一 token 被拒；日志 reason `identity_revoked_binding`；A/B 同时仍为 200 |
| 人类 token | 403 `FORBIDDEN` | `sub=webots_demo`、正确 aud/org/6 scopes；本地只有 `oidc_user` 绑定；日志 reason `identity_unknown_binding` |
| 过期 token | 401 `UNAUTHORIZED` | 临时把资源 TTL 设为 1s 取得真实 token，立即恢复 3600s；等待 35s（>30s clock tolerance）后拒绝；日志 reason `token_expired` |
| 未认证 | 401 `UNAUTHORIZED` | 缺 Authorization |
| 非 POST | 405 + `Allow: POST` | GET/PUT/DELETE/OPTIONS |
| 旧协议 | 400 + JSON-RPC `-32022` | 无 modern envelope 的 `initialize` |

A/B 两个 token 的 `sub` 不同，`user_id` 不同；临时 Agent C/D 与临时组织在验收后删除，
本地临时 user/profile/binding/membership 也已清理。当前库恢复为 2 个 agent、1 个 human。

### 日志与凭据

app 日志只记录 `request_id`、HTTP status 与失败 reason，例如
`audience_mismatch`、`organization_mismatch`、`scope_missing`、
`identity_revoked_binding`、`token_expired`、`identity_unknown_binding`。

`docker logs wbnext-m1-app-1` 抽查：`eyJ` 计数 0、`Authorization` 计数 0、`Bearer` 计数 0。
`network_me` 响应不含 token/凭据。

## 撤销语义（重要限制）

Logto 1.46 的 access token 是自包含 JWT；discovery 没有声明 introspection endpoint。
直接调用 `/oidc/token/introspection` 时 Logto 明确返回
`error=unsupported_token_type`、`error_description=Structured JWT Tokens cannot be
introspected via the introspection_endpoint`。因此：

1. 删除临时 client secret 后，已签发的 access token 仍能通过签名校验，直到 `exp`。
   实测：创建临时 secret → 换 token → 删除该 secret → `network_me` 仍返回 200。
2. 立即撤权由服务端本地状态执行：`identity_bindings.revoked_at`、
   `organization_members.status='revoked'`、`users.status='disabled'`。每次 `/mcp` 请求都会
   检查，实测撤权后 403，A/B 不受影响。
3. 资源 TTL 为 3600s，是 Logto 侧变更（app/role/membership）未同步到本地时的最长残留时间；
   clock tolerance 默认 30s，过期 token 最多再被接受 30s。
4. 若产品要求“删除 Logto app/secret 立即失效”，需要额外机制（Logto webhook 驱动本地撤销、
   更短 TTL、或 opaque token/introspection）。这超出 M1-05 设计，当前不伪造“已撤销”结果。

## 复验命令（脱敏）

目标机 `webots`，运行目录 `/opt/webots-next-runtime`：

```bash
# 投影 A/B（只传 app id，不传 secret）
A1=$(grep '^AGENT_1_APP_ID=' logto-agents.env | cut -d= -f2-)
A2=$(grep '^AGENT_2_APP_ID=' logto-agents.env | cut -d= -f2-)
docker exec -e AGENT_1_APP_ID="$A1" -e AGENT_2_APP_ID="$A2" \
  wbnext-m1-app-1 bun apps/server/src/cli/provision-agents.ts

# 健康
curl -fsS http://127.0.0.1:18090/healthz
curl -fsS http://127.0.0.1:18090/readyz
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18090/mcp

# 重启后复验：同一命令再次调用 network_me，user_id 不变
docker restart wbnext-m1-app-1
```

验收使用官方 `@modelcontextprotocol/client@2.3.1`，pinned
`versionNegotiation: { mode: { pin: '2026-07-28' } }`，在独立一次性容器内连接
`http://app:18090/mcp`；token 只通过 `Authorization` header 传递，不打印。

## 变更文件

- `packages/identity/src/agent-token.ts`、`agent-token.test.ts`、`claims.ts`、`index.ts`
- `apps/server/src/mcp/{agent-identity,auth,service}.ts` 与测试
- `apps/server/src/http/routes/mcp.ts` 与测试
- `apps/server/src/cli/provision-agents.ts`
- `apps/server/src/{config,main,app}.ts`、`config.test.ts`
- `packages/db/src/{client,index}.ts`（`DbExecutor` 类型）
- `deploy/next/{compose.yaml,.env.example,README.md}`
- `package.json`、`apps/server/package.json`、`bun.lock`
- `docs/next/PROGRESS.md`、`docs/next/M1-04-bff.md`

## 未完成 / 后续

- 17 工具目录、Network/Board/Files/Coordinator 业务表与用例未实现；M1 只暴露
  `network_me`。
- Agent device/session 关联在 M1 schema 中不存在，响应明确为 `null`；M2 设备配对后接入。
- Logto app/secret 删除的即时失效需要 webhook/短 TTL/introspection 设计，未在 M1-05 实现。
- Nginx/TLS/最终域名仍未提供；当前验收经 SSH 隧道或目标机回环。
- 未提交、未推送、未部署旧服务；旧 8792 `/health` 与 `agent-network.service` 保持原样。
