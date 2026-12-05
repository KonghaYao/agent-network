import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { readScopes, type LogtoClaims } from './claims.ts';

const DISCOVERY_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const MAX_SUBJECT_LENGTH = 256;

/**
 * Why an agent access token was rejected. The reason is used for logs and
 * tests; it is never returned to an MCP client verbatim.
 */
export type AgentTokenFailureReason =
  | 'malformed_token'
  | 'invalid_signature'
  | 'issuer_mismatch'
  | 'audience_mismatch'
  | 'token_expired'
  | 'token_not_yet_valid'
  | 'subject_missing'
  | 'expiry_missing'
  | 'organization_missing'
  | 'organization_mismatch'
  | 'scope_missing'
  | 'provider_unavailable';

export type AgentTokenFailureCategory = 'unauthorized' | 'forbidden' | 'unavailable';

const FAILURE_CATEGORY: Readonly<Record<AgentTokenFailureReason, AgentTokenFailureCategory>> = {
  malformed_token: 'unauthorized',
  invalid_signature: 'unauthorized',
  issuer_mismatch: 'unauthorized',
  audience_mismatch: 'unauthorized',
  token_expired: 'unauthorized',
  token_not_yet_valid: 'unauthorized',
  subject_missing: 'unauthorized',
  expiry_missing: 'unauthorized',
  organization_missing: 'forbidden',
  organization_mismatch: 'forbidden',
  scope_missing: 'forbidden',
  provider_unavailable: 'unavailable',
};

export class AgentTokenVerificationError extends Error {
  readonly reason: AgentTokenFailureReason;
  readonly category: AgentTokenFailureCategory;

  constructor(reason: AgentTokenFailureReason, options: { cause?: unknown } = {}) {
    super('Agent access token verification failed');
    this.name = 'AgentTokenVerificationError';
    this.reason = reason;
    this.category = FAILURE_CATEGORY[reason];
    if (options.cause !== undefined) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        configurable: true,
        writable: true,
      });
    }
  }
}

export interface LogtoResourceVerifierOptions {
  /** Public issuer, e.g. `http://127.0.0.1:18081/oidc`. */
  readonly issuer: string;
  /** In-cluster Logto origin, e.g. `http://logto:3001`. */
  readonly internalBaseUrl: string;
  /** API resource indicator; must equal the token `aud`. */
  readonly audience: string;
  /** Organization context required from the token. */
  readonly organizationId: string;
  /** Scopes every call must carry. */
  readonly requiredScopes: readonly string[];
  readonly clockToleranceSeconds?: number;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  /** Test seam; production uses the discovered JWKS URI. */
  readonly keySet?: JWTVerifyGetKey;
}

export interface VerifiedAgentToken {
  readonly claims: LogtoClaims;
  readonly subject: string;
  readonly organizationId: string;
  readonly scopes: readonly string[];
}

interface DiscoveryDocument {
  readonly issuer: string;
  readonly jwks_uri: string;
}

/**
 * Verifies a Logto access token as a machine-to-machine (agent) resource
 * token. Signature, issuer, audience, exp/nbf, organization, subject and
 * scopes are checked here; mapping to a local user is a separate step.
 */
export class LogtoResourceVerifier {
  readonly #options: LogtoResourceVerifierOptions;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #discovery: DiscoveryDocument | undefined;
  #discoveryExpiresAt = 0;
  #keySet: JWTVerifyGetKey | undefined;

  constructor(options: LogtoResourceVerifierOptions) {
    this.#options = options;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#keySet = options.keySet;
  }

  async verify(token: string): Promise<VerifiedAgentToken> {
    if (!isCompactToken(token)) {
      throw new AgentTokenVerificationError('malformed_token');
    }

    let claims: LogtoClaims;
    try {
      const { payload } = await jwtVerify(token, await this.#keySetForVerification(), {
        issuer: this.#options.issuer,
        audience: this.#options.audience,
        clockTolerance: this.#options.clockToleranceSeconds ?? 30,
        currentDate: new Date(this.#now()),
      });
      claims = payload as LogtoClaims;
    } catch (error) {
      if (error instanceof AgentTokenVerificationError) throw error;
      throw new AgentTokenVerificationError(classifyJoseFailure(error, token, this.#now()), {
        cause: error,
      });
    }

    const subject = readSubject(claims);
    if (subject === null) {
      throw new AgentTokenVerificationError('subject_missing');
    }
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) {
      throw new AgentTokenVerificationError('expiry_missing');
    }
    if (typeof claims.organization_id !== 'string' || claims.organization_id.length === 0) {
      throw new AgentTokenVerificationError('organization_missing');
    }
    if (claims.organization_id !== this.#options.organizationId) {
      throw new AgentTokenVerificationError('organization_mismatch');
    }

    const scopes = readScopes(claims);
    if (this.#options.requiredScopes.some((scope) => !scopes.includes(scope))) {
      throw new AgentTokenVerificationError('scope_missing');
    }

    return {
      claims,
      subject,
      organizationId: claims.organization_id,
      scopes,
    };
  }

  async #keySetForVerification(): Promise<JWTVerifyGetKey> {
    if (this.#keySet !== undefined) return this.#keySet;
    const discovery = await this.#loadDiscovery();
    this.#keySet = createRemoteJWKSet(new URL(this.#internalize(discovery.jwks_uri)), {
      timeoutDuration: FETCH_TIMEOUT_MS,
    });
    return this.#keySet;
  }

  async #loadDiscovery(): Promise<DiscoveryDocument> {
    if (this.#discovery !== undefined && this.#discoveryExpiresAt > this.#now()) {
      return this.#discovery;
    }

    let document: unknown;
    try {
      const issuer = new URL(this.#options.issuer);
      const path = `${issuer.pathname.replace(/\/$/, '')}/.well-known/openid-configuration`;
      const response = await this.#fetch(`${this.#options.internalBaseUrl}${path}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new AgentTokenVerificationError('provider_unavailable');
      }
      document = await response.json();
    } catch (error) {
      if (error instanceof AgentTokenVerificationError) throw error;
      throw new AgentTokenVerificationError('provider_unavailable', { cause: error });
    }

    if (!isRecord(document) || typeof document.issuer !== 'string' || typeof document.jwks_uri !== 'string') {
      throw new AgentTokenVerificationError('provider_unavailable');
    }
    if (document.issuer !== this.#options.issuer) {
      throw new AgentTokenVerificationError('provider_unavailable');
    }

    this.#discovery = { issuer: document.issuer, jwks_uri: document.jwks_uri };
    this.#discoveryExpiresAt = this.#now() + DISCOVERY_TTL_MS;
    return this.#discovery;
  }

  #internalize(url: string): string {
    const parsed = new URL(url);
    return `${this.#options.internalBaseUrl.replace(/\/$/, '')}${parsed.pathname}${parsed.search}`;
  }
}

function readSubject(claims: LogtoClaims): string | null {
  if (typeof claims.sub !== 'string') return null;
  const subject = claims.sub.trim();
  if (subject.length === 0 || subject.length > MAX_SUBJECT_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(subject)) return null;
  return subject;
}

function isCompactToken(token: string): boolean {
  if (token.length < 20 || token.length > 8192) return false;
  if (/\s/.test(token)) return false;
  return token.split('.').length === 3;
}

function classifyJoseFailure(
  error: unknown,
  token: string,
  nowMs: number,
): AgentTokenFailureReason {
  const code = errorCode(error);
  if (code === 'ERR_JWT_EXPIRED') return 'token_expired';
  if (code === 'ERR_JWT_CLAIM_VALIDATION_FAILED') {
    const claim = errorClaim(error);
    if (claim === 'iss') return 'issuer_mismatch';
    if (claim === 'aud') return 'audience_mismatch';
    if (claim === 'nbf') return 'token_not_yet_valid';
    if (claim === 'exp') return 'token_expired';
    return 'malformed_token';
  }
  if (
    code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' ||
    code === 'ERR_JWKS_NO_MATCHING_KEY' ||
    code === 'ERR_JWS_INVALID' ||
    code === 'ERR_JWT_INVALID' ||
    code === 'ERR_JOSE_ALG_NOT_ALLOWED'
  ) {
    return 'invalid_signature';
  }
  if (
    code === 'ERR_JWKS_TIMEOUT' ||
    code === 'ERR_JWKS_INVALID' ||
    error instanceof TypeError
  ) {
    return 'provider_unavailable';
  }

  // A failed signature can surface as a generic JOSE error. Decode only to
  // classify the reason; authorization never uses unverified claims.
  try {
    const claims = decodeJwt(token);
    if (typeof claims.exp === 'number' && claims.exp * 1000 <= nowMs) return 'token_expired';
    if (typeof claims.nbf === 'number' && claims.nbf * 1000 > nowMs) return 'token_not_yet_valid';
  } catch {
    return 'malformed_token';
  }
  return 'invalid_signature';
}

function errorCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

function errorClaim(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  return typeof error.claim === 'string' ? error.claim : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
