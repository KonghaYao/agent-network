import { describe, expect, test } from 'bun:test';
import { createLogger } from '@webots/kernel';
import { createApp } from './app.ts';
import { loadConfig, type EnvSource } from './config.ts';
import type { ReadinessOptions } from './readiness.ts';

const FIXED_NOW = 1_700_000_000_000;

interface TestAppOptions {
  readonly env?: EnvSource;
  readonly startedAt?: number;
  readonly readiness?: ReadinessOptions;
}

function makeApp(options: TestAppOptions = {}) {
  const lines: string[] = [];
  const logger = createLogger({
    service: 'webots-server',
    sink: (line) => lines.push(line),
  });
  const app = createApp({
    config: loadConfig({
      HOST: '127.0.0.1',
      PORT: '18090',
      ...options.env,
    }),
    startedAt: options.startedAt ?? FIXED_NOW,
    now: () => FIXED_NOW,
    logger,
    ...(options.readiness === undefined ? {} : { readiness: options.readiness }),
  });

  return { app, lines };
}

function logRecords(lines: readonly string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('GET /healthz', () => {
  test('returns stable liveness JSON', async () => {
    const { app } = makeApp({ startedAt: FIXED_NOW - 5_500 });
    const response = await app.request('/healthz');

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(await response.json()).toEqual({
      status: 'ok',
      service: 'webots-server',
      version: '0.1.0',
      uptime_seconds: 5,
    });
  });

  test('reports the configured version', async () => {
    const { app } = makeApp({ env: { SERVICE_VERSION: '2.0.0-test' } });
    const body = (await (await app.request('/healthz')).json()) as { version: string };
    expect(body.version).toBe('2.0.0-test');
  });
});

describe('GET /readyz', () => {
  test('returns 503 with structured not_configured checks by default', async () => {
    const { app } = makeApp();
    const response = await app.request('/readyz');

    expect(response.status).toBe(503);
    const body = (await response.json()) as {
      status: string;
      service: string;
      version: string;
      checked_at: string;
      checks: { name: string; status: string }[];
    };

    expect(body.status).toBe('not_ready');
    expect(body.service).toBe('webots-server');
    expect(body.version).toBe('0.1.0');
    expect(body.checked_at).toBe(new Date(FIXED_NOW).toISOString());
    expect(body.checks).toEqual([
      { name: 'postgres', status: 'not_configured' },
      { name: 'logto', status: 'not_configured' },
      { name: 'acd', status: 'not_configured' },
      { name: 'swarm', status: 'not_configured' },
    ]);
  });

  test('reports configured dependencies as unreachable without leaking values', async () => {
    const secrets = {
      DATABASE_URL: 'postgres://user:db-secret@db.internal:5432/webots',
      LOGTO_ISSUER: 'https://logto-secret.example/oidc',
      ACD_URL: 'http://acd-secret.internal:8090',
      SWARM_URL: 'http://swarm-secret.internal:8080',
    };
    const { app, lines } = makeApp({ env: secrets });
    const response = await app.request('/readyz');
    const raw = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(raw)).toMatchObject({
      status: 'not_ready',
      checks: [
        { name: 'postgres', status: 'unreachable', detail: 'probe_not_implemented' },
        { name: 'logto', status: 'unreachable', detail: 'probe_not_implemented' },
        { name: 'acd', status: 'unreachable', detail: 'probe_not_implemented' },
        { name: 'swarm', status: 'unreachable', detail: 'probe_not_implemented' },
      ],
    });

    for (const secret of Object.values(secrets)) {
      expect(raw).not.toContain(secret);
      expect(lines.join('\n')).not.toContain(secret);
    }
  });

  test('returns 200 once every dependency probe is ready', async () => {
    const ready = async () => ({ status: 'ready' as const });
    const { app } = makeApp({
      readiness: {
        probes: { postgres: ready, logto: ready, acd: ready, swarm: ready },
      },
    });

    const response = await app.request('/readyz');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'ready',
      checks: [
        { name: 'postgres', status: 'ready' },
        { name: 'logto', status: 'ready' },
        { name: 'acd', status: 'ready' },
        { name: 'swarm', status: 'ready' },
      ],
    });
  });
});

describe('request logging', () => {
  test('logs method, path, status, duration, and request id only', async () => {
    const { app, lines } = makeApp();
    const response = await app.request('/missing?token=query-secret', {
      method: 'POST',
      body: 'body-secret',
      headers: { 'content-type': 'application/json' },
    });

    expect(response.status).toBe(404);
    const record = logRecords(lines).at(-1);
    expect(record).toMatchObject({
      level: 'info',
      service: 'webots-server',
      event: 'http_request',
      method: 'POST',
      path: '/missing',
      status: 404,
    });
    expect(record?.request_id).toBe(response.headers.get('x-request-id'));
    expect(typeof record?.duration_ms).toBe('number');

    const raw = lines.join('\n');
    expect(raw).not.toContain('query-secret');
    expect(raw).not.toContain('body-secret');
    expect(raw).not.toContain('token=');
  });

  test('keeps a valid inbound request id and replaces an invalid one', async () => {
    const { app } = makeApp();
    const kept = await app.request('/healthz', {
      headers: { 'x-request-id': 'client-req-1234' },
    });
    expect(kept.headers.get('x-request-id')).toBe('client-req-1234');

    const replaced = await app.request('/healthz', {
      headers: { 'x-request-id': 'bad id with spaces' },
    });
    expect(replaced.headers.get('x-request-id')).not.toBe('bad id with spaces');
    expect(replaced.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('error responses', () => {
  test('returns a stable NOT_FOUND body', async () => {
    const { app } = makeApp();
    const response = await app.request('/nope');
    const body = (await response.json()) as {
      error: { code: string; message: string; request_id: string };
    };

    expect(response.status).toBe(404);
    expect(body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Route not found' });
    const requestId = response.headers.get('x-request-id') ?? '';
    expect(body.error.request_id).toBe(requestId);
  });

  test('hides unexpected error details from response and logs', async () => {
    const { app, lines } = makeApp();
    app.get('/boom', () => {
      throw new Error('postgres://user:secret@db/app failed');
    });

    const response = await app.request('/boom');
    const raw = await response.text();

    expect(response.status).toBe(500);
    expect(JSON.parse(raw)).toMatchObject({
      error: { code: 'UNAVAILABLE', message: 'Internal server error' },
    });
    expect(raw).not.toContain('secret');
    expect(lines.join('\n')).not.toContain('secret');
    const records = logRecords(lines);
    expect(records).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: 'http_error',
        error_name: 'Error',
      }),
    );
    expect(records.at(-1)).toMatchObject({
      event: 'http_request',
      status: 500,
    });
  });

  test('maps database connection failures to 503 UNAVAILABLE', async () => {
    const { app, lines } = makeApp();
    app.get('/db-down', () => {
      throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
        code: 'ECONNREFUSED',
      });
    });

    const response = await app.request('/db-down');
    const raw = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(raw)).toMatchObject({
      error: { code: 'UNAVAILABLE', message: 'Service temporarily unavailable' },
    });
    expect(raw).not.toContain('127.0.0.1');
    expect(lines.join('\n')).not.toContain('127.0.0.1');
    const records = logRecords(lines);
    expect(records).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: 'http_error',
        error_code: 'UNAVAILABLE',
      }),
    );
    expect(records.at(-1)).toMatchObject({
      event: 'http_request',
      status: 503,
    });
  });
});
