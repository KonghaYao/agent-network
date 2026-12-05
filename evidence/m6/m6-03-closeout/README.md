# M6-03 closeout evidence · W13 / W14 / W16 / W23

执行时间：2026-12-05（目标机 UTC）
执行者：M6-03 owner（execution）
栈：`wbnext-m6`（app `127.0.0.1:18091`、Logto 18085/18086、ACD 18087、Swarm 18088、TLS 18443/18444）；本次把 app 重建为 `webots-next-app:m6-03`，并在新库执行 `0011_task_personal_hides.sql`。
边界：未停/未重建旧 `agent-network.service` 与 8792；未执行 `down -v`；未修改 0001–0010；未提交、未推送、未部署旧服务。

## 文件

| 文件 | 内容 |
|---|---|
| `closeout.json` | W13/W14/W16 共 30 项真实检查（全部 PASS），含命令、观察值、任务/房间/ref id |
| `ui/ui.json` + `*.png` | 真实 Chromium 1440 与 390：Task 个人隐藏/取消、My Tasks 隐藏与撤销、Coordinator watch 开关、无横向溢出 |
| `w23-fault.json` | W23 隔离故障矩阵 11/11（DB / ACD / 模型 / 事件游标 / 对账 / 隔离） |
| `w23-fixture.txt` | 一次性夹具的镜像、容器、端口、迁移与克隆边界 |
| `w23-teardown.txt` | 夹具容器/网络/卷的删除记录 |
| `worker-model-partition.log` | 指向关闭端口的 Worker：`SWARM_UNAVAILABLE`，Task 保持 pending |
| `worker-model-recovered.log` | 显式 retry 后真实 Swarm 完成：Task done、Delivery completed |
| `migrate-1.json` / `migrate-2.json` / `migrate-0011.txt` | 新库只应用 0011，第二次为空；0011 checksum |
| `app-image.txt` | 重建后的 app 镜像 ID |
| `stack-before.txt` / `health-after.txt` | 新旧栈前后对照与健康检查 |

## 复现命令（目标机，仓库副本 `/opt/webots-next-m6/repo-m6-03`）

```bash
# W13 / W14 / W16（live wbnext-m6）
bun scripts/m6/accept-closeout.mjs

# 本机（受控 SSH 隧道 18443/18444/18445 打开后）
python3 scripts/m6/accept-closeout-ui.py

# W23（一次性夹具；结束后删除）
bash scripts/m6/w23-fixture-setup.sh
cd /opt/webots-next-m6/repo-m6-03 && bun scripts/m6/accept-fault-isolated.mjs
bash scripts/m6/w23-fixture-teardown.sh
```

## 关键结果

- **W13**：`0011_task_personal_hides.sql`（PK `task_id,user_id`，复合 FK 到 `tasks(id,project_id)`）。乙隐藏后详情 `personalHidden=true`，revision/updatedAt 不变；乙的 My Tasks、room Board、群筛选与 Project Board 不再显示，甲与其他成员仍显示；Activity 条数与 Delivery 状态不变；重复隐藏仅 1 行；取消隐藏恢复；丙 404。Delivery 完成后 Task 仍为 `pending`。
- **W14**：`POST .../watches/:room/enable|disable` 与 `PUT .../watches/:room` 由 binding requester 使用；watch 游标改为房间事件流 head；5s `tickWatches` 将 `watch:<room>:<from>:<to>` 变成一个 run，排除 Coordinator 自己的回执。开启后乙的 @ 提及创建了 1 个 run；停用后新提及 0 个新 run；私聊 403；非 requester 403/404；UI 1440/390 开关真实生效。
- **W16**：专用夹具群/文件；选定版本复制进 Library 并作为 Task 的 `result_file_ref_id`；移除乙后产品 reconcile 撤销其 ACD grant，源附件 404、ACD 直读源版本 404，而 Library 固定版本 200 且字节不变；分享下载 200，撤销后 404。没有把源临时 URL 当作固定交付。
- **W23**：一次性 PG（55434）+ 数据只读克隆 + 第二个 app（18095）+ ACD/Swarm 代理。DB 停止：healthz 200、readyz/API/写入 503 `UNAVAILABLE`，恢复后同 clientMessageId 仅 1 行且重放同 id；ACD 代理不可达：文件 503 `UNAVAILABLE`，恢复后同一版本可读；Swarm 关闭端口：`SWARM_UNAVAILABLE`、Task pending，显式 retry + 真实 Swarm 后 Task done、Delivery completed；事件长轮询中断后同游标恰好补 1 条，非法游标 409 `RESET_REQUIRED`；对账计数只按探针增长；live M6 app/Postgres 容器 ID 与健康前后一致。

## 限制

- 浏览器验收仍通过受控 SSH 隧道，不是公网直连；公网 18443/18444 仍被云安全组阻断。
- W23 为 disposable 夹具，真实模型恢复使用同一 ACD/Swarm 服务，但只写夹具数据库；夹具已在取证后删除。
- 证据中只包含 id、状态、计数和命令，不含密码、token、消息正文或私聊内容。
