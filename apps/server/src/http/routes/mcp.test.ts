import { describe, expect, test } from 'bun:test';
import { AppError } from '@webots/contracts';
import { createLogger } from '@webots/kernel';
import { createApp } from '../../app.ts';
import { loadConfig } from '../../config.ts';
import type { McpAuthOutcome, McpAuthService } from '../../mcp/auth.ts';
import type { AgentPrincipal } from '../../mcp/agent-identity.ts';
import type { McpService } from '../../mcp/service.ts';

const PRINCIPAL: AgentPrincipal = {
  userId: '11111111-1111-4111-8111-111111111111',
  kind: 'agent',
  name: 'Agent A',
  organization: { id: 'org_demo', name: 'Demo' },
  roles: ['Agent'],
  scopes: ['network:read'],
  agentProfile: null,
  agentSession: null,
  device: null,
};

const AUTH_INFO = {
  token: 'token-not-logged',
  clientId: 'app-a',
  scopes: ['network:read'],
  expiresAt: 1_900_000_000,
  extra: { agentPrincipal: PRINCIPAL },
};

function makeApp(options: {
  readonly outcome?: McpAuthOutcome;
  readonly withMcp?: boolean;
  readonly withManual?: boolean;
  readonly onHandle?: (request: Request) => void;
} = {}) {
  const lines: string[] = [];
  const logger = createLogger({
    service: 'webots-server',
    sink: (line) => lines.push(line),
  });
  const authenticator: McpAuthService = {
    authenticate: async () =>
      options.outcome ?? { ok: true, authInfo: AUTH_INFO, principal: PRINCIPAL },
  };
  const service: McpService = {
    handle: async (request) => {
      options.onHandle?.(request);
      return Response.json({ handled: true });
    },
    close: async () => undefined,
  };
  const app = createApp({
    config: loadConfig({}),
    logger,
    webDistDir: null,
    ...(options.withMcp === false
      ? {}
      : { mcp: { authenticator, service } }),
    ...(options.withManual === true
      ? { manualMcp: { authenticator, service } }
      : {}),
  });
  return { app, lines };
}

const MISSING: Extract<McpAuthOutcome, { ok: false }> = {
  ok: false,
  appError: new AppError('UNAUTHORIZED', 'Authentication required'),
  reason: 'missing_authorization',
  challenge: 'invalid_token',
};

const FORBIDDEN: Extract<McpAuthOutcome, { ok: false }> = {
  ok: false,
  appError: new AppError('FORBIDDEN', 'Agent identity is not authorized'),
  reason: 'identity_revoked_binding',
  challenge: null,
};

describe('/mcp routing', () => {
  test('rejects non-POST requests with 405 and Allow: POST', async () => {
    const { app } = makeApp();
    for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
      const response = await app.request('/mcp', { method });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
      expect(response.headers.get('cache-control')).toBe('no-store');
      const body = (await response.json()) as { error: { code: string } };
      expect(body.error.code).toBe('INVALID_ARGUMENT');
    }
  });

  test('returns 401 with an invalid_token challenge when auth is missing', async () => {
    const { app } = makeApp({ outcome: MISSING });
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('invalid_token');
    expect(await response.json()).toMatchObject({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
    });
  });

  test('returns 403 for a revoked local identity without exposing internals', async () => {
    const { app } = makeApp({ outcome: FORBIDDEN });
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('www-authenticate')).toBeNull();
    expect(await response.json()).toMatchObject({
      error: { code: 'FORBIDDEN', message: 'Agent identity is not authorized' },
    });
  });

  test('passes the authenticated request to the MCP service', async () => {
    let handled = false;
    const { app } = makeApp({
      onHandle: () => {
        handled = true;
      },
    });
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ handled: true });
    expect(handled).toBe(true);
  });

  test('fails closed when MCP is not configured', async () => {
    const { app } = makeApp({ withMcp: false });
    const response = await app.request('/mcp', { method: 'POST', body: '{}' });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: 'UNAVAILABLE', message: 'MCP is not configured' },
    });
  });

  test('routes /mcp/manual to its own service and only allows POST', async () => {
    const seen: string[] = [];
    const { app } = makeApp({
      withManual: true,
      onHandle: (request) => seen.push(new URL(request.url).pathname),
    });
    const get = await app.request('/mcp/manual', { method: 'GET' });
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');

    const post = await app.request('/mcp/manual', {
      method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(post.status).toBe(200);
    expect(await post.json()).toEqual({ handled: true });
    expect(seen).toEqual(['/mcp/manual']);
  });

  test('fails closed when /mcp/manual is not configured', async () => {
    const { app } = makeApp({ withManual: false });
    const response = await app.request('/mcp/manual', { method: 'POST', body: '{}' });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: 'UNAVAILABLE', message: 'Manual delivery MCP is not configured' },
    });
  });
});
