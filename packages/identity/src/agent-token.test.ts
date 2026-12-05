import { afterEach, describe, expect, test } from 'bun:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import {
  AgentTokenVerificationError,
  LogtoResourceVerifier,
  type AgentTokenFailureReason,
} from './agent-token.ts';

const ISSUER_PATH = '/oidc';
const AUDIENCE = 'https://v2.example/api';
const ORGANIZATION_ID = 'org_demo';
const NOW = 1_800_000_000_000;
const NOW_SECONDS = Math.floor(NOW / 1000);

interface TestProvider {
  readonly issuer: string;
  readonly internalBaseUrl: string;
  readonly privateKey: CryptoKey;
  readonly keyId: string;
  readonly sign: (claims: Record<string, unknown>, options?: { issuer?: string; key?: CryptoKey }) => Promise<string>;
  readonly otherKey: CryptoKey;
  close(): void;
}

const providers: TestProvider[] = [];

afterEach(() => {
  for (const provider of providers.splice(0)) provider.close();
});

async function startProvider(): Promise<TestProvider> {
  const first = await generateKeyPair('RS256');
  const second = await generateKeyPair('RS256');
  const keyId = 'agent-test-key';
  const publicJwk = { ...(await exportJWK(first.publicKey)), kid: keyId, alg: 'RS256', use: 'sig' };
  let base = '';

  const issuer = () => `${base}${ISSUER_PATH}`;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === `${ISSUER_PATH}/.well-known/openid-configuration`) {
        return Response.json({
          issuer: issuer(),
          authorization_endpoint: `${issuer()}/auth`,
          token_endpoint: `${issuer()}/token`,
          jwks_uri: `${issuer()}/jwks`,
        });
      }
      if (url.pathname === `${ISSUER_PATH}/jwks`) {
        return Response.json({ keys: [publicJwk] });
      }
      return new Response('not found', { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;

  const provider: TestProvider = {
    issuer: issuer(),
    internalBaseUrl: base,
    privateKey: first.privateKey,
    keyId,
    sign: async (claims, options = {}) => {
      const key = options.key ?? first.privateKey;
      return new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: options.key === undefined ? keyId : 'other-key' })
        .setIssuer(options.issuer ?? issuer())
        .setIssuedAt(NOW_SECONDS)
        .setExpirationTime(NOW_SECONDS + 300)
        .sign(key);
    },
    otherKey: second.privateKey,
    close: () => server.stop(true),
  };
  providers.push(provider);
  return provider;
}

function makeVerifier(provider: TestProvider, overrides: Partial<ConstructorParameters<typeof LogtoResourceVerifier>[0]> = {}) {
  return new LogtoResourceVerifier({
    issuer: provider.issuer,
    internalBaseUrl: provider.internalBaseUrl,
    audience: AUDIENCE,
    organizationId: ORGANIZATION_ID,
    requiredScopes: ['network:read'],
    now: () => NOW,
    ...overrides,
  });
}

function validClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sub: 'agent-app-a',
    client_id: 'agent-app-a',
    aud: AUDIENCE,
    organization_id: ORGANIZATION_ID,
    scope: 'network:read task:read',
    ...overrides,
  };
}

async function expectReason(
  verifier: LogtoResourceVerifier,
  token: string,
  reason: AgentTokenFailureReason,
): Promise<void> {
  try {
    await verifier.verify(token);
  } catch (error) {
    expect(error).toBeInstanceOf(AgentTokenVerificationError);
    expect((error as AgentTokenVerificationError).reason).toBe(reason);
    return;
  }
  throw new Error(`expected ${reason}`);
}

describe('LogtoResourceVerifier', () => {
  test('accepts a signed agent token with organization and scopes', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider);
    const token = await provider.sign(validClaims());

    const verified = await verifier.verify(token);
    expect(verified.subject).toBe('agent-app-a');
    expect(verified.organizationId).toBe(ORGANIZATION_ID);
    expect(verified.scopes).toEqual(['network:read', 'task:read']);
  });

  test('rejects the wrong audience', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider);
    const token = await provider.sign(validClaims({ aud: 'https://other.example/api' }));
    await expectReason(verifier, token, 'audience_mismatch');
  });

  test('rejects the wrong issuer', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider);
    const token = await provider.sign(validClaims(), { issuer: 'https://other.example/oidc' });
    await expectReason(verifier, token, 'issuer_mismatch');
  });

  test('rejects a token without organization context', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider);
    const token = await provider.sign(validClaims({ organization_id: undefined }));
    await expectReason(verifier, token, 'organization_missing');
  });

  test('rejects the wrong organization', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider);
    const token = await provider.sign(validClaims({ organization_id: 'org_other' }));
    await expectReason(verifier, token, 'organization_mismatch');
  });

  test('rejects a token without the required scope', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider);
    const token = await provider.sign(validClaims({ scope: 'task:read' }));
    await expectReason(verifier, token, 'scope_missing');
  });

  test('keeps client_id separate from subject for human-style tokens', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider);
    const token = await provider.sign(validClaims({ sub: 'webots_demo', client_id: 'web-app' }));

    const verified = await verifier.verify(token);
    expect(verified.subject).toBe('webots_demo');
  });

  test('rejects expired and not-yet-valid tokens', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider);
    const expired = await new SignJWT(validClaims())
      .setProtectedHeader({ alg: 'RS256', kid: provider.keyId })
      .setIssuer(provider.issuer)
      .setIssuedAt(NOW_SECONDS - 120)
      .setExpirationTime(NOW_SECONDS - 60)
      .sign(provider.privateKey);
    const notYetValid = await new SignJWT(validClaims())
      .setProtectedHeader({ alg: 'RS256', kid: provider.keyId })
      .setIssuer(provider.issuer)
      .setIssuedAt(NOW_SECONDS + 60)
      .setNotBefore(NOW_SECONDS + 60)
      .setExpirationTime(NOW_SECONDS + 300)
      .sign(provider.privateKey);

    await expectReason(verifier, expired, 'token_expired');
    await expectReason(verifier, notYetValid, 'token_not_yet_valid');
  });

  test('rejects a malformed token and a bad signature', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider);
    await expectReason(verifier, 'not-a-token', 'malformed_token');

    const token = await provider.sign(validClaims(), { key: provider.otherKey });
    await expectReason(verifier, token, 'invalid_signature');

    const symmetric = await new SignJWT(validClaims())
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(provider.issuer)
      .setIssuedAt(NOW_SECONDS)
      .setExpirationTime(NOW_SECONDS + 300)
      .sign(new TextEncoder().encode('a-symmetric-secret-that-must-not-verify'));
    await expectReason(verifier, symmetric, 'invalid_signature');
  });

  test('maps provider failures to unavailable', async () => {
    const provider = await startProvider();
    const verifier = makeVerifier(provider, {
      fetchImpl: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });
    const token = await provider.sign(validClaims());
    await expectReason(verifier, token, 'provider_unavailable');
  });
});
