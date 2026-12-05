/*
 * WeBots V2 service worker.
 *
 * Cache policy:
 *  - Precache only the static shell, hashed assets, manifest and icons.
 *  - Never cache `/api/*`, `/auth/*`, `/mcp*`, `/files/*`, health checks or
 *    cross-origin requests; those always go to the network.
 *  - Navigations are network-first and fall back to the cached shell.
 *  - Static assets are cache-first; unknown static URLs are fetched and then
 *    cached for offline use.
 *  - Cache names include the build id and origin. Activation deletes every
 *    older WeBots cache. Logout asks the page to delete all of them.
 *
 * The version and precache placeholders below are replaced at build time by
 * the `webots-pwa` Vite plugin.
 */
const CACHE_PREFIX = 'webots-pwa-';
const PWA_VERSION = '__PWA_VERSION__';
const PRECACHE_URLS = __PWA_PRECACHE__;
const CACHE_NAME = `${CACHE_PREFIX}v1-${self.location.origin}-${PWA_VERSION}`;
const SHELL_URL = '/';
const NETWORK_ONLY_PREFIXES = [
  '/api/',
  '/auth/',
  '/mcp',
  '/files/',
  '/healthz',
  '/readyz',
];
const STATIC_PREFIXES = ['/assets/', '/icons/'];
const STATIC_FILES = new Set([
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon.ico',
]);

const OFFLINE_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>WeBots · 离线</title>
    <style>
      :root { color-scheme: light dark; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center;
        font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
        background: #0b1220; color: #e2e8f0; }
      main { max-width: 28rem; padding: 2rem; text-align: center; }
      h1 { font-size: 1.25rem; margin: 0 0 0.75rem; }
      p { margin: 0; color: #94a3b8; line-height: 1.6; }
    </style>
  </head>
  <body>
    <main>
      <h1>当前处于离线状态</h1>
      <p>应用外壳没有缓存完成。请恢复网络后重新加载；已登录会话不会被清除。</p>
    </main>
  </body>
</html>`;

function isNetworkOnly(pathname) {
  return NETWORK_ONLY_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix),
  );
}

function isStaticAsset(pathname) {
  return STATIC_FILES.has(pathname) || STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

async function clearOldCaches() {
  const keys = await caches.keys();
  await Promise.all(
    keys
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name)),
  );
}

async function clearAllPwaCaches() {
  const keys = await caches.keys();
  await Promise.all(
    keys.filter((name) => name.startsWith(CACHE_PREFIX)).map((name) => caches.delete(name)),
  );
}

async function precache() {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(
    PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload', credentials: 'same-origin' })),
  );
}

async function handleNavigation(request) {
  try {
    const response = await fetch(request);
    if (
      response.ok &&
      response.type === 'basic' &&
      new URL(response.url).origin === self.location.origin &&
      (response.headers.get('content-type') ?? '').includes('text/html')
    ) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(SHELL_URL, response.clone());
    }
    return response;
  } catch {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(SHELL_URL);
    if (cached !== undefined) return cached;
    return new Response(OFFLINE_HTML, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  }
}

async function handleStatic(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached !== undefined) return cached;

  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await clearOldCaches();
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isNetworkOnly(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (isStaticAsset(url.pathname)) {
    event.respondWith(handleStatic(request));
  }
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data === null || typeof data !== 'object') return;

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'CLEAR_CACHES') {
    event.waitUntil(clearAllPwaCaches());
  }
});
