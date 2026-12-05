import { afterEach, describe, expect, test } from 'bun:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import {
  createLoginTransaction,
  createCsrfToken,
  RefreshTokenCipher,
  safeReturnTo,
  signLoginTransaction,
  verifyLoginTransaction,
} from './crypto.ts';
import { createPkcePair, sha256Base64Url } from './pkce.ts';
import { readDisplayName, readOrganizationClaims, readScopes } from './claims.ts';
import { LogtoClient } from './logto.ts';

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';

describe('pkce', () => {
  test('matches the RFC 7636 example vector', async () => {
    expect(await sha256Base64Url('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  test('creates a 43-character verifier and a different challenge', async () => {
    const pair = await createPkcePair();
    expect(pair.verifier.length).toBe(43);
    expect(pair.challenge).not.toBe(pair.verifier);
    expect(await sha256Base64Url(pair.verifier)).toBe(pair.challenge);
  });
});

describe('login transaction', () => {
  test('round-trips and keeps only same-origin return paths', () => {
    const transaction = createLoginTransaction({
      state: 'state-0123456789abcdef',
      nonce: 'nonce-0123456789abcdef',
      codeVerifier: 'v'.repeat(43),
      returnTo: '//evil.example/path',
      now: 1_000,
    });
    expect(transaction.returnTo).toBe('/');
    const value = signLoginTransaction(SECRET, transaction);
    expect(verifyLoginTransaction(SECRET, value, 2_000)).toEqual(transaction);
  });

  test('rejects tampering and expiry', () => {
    const transaction = createLoginTransaction({
      state: 'state-0123456789abcdef',
      nonce: 'nonce-0123456789abcdef',
      codeVerifier: 'v'.repeat(43),
      returnTo: '/projects?x=1',
      now: 1_000,
      ttlMs: 5_000,
    });
    const value = signLoginTransaction(SECRET, transaction);
    expect(verifyLoginTransaction(SECRET, `${value}x`, 2_000)).toBeNull();
    expect(verifyLoginTransaction('another-secret-0123456789abcdef0123456789', value, 2_000)).toBeNull();
    expect(verifyLoginTransaction(SECRET, value, 6_001)).toBeNull();
  });

  test('accepts only absolute same-origin paths', () => {
    expect(safeReturnTo('/projects')).toBe('/projects');
    expect(safeReturnTo('https://evil.example')).toBe('/');
    expect(safeReturnTo('//evil.example')).toBe('/');
    expect(safeReturnTo('/\\evil')).toBe('/');
    expect(safeReturnTo('/\u0000')).toBe('/');
  });
});

describe('refresh token cipher', () => {
  test('round-trips opaque tokens with AES-256-GCM', () => {
    const cipher = new RefreshTokenCipher(SECRET);
    const sealed = cipher.seal('refresh-token-value');
    expect(Buffer.from(sealed).toString('utf8')).not.toContain('refresh-token-value');
    expect(cipher.open(sealed)).toBe('refresh-token-value');
  });

  test('rejects tampering and a different deployment secret', () => {
    const sealed = new RefreshTokenCipher(SECRET).seal('token');
    const tampered = new Uint8Array(sealed);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => new RefreshTokenCipher(SECRET).open(tampered)).toThrow();
    expect(() => new RefreshTokenCipher(`${SECRET}-other`).open(sealed)).toThrow();
  });

  test('rejects short secrets', () => {
    expect(() => new RefreshTokenCipher('short')).toThrow('SESSION_SECRET');
  });
});

describe('claims mapping', () => {
  test('reads organizations and role assignments', () => {
    const claims = readOrganizationClaims({
      organizations: ['org_a', 'org_b', 'org_a'],
      organization_roles: ['org_a:Owner', 'org_a:Admin', 'org_b:Member', 'invalid'],
    });
    expect(claims.ids).toEqual(['org_a', 'org_b']);
    expect(claims.roles.get('org_a')).toEqual(['Owner', 'Admin']);
    expect(claims.roles.get('org_b')).toEqual(['Member']);
  });

  test('reads scopes and display names without storing raw tokens', () => {
    expect(readScopes({ scope: 'network:read  task:read network:read' })).toEqual([
      'network:read',
      'task:read',
    ]);
    expect(readDisplayName({ name: '  Demo  ' }, 'fallback')).toBe('Demo');
    expect(readDisplayName({}, 'fallback')).toBe('fallback');
  });

  test('creates high-entropy csrf tokens', () => {
    expect(createCsrfToken().length).toBeGreaterThanOrEqual(43);
  });
});

interface TestProvider {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly resource: string;
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly keyId: string;
  close(): void;
  readonly calls: string[];
}

const providers: TestProvider[] = [];

afterEach(() => {
  for (const provider of providers.splice(0)) provider.close();
});

async function startProvider(): Promise<TestProvider> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const keyId = 'test-key';
  const publicJwk = { ...(await exportJWK(publicKey)), kid: keyId, alg: 'RS256', use: 'sig' };
  const calls: string[] = [];
  let base = '';

  const issuer = () => `${base}/oidc`;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      calls.push(url.pathname);
      if (url.pathname === '/oidc/.well-known/openid-configuration') {
        return Response.json({
          issuer: issuer(),
          authorization_endpoint: `${base}/oidc/auth`,
          token_endpoint: `${base}/oidc/token`,
          jwks_uri: `${base}/oidc/jwks`,
          end_session_endpoint: `${base}/oidc/session/end`,
          revocation_endpoint: `${base}/oidc/token/revocation`,
        });
      }
      if (url.pathname === '/oidc/jwks') {
        return Response.json({ keys: [publicJwk] });
      }
      if (url.pathname === '/oidc/token') {
        const body = new URLSearchParams(await request.text());
        if (body.get('grant_type') === 'client_credentials') {
          return Response.json({
            access_token: await signToken(privateKey, keyId, issuer(), 'management', {
              scope: 'all',
            }),
            token_type: 'Bearer',
            expires_in: 300,
          });
        }
        if (body.get('grant_type') === 'refresh_token') {
          const organizationId = body.get('organization_id') ?? 'missing';
          return Response.json({
            access_token: await signToken(privateKey, keyId, issuer(), 'sub-1', {
              aud: 'https://api.example',
              organization_id: organizationId,
              scope: 'network:read task:read',
            }),
            refresh_token: 'rotated-refresh-token',
            token_type: 'Bearer',
            expires_in: 600,
            scope: 'network:read task:read',
          });
        }
      }
      if (url.pathname === '/api/users/sub-1/organizations') {
        return Response.json([{ id: 'org_a', name: 'Demo Org' }]);
      }
      if (url.pathname === '/api/organizations/org_a/users/sub-1/roles') {
        return Response.json([{ id: 'role-1', name: 'Owner' }]);
      }
      return new Response('not found', { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;

  const provider: TestProvider = {
    issuer: issuer(),
    clientId: 'web-client',
    clientSecret: 'web-secret',
    resource: 'https://api.example',
    privateKey,
    publicKey,
    keyId,
    close: () => server.stop(true),
    calls,
  };
  providers.push(provider);
  return provider;
}

async function signToken(
  privateKey: CryptoKey,
  keyId: string,
  issuer: string,
  subject: string,
  claims: Record<string, unknown>,
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: keyId })
    .setIssuer(issuer)
    .setAudience((claims.aud as string | undefined) ?? 'web-client')
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
}

function createClient(provider: TestProvider) {
  return new LogtoClient({
    issuer: provider.issuer,
    internalBaseUrl: new URL(provider.issuer).origin,
    clientId: provider.clientId,
    clientSecret: provider.clientSecret,
    redirectUri: 'http://127.0.0.1:18090/auth/callback',
    postLogoutRedirectUri: 'http://127.0.0.1:18090/',
    apiResource: provider.resource,
    apiScopes: ['network:read', 'task:read'],
    management: {
      appId: 'mgmt',
      appSecret: 'mgmt-secret',
      apiBase: `${new URL(provider.issuer).origin}/api`,
      resource: 'https://management.example',
      scope: 'all',
    },
  });
}

describe('Logto client', () => {
  test('builds an authorization URL with PKCE and organization scopes', async () => {
    const provider = await startProvider();
    const client = createClient(provider);
    const pair = await createPkcePair();
    const url = new URL(
      await client.authorizationUrl({
        state: 'state',
        nonce: 'nonce',
        codeChallenge: pair.challenge,
      }),
    );

    expect(url.searchParams.get('code_challenge')).toBe(pair.challenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toContain('urn:logto:scope:organizations');
    expect(url.searchParams.get('scope')).toContain('offline_access');
    expect(url.searchParams.get('scope')).toContain('network:read');
    expect(url.searchParams.get('resource')).toBe(provider.resource);
  });

  test('verifies ID token issuer, audience and nonce', async () => {
    const provider = await startProvider();
    const client = createClient(provider);
    const token = await signToken(provider.privateKey, provider.keyId, provider.issuer, 'sub-1', {
      nonce: 'expected-nonce',
      name: 'Demo',
    });

    const claims = await client.verifyIdToken(token, 'expected-nonce');
    expect(claims.sub).toBe('sub-1');
    expect(claims.name).toBe('Demo');
    await expect(client.verifyIdToken(token, 'other-nonce')).rejects.toThrow('nonce');
  });

  test('exchanges refresh token for an organization-scoped access token', async () => {
    const provider = await startProvider();
    const client = createClient(provider);
    const result = await client.refreshOrganizationToken('refresh', 'org_a', 'sub-1');

    expect(result.claims.organization_id).toBe('org_a');
    expect(result.refreshToken).toBe('rotated-refresh-token');
    expect(result.scope).toBe('network:read task:read');
    expect(result.expiresAt).toBeGreaterThan(Date.now());
  });

  test('rejects an access token for another organization', async () => {
    const provider = await startProvider();
    const client = createClient(provider);
    const token = await signToken(provider.privateKey, provider.keyId, provider.issuer, 'sub-1', {
      aud: provider.resource,
      organization_id: 'org_other',
      scope: 'network:read',
    });

    await expect(client.verifyAccessToken(token, 'sub-1', 'org_a')).rejects.toThrow(
      'organization mismatch',
    );
    await expect(client.verifyAccessToken(token, 'sub-2', 'org_other')).rejects.toThrow('subject');
  });

  test('loads organization names and roles through the management API', async () => {
    const provider = await startProvider();
    const client = createClient(provider);
    const projection = await client.loadOrganizationProjection('sub-1');

    expect(projection).toEqual([{ id: 'org_a', name: 'Demo Org', roles: ['Owner'] }]);
    expect(provider.calls).toContain('/oidc/token');
  });
});
