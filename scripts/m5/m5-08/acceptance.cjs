/* eslint-disable no-console */
/**
 * M5-08 real-stack PWA acceptance on the loopback secure context.
 *
 * Requirements:
 *  - app on http://127.0.0.1:18090 (real Logto + PostgreSQL)
 *  - two real Logto human accounts in env files
 *  - Playwright + Chromium headless shell
 *  - two app containers built from the same tree with different
 *    WEB_BUILD_ID values: one running, one created but stopped
 *
 * The script stops the update target, starts the baseline, runs the checks,
 * then switches containers mid-run to exercise a real Service Worker update.
 * It never deletes volumes, never touches the old 8792 service, and never
 * prints credentials.
 *
 * NODE_PATH=<playwright node_modules> CHROME_PATH=<headless shell> \
 *   node scripts/m5/m5-08/acceptance.cjs
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const BASE = process.env.M5_BASE_URL || 'http://127.0.0.1:18090';
const OUT = path.join(__dirname, '../../../evidence/m5/m5-08');
const SHOTS = path.join(OUT, 'screenshots');
const APP_ENV = process.env.M5_APP_ENV || '/tmp/m5-settings/app.env';
const USER_A_ENV = process.env.M5_USER_A_ENV || '/tmp/m5-settings/user-a.env';
const USER_B_ENV = process.env.M5_USER_B_ENV || '/tmp/m5-settings/user-b.env';
const CHROME =
  process.env.CHROME_PATH ||
  '/Users/konghayao/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const CONTAINER_A = process.env.M5_CONTAINER_A || 'wbnext-m508-app-a';
const CONTAINER_B = process.env.M5_CONTAINER_B || 'wbnext-m508-app-b';
const BUILD_A = process.env.M5_BUILD_A || 'm5-08-a';
const BUILD_B = process.env.M5_BUILD_B || 'm5-08-b';
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);

const checks = [];
const screenshots = [];
const consoleErrors = [];
const pageErrors = [];
const startedAt = new Date().toISOString();
let failure = null;

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) out[match[1]] = match[2];
  }
  return out;
}

function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
  if (!ok) throw new Error(`断言失败：${name}${detail === undefined ? '' : ` — ${detail}`}`);
  console.log(`PASS ${name}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function shot(page, name, fullPage = true) {
  await page.screenshot({ path: path.join(SHOTS, name), fullPage });
  screenshots.push(name);
}

async function blurIdentity(page) {
  await page.addStyleTag({
    content: 'section[aria-labelledby="identity-title"] code { filter: blur(6px); }',
  });
}

function docker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function waitHealth(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/healthz`);
      if (response.ok) {
        const readiness = await fetch(`${BASE}/readyz`);
        if (readiness.ok) return;
      }
    } catch {
      // Container is restarting.
    }
    await sleep(400);
  }
  throw new Error('/healthz 或 /readyz 未在超时内就绪');
}

async function login(page, user) {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  if ((await page.getByRole('heading', { name: '你的工作空间' }).count()) === 0) {
    await page.getByRole('link', { name: /使用 Logto 登录/ }).click();
    await page.waitForURL(/\/sign-in/, { timeout: 20000 });
    await page.locator('input[name=identifier]').fill(user.LOGTO_WEB_USERNAME);
    await page
      .locator('input[name=password]')
      .fill(user.LOGTO_WEB_PASSWORD ?? user.LOGTO_WEB_USER_PASSWORD);
    await page.locator('button[type=submit]').first().click();
    await page.waitForURL((url) => url.origin === BASE, { timeout: 30000 });
  }
  await page.getByRole('heading', { name: '你的工作空间' }).waitFor({ timeout: 20000 });
  await page.waitForFunction(
    () => window.__webotsPwa !== undefined && window.__webotsPwa.getState().registered === true,
    null,
    { timeout: 20000 },
  );
}

async function api(page, requestPath, options = {}) {
  return page.evaluate(
    async ({ requestPath, method, body }) => {
      const match = document.cookie.match(/(?:^|;\s*)webots_csrf=([^;]+)/);
      const csrf = match ? decodeURIComponent(match[1]) : '';
      const headers = { accept: 'application/json' };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (csrf !== '') headers['x-csrf-token'] = csrf;
      const response = await fetch(requestPath, {
        method,
        credentials: 'same-origin',
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let parsed = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      return { status: response.status, body: parsed };
    },
    { requestPath, method: options.method ?? 'GET', body: options.body },
  );
}

async function pwaState(page) {
  return page.evaluate(() => window.__webotsPwa?.getState() ?? null);
}

async function cacheSnapshot(page) {
  return page.evaluate(async () => {
    const out = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      const requests = await cache.keys();
      out.push({
        name,
        urls: requests.map((request) => new URL(request.url).pathname).sort(),
      });
    }
    return out;
  });
}

function forbiddenCacheUrl(url) {
  return (
    url.startsWith('/api/') ||
    url.startsWith('/auth/') ||
    url === '/mcp' ||
    url.startsWith('/mcp/') ||
    url.startsWith('/files/') ||
    url === '/healthz' ||
    url === '/readyz'
  );
}

async function main() {
  const APP = readEnv(APP_ENV);
  const USER_A = readEnv(USER_A_ENV);
  const USER_B = readEnv(USER_B_ENV);
  const origin = new URL(BASE).origin;

  fs.rmSync(SHOTS, { recursive: true, force: true });
  fs.mkdirSync(SHOTS, { recursive: true });

  // Deterministic baseline: A is the running build, B waits for the update.
  try {
    docker(['stop', CONTAINER_B]);
  } catch {
    // B may not be running.
  }
  try {
    docker(['stop', CONTAINER_A]);
  } catch {
    // A may already be stopped.
  }
  docker(['start', CONTAINER_A]);
  await waitHealth();
  check('18090 /healthz 与 /readyz 就绪', true);
  check('应用运行在 loopback 安全上下文', BASE.startsWith('http://127.0.0.1:18090'));

  const browser = await chromium.launch({ headless: true, executablePath: CHROME });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 300));
  });
  page.on('pageerror', (error) => {
    pageErrors.push(error.message.slice(0, 300));
  });

  try {
    // 1. Manifest is a real document and is linked from the shell.
    const manifestResponse = await context.request.get(`${BASE}/manifest.webmanifest`);
    check('manifest 返回 200', manifestResponse.status() === 200);
    check(
      'manifest content-type 正确',
      (manifestResponse.headers()['content-type'] || '').startsWith('application/manifest+json'),
      manifestResponse.headers()['content-type'],
    );
    check(
      'manifest 可重新验证且不被 SW 之外的缓存长期保存',
      (manifestResponse.headers()['cache-control'] || '').includes('no-cache'),
    );
    const manifest = await manifestResponse.json();
    check(
      'manifest 名称/短名/start_url/scope/display 完整',
      manifest.name === 'WeBots V2' &&
        manifest.short_name === 'WeBots' &&
        manifest.start_url === '/' &&
        manifest.scope === '/' &&
        manifest.display === 'standalone',
    );
    check(
      'manifest 主题色与背景色已设置',
      typeof manifest.theme_color === 'string' && typeof manifest.background_color === 'string',
    );
    const iconSizes = new Set((manifest.icons ?? []).map((icon) => icon.sizes));
    check(
      'manifest 包含 192/512/maskable 图标',
      iconSizes.has('192x192') && iconSizes.has('512x512') &&
        (manifest.icons ?? []).some((icon) => icon.purpose === 'maskable'),
    );

    const iconResponse = await context.request.get(`${BASE}/icons/icon-192.png`);
    check(
      'PWA 图标由本地静态资源提供',
      iconResponse.status() === 200 &&
        (iconResponse.headers()['content-type'] || '').includes('image/png'),
    );

    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    check(
      '页面使用安全上下文',
      await page.evaluate(() => window.isSecureContext === true),
    );
    check(
      'index.html 链接 manifest 与 apple-touch-icon',
      (await page.locator('link[rel=manifest]').count()) === 1 &&
        (await page.locator('link[rel=apple-touch-icon]').count()) === 1,
    );
    const iconNatural = await page.evaluate(async () => {
      const image = new Image();
      image.src = '/icons/icon-192.png';
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    });
    check('192 图标可解码为 192×192', iconNatural[0] === 192 && iconNatural[1] === 192);

    // 2. Login registers and activates the worker.
    await login(page, USER_A);
    const meA = await api(page, '/api/me');
    check('A 账号可读取真实 /api/me', meA.status === 200 && Boolean(meA.body?.user?.id));
    const aDisplayName = meA.body.user.displayName;
    const stateA = await pwaState(page);
    check('登录后 Service Worker 已注册', stateA?.registered === true);
    check('Service Worker 已接管当前页面', stateA?.controlled === true);
    check('PWA 状态暴露当前构建版本 A', stateA?.buildId === BUILD_A, stateA?.buildId);

    const sw = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration('/');
      return {
        controller: navigator.serviceWorker.controller?.scriptURL ?? null,
        scope: registration?.scope ?? null,
        active: registration?.active?.state ?? null,
      };
    });
    check('controller 指向 /sw.js', (sw.controller || '').endsWith('/sw.js'));
    check('Service Worker scope 为站点根', sw.scope === `${origin}/`, sw.scope);
    check('Service Worker 已激活', sw.active === 'activated', sw.active);

    // 3. Cache contains only the static shell and assets.
    const cachesA = await cacheSnapshot(page);
    check('只有一个 WeBots 缓存', cachesA.length === 1, String(cachesA.length));
    check(
      '缓存名包含 origin 与构建版本',
      cachesA[0].name.startsWith('webots-pwa-') &&
        cachesA[0].name.includes(origin) &&
        cachesA[0].name.includes(BUILD_A),
      cachesA[0].name,
    );
    const urlsA = cachesA[0].urls;
    check('缓存包含 shell 与 manifest', urlsA.includes('/') && urlsA.includes('/manifest.webmanifest'));
    check(
      '缓存包含 hashed JS/CSS 与图标',
      urlsA.some((url) => url.startsWith('/assets/') && url.endsWith('.js')) &&
        urlsA.some((url) => url.startsWith('/assets/') && url.endsWith('.css')) &&
        urlsA.some((url) => url.startsWith('/icons/')),
    );
    check(
      '缓存不含 API/认证/MCP/文件/健康检查 URL',
      urlsA.every((url) => !forbiddenCacheUrl(url)),
    );
    const networkOnly = await page.evaluate(async () => {
      const response = await fetch('/api/me');
      return response.status;
    });
    check('在线 API 请求仍返回真实数据', networkOnly === 200);
    const cachesAfterApi = await cacheSnapshot(page);
    check(
      'API 请求后缓存 URL 集合不变',
      JSON.stringify(cachesAfterApi[0].urls) === JSON.stringify(urlsA),
    );

    // 4. Chromium installability + real settings entry.
    const cdp = await context.newCDPSession(page);
    const installability = await cdp.send('Page.getInstallabilityErrors');
    check(
      'Chromium 安装资格检查无错误',
      Array.isArray(installability.installabilityErrors) &&
        installability.installabilityErrors.length === 0,
      JSON.stringify(installability.installabilityErrors),
    );
    const appManifest = await cdp.send('Page.getAppManifest');
    check('Chromium 能解析应用清单', appManifest.url === `${BASE}/manifest.webmanifest`, appManifest.url);

    await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: '管理空间' }).first().waitFor({ timeout: 20000 });
    const panel = page.locator('[data-testid=pwa-install-panel]');
    await panel.waitFor({ timeout: 15000 });
    check('设置页展示 PWA 安装/离线入口', (await panel.count()) === 1);
    check(
      '设置页展示当前构建版本',
      (await page.locator('[data-testid=pwa-build-id]').innerText()).trim() === BUILD_A,
    );
    check(
      '设置页展示离线缓存已注册',
      (await page.locator('[data-testid=pwa-cache-state]').innerText()).includes('已就绪'),
    );
    const installButtonCount = await page.locator('[data-testid=pwa-install-button]').count();
    const installHint = await page.locator('.pwa-hint').first().innerText().catch(() => '');
    check(
      '安装入口在浏览器提供事件时可点击，否则显示真实降级说明',
      installButtonCount === 1 || installHint.includes('浏览器未提供安装提示'),
    );
    await blurIdentity(page);
    await shot(page, '01-settings-install-1440.png');

    // 5. Offline reload keeps the shell, session cookie and error honesty.
    await page.goto(`${BASE}/projects`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: '你的工作空间' }).waitFor({ timeout: 20000 });
    const cookiesBefore = await context.cookies(BASE);
    check(
      '离线前存在 HttpOnly 会话 Cookie',
      cookiesBefore.some((cookie) => cookie.name === 'webots_session'),
    );

    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    try {
      await page.locator('[data-testid=offline-banner]').waitFor({ timeout: 15000 });
    } catch (error) {
      await shot(page, 'debug-offline-failure-1440.png', false).catch(() => {});
      const diagnostic = await page
        .evaluate(() => ({
          url: location.href,
          online: navigator.onLine,
          body: document.body?.innerText.slice(0, 400) ?? '',
          root: document.getElementById('root')?.innerText.slice(0, 200) ?? '',
        }))
        .catch(() => null);
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}; diagnostic=${JSON.stringify(diagnostic)}`,
      );
    }
    check('离线刷新不白屏（#root 有内容）', (await page.locator('#root').innerText()).trim().length > 0);
    check(
      '离线刷新显示离线提示',
      (await page.locator('[data-testid=offline-banner]').innerText()).includes('网络已断开'),
    );
    check(
      '离线刷新显示真实连接错误而不是伪造页面',
      (await page.locator('#root').innerText()).includes('暂时读不到会话') ||
        (await page.locator('#root').innerText()).includes('连接失败'),
    );
    const offlineApiFails = await page.evaluate(async () => {
      try {
        await fetch('/api/me');
        return false;
      } catch {
        return true;
      }
    });
    check('离线 API 请求失败而不是返回缓存假数据', offlineApiFails === true);
    const cookiesOffline = await context.cookies(BASE);
    check(
      '离线刷新不清除会话 Cookie',
      cookiesOffline.some((cookie) => cookie.name === 'webots_session'),
    );
    await shot(page, '02-offline-reload-1440.png', false);

    await context.setOffline(false);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: '你的工作空间' }).waitFor({ timeout: 20000 });
    check(
      '恢复网络后仍以原会话登录（无需重新登录）',
      (await page.locator('body').innerText()).includes(aDisplayName),
    );

    // 6. Origin isolation: another origin cannot see this origin's cache.
    const probeName = `webots-pwa-isolation-probe-${RUN_ID}`;
    await page.evaluate(async (name) => {
      const cache = await caches.open(name);
      await cache.put('/isolation-probe', new Response('probe'));
    }, probeName);
    const otherContext = await browser.newContext();
    const otherPage = await otherContext.newPage();
    await otherPage.goto(`http://localhost:18090/`, { waitUntil: 'domcontentloaded' });
    const otherCaches = await otherPage.evaluate(() => caches.keys());
    check(
      '18090 的另一 origin 不可见当前 origin 缓存',
      !otherCaches.includes(probeName),
      String(otherCaches.length),
    );
    await otherContext.close();
    await page.evaluate(async (name) => caches.delete(name), probeName);

    // 7. A real new build: switch containers, detect, activate, clean old cache.
    const scriptUrlBefore = urlsA.find((url) => url.startsWith('/assets/') && url.endsWith('.js'));
    const registrationReady = await page.evaluate(
      () => typeof window.__webotsPwa?.checkForUpdate === 'function',
    );
    check('页面暴露真实的更新检查入口', registrationReady === true);

    docker(['stop', CONTAINER_A]);
    docker(['start', CONTAINER_B]);
    await waitHealth();
    check('新构建 B 容器已启动并通过健康检查', true);

    await page.evaluate(() => window.__webotsPwa.checkForUpdate());
    await page.locator('[data-testid=pwa-update-banner]').waitFor({ timeout: 30000 });
    check(
      '新 build 发布后检测到更新等待激活',
      (await page.locator('[data-testid=pwa-update-banner]').innerText()).includes('新版本已就绪'),
    );
    await shot(page, '03-update-ready-1440.png', false);

    await page.locator('[data-testid=pwa-update-apply]').click();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForFunction(
      (build) => window.__webotsPwa?.getState().buildId === build,
      BUILD_B,
      { timeout: 30000 },
    );
    await page.getByRole('heading', { name: '你的工作空间' }).waitFor({ timeout: 20000 });
    const stateB = await pwaState(page);
    check('激活后页面运行新构建版本 B', stateB?.buildId === BUILD_B, stateB?.buildId);
    const cachesB = await cacheSnapshot(page);
    check('更新后只剩一个缓存', cachesB.length === 1, String(cachesB.length));
    check(
      '更新后缓存名切到 B',
      cachesB[0].name.includes(BUILD_B) && !cachesB[0].name.includes(BUILD_A),
      cachesB[0].name,
    );
    const scriptUrlAfter = cachesB[0].urls.find(
      (url) => url.startsWith('/assets/') && url.endsWith('.js'),
    );
    check(
      '更新后 shell 引用新的 hashed 资源',
      Boolean(scriptUrlAfter) && scriptUrlAfter !== scriptUrlBefore,
      `${scriptUrlBefore} -> ${scriptUrlAfter}`,
    );
    check(
      '更新后缓存仍不含 API/认证/MCP/文件 URL',
      cachesB[0].urls.every((url) => !forbiddenCacheUrl(url)),
    );
    check(
      '更新后原会话仍有效',
      (await page.locator('body').innerText()).includes('已通过 Logto 登录'),
    );
    await shot(page, '04-updated-1440.png');

    // 8. Logout clears caches, unregisters the worker and ends the session.
    await page.locator('a[href="/auth/logout"]').first().click();
    await page.getByRole('heading', { name: '登录你的 WeBots 工作空间' }).waitFor({ timeout: 30000 });
    const cachesAfterLogout = await page.evaluate(() => caches.keys());
    check('退出登录后 Cache Storage 为空', cachesAfterLogout.length === 0, String(cachesAfterLogout.length));
    const registrationsAfterLogout = await page.evaluate(async () =>
      (await navigator.serviceWorker.getRegistrations()).map((registration) => registration.scope),
    );
    check(
      '退出登录后 /sw.js 已注销',
      registrationsAfterLogout.every((scope) => scope !== `${origin}/`),
      JSON.stringify(registrationsAfterLogout),
    );
    const cookiesAfterLogout = await context.cookies(BASE);
    check(
      '退出登录后会话 Cookie 已清除',
      !cookiesAfterLogout.some((cookie) => cookie.name === 'webots_session'),
    );
    await shot(page, '05-logged-out-1440.png', false);

    // 9. Second account starts from a fresh static cache, never A's data.
    await login(page, USER_B);
    const meB = await api(page, '/api/me');
    check('B 账号可读取真实 /api/me', meB.status === 200 && Boolean(meB.body?.user?.id));
    const bDisplayName = meB.body.user.displayName;
    const bodyB = await page.locator('body').innerText();
    check(
      '页面显示 B 而不是 A',
      bodyB.includes(bDisplayName) &&
        (aDisplayName === bDisplayName || !bodyB.includes(aDisplayName)),
    );
    const cachesB2 = await cacheSnapshot(page);
    check('B 登录后重新建立唯一缓存', cachesB2.length === 1, String(cachesB2.length));
    check(
      'B 的缓存名属于当前构建且不含 A 的缓存',
      cachesB2[0].name.includes(BUILD_B) && !cachesB2[0].name.includes(BUILD_A),
    );
    const leakage = await page.evaluate(
      async ({ aUserId, aOrgId, aName }) => {
        const hits = [];
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const request of await cache.keys()) {
            const response = await cache.match(request);
            if (response === undefined) continue;
            const text = (await response.text()).slice(0, 500000);
            if (text.includes(aUserId) || text.includes(aOrgId) || text.includes(aName)) {
              hits.push(new URL(request.url).pathname);
            }
          }
        }
        return hits;
      },
      {
        aUserId: meA.body.user.id,
        aOrgId: meA.body.organization?.id ?? '__no_org__',
        aName: meA.body.user.displayName,
      },
    );
    check('B 的缓存不含 A 的用户/组织数据', leakage.length === 0, JSON.stringify(leakage));
    check(
      'B 的缓存仍只含静态 shell/assets',
      cachesB2[0].urls.every((url) => !forbiddenCacheUrl(url)),
    );
    await shot(page, '06-second-account-1440.png');

    // 10. Existing project / board / coordinator / messages / settings smoke.
    const project = await api(page, '/api/projects', {
      method: 'POST',
      body: {
        requestId: `m5-08-smoke-${RUN_ID}`,
        name: `M5-08 Smoke ${RUN_ID}`,
        description: 'PWA regression smoke',
      },
    });
    check(
      '项目创建 smoke 未退化',
      project.status === 201 && Boolean(project.body?.project?.project?.id),
      String(project.status),
    );
    const projectId = project.body.project.project.id;
    await page.goto(`${BASE}/projects/${projectId}/board`, { waitUntil: 'domcontentloaded' });
    await page.locator('#board-title').waitFor({ timeout: 20000 });
    check('Board smoke 未退化', (await page.locator('#board-title').innerText()).includes('Board'));
    await page.goto(`${BASE}/projects/${projectId}/coordinator`, { waitUntil: 'domcontentloaded' });
    await page.locator('#coordinator-title').waitFor({ timeout: 20000 });
    check('Coordinator smoke 未退化', (await page.locator('#coordinator-title').count()) === 1);
    await page.goto(`${BASE}/messages`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: '选择一个会话' }).waitFor({ timeout: 20000 });
    check('Messages smoke 未退化', true);
    await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: '管理空间' }).first().waitFor({ timeout: 20000 });
    check('Settings smoke 未退化', true);
    const cachesAfterSmoke = await cacheSnapshot(page);
    check(
      'smoke 的业务 API 未写入 PWA 缓存',
      cachesAfterSmoke[0].urls.every((url) => !forbiddenCacheUrl(url)),
    );

    // 11. Mobile 390 layout keeps the same PWA behavior.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: '管理空间' }).first().waitFor({ timeout: 20000 });
    const mobile = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      registered: window.__webotsPwa?.getState().registered ?? false,
    }));
    check(
      '390 宽度无横向溢出',
      mobile.scrollWidth <= mobile.clientWidth + 1,
      `${mobile.scrollWidth}/${mobile.clientWidth}`,
    );
    check('390 宽度下 Service Worker 仍已注册', mobile.registered === true);
    await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid=pwa-install-panel]').waitFor({ timeout: 20000 });
    await blurIdentity(page);
    await shot(page, '07-pwa-390.png');

    check('未捕获到页面运行时异常', pageErrors.length === 0, pageErrors.join(' | '));
    const unexpectedConsole = consoleErrors.filter(
      (text) => !text.includes('401') && !text.includes('Failed to load resource'),
    );
    check('未捕获到未预期的控制台错误', unexpectedConsole.length === 0, unexpectedConsole.join(' | '));
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    await browser.close().catch(() => {});
  }

  const passed = checks.filter((entry) => entry.ok).length;
  const result = {
    milestone: 'M5-08',
    startedAt,
    finishedAt: new Date().toISOString(),
    baseUrl: BASE,
    secureContext: true,
    buildA: BUILD_A,
    buildB: BUILD_B,
    containers: { a: CONTAINER_A, b: CONTAINER_B },
    passed,
    failed: checks.length - passed,
    total: checks.length,
    failure,
    w22: {
      loopback: failure === null ? 'PASS' : 'PARTIAL',
      final: 'PARTIAL',
      note: '最终 HTTPS/域名 W22 与 W27 仍依赖 M6 TLS；headless 仅验证 Chromium 安装资格，不执行系统级安装。',
    },
    checks,
    screenshots,
    consoleErrors,
    pageErrors,
  };
  fs.writeFileSync(path.join(OUT, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\n${passed}/${checks.length} PASS; failure=${failure ?? 'none'}`);
  if (failure !== null) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
