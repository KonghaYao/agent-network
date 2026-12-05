import { AppError } from '@webots/contracts';
import {
  AgentTokenVerificationError,
  LogtoResourceVerifier,
  type VerifiedAgentToken,
} from '@webots/identity';
import type { McpConfig } from '../config.ts';
import type { AgentClaimIdentity } from '@webots/agents';
import {
  readBearerToken,
  verificationFailure,
  type McpAuthFailureReason,
} from './auth.ts';

export type AgentClaimAuthFailureReason = McpAuthFailureReason | 'not_agent_token';

export type AgentClaimAuthOutcome =
  | {
      readonly ok: true;
      readonly identity: AgentClaimIdentity;
    }
  | {
      readonly ok: false;
      readonly appError: AppError;
      readonly reason: AgentClaimAuthFailureReason;
      readonly challenge: 'invalid_token' | 'insufficient_scope' | null;
    };

export interface AgentClaimAuthenticatorOptions {
  readonly config: McpConfig;
  readonly verifier: LogtoResourceVerifier;
}

/**
 * Verifies a Logto resource token for the unbound claim endpoint. The token
 * must be a machine-to-machine token: its subject is the application id and
 * `client_id` must match it. A human token never satisfies this check.
 */
export class AgentClaimAuthenticator {
  readonly #config: McpConfig;
  readonly #verifier: LogtoResourceVerifier;

  constructor(options: AgentClaimAuthenticatorOptions) {
    this.#config = options.config;
    this.#verifier = options.verifier;
  }

  async authenticate(authorization: string | undefined): Promise<AgentClaimAuthOutcome> {
    const token = readBearerToken(authorization);
    if (token === null) {
      return {
        ok: false,
        appError: new AppError('UNAUTHORIZED', 'Authentication required'),
        reason:
          authorization === undefined ? 'missing_authorization' : 'malformed_authorization',
        challenge: 'invalid_token',
      };
    }

    let verified: VerifiedAgentToken;
    try {
      verified = await this.#verifier.verify(token);
    } catch (error) {
      if (error instanceof AgentTokenVerificationError) {
        const failed = verificationFailure(error);
        return {
          ok: false,
          appError: failed.appError,
          reason: failed.reason,
          challenge: failed.challenge,
        };
      }
      return {
        ok: false,
        appError: new AppError('UNAVAILABLE', 'Identity provider is unavailable'),
        reason: 'provider_unavailable',
        challenge: null,
      };
    }

    const clientId = verified.claims.client_id;
    if (typeof clientId !== 'string' || clientId !== verified.subject) {
      return {
        ok: false,
        appError: new AppError(
          'FORBIDDEN',
          'Only an Agent M2M access token can claim an Agent device',
        ),
        reason: 'not_agent_token',
        challenge: null,
      };
    }
    if (verified.claims.gty !== undefined && verified.claims.gty !== 'client_credentials') {
      return {
        ok: false,
        appError: new AppError(
          'FORBIDDEN',
          'Only an Agent M2M access token can claim an Agent device',
        ),
        reason: 'not_agent_token',
        challenge: null,
      };
    }

    return {
      ok: true,
      identity: {
        issuer: this.#config.issuer,
        subject: verified.subject,
        organizationId: verified.organizationId,
        scopes: verified.scopes,
      },
    };
  }
}
