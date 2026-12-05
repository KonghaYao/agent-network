import { serveStatic } from 'hono/bun';
import type { Hono } from 'hono';
import type { AppEnv } from '../types.ts';

export function registerWebRoutes(app: Hono<AppEnv>, webDistDir: string): void {
  app.get('/', serveStatic({ root: webDistDir, path: 'index.html' }));
  app.get('/assets/*', serveStatic({ root: webDistDir }));
  app.get('/favicon.svg', serveStatic({ root: webDistDir }));
  app.get('/favicon.ico', serveStatic({ root: webDistDir }));
}
