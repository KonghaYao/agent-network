import { AppError, toErrorBody } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type { Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppEnv } from '../types.ts';
import { wwwAuthenticateChallenge, type McpAuthService } from '../../mcp/auth.ts';
import type { McpService } from '../../mcp/service.ts';

export interface McpRouteOptions {
  readonly authenticator: McpAuthService;
  readonly service: McpService;
  readonly logger: Logger;
  /** Defaults to `/mcp`; `/mcp/coordinator` reuses the same handler. */
  readonly path?: string;
  readonly deniedLogEvent?: string;
  readonly unavailableMessage?: string;
}

export function registerMcpRoutes(app: Hono<AppEnv>, options: McpRouteOptions): void {
  const path = options.path ?? '/mcp';
  app.all(path, async (c) => {
    c.header('cache-control', 'no-store');
    const requestId = c.get('requestId');

    if (c.req.method !== 'POST') {
      return methodNotAllowed(c);
    }

    const outcome = await options.authenticator.authenticate(c.req.header('authorization'));
    if (!outcome.ok) {
      const challenge = wwwAuthenticateChallenge(outcome);
      if (challenge !== null) c.header('www-authenticate', challenge);
      options.logger.warn(options.deniedLogEvent ?? 'mcp_auth_denied', {
        request_id: requestId,
        status: outcome.appError.httpStatus,
        reason: outcome.reason,
      });
      return c.json(
        toErrorBody(outcome.appError, requestId),
        outcome.appError.httpStatus as ContentfulStatusCode,
      );
    }

    return options.service.handle(c.req.raw, outcome.authInfo);
  });
}

/** Fail closed when MCP is not composed (missing Logto or organization config). */
export function registerUnavailableMcpRoutes(app: Hono<AppEnv>): void {
  registerUnavailableMcpPath(app, '/mcp', 'MCP is not configured');
}

/** `/mcp/coordinator` exists even when the Coordinator runtime is absent. */
export function registerUnavailableCoordinatorRoutes(app: Hono<AppEnv>): void {
  registerUnavailableMcpPath(app, '/mcp/coordinator', 'Coordinator MCP is not configured');
}

/** `/mcp/manual` exists even when the manual delivery runtime is absent. */
export function registerUnavailableManualRoutes(app: Hono<AppEnv>): void {
  registerUnavailableMcpPath(app, '/mcp/manual', 'Manual delivery MCP is not configured');
}

function registerUnavailableMcpPath(app: Hono<AppEnv>, path: string, message: string): void {
  app.all(path, (c) => {
    c.header('cache-control', 'no-store');
    const requestId = c.get('requestId');
    if (c.req.method !== 'POST') {
      return methodNotAllowed(c);
    }
    return c.json(toErrorBody(new AppError('UNAVAILABLE', message), requestId), 503);
  });
}

function methodNotAllowed(c: Context<AppEnv>): Response {
  c.header('allow', 'POST');
  return c.json(
    toErrorBody(new AppError('INVALID_ARGUMENT', 'Only POST is supported', { httpStatus: 405 })),
    405,
  );
}
