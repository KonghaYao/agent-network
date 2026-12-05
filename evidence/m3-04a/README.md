# M3-04a 证据索引

- 环境：目标机 `wbnext-m1` app `127.0.0.1:18090`、PostgreSQL、Logto；旧 8792 未动。
- 浏览器：Playwright 1.64.1 / Chromium；两个人类分别用真实 Logto 登录（user_id 前缀见 `result.json`）。
- `result.json`：28/28 断言通过，0 控制台错误；只保存 ID 前缀，不保存凭据。
- `screenshots/`：1440×900 与 390×844 的脱敏截图（项目、Board、Task/Todo、冲突、My Tasks、Activity、成员邀请、权限变化、移动端）。
- `checks.txt`：`typecheck`、`test`、`build:web`、`git diff --check`。
- `m2-regression.txt`：1440×900 下 M2 群聊发送、时间线渲染、收件箱与无横向溢出。
- `m2-mobile-regression.txt`：390×844 下 M2 消息列表/会话/输入区回归。
- `remote-integration.txt`：目标机隔离测试库的 Project/Board/Network/Files 集成测试。
- `health.txt`：最终 `/healthz`、`/readyz`、容器状态与旧 8792 探测。
- 未记录密码、Cookie、session、token、client secret 或真实私聊。
