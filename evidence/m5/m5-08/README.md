# M5-08 · PWA manifest / Service Worker / 安装 / 更新 / 离线 / 退出

- 结果：`result.json` — **68/68 PASS**，0 failure，0 页面运行时异常，0 未预期控制台错误。
- 环境：V2 app `127.0.0.1:18090`（`wbnext-m508-app-b`，镜像 `webots-next-app:m5-08-b`）、真实 Logto 1.46（`18081/18083`）、PostgreSQL 17（`webots_m5_settings`，宿主 `55432`）。
- 旧 8792 服务全程未改动；未执行 `docker compose down`、未删除卷、未修改迁移 `0001–0008`。
- 浏览器：Playwright Chromium headless shell，1440×900 与 390×844；真实 Logto 双人类账号（A/B）。
- 运行：`bun run typecheck` PASS；`bun run test` 160 pass / 174 skip / 0 fail；`bun run build:web` PASS；`git diff --check` PASS。
- 健康：`/healthz` 200、`/readyz` 200（postgres ready、logto ready；ACD/Swarm 在本 UI 栈为 `not_configured`）。

## 实现

- `apps/web/public/manifest.webmanifest`：name/short_name/start_url/scope/display/theme/background/icons/shortcuts。
- `apps/web/public/icons/*`、`favicon.svg`、`favicon.ico`：`scripts/m5/m5-08/generate-icons.ts` 本地栅格化生成，无外部图片 API。
- `apps/web/public/sw.js`：只预缓存 shell、hashed JS/CSS、manifest 与图标；`/api/*`、`/auth/*`、`/mcp*`、`/files/*`、`/healthz`、`/readyz` 与跨域请求 network-only；导航 network-first + 离线 shell；activate 清理旧 `webots-pwa-*` cache；cache 名含 origin + build id。
- `apps/web/vite.config.ts`：`webots-pwa` build 插件注入 build id 与 hashed 资源清单；`WEB_BUILD_ID` 可由 Docker build-arg 指定。
- `apps/web/src/pwa/register.ts`：认证后才注册 SW；更新检测/等待/激活；安装事件；离线状态；logout 时清本 origin 的 `webots-pwa-*` cache 并注销本应用 SW。
- `apps/web/src/pwa/InstallPrompt.tsx`：设置页安装/离线入口 + 全局“新版本已就绪”提示。
- `apps/web/src/components/OfflineBanner.tsx`、`src/lib/api.ts`：全局离线提示；`navigator.onLine` 不可靠时，以真实 API 请求失败作为离线信号。
- `apps/server/src/http/routes/web.ts`：manifest `application/manifest+json` + `no-cache`；sw `text/javascript` + `no-store` + `Service-Worker-Allowed: /`；hashed assets immutable；icons 1 天缓存；SPA 深链保持。
- `apps/server/Dockerfile`：可选 `WEB_BUILD_ID` build-arg，用于真实新 build 更新验收。

## Playwright 覆盖（68 项）

1. manifest 200 / content-type / 可解析字段 / 图标尺寸 / 本地图标解码。
2. 安全上下文、manifest link、apple-touch-icon。
3. SW 注册、controller、root scope、activated。
4. cache 名含 origin + build；只含 shell/manifest/hashed JS/CSS/icons；无 API/auth/MCP/files/health URL；在线 API 后缓存不变。
5. Chromium `Page.getInstallabilityErrors` 为空；`Page.getAppManifest` 可解析；设置页安装/离线入口与真实降级说明。
6. 离线 reload：不白屏、显示离线提示、显示真实连接错误、API 失败、会话 Cookie 不清、恢复网络后无需重新登录。
7. 另一 origin（`localhost:18090`）不可见当前 origin 的 Cache Storage。
8. 真实新 build：停止 A 容器、启动 B 容器、检测更新、激活、只保留 B cache、旧 cache 删除、hashed 资源切换、会话保留。
9. 退出登录：Cache Storage 为空、SW 注销、会话 Cookie 清除。
10. 第二账号 B：重新建立唯一缓存、页面显示 B 而不是 A、缓存不含 A 的 user/org 数据、缓存仍只含静态资源。
11. 项目/Board/Coordinator/Messages/Settings smoke 未退化；业务 API 不进入 PWA cache。
12. 390×844：无横向溢出，SW 仍注册，设置页安装入口可用。

## 截图

1. `screenshots/01-settings-install-1440.png` — 安装/离线入口、构建与缓存状态
2. `screenshots/02-offline-reload-1440.png` — 离线刷新壳 + 离线提示 + 真实连接错误
3. `screenshots/03-update-ready-1440.png` — 新 build 检测 + 激活入口
4. `screenshots/04-updated-1440.png` — 激活后新版本页面
5. `screenshots/05-logged-out-1440.png` — 退出后登录页（缓存与 SW 已清）
6. `screenshots/06-second-account-1440.png` — 第二账号登录
7. `screenshots/07-pwa-390.png` — 390 设置页安装/离线入口

## W22 / W27

- **W22 loopback：PASS**（manifest、SW、离线、更新、logout、跨账号、390、安装资格检查均实测）。
- **W22 final：PARTIAL**。最终用户 URL 仍依赖 M6 域名/TLS；headless 只能验证 Chromium 安装资格，不能执行系统级安装与 standalone 启动。
- **W27：仍待 M6 TLS/域名**，本次不声称外部 HTTPS 验收。

## 限制

- 未实现 W05 社交/群治理、附件、虚拟列表、旧实现清理。
- 运行环境实际为 `wbnext-m508-app-a/b`；原 `wbnext-m505-app` 已停止但未删除，未操作旧 8792、旧库、旧端口。
- 未提交、未推送、未部署通知。

## 复现

```bash
# 两个镜像（同一代码树、不同 build id）
docker build --build-arg WEB_BUILD_ID=m5-08-a -f apps/server/Dockerfile -t webots-next-app:m5-08-a .
docker build --build-arg WEB_BUILD_ID=m5-08-b -f apps/server/Dockerfile -t webots-next-app:m5-08-b .

# A 运行、B 预创建（同一 DATABASE_URL / Logto / 端口）
docker run -d --name wbnext-m508-app-a --env-file /tmp/m5-settings/app.env \
  -e HOST=0.0.0.0 -e PORT=18090 --add-host host.docker.internal:host-gateway \
  -p 127.0.0.1:18090:18090 webots-next-app:m5-08-a
docker create --name wbnext-m508-app-b --env-file /tmp/m5-settings/app.env \
  -e HOST=0.0.0.0 -e PORT=18090 --add-host host.docker.internal:host-gateway \
  -p 127.0.0.1:18090:18090 webots-next-app:m5-08-b

NODE_PATH=<playwright node_modules> \
CHROME_PATH=<chromium headless shell> \
node scripts/m5/m5-08/acceptance.cjs
```

脚本会自行停止 B、启动 A 作为基线，在更新步骤停止 A、启动 B；结束时 B 保持在 18090。
