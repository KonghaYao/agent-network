import { AppError } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import {
  createLoginTransaction,
  createPkcePair,
  LogtoClient,
  LogtoProtocolError,
  LogtoTokenError,
  readDisplayName,
  readOrganizationClaims,
  readScopes,
  RefreshTokenCipher,
  randomToken,
  signLoginTransaction,
  verifyLoginTransaction,
  type LogtoClaims,
  type OrganizationProjection,
} from '@webots/identity';
import type { AuthConfig } from '../config.ts';
import { SessionStore, hashIp, hashUserAgent } from './store.ts';
import type {
  AuthService,
  CompleteLoginInput,
  LoginCompletion,
  LoginStart,
  MeResponse,
  OrganizationProjectionInput,
  OrganizationSummary,
  ProjectSummary,
  StoredSession,
} from './types.ts';

const LOGIN_TRANSACTION_TTL_MS = 10 * 60 * 1000;
const MAX_ORGANIZATION_ID_LENGTH = 256;

export interface AuthServiceImplOptions {
  readonly config: AuthConfig;
  readonly store: SessionStore;
  readonly logto: LogtoClient;
  readonly logger: Logger;
  readonly now?: () => number;
}

export class AuthServiceImpl implements AuthService {
  readonly #config: AuthConfig;
  readonly #store: SessionStore;
  readonly #logto: LogtoClient;
  readonly #logger: Logger;
  readonly #now: () => number;
  readonly #cipher: RefreshTokenCipher;

  constructor(options: AuthServiceImplOptions) {
    this.#config = options.config;
    this.#store = options.store;
    this.#logto = options.logto;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
    this.#cipher = new RefreshTokenCipher(options.config.sessionSecret);
  }

  async startLogin(returnTo: string): Promise<LoginStart> {
    const pkce = await createPkcePair();
    const transaction = createLoginTransaction({
      state: randomToken(32),
      nonce: randomToken(32),
      codeVerifier: pkce.verifier,
      returnTo,
      ttlMs: LOGIN_TRANSACTION_TTL_MS,
      now: this.#now(),
    });
    const url = await this.#logto.authorizationUrl({
      state: transaction.state,
      nonce: transaction.nonce,
      codeChallenge: pkce.challenge,
    });
    return {
      url,
      cookieValue: signLoginTransaction(this.#config.sessionSecret, transaction),
      cookieMaxAge: Math.floor(LOGIN_TRANSACTION_TTL_MS / 1000),
    };
  }

  async completeLogin(input: CompleteLoginInput): Promise<LoginCompletion> {
    const transaction = verifyLoginTransaction(
      this.#config.sessionSecret,
      input.loginCookie,
      this.#now(),
    );
    if (!transaction) {
      throw new AppError('FORBIDDEN', 'Login state is invalid or expired');
    }
    if (transaction.state !== input.state) {
      throw new AppError('FORBIDDEN', 'Login state does not match');
    }

    const tokenSet = await this.#logto.exchangeCode(input.code, transaction.codeVerifier);
    if (!tokenSet.idToken) {
      throw new AppError('UNAVAILABLE', 'Login provider did not return an ID token');
    }
    if (!tokenSet.refreshToken) {
      throw new AppError('UNAVAILABLE', 'Login provider did not return a refresh token');
    }

    const claims = await this.#logto.verifyIdToken(tokenSet.idToken, transaction.nonce);
    if (typeof claims.sub !== 'string') {
      throw new AppError('UNAVAILABLE', 'Login provider did not return a subject');
    }

    const displayName = readDisplayName(claims, claims.sub);
    const user = await this.#store.upsertIdentity({
      issuer: this.#logto.issuer,
      subject: claims.sub,
      displayName,
      avatarUrl: readAvatarUrl(claims),
    });

    const organizations = await this.#loadOrganizations(claims);
    const defaultOrganization =
      organizations.find((organization) => organization.id === this.#config.defaultOrganizationId) ??
      organizations[0] ??
      null;

    await this.#store.syncOrganizations({
      userId: user.userId,
      organizations,
      defaultOrganizationId: defaultOrganization?.id ?? null,
    });

    let refreshToken = tokenSet.refreshToken;
    let refreshTokenExpiresAt = expiryFromNow(
      tokenSet.refreshTokenExpiresIn,
      this.#config.sessionTtlSeconds,
      this.#now(),
    );
    let scopes: readonly string[] = [];
    let scopeExpiresAt: Date | null = null;

    if (defaultOrganization) {
      const organizationToken = await this.#exchangeOrganizationToken(
        refreshToken,
        defaultOrganization.id,
        claims.sub,
        'login',
      );
      refreshToken = organizationToken.refreshToken ?? refreshToken;
      refreshTokenExpiresAt = expiryFromNow(
        tokenSet.refreshTokenExpiresIn,
        this.#config.sessionTtlSeconds,
        this.#now(),
      );
      scopes = readScopes(organizationToken.claims);
      scopeExpiresAt = new Date(organizationToken.expiresAt);
    }

    const sessionId = await this.#store.createSession({
      userId: user.userId,
      activeOrganizationId: defaultOrganization?.id ?? null,
      refreshTokenEnc: this.#cipher.seal(refreshToken),
      refreshTokenExpiresAt,
      scopes,
      scopeExpiresAt,
      expiresAt: new Date(this.#now() + this.#config.sessionTtlSeconds * 1000),
      userAgentHash: hashUserAgent(input.userAgent),
      ipHash: hashIp(input.ip),
      keyVersion: RefreshTokenCipher.keyVersion(),
    });

    return { sessionId, redirectTo: transaction.returnTo };
  }

  async logout(sessionId: string | undefined): Promise<string> {
    if (sessionId) {
      const envelope = await this.#store.loadRefreshTokenForLogout(sessionId);
      if (envelope) {
        try {
          await this.#logto.revoke(this.#cipher.open(envelope));
        } catch {
          // The local session is still revoked below.
        }
      }
      await this.#store.revokeSession(sessionId);
    }

    try {
      return await this.#logto.endSessionUrl();
    } catch (error) {
      this.#logger.warn('logto_end_session_unavailable', { error_name: errorName(error) });
      return `${this.#config.appOrigin}/`;
    }
  }

  async getMe(sessionId: string): Promise<MeResponse | null> {
    const session = await this.#store.loadSession(sessionId);
    if (!session) return null;
    return this.#buildMe(session);
  }

  async listProjects(sessionId: string): Promise<readonly ProjectSummary[]> {
    const session = await this.#store.loadSession(sessionId);
    if (!session) throw new AppError('UNAUTHORIZED', 'Authentication required');
    if (session.activeOrganizationId === null) return [];

    const organizations = await this.#store.listOrganizations(session.userId);
    if (!organizations.some((organization) => organization.id === session.activeOrganizationId)) {
      return [];
    }
    return this.#store.listProjects(session.userId, session.activeOrganizationId);
  }

  async switchOrganization(sessionId: string, organizationId: string): Promise<MeResponse> {
    if (
      organizationId.length === 0 ||
      organizationId.length > MAX_ORGANIZATION_ID_LENGTH ||
      /[\u0000-\u001f\u007f]/.test(organizationId)
    ) {
      throw new AppError('INVALID_ARGUMENT', 'Invalid organization id');
    }

    const session = await this.#store.loadSession(sessionId);
    if (!session) throw new AppError('UNAUTHORIZED', 'Authentication required');

    const membership = await this.#store.getMembership(session.userId, organizationId);
    if (!membership) {
      throw new AppError('FORBIDDEN', 'Organization membership required');
    }

    let refreshToken: string;
    try {
      refreshToken = this.#cipher.open(session.refreshTokenEnc);
    } catch {
      throw new AppError('UNAUTHORIZED', 'Session credentials are invalid');
    }
    if (
      session.refreshTokenExpiresAt !== null &&
      session.refreshTokenExpiresAt.getTime() <= this.#now()
    ) {
      throw new AppError('UNAUTHORIZED', 'Session credentials have expired');
    }

    const organizationToken = await this.#exchangeOrganizationToken(
      refreshToken,
      organizationId,
      session.subject,
      'switch',
    );

    await this.#store.updateSessionOrganization(sessionId, {
      activeOrganizationId: organizationId,
      scopes: readScopes(organizationToken.claims),
      scopeExpiresAt: new Date(organizationToken.expiresAt),
      refreshTokenEnc: organizationToken.refreshToken
        ? this.#cipher.seal(organizationToken.refreshToken)
        : null,
      refreshTokenExpiresAt: null,
    });

    const updated = await this.#store.loadSession(sessionId);
    if (!updated) throw new AppError('UNAUTHORIZED', 'Authentication required');
    return this.#buildMe(updated);
  }

  async #buildMe(session: StoredSession): Promise<MeResponse> {
    const organizations = await this.#store.listOrganizations(session.userId);
    const summaries: OrganizationSummary[] = organizations.map((organization) => ({
      id: organization.id,
      name: organization.name,
      roles: organization.roles ?? [],
    }));
    const active =
      summaries.find((organization) => organization.id === session.activeOrganizationId) ?? null;

    return {
      user: {
        id: session.userId,
        displayName: session.userDisplayName,
        avatarUrl: session.userAvatarUrl,
      },
      organization: active,
      organizations: summaries,
      scopes: session.scopes,
    };
  }

  async #loadOrganizations(claims: LogtoClaims): Promise<OrganizationProjectionInput[]> {
    const claimOrganizations = readOrganizationClaims(claims);
    let projection: OrganizationProjection[] = [];
    try {
      projection = await this.#logto.loadOrganizationProjection(claims.sub ?? '');
    } catch (error) {
      this.#logger.warn('logto_directory_unavailable', { error_name: errorName(error) });
    }

    const projected = new Map(projection.map((organization) => [organization.id, organization]));
    const merged: OrganizationProjectionInput[] = [];

    for (const id of claimOrganizations.ids) {
      const local = projected.get(id);
      const claimRoles = claimOrganizations.roles.get(id) ?? [];
      merged.push({
        id,
        name: local?.name ?? id,
        roles: local && local.roles.length > 0 ? local.roles : claimRoles,
      });
      projected.delete(id);
    }
    for (const organization of projected.values()) {
      merged.push({
        id: organization.id,
        name: organization.name,
        roles: organization.roles,
      });
    }

    merged.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
    return merged;
  }

  async #exchangeOrganizationToken(
    refreshToken: string,
    organizationId: string,
    subject: string,
    phase: 'login' | 'switch',
  ): Promise<{ refreshToken?: string; claims: LogtoClaims; expiresAt: number }> {
    try {
      return await this.#logto.refreshOrganizationToken(refreshToken, organizationId, subject);
    } catch (error) {
      if (error instanceof LogtoTokenError) {
        this.#logger.warn('logto_org_token_rejected', {
          phase,
          status: error.status,
          oauth_error: error.oauthError ?? null,
        });
        if (error.status === 400 || error.status === 401 || error.status === 403) {
          throw new AppError('FORBIDDEN', 'Organization access was denied');
        }
        throw new AppError('UNAVAILABLE', 'Organization token exchange failed');
      }
      if (error instanceof LogtoProtocolError) {
        this.#logger.warn('logto_org_token_invalid', { phase, reason: error.message });
        throw new AppError('FORBIDDEN', 'Organization token validation failed');
      }
      this.#logger.warn('logto_org_token_unavailable', { phase, error_name: errorName(error) });
      throw new AppError('UNAVAILABLE', 'Organization token exchange failed');
    }
  }
}

function expiryFromNow(seconds: number | undefined, fallbackSeconds: number, now: number): Date {
  return new Date(now + (seconds ?? fallbackSeconds) * 1000);
}

function readAvatarUrl(claims: LogtoClaims): string | null {
  if (typeof claims.picture !== 'string' || claims.picture.length > 2048) return null;
  try {
    const url = new URL(claims.picture);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
