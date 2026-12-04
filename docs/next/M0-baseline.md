# WeBots V2 · M0 基线记录

日期：2026-12-04（UTC）
基线提交：`4cd02691648b06b0d3fc965e8ff0065240bcf0cc`
工作区：`/Users/konghayao/code/ai/webots-next`
分支：`rewrite/webots-next`
旧工作区/分支：`/Users/konghayao/code/ai/agent-network` · `main`（保持原样）

## 旧服务基线

| 项 | 值 |
|---|---|
| 管理方式 | systemd `agent-network.service`，运行中 |
| 监听 | `127.0.0.1:8792` |
| 健康 | `GET /health` → 200；`GET /web-version.json` → `r1796370424411-30e44935` |
| 旧提交 | `4cd02691648b06b0d3fc965e8ff0065240bcf0cc` |
| 旧数据库 | `/var/lib/agent-network/data/agent-network.sqlite`，`PRAGMA quick_check` = `ok`，137 张表 |
| 发布根 | `/opt/agent-network-releases` |
| 公网入口 | `https://webots.hpxing.com.cn`（`PUBLIC_ORIGIN`） |

旧服务、旧库、旧域名、旧端口、旧 systemd 均不改；V2 从空库和合成数据开始。

## 目标机探测

| 项 | 值 |
|---|---|
| 机器 | webots（SSH 可达） |
| CPU / 内存 / 磁盘 | 16 vCPU / 30 GiB / 69 GiB 可用 |
| Docker / Compose | 29.1.3 / 2.40.3 |
| 18080 | 已被 WeKnora 占用，不能作为 V2 入口 |
| 18081 / 18082 / 18090 | 空闲；Logto 用 18081，app 用 18090，ACD/Swarm 诊断预留 18082/18084 |
| Docker Hub 直连 | 超时；使用 `docker.1panel.live` / `docker.m.daocloud.io` 镜像前缀 |
| Go proxy | `proxy.golang.org` 可达；必要时用 `goproxy.cn` |

## 依赖探测

| 依赖 | 状态 |
|---|---|
| Logto | `ghcr.io/logto-io/logto:1.46.0` 已拉取（sha256:d5e208ce…） |
| PostgreSQL | `postgres:17-alpine` 已拉取并本地打 tag |
| ACD | 源码 `4bf57b8781938fb5031136573a47bef7fc308fd9`，`deploy/acd/Dockerfile` 构建成功为 `webots-next-acd:4bf57b8`（32.1 MB） |
| Peri-Swarm | 现有 `peri-swarm:local` 镜像可复用；V2 必须独立 Postgres/Rivet/端口/数据卷，不连接旧群/旧投递 |
| ACD 通用版身份 | `cmd/acd` 只支持静态 `ACD_ACTORS_FILE`；动态 Logto 身份/真实作者/撤权需最小 ACD 补丁（见设计包） |

## 授权边界

- 用户确认：V2 是独立新版本，权限、部署、测试环境均独立；版本内可以开始新的实现。
- 旧主分支、旧服务、旧数据、旧域名、旧端口、旧 systemd 保持不动。
- 不合并主线、不切流、不停旧服务、不导入生产数据。
- 真实域名/TLS 尚未确定；M1 先走本地/SSH 隧道，PWA 与外部 URL 验收标记 BLOCKED 直到提供域名。
- 第二台设备/另一台机器访问方式待确认；W07/W27 可能只能部分完成。
- ACD 原始文件 16 MiB 上限首版按 ACD 约束接受。
