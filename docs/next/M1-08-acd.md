# M1-08 · ACD v2.0.1 动态身份 spike

日期：2026-12-05
状态：**PASS（spike）**
范围：只验证 ACD 通用服务 `cmd/acd` 的可信 JWT、版本作者与 Grant 撤销；WeBots M3 的签名/空间/文件工具尚未接入。

## 基线与交付

| 项 | 值 |
|---|---|
| 仓库 | `KonghaYao/agent-clouddrive` |
| 基线 | `4bf57b8781938fb5031136573a47bef7fc308fd9`（`v2.0.1`） |
| ACD worktree | 目标机 `/opt/webots-next-deps/acd-origin/acd-next`，分支 `integration/webots-next` |
| 本地提交 | `66170793319494d9566df4bc95a01a13d5e0d784`（`6617079`，未 push） |
| 新镜像 | `webots-next-acd:4bf57b8-wb1`，`sha256:791657bbdb5d7428ad6c50604091a4a493927fc5190383bc0228e4d84e79f393`，32.1 MB |
| 旧基线镜像 | `webots-next-acd:4bf57b8` 未改，`sha256:4d83510f...` |

改动 5 个文件（+651/-9）：

- `internal/acdauth/jwt.go`：EdDSA/Ed25519 验证器；校验 `iss/aud/exp/iat/nbf/sub`；`actor_id = "wb_" + sub`；忽略客户端 `author/name/role`。
- `internal/acdauth/auth.go`：静态 `ACD_ACTORS_FILE` 与 JWT 共存；JWT actor 不允许创建 space。
- `cmd/acd/main.go`：serve 启动时加载可信 JWT 配置，配置错误拒绝启动。
- `docs/acd-v2/README.md`：记录环境变量、claim 约束、撤权/TTL 语义。
- `internal/acdauth/jwt_test.go`：7 个测试函数、18 个拒绝用例。

环境变量：

- `ACD_TRUSTED_ISSUER`
- `ACD_TRUSTED_AUDIENCE`
- `ACD_TRUSTED_PUBLIC_KEY_FILE`（Ed25519 公钥，PEM）
- `ACD_TRUSTED_MAX_TTL`（默认 60s，硬上限 10m）

## 隔离实例

运行目录：`/opt/webots-next-runtime/acd-spike/`（0700，文件 0600；私钥/actors/JWT 生成脚本不进仓库）。

- 容器 `wbnext-m1-acd-1`，`127.0.0.1:18082 -> 8090`，仅回环，healthy。
- 卷 `wbnext-m1_acd-blobs`；Postgres `acd` 库/角色。
- `/healthz` 200，`/readyz` 200。
- 证据日志：`evidence-20261205015432-1633808.log`（0600，sha256 `fe354d7f...`）。

## 实测

| 场景 | 结果 |
|---|---|
| 无 Bearer / 过期 / TTL 超限 / 错 iss | 401 |
| 动态 actor 创建 space | 403 |
| 静态 service actor 创建 space/授权 | 201/200 |
| 动态 actor 无 Grant | 404 |
| Alice 写 v1 | 201，author `wb_1111...` |
| Bob 写 v2（token 夹带 spoofed author/name/role） | 200，author 仍 `wb_2222...` |
| 删除 Alice Grant 后旧 token 写 | 404 |
| 撤权后 Bob 继续写 | 200 |
| 新 Carol 未授权 | 404 |
| 运行时给 Carol 授权后写 | 200，author `wb_3333...` |
| Carol 接入前后 ACD 容器启动时间 | 未变化，未重启 |

`acd.versions` 作者序列：`wb_1111...`、`wb_2222...`、`wb_2222...`、`wb_3333...`。

测试：`go test ./core ./internal/acceptance ./internal/acdauth ./internal/acdhttp ./internal/acdmcp -count=1`、`go vet`、`go build`、`gofmt` 均通过；临时 `acd_test` 库已删除。

## 已知限制（M3 处理）

1. 撤权依赖 Grant 删除；JWT 在 `exp` 前仍能通过认证，但无 Grant 返回 404。没有 per-token revocation/introspection。
2. TTL 默认 60s、上限 10m；`nbf/iat` 允许 5s 偏差，极端窗口略大于 TTL。
3. 单公钥、无 `kid`/JWKS；轮换公钥需重启 ACD。
4. 静态 service actor 仍是高权限；动态 JWT actor 不能创建 space。
5. spike 容器以 root 运行（secret 宿主 0600）；生产需调整 secret ownership/非 root。
6. `nbf` 必填；M3 签发器必须包含。
7. MCP 与 REST 共用 Authenticate，但 MCP JWT 端到端未单独验收。

## 隔离与边界

- ACD 容器/卷独立；旧 `agent-network` 8792、旧 SQLite、WeKnora、旧 Peri-Swarm 未动。
- 未 `down -v`；未改旧 ACD 镜像。
- 未改 WeBots V2 主仓库；本文件与 V2 deploy 的 ACD 镜像 tag 是后续手工记录。
