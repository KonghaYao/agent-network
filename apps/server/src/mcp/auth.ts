import type { AuthInfo } from '@modelcontextprotocol/server';
import { AppError } from '@webots/contracts';
import {
  AgentTokenVerificationError,
  LogtoResourceVerifier,
  type AgentTokenFailureReason,
} from '@webots/identity';
import type { McpConfig } from '../config.ts';
import {
  AgentIdentityStore,
  type AgentIdentityFailure,
  type AgentPrincipal,
} from './agent-identity.ts';

export type McpAuthFailureReason =
  | 'missing_authorization'
  | 'malformed_authorization'
  | AgentTokenFailureReason
  | 'identity_client_mismatch'
  | 'identity_store_unavailable'
  | `identity_${AgentIdentityFailure}`
  | 'coordinator_invalid_token'
  | 'coordinator_forbidden'
  | 'coordinator_unavailable';

export type McpAuthOutcome =
  | {
      readonly ok: true;
      readonly authInfo: AuthInfo;
      readonly principal: AgentPrincipal;
    }
  | {
      readonly ok: false;
      readonly appError: AppError;
      readonly reason: McpAuthFailureReason;
      readonly challenge: 'invalid_token' | 'insufficient_scope' | null;
    };

export interface McpAuthService {
  authenticate(authorization: string | undefined): Promise<McpAuthOutcome>;
}

export interface McpAuthenticatorOptions {
  readonly config: McpConfig;
  readonly verifier: LogtoResourceVerifier;
  readonly store: AgentIdentityStore;
}

/**
 * HTTP authentication for `/mcp`. The token is verified as a Logto resource
 * token and then mapped to an active local agent identity; neither step is
 * skipped for a token that merely has a known client_id.
 */
export class McpAuthenticator implements McpAuthService {
  readonly #config: McpConfig;
  readonly #verifier: LogtoResourceVerifier;
  readonly #store: AgentIdentityStore;

  constructor(options: McpAuthenticatorOptions) {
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
      resolved = await this.#store.resolve({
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
        new AppError('FORBIDDEN', 'Agent identity is not authorized'),
        `identity_${resolved.failure}`,
        null,
      );
    }
    if (
      typeof verified.claims.client_id === 'string' &&
      verified.claims.client_id !== verified.subject
    ) {
      // Human tokens legitimately have client_id != sub. They never reach this
      // branch because a human has no active m2m_app binding; a provisioned
      // M2M subject with a different client id is inconsistent and rejected.
      return failure(
        new AppError('FORBIDDEN', 'Agent identity is not authorized'),
        'identity_client_mismatch',
        null,
      );
    }

    return {
      ok: true,
      principal: resolved.principal,
      authInfo: {
        token,
        clientId: verified.subject,
        scopes: [...verified.scopes],
        expiresAt: verified.claims.exp,
        extra: { agentPrincipal: resolved.principal },
      },
    };
  }
}

export function wwwAuthenticateChallenge(
  outcome: Extract<McpAuthOutcome, { ok: false }>,
): string | null {
  if (outcome.challenge === null) return null;
  return `Bearer realm="webots", error="${outcome.challenge}"`;
}

export function verificationFailure(
  error: AgentTokenVerificationError,
): Extract<McpAuthOutcome, { ok: false }> {
  if (error.category === 'unavailable') {
    return failure(
      new AppError('UNAVAILABLE', 'Identity provider is unavailable'),
      error.reason,
      null,
    );
  }
  if (error.category === 'forbidden') {
    const message =
      error.reason === 'scope_missing'
        ? 'Agent access token lacks the required scope'
        : 'Agent access token organization is not accepted';
    return failure(
      new AppError('FORBIDDEN', message),
      error.reason,
      error.reason === 'scope_missing' ? 'insufficient_scope' : null,
    );
  }
  return failure(
    new AppError('UNAUTHORIZED', 'Agent access token is invalid'),
    error.reason,
    'invalid_token',
  );
}

function failure(
  appError: AppError,
  reason: McpAuthFailureReason,
  challenge: 'invalid_token' | 'insufficient_scope' | null,
): Extract<McpAuthOutcome, { ok: false }> {
  return { ok: false, appError, reason, challenge };
}

export function readBearerToken(authorization: string | undefined): string | null {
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
