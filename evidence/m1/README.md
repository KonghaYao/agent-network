# M1 evidence

采集时间：2026-12-05（CST）
环境：目标机 `webots` 的独立 `wbnext-m1` 栈；旧 8792 未动。
对应代码：`rewrite/webots-next` / `681d8fa`（工作区另有未提交的 `scripts/logto-web-bootstrap.mjs` 参数化）。

## 脱敏声明

- 不含密码、client secret、access/refresh token、session id、配对码或真实私聊。
- 截图来自合成 demo 账号（`webots_demo`、`webots_demo_2`）；Logto 登录页密码显示为掩码。
- 环境文件只记录路径、权限和整体 sha256，不记录内容。
- 本目录只作证据，不替代 `docs/next/M1-09-evidence.md` 的结论与限制说明。

## 文件索引

| 文件 | 内容 |
|---|---|
| `W01-boundary.txt` | 新/旧工作区、旧服务、端口与挂载边界 |
| `W03-logto-user2.txt` | 第二人类创建、组织/角色、凭据文件权限与哈希 |
| `W03-human-login.json` | Owner/Member 真实浏览器登录、`/api/me`、Cookie、组织 token、负例 |
| `W03-agent-network-me.json` | Agent A/B `tools/list` 与 `network_me` |
| `W03-agent-network-me-after-rebuild.json` | 重建后 Agent A/B 身份复验 |
| `W04-local-identities.txt` | 四个 user_id、binding、组织成员与计数 |
| `W25-deployment.txt` | 容器、镜像 digest、端口、健康、隔离 |
| `W26-restart-rebuild.txt` | 重启/重建、session 保留、重复引导 |
| `W26-session-after-restart.json` | 重建后 `/api/me` 与截图路径 |
| `checks.txt` / `typecheck.txt` / `test.txt` | 静态检查与测试输出 |
| `screenshots/` | 登录页、Logto 登录页、Owner/Member 首页、退出页、重建后页面 |
| `SHA256SUMS` | 以上文件（不含本文件）的 sha256 |
