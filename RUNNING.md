# WeBots V2 · M6 运行与交接卡

检查时间：2026-12-05 16:45 UTC（目标机）· 状态：**新版常驻运行，旧版未切换、未停、未改**。
最终验收统计：**W01–W28 = 28 PASS / 0 PARTIAL / 0 BLOCKED**。
`check-handoff.py` 实际结果：**exit 0**；输出 28 records present，见 `evidence/m6/m6-03-closeout/check-handoff.txt`。
M6-03 收口把 W13/W14/W16/W23 补为真实 PASS：新增个人 Task 隐藏、Coordinator watch 启停与自动观察、源过期 ACD 夹具、一次性 M6 故障矩阵。

## 1. 现在怎么打开（第一屏）

公网 `18443/18444` 仍被云安全组阻断（本机 `nc`/`curl` 超时，证据 `evidence/m6/m6-03-deploy/public-access.txt`）。
当前唯一可用的用户入口是**受控 SSH 隧道 + 真实 TLS**；隧道关闭后该 URL 不可用，不能当作公网地址转发。

```bash
# 在本机执行，保持这个终端打开
ssh -N -o ExitOnForwardFailure=yes \
  -L 18443:127.0.0.1:18443 \
  -L 18444:127.0.0.1:18444 \
  -L 18445:127.0.0.1:18445 \
  webots
```

浏览器需要把域名解析到本机隧道（二选一）：

```bash
# 方式 A：不改 hosts，启动 Chrome 时映射（macOS 示例）
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --no-proxy-server --disable-ipv6 \
  --host-resolver-rules="MAP webots.hpxing.com.cn 127.0.0.1"
# 然后打开 https://webots.hpxing.com.cn:18443/
```

```bash
# 方式 B：临时 hosts（测试后删除）
sudo sh -c 'echo "127.0.0.1 webots.hpxing.com.cn" >> /etc/hosts'
# 打开 https://webots.hpxing.com.cn:18443/ ；完成后删除该行
```

- 登录入口：`https://webots.hpxing.com.cn:18443/` → “使用 Logto 登录”。
- Logto：`https://webots.hpxing.com.cn:18444/`（admin `18445`）。
- MCP：同源 `https://webots.hpxing.com.cn:18443/mcp`；手动投递 `/mcp/manual`；容器内 `http://app:18090/mcp`。
  MCP 使用 `Authorization: Bearer <Agent M2M token>`；token 在目标机 `/opt/webots-next-m6/logto-agents.env`（0600 root）。
- 组织/项目：
  - 组织 A `WeBots V2 Demo`（`01j6jo4yvept`）：`新产品调研`（`048a5a4c-25db-4e5d-bca6-6d3ea7f11571`，调研群 `247c1caa-…`、评审群 `372212c1-…`）、`内部成本`（`48b47767-…`）。
  - 组织 B `WeBots V2 Isolation`（`gcwbsibt3g6p`）：隔离对照，丙只能看到 B。
- 测试账号领取（不在 ZIP/报告写密码）：
  - 人类：`m6_jia`（甲 Owner）、`m6_yi`（乙 Member）、`m6_viewer`（甲项目 viewer）、`m6_bing`（丙 B Owner）。
  - 密码只在目标机 `/opt/webots-next-m6/logto-humans.env`（0600 root）；通过受控 SSH 领取：
    `ssh webots 'grep M6_HUMAN_M6_JIA_PASSWORD /opt/webots-next-m6/logto-humans.env'`
  - Agent M2M 凭据在 `/opt/webots-next-m6/logto-agents.env`；Logto admin 在 `logto-admin.env`；均 0600 root。
- 可点击任务/固定报告：`新产品调研` → Board；W11 两个真实任务 `整理两个方案`（`e35771d2-66b7-4ca5-b028-ff23dc6e710e`）和 `独立检查成本`（`4285c0a8-b43c-4356-9850-6fda5908cdfa`），Task 详情含 `result_file_ref_id`；W16 固定交付 ref 见 `evidence/m6/m6-05-board-11/board.json`。

## 2. 新旧对照

| 项 | 旧版（保持原样） | 新版 M6 |
|---|---|---|
| 入口 | `127.0.0.1:8792`（systemd `agent-network.service`，MainPID 235233）；旧 Nginx 443/DNS 未改 | 受控 `https://webots.hpxing.com.cn:18443`；内部 `127.0.0.1:18091` |
| 进程 | active，NRestarts 0；版本 `r1796370424411-30e44935` | Compose 项目 `wbnext-m6` + 独立 Swarm `wbnext-m6-swarm` |
| 数据 | 旧 SQLite/旧库未迁移、未清库 | 新 PostgreSQL 卷 `wbnext-m6_postgres-data`；ACD `wbnext-m6_acd-blobs`；Swarm 独立卷 |
| 端口 | 8792 仍由 PID 235233 监听 | app 18091、Logto 18085/18086、ACD 18087、Swarm 18088/18115、TLS 18443/18444/18445 |
| 登录/身份 | 旧账号/旧令牌未改 | 新 Logto 1.46.0、新 issuer `https://webots.hpxing.com.cn:18444/oidc`、新组织/资源/Agent app |

旧库/旧仓库 `git rev-parse HEAD` 仍为 `4cd02691648b06b0d3fc965e8ff0065240bcf0cc`；旧服务前后 PID、版本、重启计数均未变。旧健康里的 actor/connection 数会随旧客户端自然漂移（验收期间 27/28/23），不是本次操作导致。

## 3. 主机、代码与镜像

| 项 | 值 |
|---|---|
| 目标主机 | `webots`（`8.163.119.107`），Linux；运行目录 `/opt/webots-next-m6/`（0700） |
| 本机 worktree | `/Users/konghayao/code/ai/webots-next`（git worktree） |
| 分支 / HEAD | `rewrite/webots-next` / `5af29c2`（M6-03 收口在同一工作树，未提交） |
| 目标机源码 | `/opt/webots-next-m6/repo-m6-03`（本工作树快照；app 镜像实际构建来源） |
| app 镜像 | `webots-next-app:m6-03`，digest `sha256:1dffa80c2155c670af63a10b63fca67dee786c57e82e3c9567213f1c261966ee` |
| 迁移 | `0011_task_personal_hides.sql` 已应用；`0001–0010` 未改；第二次 `db:migrate` 为 `applied []` |
| ACD 镜像 | `webots-next-acd:4bf57b8-wb1`，digest `sha256:791657bbdb5d7428ad6c50604091a4a493927fc5190383bc0228e4d84e79f393` |
| Logto | `ghcr.io/logto-io/logto:1.46.0` |
| PostgreSQL | `postgres:17-alpine`（无宿主端口） |
| 模型 | 真实 `deepseek-v4-flash`（Swarm provider `deepseek`；Coordinator 与 Worker 均真实调用） |
| TLS | CN `webots.hpxing.com.cn`，2026-11-11 → 2027-02-09，SHA-256 `B6:49:85:AE:09:2C:90:D6:4F:50:85:07:0F:C8:2C:28:30:80:C3:EA:62:35:52:0B:10:84:F4:9E:B8:82:58:B1` |

持久化路径：`/opt/webots-next-m6/`（Compose/env/workers/evidence）、Docker 卷 `wbnext-m6_postgres-data`、`wbnext-m6_acd-blobs`、`wbnext-m6-swarm_swarm-peri-data`、`wbnext-m6-swarm_swarm-postgres-data`、`wbnext-m6-swarm_swarm-rivet-*`。app 只绑定 ACD 签名证书。

## 4. 启停、重启、日志

```bash
cd /opt/webots-next-m6/repo/deploy/next
dc() { docker compose -p wbnext-m6 -f compose.yaml \
  -f /opt/webots-next-m6/compose.acd.override.yaml \
  --env-file /opt/webots-next-m6/.env "$@"; }

dc up -d --wait                    # 幂等启动/收敛
dc restart app                     # 仅重启 app，保留卷
dc ps
# 当前 app 是 m6-03 镜像；重建时必须显式覆盖，否则会回退到 env 里的旧镜像
WEBOTS_APP_IMAGE=webots-next-app:m6-03 WEBOTS_REPO_PATH=/opt/webots-next-m6/repo-m6-03   dc up -d --no-deps --force-recreate --wait app
```

Swarm（独立项目，按需）：

```bash
cd /opt/webots-next-m6/repo/deploy/next/swarm
docker compose -p wbnext-m6-swarm -f compose.yaml \
  --env-file /opt/webots-next-m6/swarm/swarm.env up -d --wait
```

只停新版（**不要**碰旧 8792，不要 `down -v`）：

```bash
dc stop                 # 停 app/logto/postgres/acd 容器
dc down                 # 删除新版容器/网络，保留命名卷
# 禁止：dc down -v；禁止对旧 agent-network.service 执行 stop/restart/迁移
```

日志：

```bash
docker logs -f wbnext-m6-app-1
docker logs --tail 200 wbnext-m6-acd-1
docker logs --tail 200 wbnext-m6-logto-1
docker logs --tail 200 wbnext-m6-swarm-peri-swarm-1
ls -l /opt/webots-next-m6/workers/   # Worker 运行日志（按任务/设备）
```

## 5. 验收结果

- 实际统计：**28 PASS、0 PARTIAL、0 BLOCKED**；`acceptance.csv` 每行都有真实命令、观察值与相对证据路径。
- M6-03 收口（`evidence/m6/m6-03-closeout/`）：
  - **W13 个人隐藏（PASS）**：新增 `0011_task_personal_hides.sql`（PK `task_id,user_id`，复合 FK 到 `tasks(id,project_id)`）；`POST/DELETE /api/tasks/:id/hide` 与 `PATCH {hidden}`。乙隐藏后只有乙的 My Tasks、群筛选与 Board 过滤，甲仍见同一 Task；revision/updatedAt/Activity/Delivery 不变；重复隐藏 1 行；取消隐藏恢复；丙 404；Delivery 完成不结项。UI 1440/390 通过。
  - **W14 watch 启停（PASS）**：`POST .../watches/:room/enable|disable` 与 `PUT .../watches/:room`，仅 binding requester；游标改为房间事件流 head；app 内 5s `tickWatches` 把 `watch:<room>:<from>:<to>` 变成一个 run，排除 Coordinator 自己的消息。开启后乙的 @ 提及生成 1 个 run，停用后新提及 0 个新 run；私聊 403；非 requester 403/404；UI 1440/390 开关通过。
  - **W16 源过期（PASS）**：专用夹具群/文件；选定版本复制进 Library 并作为 Task 固定 `result_file_ref_id`；移除乙后 ACD grant 撤销，源附件 404，ACD 直读源版本 404，Library 固定版本仍 200 且字节不变；分享下载 200，撤销后 404。
  - **W23 故障矩阵（PASS）**：一次性 PG + 只读数据克隆 + 第二个 app（18095）+ ACD/Swarm 代理；DB 停止 → healthz 200、readyz/API/写入 503 `UNAVAILABLE`，恢复后同一 clientMessageId 仅 1 行且重放；ACD 不可达 → 文件 503 `UNAVAILABLE`，恢复后同版本可读；Swarm 关闭端口 → `SWARM_UNAVAILABLE`、Task pending，显式 retry + 真实 Swarm 后 Task done/Delivery completed；事件同游标恰好补 1 条，非法游标 409 `RESET_REQUIRED`；live M6 容器 ID 与健康前后一致。
- 其他重要限制（仍如实记录）：
  - **W27 受控访问 PASS**：公网 18443/18444 仍被云安全组阻断；用户入口是第 1 节的受控 SSH 隧道 + 真实 TLS，未用隧道关闭后的 URL 冒充公网。
  - **W22 安装/独立启动**：headless 下 `Page.installApp` 不存在；改用 Chrome CDP `PWA.install` 成功安装，`--app` 独立窗口 `display-mode=standalone`，真实 Logto callback、SW 更新 waiting、离线错误页、退出、新旧 origin Cookie/Cache 隔离均通过。没有在普通桌面 Chrome 里手点安装按钮。
  - **W20**：8 类 × 5 轮真实模型矩阵通过；其中显式派活 4/5（1 轮模型自行读取更多上下文后未按预期只建一条投递），仍达到“每类至少 4 轮”的门槛。旧 143 工具实时 token 成本无法取得（`mcp-map.csv` 只有名称/去向），只记录了新目录 16,058 bytes 与真实输入/输出 token。
  - **W07**：Mac 浏览器设备与 Linux `worker-a` 同时在线；`worker-a2` 是同一 device 的第二 connection（Logto claim 语义会撤销旧 device），不是第二台 Agent device。
  - **viewer**：组织角色是 Member、项目角色是 viewer，原因是 BFF 登录固定请求 6 scope，Logto Viewer 组织角色只有 3 个只读 scope（M6-02 已记录）；Viewer 组织角色本身存在。
  - 旧服务的 actor/connection 计数会随旧客户端自然变化；旧 PID/版本/重启计数未变。

## 6. 交接物与复验

- `acceptance.csv`：28 行，保持原 ID/列名；**28 PASS**。
- `evidence/`：M1–M6 实际 JSON/日志/截图。M6-03 入口为 `evidence/m6/m6-03-closeout/`：
  - `closeout.json`：W13/W14/W16 共 30 项检查；
  - `ui/ui.json` + 15 张 1440/390 截图；
  - `w23-fault.json`（11/11）、`w23-fixture.txt`、`w23-teardown.txt`、Worker 分区/恢复日志；
  - `migrate-1.json`、`migrate-2.json`、`migrate-0011.txt`、`app-image.txt`、`stack-before.txt`、`health-after.txt`、`check-handoff.txt`。
- `source/`：HEAD `5af29c2` 之上的**未提交工作树快照**（`webots-next-m6-03.tar.gz`）、`COMMIT`、验收工具脚本、复建说明。未提交是本次交付的明确边界，不是遗漏。
- `docs/`：仓库 `docs/`（含 `next/` 架构/部署/验收文档）。
- `check-handoff.py`：原包脚本；实际 **exit 0**，输出 `28 records present`，完整输出见 `evidence/m6/m6-03-closeout/check-handoff.txt`。
- `SHA256SUMS`：ZIP 内文件校验；ZIP 路径 `/Users/konghayao/code/ai/WeBots-V2-M6-handoff.zip`。

验收人复验顺序：先按第 1 节起隧道 → 浏览器登录 `m6_jia` → 打开 `新产品调研` 的 Board/Library/Coordinator → 打开 W11 两个任务与固定交付 → 在 Task 详情点“仅自己隐藏/取消隐藏”，在 My Tasks 点“隐藏/撤销” → 在 Coordinator 页对调研群“开启观察/停用观察” → 用 `m6_yi`/`m6_viewer` 复核只读边界 → 只对新版做 `dc restart app` 后重复登录。

## 7. 明确未做

- 没有提交、没有推送、没有合并、没有部署旧服务、没有切换流量、没有停旧服务、没有旧库迁移、没有 `down -v`。
- 没有修改 0001–0010；只新增 `0011_task_personal_hides.sql` 并应用到新 M6 库。
- W23 的一次性夹具容器、网络和卷已在取证后删除；live M6、ACD、Swarm 与旧 8792 未被停止或重建。
- 没有把密码、token、真实私聊或生产配置放入 ZIP/RUNNING/CSV/证据。
