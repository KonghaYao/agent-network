import type { AuthInfo } from '@modelcontextprotocol/server';
import { AppError } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import {
  COORDINATOR_TOKEN_PREFIX,
  isCoordinatorTokenError,
  type CoordinatorService,
} from '@webots/coordinator';
import type { McpAuthFailureReason, McpAuthOutcome, McpAuthService } from './auth.ts';
import type { AgentPrincipal } from './agent-identity.ts';

export interface CoordinatorMcpAuthenticatorOptions {
  readonly coordinator: CoordinatorService;
  readonly logger: Logger;
}

/**
 * `/mcp/coordinator` accepts only `wbc1` capability tokens. The binding is
 * re-read and re-authorized on every request; the token's claims never grant
 * anything beyond identifying which binding to check. A malformed or tampered
 * token is 401, a valid token whose binding/membership is no longer usable is
 * 403, and an unavailable database is 503.
 */
export class CoordinatorMcpAuthenticator implements McpAuthService {
  readonly #coordinator: CoordinatorService;
  readonly #logger: Logger;

  constructor(options: CoordinatorMcpAuthenticatorOptions) {
    this.#coordinator = options.coordinator;
    this.#logger = options.logger;
  }

  async authenticate(authorization: string | undefined): Promise<McpAuthOutcome> {
    const token = readBearerToken(authorization);
    if (token === null) {
      return failure(
        new AppError('UNAUTHORIZED', 'Coordinator authentication required'),
        authorization === undefined ? 'missing_authorization' : 'malformed_authorization',
        'invalid_token',
      );
    }
    if (!token.startsWith(`${COORDINATOR_TOKEN_PREFIX}.`)) {
      return failure(
        new AppError('UNAUTHORIZED', 'Coordinator access token is invalid'),
        'coordinator_invalid_token',
        'invalid_token',
      );
    }

    let context;
    try {
      context = await this.#coordinator.verifyToken(token);
    } catch (error) {
      if (isCoordinatorTokenError(error)) {
        if (error.code === 'UNAUTHORIZED') {
          return failure(error, 'coordinator_invalid_token', 'invalid_token');
        }
        this.#logger.warn('mcp_coordinator_denied', {
          reason: error.code.toLowerCase(),
        });
        return failure(error, 'coordinator_forbidden', null);
      }
      return failure(
        new AppError('UNAVAILABLE', 'Coordinator authorization is unavailable'),
        'coordinator_unavailable',
        null,
      );
    }

    const principal: AgentPrincipal = {
      userId: context.coordinator.userId,
      kind: 'agent',
      name: context.coordinator.name,
      organization: {
        id: context.organization.id,
        name: context.organization.name,
      },
      roles: [...context.coordinator.roles],
      scopes: [...context.scopes],
      agentProfile:
        context.coordinator.runtimeKind === null
          ? null
          : {
              runtimeKind: context.coordinator.runtimeKind,
              runtimeRef: context.coordinator.runtimeRef,
            },
      agentSession: null,
      device: null,
      representative: context.representative,
    };

    const authInfo: AuthInfo = {
      token,
      clientId: context.binding.coordinatorUserId,
      scopes: [...context.scopes],
      expiresAt: context.claims.exp,
      extra: { agentPrincipal: principal },
    };

    // Representative identity is the audit join key for this request. It is
    // safe metadata: no token, message body or private room content.
    this.#logger.info('mcp_coordinator_authorized', {
      binding_id: context.binding.id,
      project_id: context.binding.projectId,
      coordinator_user_id: context.binding.coordinatorUserId,
      requesting_user_id: context.binding.requestingUserId,
      effective_role: context.effectiveRole,
      scope_count: context.scopes.length,
    });

    return { ok: true, authInfo, principal };
  }
}

function failure(
  appError: AppError,
  reason: McpAuthFailureReason,
  challenge: 'invalid_token' | 'insufficient_scope' | null,
): Extract<McpAuthOutcome, { ok: false }> {
  return { ok: false, appError, reason, challenge };
}

function readBearerToken(authorization: string | undefined): string | null {
  if (authorization === undefined) return null;
  const parts = authorization.trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const scheme = parts[0];
  const token = parts[1];
  if (scheme === undefined || token === undefined) return null;
  if (scheme.toLowerCase() !== 'bearer') return null;
  if (token.length < 20 || token.length > 8192) return null;
  return token;
}
