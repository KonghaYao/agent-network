import { serveStatic } from 'hono/bun';
import type { Hono } from 'hono';
import type { AppEnv } from '../types.ts';

export function registerWebRoutes(app: Hono<AppEnv>, webDistDir: string): void {
  app.get('/', serveStatic({ root: webDistDir, path: 'index.html' }));
  // The messages shell is static; room data and authorization stay in
  // `/api/network/*`, so the HTML never discloses room existence.
  app.get('/messages', serveStatic({ root: webDistDir, path: 'index.html' }));
  app.get('/messages/*', serveStatic({ root: webDistDir, path: 'index.html' }));
  // Project and task shells are also static. Membership and task permissions
  // stay in `/api/projects/*` and `/api/tasks/*`; the HTML never confirms
  // whether a project or task exists.
  for (const path of ['/projects', '/projects/*', '/tasks', '/tasks/*']) {
    app.get(path, serveStatic({ root: webDistDir, path: 'index.html' }));
  }
  // Settings is a static shell; Agent/device authorization stays in the JSON
  // APIs, so the HTML never confirms whether an Agent exists.
  app.get('/settings', serveStatic({ root: webDistDir, path: 'index.html' }));
  app.get('/settings/*', serveStatic({ root: webDistDir, path: 'index.html' }));
  app.get('/assets/*', serveStatic({ root: webDistDir }));
  app.get('/favicon.svg', serveStatic({ root: webDistDir }));
  app.get('/favicon.ico', serveStatic({ root: webDistDir }));
}
