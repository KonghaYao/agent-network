import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const backend = process.env.WEBOTS_SERVER_URL ?? 'http://127.0.0.1:18090';

/**
 * Build identity shared by the Service Worker cache name and the client UI.
 * `WEB_BUILD_ID` lets CI/tests force a distinct build; otherwise the build
 * timestamp makes every release a distinct cache generation.
 */
const rawBuildId = process.env.WEB_BUILD_ID?.trim();
const buildId =
  rawBuildId === undefined || rawBuildId === ''
    ? new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
    : rawBuildId.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64);

const PWA_STATIC_URLS = [
  '/',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon.ico',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon-180.png',
];

/**
 * Emits a versioned `sw.js` containing the hashed asset list.
 *
 * Vite copies `public/` before writing the bundle, so `closeBundle` is the
 * point where `sw.js` exists and the precache list is known.
 */
function pwaBuildPlugin(): Plugin {
  let outDir = '';
  let precacheUrls: readonly string[] = PWA_STATIC_URLS;

  return {
    name: 'webots-pwa',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter((file) => /\.(?:js|css)$/.test(file))
        .map((file) => `/${file}`);
      precacheUrls = [...new Set([...PWA_STATIC_URLS, ...assets])];
    },
    closeBundle() {
      const swPath = resolve(outDir, 'sw.js');
      const source = readFileSync(swPath, 'utf8');
      if (!source.includes('__PWA_VERSION__') || !source.includes('__PWA_PRECACHE__')) {
        throw new Error('sw.js 缺少 __PWA_VERSION__ / __PWA_PRECACHE__ 占位符');
      }
      const output = source
        .replace('__PWA_VERSION__', buildId)
        .replace('__PWA_PRECACHE__', JSON.stringify(precacheUrls, null, 2));
      if (output.includes('__PWA_VERSION__') || output.includes('__PWA_PRECACHE__')) {
        throw new Error('sw.js 占位符必须各出现一次，且构建后不能残留');
      }
      writeFileSync(swPath, output);
    },
  };
}

export default defineConfig({
  plugins: [react(), pwaBuildPlugin()],
  define: {
    __WEBOTS_PWA_BUILD_ID__: JSON.stringify(buildId),
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': backend,
      '/auth': backend,
      '/healthz': backend,
      '/readyz': backend,
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
