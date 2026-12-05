import { describe, expect, test } from 'bun:test';
import {
  AgentTokenVerificationError,
  LogtoResourceVerifier,
  type VerifiedAgentToken,
} from '@webots/identity';
import type { McpConfig } from '../config.ts';
import { AgentIdentityStore, type AgentIdentityResolution } from './agent-identity.ts';
import { McpAuthenticator, wwwAuthenticateChallenge } from './auth.ts';

const CONFIG: McpConfig = {
  issuer: 'http://127.0.0.1:18081/oidc',
  internalBaseUrl: 'http://127.0.0.1:18081',
  audience: 'https://v2.example/api',
  organizationId: 'org_demo',
  requiredScopes: ['network:read'],
  clockToleranceSeconds: 30,
};

const VALID_TOKEN = 'a'.repeat(24);
const VERIFIED: VerifiedAgentToken = {
  claims: { sub: 'app-a', exp: 1_900_000_000, organization_id: 'org_demo' },
  subject: 'app-a',
  organizationId: 'org_demo',
  scopes: ['network:read'],
};

const RESOLVED: AgentIdentityResolution = {
  ok: true,
  principal: {
    userId: '11111111-1111-4111-8111-111111111111',
    kind: 'agent',
    name: 'Agent A',
    organization: { id: 'org_demo', name: 'Demo' },
    roles: ['Agent'],
    scopes: ['network:read'],
    agentProfile: { runtimeKind: 'logto_m2m', runtimeRef: 'app-a' },
    agentSession: null,
    device: null,
  },
};

function makeAuthenticator(options: {
  readonly verify?: () => Promise<VerifiedAgentToken>;
  readonly resolve?: () => Promise<AgentIdentityResolution>;
} = {}) {
  const verifier = {
    verify: options.verify ?? (async () => VERIFIED),
  } as unknown as LogtoResourceVerifier;
  const store = {
    resolve: options.resolve ?? (async () => RESOLVED),
  } as unknown as AgentIdentityStore;
  return new McpAuthenticator({ config: CONFIG, verifier, store });
}

describe('McpAuthenticator', () => {
  test('requires a bearer token', async () => {
    const auth = makeAuthenticator();
    for (const header of [undefined, '', 'Basic abc', 'Bearer', 'Bearer short']) {
      const outcome = await auth.authenticate(header);
      expect(outcome.ok).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.appError.code).toBe('UNAUTHORIZED');
      expect(outcome.reason).toBe(
        header === undefined ? 'missing_authorization' : 'malformed_authorization',
      );
      expect(wwwAuthenticateChallenge(outcome)).toContain('invalid_token');
    }
  });

  test('maps a verified token to the local principal', async () => {
    const outcome = await makeAuthenticator().authenticate(`Bearer ${VALID_TOKEN}`);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.authInfo.clientId).toBe('app-a');
    expect(outcome.authInfo.extra?.agentPrincipal).toEqual(RESOLVED.principal);
    expect(outcome.authInfo.scopes).toEqual(['network:read']);
  });

  test('rejects a wrong audience as invalid_token', async () => {
    const outcome = await makeAuthenticator({
      verify: async () => {
        throw new AgentTokenVerificationError('audience_mismatch');
      },
    }).authenticate(`Bearer ${VALID_TOKEN}`);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.appError.httpStatus).toBe(401);
    expect(outcome.reason).toBe('audience_mismatch');
    expect(wwwAuthenticateChallenge(outcome)).toContain('invalid_token');
  });

  test('rejects a wrong organization without leaking details', async () => {
    const outcome = await makeAuthenticator({
      verify: async () => {
        throw new AgentTokenVerificationError('organization_mismatch');
      },
    }).authenticate(`Bearer ${VALID_TOKEN}`);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.appError.httpStatus).toBe(403);
    expect(outcome.appError.message).toBe('Agent access token organization is not accepted');
    expect(wwwAuthenticateChallenge(outcome)).toBeNull();
  });

  test('challenges a missing scope with insufficient_scope', async () => {
    const outcome = await makeAuthenticator({
      verify: async () => {
        throw new AgentTokenVerificationError('scope_missing');
      },
    }).authenticate(`Bearer ${VALID_TOKEN}`);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.appError.httpStatus).toBe(403);
    expect(wwwAuthenticateChallenge(outcome)).toContain('insufficient_scope');
  });

  test('rejects revoked or unknown local identities', async () => {
    for (const failure of ['revoked_binding', 'unknown_binding', 'not_organization_member'] as const) {
      const outcome = await makeAuthenticator({
        resolve: async () => ({ ok: false, failure }),
      }).authenticate(`Bearer ${VALID_TOKEN}`);
      expect(outcome.ok).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.appError.httpStatus).toBe(403);
      expect(outcome.reason).toBe(`identity_${failure}`);
    }
  });

  test('rejects a provisioned subject presented by a different client id', async () => {
    const outcome = await makeAuthenticator({
      verify: async () => ({
        ...VERIFIED,
        claims: { ...VERIFIED.claims, client_id: 'app-b' },
      }),
    }).authenticate(`Bearer ${VALID_TOKEN}`);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.appError.httpStatus).toBe(403);
    expect(outcome.reason).toBe('identity_client_mismatch');
  });

  test('fails closed when the identity provider is unavailable', async () => {
    const outcome = await makeAuthenticator({
      verify: async () => {
        throw new AgentTokenVerificationError('provider_unavailable');
      },
    }).authenticate(`Bearer ${VALID_TOKEN}`);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.appError.httpStatus).toBe(503);
    expect(wwwAuthenticateChallenge(outcome)).toBeNull();
  });
});
