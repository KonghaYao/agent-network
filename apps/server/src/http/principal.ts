import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type { Context } from 'hono';
import type { AuthConfig } from '../config.ts';
import { readSessionId, requireCsrf } from '../auth/cookies.ts';
import type { AuthService } from '../auth/types.ts';
import type { McpAuthService } from '../mcp/auth.ts';
import type { AppEnv } from './types.ts';

export interface PrincipalOptions {
  readonly config: AuthConfig;
  readonly auth: AuthService;
  readonly agentAuthenticator: McpAuthService | null;
  readonly readScope: string;
  readonly writeScope: string;
  readonly logger: Logger;
  readonly deniedLogEvent: string;
}

/**
 * One authentication path for human web sessions and agent bearer tokens.
 * Mutating human requests still need the CSRF header; agents are exempt
 * because they cannot ride the browser cookie.
 */
export async function resolveApiPrincipal(
  c: Context<AppEnv>,
  options: PrincipalOptions,
): Promise<ActorPrincipal> {
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
  const authorization = c.req.header('authorization');
  let principal: ActorPrincipal;

  if (authorization !== undefined) {
    if (options.agentAuthenticator === null) {
      throw new AppError('UNAUTHORIZED', 'Agent authentication is not configured');
    }
    const outcome = await options.agentAuthenticator.authenticate(authorization);
    if (!outcome.ok) {
      options.logger.warn(options.deniedLogEvent, {
        request_id: c.get('requestId'),
        reason: outcome.reason,
      });
      throw outcome.appError;
    }
    principal = {
      userId: outcome.principal.userId,
      organizationId: outcome.principal.organization.id,
      kind: 'agent',
      scopes: outcome.principal.scopes,
      ...(outcome.principal.representative === undefined
        ? {}
        : { representative: outcome.principal.representative }),
    };
  } else {
    const sessionId = readSessionId(c);
    const me = sessionId === undefined ? null : await options.auth.getMe(sessionId);
    if (me === null) {
      throw new AppError('UNAUTHORIZED', 'Authentication required');
    }
    if (me.organization === null) {
      throw new AppError('FORBIDDEN', 'An active organization is required');
    }
    if (mutating) requireCsrf(c, options.config);
    principal = {
      userId: me.user.id,
      organizationId: me.organization.id,
      kind: 'human',
      scopes: me.scopes,
    };
  }

  requireScope(principal, mutating ? options.writeScope : options.readScope);
  return principal;
}

export function requireScope(principal: ActorPrincipal, scope: string): void {
  if (!principal.scopes.includes(scope)) {
    throw new AppError('FORBIDDEN', `Missing required scope: ${scope}`);
  }
}
