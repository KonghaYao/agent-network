import { describe, expect, test } from 'bun:test';
import type { LogtoResourceVerifier } from '@webots/identity';
import type { AgentIdentityStore, AgentPrincipal } from './agent-identity.ts';
import { ManualMcpAuthenticator } from './manual-auth.ts';
import type { McpConfig } from '../config.ts';

const CONFIG: McpConfig = {
  issuer: 'https://issuer.example/oidc',
  internalBaseUrl: 'https://issuer.example',
  audience: 'https://api.example',
  organizationId: 'org_demo',
  requiredScopes: ['network:read'],
  clockToleranceSeconds: 30,
};

const HUMAN: AgentPrincipal = {
  userId: '11111111-1111-4111-8111-111111111111',
  kind: 'human',
  name: 'Human One',
  organization: { id: 'org_demo', name: 'Demo' },
  roles: ['Owner'],
  scopes: ['network:read', 'network:write'],
  agentProfile: null,
  agentSession: null,
  device: null,
};

function verifier(claims: Record<string, unknown>): LogtoResourceVerifier {
  return {
    verify: async () => ({
      subject: String(claims.sub ?? ''),
      organizationId: 'org_demo',
      scopes: ['network:read', 'network:write'],
      claims,
    }),
  } as unknown as LogtoResourceVerifier;
}

function store(principal: AgentPrincipal): AgentIdentityStore {
  return {
    resolveAny: async () => ({ ok: true, principal }),
  } as unknown as AgentIdentityStore;
}

describe('ManualMcpAuthenticator', () => {
  test('accepts a human OIDC binding on /mcp/manual', async () => {
    const authenticator = new ManualMcpAuthenticator({
      config: CONFIG,
      verifier: verifier({ sub: 'human-logto-id', client_id: 'web-app' }),
      store: store(HUMAN),
    });
    const outcome = await authenticator.authenticate('Bearer token-value-long-enough');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('expected success');
    expect(outcome.principal.kind).toBe('human');
    expect(outcome.authInfo.extra?.agentPrincipal).toEqual(HUMAN);
  });

  test('rejects a missing or malformed bearer token', async () => {
    const authenticator = new ManualMcpAuthenticator({
      config: CONFIG,
      verifier: verifier({ sub: 'human-logto-id' }),
      store: store(HUMAN),
    });
    const outcome = await authenticator.authenticate(undefined);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('expected failure');
    expect(outcome.appError.code).toBe('UNAUTHORIZED');
  });

  test('rejects an unknown or unauthorized binding without leaking details', async () => {
    const authenticator = new ManualMcpAuthenticator({
      config: CONFIG,
      verifier: verifier({ sub: 'unknown' }),
      store: {
        resolveAny: async () => ({ ok: false, failure: 'unknown_binding' }),
      } as unknown as AgentIdentityStore,
    });
    const outcome = await authenticator.authenticate('Bearer token-value-long-enough');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('expected failure');
    expect(outcome.appError.code).toBe('FORBIDDEN');
    expect(outcome.reason).toBe('identity_unknown_binding');
  });
});
