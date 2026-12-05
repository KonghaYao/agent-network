import { describe, expect, test } from 'bun:test';
import { AppError } from '@webots/contracts';
import { createLogger } from '@webots/kernel';
import { createApp } from '../../app.ts';
import { loadConfig } from '../../config.ts';
import type { McpAuthOutcome, McpAuthService } from '../../mcp/auth.ts';
import type { AgentPrincipal } from '../../mcp/agent-identity.ts';
import type { McpService } from '../../mcp/service.ts';

const PRINCIPAL: AgentPrincipal = {
  userId: '22222222-2222-4222-8222-222222222222',
  kind: 'agent',
  name: 'Coordinator',
  organization: { id: 'org_demo', name: 'Demo' },
  roles: ['Agent'],
  scopes: ['network:read', 'task:read', 'file:read'],
  agentProfile: { runtimeKind: 'coordinator_swarm', runtimeRef: 'binding-1' },
  agentSession: null,
  device: null,
  representative: {
    bindingId: '33333333-3333-4333-8333-333333333333',
    projectId: '44444444-4444-4444-8444-444444444444',
    requestingUserId: '55555555-5555-4555-8555-555555555555',
    coordinatorUserId: '22222222-2222-4222-8222-222222222222',
    organizationId: 'org_demo',
    directRoomId: '66666666-6666-4666-8666-666666666666',
  },
};

const AUTH_INFO = {
  token: 'wbc1.not-logged',
  clientId: PRINCIPAL.userId,
  scopes: [...PRINCIPAL.scopes],
  expiresAt: 1_900_000_000,
  extra: { agentPrincipal: PRINCIPAL },
};

function makeApp(outcome?: McpAuthOutcome, withCoordinator = true) {
  const lines: string[] = [];
  const logger = createLogger({
    service: 'webots-server',
    sink: (line) => lines.push(line),
  });
  const authenticator: McpAuthService = {
    authenticate: async () =>
      outcome ?? { ok: true, authInfo: AUTH_INFO, principal: PRINCIPAL },
  };
  const service: McpService = {
    handle: async () => Response.json({ handled: true }),
    close: async () => undefined,
  };
  const app = createApp({
    config: loadConfig({}),
    logger,
    webDistDir: null,
    ...(withCoordinator ? { coordinatorMcp: { authenticator, service } } : {}),
  });
  return { app, lines };
}

const MISSING: Extract<McpAuthOutcome, { ok: false }> = {
  ok: false,
  appError: new AppError('UNAUTHORIZED', 'Coordinator authentication required'),
  reason: 'missing_authorization',
  challenge: 'invalid_token',
};

const FORBIDDEN: Extract<McpAuthOutcome, { ok: false }> = {
  ok: false,
  appError: new AppError('FORBIDDEN', 'Coordinator binding cannot be used'),
  reason: 'coordinator_forbidden',
  challenge: null,
};

describe('/mcp/coordinator routing', () => {
  test('rejects non-POST requests with 405 and Allow: POST', async () => {
    const { app } = makeApp();
    for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
      const response = await app.request('/mcp/coordinator', { method });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
  });

  test('returns 401 for a missing token', async () => {
    const { app } = makeApp(MISSING);
    const response = await app.request('/mcp/coordinator', { method: 'POST' });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('invalid_token');
  });

  test('returns 403 for a valid token whose binding is unusable', async () => {
    const { app } = makeApp(FORBIDDEN);
    const response = await app.request('/mcp/coordinator', {
      method: 'POST',
      headers: { authorization: 'Bearer wbc1.token' },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('www-authenticate')).toBeNull();
  });

  test('delegates an authorized request to the shared MCP service', async () => {
    const { app } = makeApp();
    const response = await app.request('/mcp/coordinator', {
      method: 'POST',
      headers: { authorization: 'Bearer wbc1.token', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ handled: true });
  });

  test('fails closed when the coordinator runtime is not composed', async () => {
    const { app } = makeApp(undefined, false);
    const response = await app.request('/mcp/coordinator', {
      method: 'POST',
      headers: { authorization: 'Bearer wbc1.token' },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: 'UNAVAILABLE', message: 'Coordinator MCP is not configured' },
    });
  });
});
