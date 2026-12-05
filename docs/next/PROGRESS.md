# WeBots V2 · 进度与恢复点

更新时间：2026-12-05
分支：`rewrite/webots-next` · 工作区：`/Users/konghayao/code/ai/webots-next`
基线：`4cd0269`（旧 main 未动）
旧服务：`https://webots.hpxing.com.cn` · systemd/8792 · 旧 SQLite 未动

## 已提交

| 提交 | 内容 |
|---|---|
| `4c1712c` | M1-01：Bun workspaces、server `/healthz` `/readyz`、contracts/kernel、最小 Web、Compose 骨架；22 tests |
| `c73142a` | M1-03/07：独立 `wbnext-m1` PostgreSQL 17 + Logto 1.46；OIDC discovery 200；数据卷重启保留 |
| `2b7d829` | M1-02：`0001` 13 表/59 约束/31 索引 + 迁移 runner；已在 V2 库验证 |
| `1b55854` | M1-03：Logto 管理员/M2M/WeBots API/组织/两 Agent app 的文档与无 secret bootstrap 脚本 |

## 目标机运行态（独立）

- Compose 项目：`wbnext-m1`；容器 `wbnext-m1-postgres-1`、`wbnext-m1-logto-1` healthy。
- 运行目录：`/opt/webots-next-runtime`（0700）；凭据文件 `logto-admin.env`、`logto-m2m.env`、`logto-agents.env`（0600 root），不进入仓库/报告/群。
- Postgres：库 `webots`（schema `webots`）、`logto`、`acd`；角色 `webots_app`、`logto`、`acd`；无宿主端口。
- Logto：`127.0.0.1:18081` OIDC，`127.0.0.1:18083` admin；issuer `http://127.0.0.1:18081/oidc`。
- 端口：app 计划 18090；18080 被 WeKnora 占用；旧 8792 未动。
- 镜像：Logto `ghcr.io/logto-io/logto:1.46.0`，Postgres `postgres:17-alpine`，ACD `webots-next-acd:4bf57b8`。

## Logto 当前对象

详见 `docs/next/M1-logto-bootstrap.md`。摘要：

- 管理员用户 id `770upbas9pjz`（凭据在运行目录）。
- Management API app `WeBots V2 Automation`（id `bj25c3ufsi7y75osbsp7b`）；`/api/organizations`、`/api/applications` 200。
- API resource `WeBots API`（id `06npvrbol3qoxhthlftr7`），indicator 占位 `https://v2.net.peri-code.dev/api`；6 scopes。
- 组织 `WeBots V2 Demo`（id `mbprd6p0bkvy`）。
- 人类角色 Owner/Admin/Member/Viewer（User 类型）；Agent 角色 `Agent`（MachineToMachine，6 scopes）。
- Agent app A/B 已加入组织并绑定 `Agent` 角色；token 的 aud/org/scope 已验证。

## 待办（M1 剩余）

1. **M1-04** Logto Web app + BFF 登录/登出/组织切换/session；需要创建 Web app，存运行目录。
2. **M1-05** Agent M2M JWT 验证、统一调用上下文、`/mcp` 的 `network_me`；错误 audience/org/撤权拒绝。
3. **M1-06** 最小 Web 壳（登录、项目列表/创建空态、1440/390）。
4. **M1-07 剩余** app 镜像/Dockerfile、app 容器、Nginx/端口 18090；/readyz 真实探测。
5. **M1-08** ACD v2.0.1 动态身份补丁 spike（独立 ACD worktree、作者/撤权）。
6. **M1-09** M1 证据包（W01/W03/W04/W25/W26 部分）。

## 阻塞 / 需用户提供

- 最终 V2 域名/TLS（外部 URL、PWA、W27）；当前只能 SSH 隧道。
- 第二台设备/另一台机器的访问方式（W07/W27）。
- ACD 动态身份补丁的最终确认；ACD 16 MiB 原始文件上限是否接受。
- Peri-Swarm 独立实例是否复用现有模型 provider 凭据（secret 挂载，不进仓库/群）。
- API resource indicator 占位；域名确定后可能需重建 resource。

## 保护边界

- 不合并 `main`、不切流、不停旧服务、不导入旧库、不修改旧域名/旧 Nginx/旧 systemd。
- 旧服务基线：HEAD `4cd0269`，deployment `r1796370424411-30e44935`，SQLite `quick_check ok`。
- V2 验收 W01–W28 尚未开始；不要宣布完成。
