import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerWebRoutes } from './web.ts';
import type { AppEnv } from '../types.ts';

let root = '';
const app = new Hono<AppEnv>();

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'webots-web-'));
  mkdirSync(join(root, 'assets'));
  mkdirSync(join(root, 'icons'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>shell</title>');
  writeFileSync(join(root, 'sw.js'), 'self.addEventListener("install", () => {});');
  writeFileSync(join(root, 'manifest.webmanifest'), '{"name":"WeBots V2"}');
  writeFileSync(join(root, 'assets', 'index-abc123.js'), 'console.log("asset");');
  writeFileSync(join(root, 'icons', 'icon-192.png'), 'png');
  writeFileSync(join(root, 'favicon.svg'), '<svg/>');
  registerWebRoutes(app, root);
});

afterAll(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

describe('PWA static routes', () => {
  test('manifest is application/manifest+json and revalidates', async () => {
    const response = await app.request('/manifest.webmanifest');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(
      'application/manifest+json; charset=utf-8',
    );
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(await response.text()).toContain('WeBots V2');
  });

  test('service worker is never stored and keeps root scope', async () => {
    const response = await app.request('/sw.js');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('service-worker-allowed')).toBe('/');
    expect(await response.text()).toContain('self.addEventListener');
  });

  test('hashed assets are immutable', async () => {
    const response = await app.request('/assets/index-abc123.js');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('icons are public and cacheable for a day', async () => {
    const response = await app.request('/icons/icon-192.png');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=86400');
  });

  test('SPA deep links still return the static shell', async () => {
    for (const path of [
      '/',
      '/messages',
      '/messages/room-1',
      '/meetings',
      '/meetings/meeting-1',
      '/contacts',
      '/projects',
      '/projects/project-1/board',
      '/tasks/task-1',
      '/settings',
      '/settings/agents/agent-1',
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-cache');
      expect(await response.text()).toContain('<title>shell</title>');
    }
  });
});
