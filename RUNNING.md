# WeBots V2 · M6 运行与交接卡

检查时间：2026-12-05 16:09 UTC（目标机）· 状态：**新版常驻运行，旧版未切换、未停、未改**。
最终验收统计：**W01–W28 = 24 PASS / 4 PARTIAL / 0 BLOCKED**（PARTIAL：W13、W14、W16、W23）。
`check-handoff.py` 实际结果：exit 1，列出 W13/W14/W16/W23 not PASS；脚本要求 28 行全部 PASS，未伪造 PASS。完整输出见 `evidence/m6/m6-08-handoff/check-handoff.txt`。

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
| 分支 / HEAD | `rewrite/webots-next` / `16590b1`（M6-02 提交） |
| 目标机源码 | `/opt/webots-next-m6/repo`（部署副本，`REVISION=8254b52`；与 `16590b1` 的 app 代码一致，仅 docs/scripts/deploy 增加） |
| app 镜像 | `webots-next-app:m6`，digest `sha256:2e9c5ed5fcf7e267e0a301d2ef6daf6953906950dc9ff79eb8fd94379b09d28e` |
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
dc up -d --force-recreate --no-deps --wait app   # 仅重建 app
dc ps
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

- 实际统计：**24 PASS、4 PARTIAL、0 BLOCKED**。
- PASS 证据覆盖：W01–W12、W15、W17–W22、W24–W28。
- PARTIAL 原因：
  - **W13**：个人隐藏未实现；`POST /api/tasks/:id/hide` 404、`PATCH hidden` 400，无字段/列。其余 My Tasks/群筛选/Board 同一 Task、Delivery 完成不误结项均通过。
  - **W14**：`coordinator_watches` 的 enable/disable 只有仓储层，没有 HTTP/UI 入口；实测 disable 路由 404。摘要、同一 binding、重复请求不重复运行、私聊不外泄均通过。
  - **W16**：普通附件不自动进 Library、选定版本跨空间复制、固定交付、撤销分享均通过；“源过期后固定交付仍可读”无法执行——产品没有源删除/过期 API，也未在 ACD 侧制造过期夹具；固定 ref 在源更新后仍可读只能算部分证据。
  - **W23**：真实 Worker 指向关闭的 Swarm 端口得到 `SWARM_UNAVAILABLE`，Task 保持 pending；恢复真实 Swarm 后任务 done。DB/ACD 断连未在 M6 独立夹具重跑（不能在常驻栈停 Postgres/ACD），引用 M5-13 已完成的 22/22 隔离故障矩阵。
- 其他重要限制：
  - **W27 公网仍 BLOCKED**：18443/18444 从本机 `nc`/`curl` 超时；本卡只承诺受控 SSH 隧道入口。未用“隧道关闭后的 URL”冒充公网。
  - **W22 安装/独立启动**：headless 下 `Page.installApp` 不存在；改用 Chrome CDP `PWA.install` 成功安装，`--app` 独立窗口 `display-mode=standalone`，真实 Logto callback、SW 更新 waiting、离线错误页、退出、新旧 origin Cookie/Cache 隔离均通过。没有在普通桌面 Chrome 里手点安装按钮。
  - **W20**：8 类 × 5 轮真实模型矩阵通过；其中显式派活 4/5（1 轮模型自行读取更多上下文后未按预期只建一条投递），仍达到“每类至少 4 轮”的门槛。旧 143 工具实时 token 成本无法取得（`mcp-map.csv` 只有名称/去向），只记录了新目录 16,058 bytes 与真实输入/输出 token。
  - **W07**：Mac 浏览器设备与 Linux `worker-a` 同时在线；`worker-a2` 是同一 device 的第二 connection（Logto claim 语义会撤销旧 device），不是第二台 Agent device。
  - **viewer**：组织角色是 Member、项目角色是 viewer，原因是 BFF 登录固定请求 6 scope，Logto Viewer 组织角色只有 3 个只读 scope（M6-02 已记录）；Viewer 组织角色本身存在。
  - 旧服务的 actor/connection 计数会随旧客户端自然变化；旧 PID/版本/重启计数未变。

## 6. 交接物与复验

- `acceptance.csv`：28 行，保持原 ID/列名；每行有实际命令、观察值、相对证据路径。
- `evidence/`：M1–M6 实际 JSON/日志/截图；M6-05 入口见 `evidence/m6/m6-05-walkthrough/`、`evidence/m6/m6-05-core-*`、`evidence/m6/m6-05-board-*`、`evidence/m6/m6-05-swarm-*`、`evidence/m6/m6-05-w20-final/`、`evidence/m6/m6-05-fault-2/`、`evidence/m6/m6-05-restart/`、`evidence/m6/m6-05-resume/`。
- `source/`：HEAD `16590b1` 的 `git archive`、`COMMIT`、验收工具脚本、复建说明。
- `docs/`：仓库 `docs/`（含 `next/` 架构/部署/验收文档）。
- `check-handoff.py`：原包脚本；实际 exit 1，输出 W13/W14/W16/W23 not PASS，完整输出见 `evidence/m6/m6-08-handoff/check-handoff.txt`。
- `SHA256SUMS`：ZIP 内文件校验。

验收人复验顺序：先按第 1 节起隧道 → 浏览器登录 `m6_jia` → 打开 `新产品调研` 的 Board/Library/Coordinator → 打开 W11 两个任务与固定交付 → 用 `m6_yi`/`m6_viewer` 复核只读边界 → 只对新版做 `dc restart app` 后重复登录。

## 7. 明确未做

- 没有提交、没有推送、没有合并、没有部署旧服务、没有切换流量、没有停旧服务、没有旧库迁移、没有 `down -v`、没有修改 0001–0010 迁移。
- 没有把密码、token、真实私聊或生产配置放入 ZIP/RUNNING/CSV。
