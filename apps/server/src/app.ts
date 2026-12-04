import { AppError, toErrorBody } from '@webots/contracts';
import { createLogger, type Logger } from '@webots/kernel';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ServerConfig } from './config.ts';
import { registerHealthRoutes } from './http/routes/health.ts';
import type { AppEnv } from './http/types.ts';
import type { ReadinessOptions } from './readiness.ts';

export interface CreateAppOptions {
  readonly config: ServerConfig;
  readonly startedAt?: number;
  readonly logger?: Logger;
  readonly now?: () => number;
  readonly readiness?: ReadinessOptions;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

export function createApp(options: CreateAppOptions): Hono<AppEnv> {
  const { config } = options;
  const startedAt = options.startedAt ?? Date.now();
  const logger = options.logger ?? createLogger({ service: config.service });
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    const requestId = normalizeRequestId(c.req.header('x-request-id'));
    c.set('requestId', requestId);
    c.header('x-request-id', requestId);

    const method = c.req.method;
    // Query strings may carry credentials; only the path is logged.
    const path = new URL(c.req.url).pathname;
    const started = performance.now();

    const logRequest = (status: number): void => {
      logger.info('http_request', {
        request_id: requestId,
        method,
        path,
        status,
        duration_ms: Math.round(performance.now() - started),
      });
    };

    try {
      await next();
      logRequest(c.res.status);
    } catch (error) {
      logRequest(error instanceof AppError ? error.httpStatus : 500);
      throw error;
    }
  });

  registerHealthRoutes(app, {
    config,
    startedAt,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.readiness === undefined ? {} : { readiness: options.readiness }),
  });

  app.notFound((c) => {
    const requestId = c.get('requestId');
    c.header('x-request-id', requestId);
    return c.json(toErrorBody(new AppError('NOT_FOUND', 'Route not found'), requestId), 404);
  });

  app.onError((error, c) => {
    const requestId = c.get('requestId');
    c.header('x-request-id', requestId);
    const status = error instanceof AppError ? error.httpStatus : 500;

    // Correlate by request_id; keep error messages out of logs.
    const fields = {
      request_id: requestId,
      ...(error instanceof AppError
        ? { error_code: error.code }
        : { error_name: error instanceof Error ? error.name : 'UnknownError' }),
    };
    if (status >= 500) {
      logger.error('http_error', fields);
    } else {
      logger.warn('http_error', fields);
    }

    return c.json(toErrorBody(error, requestId), status as ContentfulStatusCode);
  });

  return app;
}

function normalizeRequestId(value: string | undefined): string {
  return value !== undefined && REQUEST_ID_PATTERN.test(value) ? value : crypto.randomUUID();
}
