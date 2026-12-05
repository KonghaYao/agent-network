import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { safeEqual } from './crypto.ts';
import { readScopes, type LogtoClaims } from './claims.ts';

const DISCOVERY_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const ORGANIZATION_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'urn:logto:scope:organizations',
  'urn:logto:scope:organization_roles',
];

export interface LogtoManagementConfig {
  readonly appId: string;
  readonly appSecret: string;
  readonly apiBase: string;
  readonly resource: string;
  readonly scope: string;
}

export interface LogtoClientConfig {
  readonly issuer: string;
  readonly internalBaseUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly postLogoutRedirectUri: string;
  readonly apiResource: string;
  readonly apiScopes: readonly string[];
  readonly management?: LogtoManagementConfig;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

export interface AuthorizationRequest {
  readonly state: string;
  readonly nonce: string;
  readonly codeChallenge: string;
}

export interface TokenSet {
  readonly accessToken: string;
  readonly idToken?: string;
  readonly refreshToken?: string;
  readonly scope: string;
  readonly expiresIn?: number;
  readonly refreshTokenExpiresIn?: number;
}

export interface OrganizationToken {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly scope: string;
  readonly expiresAt: number;
  readonly claims: LogtoClaims;
}

export interface OrganizationProjection {
  readonly id: string;
  readonly name: string;
  readonly roles: readonly string[];
}

interface DiscoveryDocument {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly jwks_uri: string;
  readonly end_session_endpoint?: string;
  readonly revocation_endpoint?: string;
}

export class LogtoTokenError extends Error {
  readonly status: number;
  readonly oauthError: string | undefined;

  constructor(status: number, oauthError: string | undefined) {
    super('Logto token request failed');
    this.name = 'LogtoTokenError';
    this.status = status;
    this.oauthError = oauthError;
  }
}

export class LogtoProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LogtoProtocolError';
  }
}

export class LogtoClient {
  readonly #config: LogtoClientConfig;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #discovery: DiscoveryDocument | undefined;
  #discoveryExpiresAt = 0;
  #discoveryPromise: Promise<DiscoveryDocument> | undefined;
  #jwks: JWTVerifyGetKey | undefined;
  #managementToken: { value: string; expiresAt: number } | undefined;

  constructor(config: LogtoClientConfig) {
    this.#config = config;
    this.#fetch = config.fetchImpl ?? fetch;
    this.#now = config.now ?? Date.now;
  }

  get issuer(): string {
    return this.#config.issuer;
  }

  get redirectUri(): string {
    return this.#config.redirectUri;
  }

  get postLogoutRedirectUri(): string {
    return this.#config.postLogoutRedirectUri;
  }

  async discovery(): Promise<DiscoveryDocument> {
    if (this.#discovery && this.#discoveryExpiresAt > this.#now()) return this.#discovery;
    if (this.#discoveryPromise) return this.#discoveryPromise;

    this.#discoveryPromise = this.#loadDiscovery()
      .then((document) => {
        this.#discovery = document;
        this.#discoveryExpiresAt = this.#now() + DISCOVERY_TTL_MS;
        this.#jwks = undefined;
        return document;
      })
      .finally(() => {
        this.#discoveryPromise = undefined;
      });
    return this.#discoveryPromise;
  }

  /** Readiness probes must observe the provider now, not a stale cache. */
  async refreshDiscovery(): Promise<void> {
    this.#discovery = undefined;
    this.#discoveryExpiresAt = 0;
    await this.discovery();
  }

  async authorizationUrl(request: AuthorizationRequest): Promise<string> {
    const discovery = await this.discovery();
    // Logto derives endpoint hosts from the incoming Host header. The BFF calls
    // discovery through logto:3001, but the browser must stay on the public
    // issuer origin (127.0.0.1:18081 in M1).
    const url = new URL(this.#publicize(discovery.authorization_endpoint));
    url.searchParams.set('client_id', this.#config.clientId);
    url.searchParams.set('redirect_uri', this.#config.redirectUri);
    url.searchParams.set('response_type', 'code');
    // Logto limits later organization tokens to scopes requested here
    // ("scope subset rule"), so API scopes must be part of the first consent.
    url.searchParams.set('scope', [...ORGANIZATION_SCOPES, ...this.#config.apiScopes].join(' '));
    url.searchParams.set('resource', this.#config.apiResource);
    url.searchParams.set('state', request.state);
    url.searchParams.set('nonce', request.nonce);
    url.searchParams.set('code_challenge', request.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<TokenSet> {
    return this.#tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      redirect_uri: this.#config.redirectUri,
    });
  }

  async verifyIdToken(idToken: string, expectedNonce: string): Promise<LogtoClaims> {
    const discovery = await this.discovery();
    const { payload } = await jwtVerify(idToken, await this.#keySet(), {
      issuer: discovery.issuer,
      audience: this.#config.clientId,
      clockTolerance: 30,
    });
    const claims = payload as LogtoClaims;
    if (typeof claims.sub !== 'string' || claims.sub.length === 0) {
      throw new LogtoProtocolError('ID token is missing subject');
    }
    if (typeof claims.nonce !== 'string' || !safeEqual(claims.nonce, expectedNonce)) {
      throw new LogtoProtocolError('ID token nonce mismatch');
    }
    return claims;
  }

  async verifyAccessToken(
    token: string,
    expectedSubject: string,
    expectedOrganizationId?: string,
  ): Promise<LogtoClaims> {
    const discovery = await this.discovery();
    const { payload } = await jwtVerify(token, await this.#keySet(), {
      issuer: discovery.issuer,
      audience: this.#config.apiResource,
      clockTolerance: 30,
    });
    const claims = payload as LogtoClaims;
    if (typeof claims.sub !== 'string' || !safeEqual(claims.sub, expectedSubject)) {
      throw new LogtoProtocolError('Access token subject mismatch');
    }
    if (typeof claims.organization_id !== 'string' || claims.organization_id.length === 0) {
      throw new LogtoProtocolError('Access token is missing organization context');
    }
    if (
      expectedOrganizationId !== undefined &&
      !safeEqual(claims.organization_id, expectedOrganizationId)
    ) {
      throw new LogtoProtocolError('Access token organization mismatch');
    }
    return claims;
  }

  async refreshOrganizationToken(
    refreshToken: string,
    organizationId: string,
    expectedSubject: string,
  ): Promise<OrganizationToken> {
    const tokenSet = await this.#tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      organization_id: organizationId,
      resource: this.#config.apiResource,
      scope: this.#config.apiScopes.join(' '),
    });
    const claims = await this.verifyAccessToken(
      tokenSet.accessToken,
      expectedSubject,
      organizationId,
    );
    const expiresIn = tokenSet.expiresIn ?? 3600;
    return {
      accessToken: tokenSet.accessToken,
      ...(tokenSet.refreshToken === undefined ? {} : { refreshToken: tokenSet.refreshToken }),
      scope: tokenSet.scope,
      expiresAt: this.#now() + expiresIn * 1000,
      claims,
    };
  }

  async revoke(refreshToken: string): Promise<void> {
    try {
      const discovery = await this.discovery();
      if (!discovery.revocation_endpoint) return;
      await this.#fetch(this.#internalize(discovery.revocation_endpoint), {
        method: 'POST',
        headers: {
          ...this.#clientAuthorization(),
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          token: refreshToken,
          token_type_hint: 'refresh_token',
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      // Logout must not depend on the provider being reachable.
    }
  }

  async endSessionUrl(): Promise<string> {
    const discovery = await this.discovery();
    const base = discovery.end_session_endpoint;
    if (!base) throw new LogtoProtocolError('Logto discovery has no end_session_endpoint');
    const url = new URL(this.#publicize(base));
    url.searchParams.set('client_id', this.#config.clientId);
    url.searchParams.set('post_logout_redirect_uri', this.#config.postLogoutRedirectUri);
    return url.toString();
  }

  async loadOrganizationProjection(userId: string): Promise<OrganizationProjection[]> {
    const management = this.#config.management;
    if (!management) return [];
    const token = await this.#managementAccessToken();
    const base = this.#internalize(management.apiBase);

    const organizationsResponse = await this.#fetch(
      `${base}/users/${encodeURIComponent(userId)}/organizations`,
      { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
    );
    if (organizationsResponse.status === 404) return [];
    if (!organizationsResponse.ok) {
      throw new LogtoProtocolError('Failed to load user organizations');
    }
    const organizations = (await organizationsResponse.json()) as unknown;
    if (!Array.isArray(organizations)) throw new LogtoProtocolError('Invalid organization list');

    const projection: OrganizationProjection[] = [];
    for (const item of organizations) {
      if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
      const roleResponse = await this.#fetch(
        `${base}/organizations/${encodeURIComponent(item.id)}/users/${encodeURIComponent(userId)}/roles`,
        { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
      );
      const roles: string[] = [];
      if (roleResponse.ok) {
        const roleList = (await roleResponse.json()) as unknown;
        if (Array.isArray(roleList)) {
          for (const role of roleList) {
            if (isRecord(role) && typeof role.name === 'string') roles.push(role.name);
          }
        }
      }
      projection.push({ id: item.id, name: item.name, roles });
    }
    return projection;
  }

  async #loadDiscovery(): Promise<DiscoveryDocument> {
    const issuer = new URL(this.#config.issuer);
    const path = `${issuer.pathname.replace(/\/$/, '')}/.well-known/openid-configuration`;
    const response = await this.#fetch(`${this.#config.internalBaseUrl}${path}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new LogtoProtocolError('Logto discovery request failed');
    const document = (await response.json()) as unknown;
    if (!isRecord(document)) throw new LogtoProtocolError('Invalid Logto discovery document');
    const required = ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const;
    for (const key of required) {
      if (typeof document[key] !== 'string') {
        throw new LogtoProtocolError(`Logto discovery is missing ${key}`);
      }
    }
    if (document.issuer !== this.#config.issuer) {
      throw new LogtoProtocolError('Logto discovery issuer mismatch');
    }
    return document as unknown as DiscoveryDocument;
  }

  async #keySet(): Promise<JWTVerifyGetKey> {
    const discovery = await this.discovery();
    this.#jwks ??= createRemoteJWKSet(new URL(this.#internalize(discovery.jwks_uri)));
    return this.#jwks;
  }

  async #tokenRequest(params: Record<string, string>): Promise<TokenSet> {
    const discovery = await this.discovery();
    const response = await this.#fetch(this.#internalize(discovery.token_endpoint), {
      method: 'POST',
      headers: {
        ...this.#clientAuthorization(),
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    const body = (await response.json().catch(() => null)) as unknown;
    if (!response.ok || !isRecord(body) || typeof body.access_token !== 'string') {
      const oauthError =
        isRecord(body) && typeof body.error === 'string' ? body.error : undefined;
      throw new LogtoTokenError(response.status, oauthError);
    }
    return {
      accessToken: body.access_token,
      ...(typeof body.id_token === 'string' ? { idToken: body.id_token } : {}),
      ...(typeof body.refresh_token === 'string' ? { refreshToken: body.refresh_token } : {}),
      scope: typeof body.scope === 'string' ? body.scope : '',
      ...(typeof body.expires_in === 'number' ? { expiresIn: body.expires_in } : {}),
      ...(typeof body.refresh_token_expires_in === 'number'
        ? { refreshTokenExpiresIn: body.refresh_token_expires_in }
        : {}),
    };
  }

  async #managementAccessToken(): Promise<string> {
    const management = this.#config.management;
    if (!management) throw new LogtoProtocolError('Management API is not configured');
    if (this.#managementToken && this.#managementToken.expiresAt > this.#now() + 30_000) {
      return this.#managementToken.value;
    }
    const discovery = await this.discovery();
    const response = await this.#fetch(this.#internalize(discovery.token_endpoint), {
      method: 'POST',
      headers: {
        authorization: basicAuthorization(management.appId, management.appSecret),
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        resource: management.resource,
        scope: management.scope,
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const body = (await response.json().catch(() => null)) as unknown;
    if (!response.ok || !isRecord(body) || typeof body.access_token !== 'string') {
      throw new LogtoProtocolError('Management API token request failed');
    }
    const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 300;
    this.#managementToken = {
      value: body.access_token,
      expiresAt: this.#now() + Math.max(60, expiresIn) * 1000,
    };
    return body.access_token;
  }

  #clientAuthorization(): Record<string, string> {
    return { authorization: basicAuthorization(this.#config.clientId, this.#config.clientSecret) };
  }

  #internalize(url: string): string {
    const parsed = new URL(url);
    return `${this.#config.internalBaseUrl.replace(/\/$/, '')}${parsed.pathname}${parsed.search}`;
  }

  #publicize(url: string): string {
    const parsed = new URL(url);
    return `${new URL(this.#config.issuer).origin}${parsed.pathname}${parsed.search}`;
  }
}

export function readAccessTokenScopes(claims: LogtoClaims): string[] {
  return readScopes(claims);
}

function basicAuthorization(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
