# M1-04 / M1-06 · Logto Web 登录、BFF 与最小 Web

日期：2026-12-05
范围：`rewrite/webots-next` 工作区，独立 `wbnext-m1` 栈；不涉及旧服务、旧库、旧端口。

## 结论

- 真实 Logto Traditional Web app `WeBots V2 Web` 已创建并完成浏览器登录、回调、首页、组织级 token 交换、退出。
- BFF 只把服务端 session id 放到 HttpOnly Cookie；refresh token 以 AES-256-GCM 加密后写入 `web_sessions`，浏览器不持有 access/refresh token。
- 组织切换使用 refresh token + `organization_id` + `resource`，服务端校验 `iss`、`aud`、`sub`、`organization_id` 与 scope；非成员组织返回 403。
- 最小 Web 覆盖未登录、加载、错误、首页、空项目、占位新建、退出；1440×900 与 390×844 均无横向溢出。
- app 容器在 `wbnext-m1` 网络内运行，宿主 `127.0.0.1:18090`；`/healthz` 与 `/readyz` 均为 200。
- 未提交、未推送、未部署、未修改旧服务/旧库/旧端口。

## Logto 对象（脱敏）

| 对象 | 值 |
|---|---|
| Web app | `WeBots V2 Web`，id `53rpvjwigmbon1fczpmij`，type `Traditional` |
| Redirect URI | `http://127.0.0.1:18090/auth/callback`、`http://localhost:18090/auth/callback` |
| Post logout URI | `http://127.0.0.1:18090/`、`http://localhost:18090/` |
| App API access | `appLevelAccessControlEnabled=false`；无需 app 级 resource 绑定 |
| Refresh token | `customClientMetadata.alwaysIssueRefreshToken=true`（否则 Logto 需要 `prompt=consent`） |
| Issuer | `http://127.0.0.1:18081/oidc` |
| API resource | `WeBots API`，indicator `https://v2.net.peri-code.dev/api` |
| 组织 | `WeBots V2 Demo`，id `mbprd6p0bkvy` |
| 默认租户 demo 用户 | `webots_demo`（`default` tenant），Owner 角色 |

### Admin tenant 说明

Logto OSS 的首次管理员 `770upbas9pjz` 位于 `admin` tenant；组织、API resource、Agent 与 Web app 位于 `default` tenant。两者用户池不互通，因此不能用管理员账号完成 end-user 登录。`scripts/logto-web-bootstrap.mjs` 在 `default` tenant 创建了 `webots_demo` 并加入 `WeBots V2 Demo`，密码只写入目标机 `/opt/webots-next-runtime/logto-web-user.env`（0600）。这是真实 Logto 用户登录，不是固定 Cookie 或假登录。

## 数据流

```text
Browser
  GET /auth/login
    -> BFF 生成 state/nonce/PKCE，签名后放入 HttpOnly webots_login Cookie
    -> 302 Logto /oidc/auth（scope: openid profile email offline_access
       urn:logto:scope:organizations urn:logto:scope:organization_roles
       + 6 个 API scopes；resource=WeBots API）
  Logto sign-in
  GET /auth/callback?code&state
    -> 校验 state Cookie
    -> /oidc/token 换 code（client_secret_basic）
    -> 校验 ID token iss/aud/nonce/签名
    -> upsert users + identity_bindings（按 issuer/sub）
    -> Management API 读取组织名/角色（失败时回退 ID token claims）
    -> refresh token + organization_id + resource 换组织级 access token
    -> 校验 org/sub/aud/scope
    -> 写入 web_sessions（加密 refresh token），设置 HttpOnly session Cookie
    -> 302 /
```

浏览器与 BFF 对 Logto 的地址分离：

- 浏览器 issuer/authorization/end-session：`http://127.0.0.1:18081/...`，通过 SSH 隧道访问。
- 容器内 discovery/token/jwks/Management API：`http://logto:3001/...`，同一 Compose 网络。
- Discovery 的 `issuer` 始终是公开 issuer；服务端只把 endpoint 主机替换为内部地址，避免 container 无法访问宿主 loopback。

## 环境文件（目标机 0600）

| 文件 | 用途 |
|---|---|
| `/opt/webots-next-runtime/.env` | Compose 变量、DB 密码、issuer/redirect/resource、build context |
| `/opt/webots-next-runtime/logto-m2m.env` | Management API M2M app |
| `/opt/webots-next-runtime/logto-web.env` | `LOGTO_CLIENT_ID`、`LOGTO_CLIENT_SECRET`、Web issuer/redirect |
| `/opt/webots-next-runtime/logto-web-user.env` | `webots_demo` 用户名/密码（仅验收使用） |
| `/opt/webots-next-runtime/app-secrets.env` | `SESSION_SECRET`（AES/HMAC 派生密钥） |

代码只读取环境变量；仓库不包含任何 secret。

## BFF 接口

| 方法 | 路径 | 行为 |
|---|---|---|
| GET | `/auth/login` | 生成 state/nonce/PKCE，302 Logto；支持同源 `return_to` |
| GET | `/auth/callback` | 校验 state，换 code，校验 ID token，建立 session，302 首页 |
| GET | `/auth/logout` | 撤销本地 session、尝试撤销 refresh token，清 Cookie，302 Logto end-session |
| GET | `/api/me` | 当前用户、当前组织、组织列表、角色、scope；未登录 401 |
| GET | `/api/projects` | 仅当前组织内 `project_members` 未移除的项目；M1 为空数组 |
| POST | `/api/org/switch` | refresh token + `organization_id` + resource 交换；非成员 403 |

## 安全实现

- Cookie：`webots_session` 为 HttpOnly、SameSite=Lax、Path=/；`webots_csrf` 可被页面读取，用于双提交。
- CSRF：POST 必须同时带 `webots_csrf` Cookie 与 `x-csrf-token`，并在存在 `Origin` 时校验 `APP_ORIGIN`。
- Login transaction：state/nonce/PKCE verifier 放在 HMAC 签名的短时 HttpOnly Cookie，不新增表。
- ID token：`jose` 远程 JWKS，校验 issuer、audience=client_id、nonce、签名、时间。
- 组织 token：校验 issuer、audience=API resource、`sub`、`organization_id`，scope 写入 session 快照。
- Refresh token：AES-256-GCM（版本字节 + IV + tag + ciphertext），密钥由 `SESSION_SECRET` 派生；不记录 token。
- session：登录后新建随机 session id；退出立即 `revoked_at`；过期/撤销 session 不返回用户。
- 日志只记录 method/path/status、错误码与错误名；不记录 query string、token、密码、组织名称以外敏感字段。
- HTTP loopback 下 `COOKIE_SECURE` 默认 0；将来 TLS 入口必须设置 `APP_ORIGIN=https://...` 与 `COOKIE_SECURE=1`。

## 目标机运行

```bash
ssh webots
cd /opt/webots-next-runtime
dc() {
  docker compose --project-name wbnext-m1 --env-file .env \
    -f repo/deploy/next/compose.yaml "$@"
}

dc config --quiet
dc --profile app build app
dc --profile app up -d app
dc ps

curl -fsS http://127.0.0.1:18090/healthz
curl -fsS http://127.0.0.1:18090/readyz
```

构建上下文是 `/opt/webots-next-runtime/repo`，由工作区同步（不含 `node_modules`/`.git`）。Docker Hub 在本目标机曾超时；可从镜像站拉取后打回标准 tag：

```bash
docker pull docker.m.daocloud.io/oven/bun:1.4.2-alpine
docker tag docker.m.daocloud.io/oven/bun:1.4.2-alpine oven/bun:1.4.2-alpine
```

浏览器验收需要隧道：

```bash
ssh -N -L 18090:127.0.0.1:18090 -L 18081:127.0.0.1:18081 webots
```

## 验收证据

执行日期：2026-12-05。命令与断言使用本机 Playwright 1.64.1、Chromium、SSH 隧道；截图与报告保存在 `/tmp`，不进入仓库。

| 断言 | 结果 |
|---|---|
| 未登录首页显示“使用 Logto 登录” | 通过，`01-login-1440.png` |
| 跳转 Logto `/sign-in` 并使用真实用户登录 | 通过，`02-logto-login.png` |
| 回调后首页显示 `WeBots Demo`、`WeBots V2 Demo`、Owner、项目空态 | 通过，`03-home-1440.png` |
| Session Cookie HttpOnly / SameSite=Lax / Path=/ | 通过 |
| `/api/me` 200，返回 user/org/scopes | 通过 |
| 新建项目占位明确说明 M2 接入 | 通过，`04-create-placeholder.png` |
| 单组织时切换器禁用并显示清晰说明 | 通过 |
| 缺少 CSRF 的 org switch 403 | 通过 |
| 非成员组织 403 | 通过 |
| 当前组织 token 交换 200，scope 6 项 | 通过，`05-org-switch-real-token.png` |
| 390×844 无横向溢出 | 通过，`06-home-390.png` |
| 退出后回到登录页，`/api/me` 401 | 通过，`07-logged-out.png` |
| 新匿名上下文 `/api/me` 401 | 通过 |
| 应用页无 JS console error（忽略预期的 401 网络日志） | 通过 |
| app 容器重启后原 session 仍可访问 `/`、`/api/me` 200 | 通过，`08-session-after-restart.png` |

数据库抽查（脱敏）：`users` 1 个 human、`identity_bindings` 1 个 `oidc_user`、`web_sessions` 的 `refresh_token_enc` 为密文（约 72 字节）、`scopes` 6 项、`organization_members.roles={Owner}`、`projects` 0 行。

## 已知限制

1. 当前只有 1 个组织，UI 切换器禁用；真实 token 交换用当前组织验证，非成员组织验证 403。没有伪造第二个组织。
2. 项目创建是明确占位，不写数据库。
3. 没有最终域名/TLS；只能通过 SSH 隧道访问，Cookie 未设置 Secure。
4. 未实现 M1-05 的 Agent M2M/JWT 与 `/mcp`（M1-05 已在后续工作区完成，见 `M1-05-mcp.md`）；未实现组织邀请、成员管理、session 密钥轮换。
5. Logto Management API 仅用于登录时同步组织名/角色；失败时回退到 ID token 的 org id（显示为 id），不影响登录。
