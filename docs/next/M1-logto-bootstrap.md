# M1 Logto 1.46 引导记录

日期：2026-12-04
环境：独立 `wbnext-m1` · Logto `1.46.0` · 目标机回环 `18081`（OIDC）/ `18083`（admin）

## 当前状态

| 对象 | 值 |
|---|---|
| 首次管理员 | 已通过真实浏览器注册/登录；用户 id `770upbas9pjz`（`admin` tenant） |
| Management API app | `WeBots V2 Automation`，app id `bj25c3ufsi7y75osbsp7b` |
| API resource | `WeBots API`，id `06npvrbol3qoxhthlftr7`，identifier `https://v2.net.peri-code.dev/api` |
| Scopes | `network:read`、`network:write`、`task:read`、`task:write`、`file:read`、`file:write` |
| 组织 | `WeBots V2 Demo`，id `mbprd6p0bkvy` |
| 人类组织角色 | `Owner` / `Admin` / `Member`（6 scopes）、`Viewer`（3 只读），类型 `User` |
| Agent 组织角色 | `Agent`，类型 `MachineToMachine`，6 scopes |
| Agent app A | `WeBots V2 Agent A`，id `h2rw9p9pkhdl2drh8zduh` |
| Agent app B | `WeBots V2 Agent B`，id `6hfmdditv80yikntexo3h` |
| Web app | `WeBots V2 Web`，id `53rpvjwigmbon1fczpmij`，type `Traditional` |
| Web demo 用户 | `webots_demo`（`default` tenant），`WeBots V2 Demo` Owner |

Agent 两个应用均已加入组织、绑定 `Agent` 角色，client_credentials token 已验证 `aud=WeBots API`、`organization_id=mbprd6p0bkvy`、`sub` 不同、scope 生效。管理 API `GET /api/organizations`、`GET /api/applications` 均 200。

Web app 已配置 redirect `http://127.0.0.1:18090/auth/callback`、`http://localhost:18090/auth/callback`，post logout 对应首页；`appLevelAccessControlEnabled=false`，并开启 `customClientMetadata.alwaysIssueRefreshToken=true`。BFF 登录/组织切换详见 `docs/next/M1-04-bff.md`。

## 关键决策

1. **Agent 组织角色类型**：Logto 的数据库约束要求应用只能绑定 `MachineToMachine` 类型的组织角色。因此人类保留 `Owner/Admin/Member/Viewer` 四个 `User` 角色；Agent 使用一个单独的 `Agent` M2M 角色（与 Member 相同的 6 个 scope）。后续若需要 Agent 分级，再补 M2M 角色，不复制人类四角色。
2. **Resource indicator 占位**：当前固定为 `https://v2.net.peri-code.dev/api`。V2 域名/TLS 尚未确定；Logto 的 indicator 不可改，最终域名不同时需创建新的 resource 并重新绑定 scope/角色。不要把它当成生产域名承诺。
3. **凭据隔离**：管理员、M2M、Agent、Web app 与 Web demo 用户凭据只在目标机 `/opt/webots-next-runtime/*.env`（0600 root），不进入仓库、报告或群消息。管理员用户名/口令不写入本文档。
4. **Logto tenant 隔离**：Logto OSS 首次管理员在 `admin` tenant；组织/API/Agent/Web app 在 `default` tenant。管理员账号不能作为 end-user 登录，M1 使用 `default` tenant 的真实 demo 用户 `webots_demo` 完成验收。

## 可重跑 bootstrap

仓库脚本：`scripts/logto-bootstrap.mjs`。

```bash
# 在目标机执行；M2M_ENV 指向含 LOGTO_M2M_* 的 0600 文件
M2M_ENV=/opt/webots-next-runtime/logto-m2m.env \
AGENT_ENV_OUT=/opt/webots-next-runtime/logto-agents.env \
bun scripts/logto-bootstrap.mjs
```

脚本创建/复用 resource、scopes、四个 User 组织角色、`Agent` M2M 角色、测试组织、两个 Agent app，并幂等写入 Agent 凭据。首次创建 Agent app 时才会产生新的明文 secret；后续运行只复用已存在 secret。

Web app 与 default tenant demo 用户由独立脚本创建/复用：

```bash
M2M_ENV=/opt/webots-next-runtime/logto-m2m.env \
WEB_ENV_OUT=/opt/webots-next-runtime/logto-web.env \
USER_ENV_OUT=/opt/webots-next-runtime/logto-web-user.env \
bun scripts/logto-web-bootstrap.mjs
```

脚本幂等设置 redirect/post-logout URI、`alwaysIssueRefreshToken`、demo 用户与 Owner 角色，并以 0600 写入两个 env 文件。不会打印 secret。

## 待办

- 确定最终 V2 域名/TLS，决定是否重建 API resource indicator。
- 如需 `org:admin` scope，按实际产品权限模型补；当前默认 6 个业务 scope。
- 组织邀请/成员角色变更仍未接入；Web app、BFF 登录已在 M1-04 完成。
