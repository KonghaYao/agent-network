import type { AuthInfo } from '@modelcontextprotocol/server';
import { AppError } from '@webots/contracts';
import {
  AgentTokenVerificationError,
  LogtoResourceVerifier,
} from '@webots/identity';
import type { McpConfig } from '../config.ts';
import {
  AgentIdentityStore,
  type AgentPrincipal,
} from './agent-identity.ts';
import {
  readBearerToken,
  verificationFailure,
  type McpAuthOutcome,
  type McpAuthService,
} from './auth.ts';

export interface ManualMcpAuthenticatorOptions {
  readonly config: McpConfig;
  readonly verifier: LogtoResourceVerifier;
  readonly store: AgentIdentityStore;
}

/**
 * `/mcp/manual` accepts the same Logto resource bearer token as `/mcp`, but
 * maps either an M2M binding (Agent) or an OIDC user binding (human). Human
 * callers still need an active organization membership and token scopes.
 */
export class ManualMcpAuthenticator implements McpAuthService {
  readonly #config: McpConfig;
  readonly #verifier: LogtoResourceVerifier;
  readonly #store: AgentIdentityStore;

  constructor(options: ManualMcpAuthenticatorOptions) {
    this.#config = options.config;
    this.#verifier = options.verifier;
    this.#store = options.store;
  }

  async authenticate(authorization: string | undefined): Promise<McpAuthOutcome> {
    const token = readBearerToken(authorization);
    if (token === null) {
      return failure(
        new AppError('UNAUTHORIZED', 'Authentication required'),
        authorization === undefined
          ? 'missing_authorization'
          : 'malformed_authorization',
        'invalid_token',
      );
    }

    let verified;
    try {
      verified = await this.#verifier.verify(token);
    } catch (error) {
      if (error instanceof AgentTokenVerificationError) {
        return verificationFailure(error);
      }
      return failure(
        new AppError('UNAVAILABLE', 'Identity provider is unavailable'),
        'provider_unavailable',
        null,
      );
    }

    let resolved;
    try {
      resolved = await this.#store.resolveAny({
        issuer: this.#config.issuer,
        subject: verified.subject,
        organizationId: this.#config.organizationId,
        scopes: verified.scopes,
      });
    } catch {
      return failure(
        new AppError('UNAVAILABLE', 'Identity store is unavailable'),
        'identity_store_unavailable',
        null,
      );
    }
    if (!resolved.ok) {
      return failure(
        new AppError('FORBIDDEN', 'Identity is not authorized'),
        `identity_${resolved.failure}`,
        null,
      );
    }
    if (
      resolved.principal.kind === 'agent' &&
      typeof verified.claims.client_id === 'string' &&
      verified.claims.client_id !== verified.subject
    ) {
      return failure(
        new AppError('FORBIDDEN', 'Identity is not authorized'),
        'identity_client_mismatch',
        null,
      );
    }

    const principal: AgentPrincipal = resolved.principal;
    const authInfo: AuthInfo = {
      token,
      clientId: verified.subject,
      scopes: [...verified.scopes],
      expiresAt: verified.claims.exp,
      extra: { agentPrincipal: principal },
    };
    return { ok: true, principal, authInfo };
  }
}

function failure(
  appError: AppError,
  reason: Extract<McpAuthOutcome, { ok: false }>['reason'],
  challenge: 'invalid_token' | 'insufficient_scope' | null,
): Extract<McpAuthOutcome, { ok: false }> {
  return { ok: false, appError, reason, challenge };
}
