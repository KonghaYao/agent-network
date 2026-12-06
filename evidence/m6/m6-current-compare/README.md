# M6 当前现场对照证据

采集方式：只读 SSH/Docker/curl，不改服务。凭据只记录 env 键/路径，不记录值。

- `old-service.txt`：旧 systemd 身份、旧 repo HEAD、旧 `/health`/version、SQLite quick_check/表数、unit 路径（敏感值已脱敏）。
- `networks-volumes.txt`：旧/V2 容器、网络、卷；V2 app 镜像/身份、mounts、networks、env 键与后端 host；V2 Postgres 数据库名与业务计数；V2 旧配置引用扫描。
- `nginx.txt`：旧 443 vhost 与 V2 vhost sha256、旧 443 200、V2 vhost listen/proxy_pass；旧 vhost 无 V2 引用。
- 当前主机：`ssh webots` 正常；uptime 23 天，load ~0.27；旧 8792 与 M6 18091 均 200。
- 隧道实测（本机 SSH -L 18443/18444）：app `/healthz` 200、`/readyz` 200、Logto discovery 200。
- 公网实测：旧 443 `/health` 200；V2 18443/18444 均 000（云安全组未放行）。

完整对照见 `docs/next/M6-current-compare.md`。
