import { AppError, toErrorBody } from '@webots/contracts';
import type { AgentClaimService } from '@webots/agents';
import type { Logger } from '@webots/kernel';
import type { Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AgentClaimAuthenticator } from '../../mcp/claim-auth.ts';
import type { AppEnv } from '../types.ts';

export interface AgentClaimRouteOptions {
  readonly authenticator: AgentClaimAuthenticator;
  readonly claims: AgentClaimService;
  readonly logger: Logger;
}

const CONFIRM_PATH = '/api/agent-claims/confirm';

/**
 * Redeems an Agent claim code with the caller's real Logto M2M token. The code
 * travels in the body, never the path, so request logs cannot capture it.
 */
export function registerAgentClaimRoutes(
  app: Hono<AppEnv>,
  options: AgentClaimRouteOptions,
): void {
  app.all(CONFIRM_PATH, async (c) => {
    c.header('cache-control', 'no-store');
    if (c.req.method !== 'POST') {
      return methodNotAllowed(c);
    }

    const outcome = await options.authenticator.authenticate(
      c.req.header('authorization'),
    );
    if (!outcome.ok) {
      if (outcome.challenge !== null) {
        c.header(
          'www-authenticate',
          `Bearer realm="webots", error="${outcome.challenge}"`,
        );
      }
      options.logger.warn('agent_claim_auth_denied', {
        request_id: c.get('requestId'),
        status: outcome.appError.httpStatus,
        reason: outcome.reason,
      });
      return c.json(
        toErrorBody(outcome.appError, c.get('requestId')),
        outcome.appError.httpStatus as ContentfulStatusCode,
      );
    }

    const body = await readBody(c);
    const claim = await options.claims.confirmClaim(outcome.identity, {
      code: requireString(body, 'code'),
      deviceName: requireString(body, 'deviceName'),
      ...(body.platform === undefined
        ? {}
        : { platform: body.platform as string | null }),
    });
    return c.json({ claim });
  });
}

/** Fail closed when claim composition is unavailable. */
export function registerUnavailableAgentClaimRoutes(app: Hono<AppEnv>): void {
  app.all(CONFIRM_PATH, (c) => {
    c.header('cache-control', 'no-store');
    if (c.req.method !== 'POST') {
      return methodNotAllowed(c);
    }
    return c.json(
      toErrorBody(
        new AppError('UNAVAILABLE', 'Agent claims are not configured'),
        c.get('requestId'),
      ),
      503,
    );
  });
}

async function readBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'Request body must be JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('INVALID_ARGUMENT', 'Invalid request body');
  }
  return value as Record<string, unknown>;
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  }
  return value;
}

function methodNotAllowed(c: Context<AppEnv>): Response {
  c.header('allow', 'POST');
  return c.json(
    toErrorBody(
      new AppError('INVALID_ARGUMENT', 'Only POST is supported', { httpStatus: 405 }),
      c.get('requestId'),
    ),
    405,
  );
}
