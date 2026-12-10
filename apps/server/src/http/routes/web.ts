import { serveStatic } from 'hono/bun';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../types.ts';

const IMMUTABLE_ASSET_CACHE = 'public, max-age=31536000, immutable';
const STATIC_ICON_CACHE = 'public, max-age=86400';
const SHELL_CACHE = 'no-cache';

function shellRoute(app: Hono<AppEnv>, webDistDir: string, path: string): void {
  app.get(
    path,
    serveStatic({
      root: webDistDir,
      path: 'index.html',
      onFound: (_file, c) => {
        c.header('cache-control', SHELL_CACHE);
      },
    }),
  );
}

function setHeaders(handler: (c: Context<AppEnv>) => void) {
  return (_file: string, c: Context<AppEnv>): void => handler(c);
}

export function registerWebRoutes(app: Hono<AppEnv>, webDistDir: string): void {
  shellRoute(app, webDistDir, '/');
  // The messages shell is static; room data and authorization stay in
  // `/api/network/*`, so the HTML never discloses room existence.
  shellRoute(app, webDistDir, '/messages');
  shellRoute(app, webDistDir, '/messages/*');
  // Meeting pages are a static shell; all metadata and transcript access stay in the API layer.
  shellRoute(app, webDistDir, '/meetings');
  shellRoute(app, webDistDir, '/meetings/*');
  // Contacts is a static shell too; the social graph and blocks stay behind
  // `/api/network/*` authorization.
  shellRoute(app, webDistDir, '/contacts');
  // Project and task shells are also static. Membership and task permissions
  // stay in `/api/projects/*` and `/api/tasks/*`; the HTML never confirms
  // whether a project or task exists.
  for (const path of ['/projects', '/projects/*', '/tasks', '/tasks/*']) {
    shellRoute(app, webDistDir, path);
  }
  // Settings is a static shell; Agent/device authorization stays in the JSON
  // APIs, so the HTML never confirms whether an Agent exists.
  shellRoute(app, webDistDir, '/settings');
  shellRoute(app, webDistDir, '/settings/*');

  // Hashed bundles are immutable; HTML must revalidate so a new build is
  // picked up even before the Service Worker activates.
  app.get(
    '/assets/*',
    serveStatic({
      root: webDistDir,
      onFound: setHeaders((c) => {
        c.header('cache-control', IMMUTABLE_ASSET_CACHE);
        c.header('x-content-type-options', 'nosniff');
      }),
    }),
  );

  app.get(
    '/manifest.webmanifest',
    serveStatic({
      root: webDistDir,
      path: 'manifest.webmanifest',
      onFound: setHeaders((c) => {
        c.header('content-type', 'application/manifest+json; charset=utf-8');
        c.header('cache-control', 'no-cache');
        c.header('x-content-type-options', 'nosniff');
      }),
    }),
  );

  // The browser must revalidate the worker on every update check. The
  // `Service-Worker-Allowed` header keeps its scope at the origin root.
  app.get(
    '/sw.js',
    serveStatic({
      root: webDistDir,
      path: 'sw.js',
      onFound: setHeaders((c) => {
        c.header('content-type', 'text/javascript; charset=utf-8');
        c.header('cache-control', 'no-store');
        c.header('service-worker-allowed', '/');
        c.header('x-content-type-options', 'nosniff');
      }),
    }),
  );

  app.get(
    '/icons/*',
    serveStatic({
      root: webDistDir,
      onFound: setHeaders((c) => {
        c.header('cache-control', STATIC_ICON_CACHE);
        c.header('x-content-type-options', 'nosniff');
      }),
    }),
  );

  for (const path of ['/favicon.svg', '/favicon.ico']) {
    app.get(
      path,
      serveStatic({
        root: webDistDir,
        onFound: setHeaders((c) => {
          c.header('cache-control', STATIC_ICON_CACHE);
        }),
      }),
    );
  }
}
