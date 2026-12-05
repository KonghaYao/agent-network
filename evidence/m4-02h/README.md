# M4-02h Coordinator Web 验收

- 结果：**PASS 65/65**（真实 Logto 人类 A/B、真实 `wbnext-m1` app 18090、真实 `deepseek-v4-flash` Coordinator run）。
- 路由：`/projects/:id/coordinator`；未启用、启用、私聊、运行详情、取消、重试、viewer/paused/revoked 均可操作或明确只读。
- 证据：`result.json`、`screenshots/`、`checks.txt`、`health.txt`、`playwright.cjs`。
- 浏览器：Playwright 1.64.1 / Chromium；1440×900 与 390×844；0 未预期控制台错误、0 页面异常、0 浏览器 MCP 请求。
- 凭据：Logto 用户 env 从目标机运行目录复制为本地 0600 文件，脚本不打印密码/Cookie/token。

## 覆盖

1. 未启用页说明每项目/每发起者唯一 Coordinator；键盘 Enter 启用；GET 只读快照返回 binding/direct room/空 runs。
2. 真实模型 run 显示 `正在派发 → 处理中 → 已完成`；工具调用含 `network_me`、`task_list`、`task_create`、`network_send`；页面显示 Task 与消息链接；结果来自真实 run。
3. 相同 `request_key` 重放返回同一 run 且只增加一个 run；活跃 run 时新 key 返回 409。
4. 页面取消真实活跃 run → `已取消`；提示已提交工具写入不回滚；随后页面重试生成关联新 run 并完成。
5. 390 单列、运行卡在聊天上方、无横向溢出；viewer 无绑定与已有 binding 的只读状态均验证。
6. paused/revoked 绑定显示明确提示；revoked 显示重新启用按钮（重新启用会创建新绑定）。
7. M1–M4 smoke：`/projects`、Board、Library、Groups、Activity、`/tasks`、`/messages`、Coordinator。
8. 页面文本不含 `wbc1.`；浏览器只调用 `/api/*` human session 接口，没有请求 `/mcp` 或 `/mcp/coordinator`。

## 已知限制（非本 UI 任务范围）

Coordinator 的 `file_list`/`file_write`/`file_search` 真实调用返回 `NOT_FOUND: File resource not found`。原因是 Coordinator 是在项目 Library provision 之后创建的项目成员，ACD 没有为后加入成员补 grant；这属于 Coordinator 文件权限/ACD 集成缺口，不在 M4-02h 前端范围。因此真实 run 没有固定文件 ref；页面显示“本次运行没有固定文件引用”，不伪造链接。固定文件 ref 的解析与 Library 固定版本链接已在前端实现，待后端 grant 修复后可直接验证。

## 复现

```bash
# 目标机 app/Logto 隧道
ssh -N -L 18090:127.0.0.1:18090 -L 18081:127.0.0.1:18081 webots

# 0600 凭据文件（内容不打印）
scp webots:/opt/webots-next-runtime/logto-web-user.env  /tmp/m4-02h/user-a.env
scp webots:/opt/webots-next-runtime/logto-web-user2.env /tmp/m4-02h/user-b.env
chmod 600 /tmp/m4-02h/user-*.env

NODE_PATH=<playwright-node_modules> node evidence/m4-02h/playwright.cjs
```

## 边界

- 未提交、未推送、未部署旧服务；旧 8792/systemd、旧 SQLite、旧 `peri-swarm` 未动。
- 未新增迁移、未改 MCP capability token、未新增 Worker/管理/PWA。
- 验收中的 DB 操作仅限本脚本生成的测试项目：paused→active 恢复；revoked 为终态，测试后保留撤销状态。
