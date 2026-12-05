# M2-04b 证据索引

- 环境：`wbnext-m1` app `127.0.0.1:18090`、Logto `18081`、PostgreSQL 容器内；旧 8792 未动。
- 浏览器：Playwright 1.64.1 / Chromium，真实 Logto 登录；截图已脱敏，不含 token、密码、Cookie。
- `result.json`：52/52 断言；覆盖 mention-only vs invoke、Delivery 待处理/领取/完成/失败、回复、幂等、错误目标、未加入房间、older/newer、未读/已读、断流补读、app 重启、1440/390。
- `m1-regression.txt`：M1 登录/首页/`/api/me`/`/api/projects`/导航/退出 9 项回归。
- `remote-tests.txt`：远程真实 PostgreSQL 全套 136 pass / 0 fail。
- `final-smoke.txt`：最终镜像重建/重启后登录、消息列表、聊天、发送方状态接口与 1440 无横向溢出。
- `screenshots/`：
  - `01-owner-delivery-status-1440.png`：仅提醒、已完成、失败。
  - `02-inbox-1440.png`：通知/待处理/回执。
  - `03-member-list-390.png`：手机会话列表与未读。
  - `04-member-chat-390.png`：手机聊天、回复、投递状态。
  - `05-owner-pagination-1440.png`：older 分页后的引用与状态。
  - `06-owner-final-1440.png`：最终桌面视图。
  - `07-final-build-1440.png`：最终重建镜像冒烟。
- 未提交、未推送、未部署旧服务；仅重建/重启独立 `wbnext-m1-app-1`。
