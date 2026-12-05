# M3-04b Library 证据索引

- 环境：目标机 `wbnext-m1` app 18090、PostgreSQL、Logto、ACD `wbnext-m1-acd-1`；旧 8792 未动。
- 浏览器：Playwright 1.65.2 / Chromium；两个真实 Logto 人类（Owner / Member）分别登录，user_id 不同。
- `result.json`：**63/63 断言通过**，0 未预期控制台错误，0 页面运行时异常；只记录项目 ID 前缀，不记录凭据、Cookie、token 或分享票据。
- `screenshots/`：13 张 1440×900 / 390×844 脱敏截图（模板树、Markdown 预览、编辑冲突、历史、固定版本、中文搜索、移动、二进制下载、只读、模板外错误、ACD 不可用、移动端列表/详情）。
- `checks.txt`：`typecheck`、`test`、`build:web`、`git diff --check`。
- `health.txt`：app/ACD `/healthz`、`/readyz`、容器状态、旧 8792 与 `agent-network.service`。
- `playwright.cjs`：本轮验收脚本。凭据从 0600 env 文件读取，脚本不打印口令。
  - 复现：先建立 18090/18081 SSH 隧道，将两份 Logto 验收用户 env 复制到本地 0600 文件，然后：
    `NODE_PATH=<playwright node_modules> node evidence/m3-04b/playwright.cjs`
  - `M3_USER_A_ENV` / `M3_USER_B_ENV` 可覆盖默认路径；脚本会创建合成项目与测试文件。
- 未记录密码、Cookie、session、client secret、真实私人消息或可用分享链接。
