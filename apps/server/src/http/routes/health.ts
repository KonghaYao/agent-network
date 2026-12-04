import type { Hono } from 'hono';
import type { ServerConfig } from '../../config.ts';
import { checkReadiness, type ReadinessOptions } from '../../readiness.ts';
import type { AppEnv } from '../types.ts';

export interface HealthRouteOptions {
  readonly config: ServerConfig;
  readonly startedAt: number;
  readonly now?: () => number;
  readonly readiness?: ReadinessOptions;
}

export function registerHealthRoutes(
  app: Hono<AppEnv>,
  options: HealthRouteOptions,
): void {
  const now = options.now ?? Date.now;

  app.get('/healthz', (c) => {
    c.header('cache-control', 'no-store');
    return c.json({
      status: 'ok',
      service: options.config.service,
      version: options.config.version,
      uptime_seconds: Math.max(0, Math.floor((now() - options.startedAt) / 1000)),
    });
  });

  app.get('/readyz', async (c) => {
    const report = await checkReadiness(options.config, {
      ...options.readiness,
      now: options.readiness?.now ?? (() => new Date(now())),
    });

    c.header('cache-control', 'no-store');
    return c.json(report, report.status === 'ready' ? 200 : 503);
  });
}
