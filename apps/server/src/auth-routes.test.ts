import { describe, expect, test } from 'bun:test';
import { AppError } from '@webots/contracts';
import { createLogger } from '@webots/kernel';
import { createApp } from './app.ts';
import type {
  AuthService,
  MeResponse,
  ProjectSummary,
} from './auth/types.ts';
import { loadConfig } from './config.ts';

const CONFIG = loadConfig({
  DATABASE_URL: 'postgres://webots_app:secret@postgres:5432/webots',
  LOGTO_ISSUER: 'http://127.0.0.1:18081',
  LOGTO_CLIENT_ID: 'client-id',
  LOGTO_CLIENT_SECRET: 'client-secret',
  SESSION_SECRET: 'session-secret-0123456789abcdef0123456789abcdef',
});

const ME: MeResponse = {
  user: { id: 'user-1', displayName: 'Demo User', avatarUrl: null },
  organization: { id: 'org_a', name: 'Demo Org', roles: ['Owner'] },
  organizations: [{ id: 'org_a', name: 'Demo Org', roles: ['Owner'] }],
  scopes: ['network:read', 'task:read'],
};

const PROJECTS: ProjectSummary[] = [
  {
    id: 'project-1',
    name: 'Demo project',
    description: null,
    status: 'active',
    role: 'owner',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

function makeApp() {
  const lines: string[] = [];
  const auth = {
    startLogin: async () => ({
      url: 'http://127.0.0.1:18081/oidc/auth?state=test',
      cookieValue: 'signed-login-state',
      cookieMaxAge: 600,
    }),
    completeLogin: async () => {
      throw new AppError('FORBIDDEN', 'Login state is invalid or expired');
    },
    logout: async () => 'http://127.0.0.1:18081/oidc/session/end',
    getMe: async (sessionId: string) => (sessionId === 'session-1' ? ME : null),
    listProjects: async (sessionId: string) => {
      if (sessionId !== 'session-1') throw new AppError('UNAUTHORIZED', 'Authentication required');
      return PROJECTS;
    },
    switchOrganization: async (sessionId: string, organizationId: string) => {
      if (sessionId !== 'session-1') throw new AppError('UNAUTHORIZED', 'Authentication required');
      if (organizationId !== 'org_a') {
        throw new AppError('FORBIDDEN', 'Organization membership required');
      }
      return ME;
    },
  } satisfies AuthService;

  const app = createApp({
    config: CONFIG,
    auth,
    webDistDir: null,
    logger: createLogger({ service: 'webots-server', sink: (line) => lines.push(line) }),
    now: () => 1_700_000_000_000,
  });
  return { app, lines };
}

const SESSION_COOKIE = 'webots_session=session-1; webots_csrf=csrf-token';

describe('BFF auth routes', () => {
  test('starts login with HttpOnly state cookie and redirect', async () => {
    const { app } = makeApp();
    const response = await app.request('/auth/login?return_to=/projects');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toContain('/oidc/auth');
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('webots_login=signed-login-state');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
  });

  test('callback failure redirects without leaking provider details', async () => {
    const { app } = makeApp();
    const response = await app.request('/auth/callback?code=code&state=state', {
      headers: { cookie: 'webots_login=signed-login-state' },
    });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/?auth_error=forbidden');
  });

  test('logout clears cookies and redirects to Logto end session', async () => {
    const { app } = makeApp();
    const response = await app.request('/auth/logout', {
      headers: { cookie: SESSION_COOKIE },
    });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toContain('/oidc/session/end');
    const cookies = response.headers.getSetCookie().join(';');
    expect(cookies).toContain('webots_session=');
    expect(cookies).toContain('webots_csrf=');
  });
});

describe('BFF API routes', () => {
  test('returns 401 without a session', async () => {
    const { app } = makeApp();
    const response = await app.request('/api/me');
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    });
  });

  test('returns the current user, organization and scopes', async () => {
    const { app } = makeApp();
    const response = await app.request('/api/me', {
      headers: { cookie: 'webots_session=session-1' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(ME);
    const cookies = response.headers.getSetCookie().join(';');
    expect(cookies).toContain('webots_csrf=');
    expect(cookies).not.toContain('HttpOnly');
  });

  test('lists projects for the active organization', async () => {
    const { app } = makeApp();
    const response = await app.request('/api/projects', {
      headers: { cookie: SESSION_COOKIE },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ organizationId: 'org_a', projects: PROJECTS });
  });

  test('rejects organization switch without CSRF token', async () => {
    const { app } = makeApp();
    const response = await app.request('/api/org/switch', {
      method: 'POST',
      headers: {
        cookie: SESSION_COOKIE,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ organizationId: 'org_a' }),
    });
    expect(response.status).toBe(403);
  });

  test('rejects organization switch from another origin', async () => {
    const { app } = makeApp();
    const response = await app.request('/api/org/switch', {
      method: 'POST',
      headers: {
        cookie: SESSION_COOKIE,
        'content-type': 'application/json',
        'x-csrf-token': 'csrf-token',
        origin: 'https://evil.example',
      },
      body: JSON.stringify({ organizationId: 'org_a' }),
    });
    expect(response.status).toBe(403);
  });

  test('switches a permitted organization and forbids an unknown one', async () => {
    const { app } = makeApp();
    const allowed = await app.request('/api/org/switch', {
      method: 'POST',
      headers: {
        cookie: SESSION_COOKIE,
        'content-type': 'application/json',
        'x-csrf-token': 'csrf-token',
        origin: 'http://127.0.0.1:18090',
      },
      body: JSON.stringify({ organizationId: 'org_a' }),
    });
    expect(allowed.status).toBe(200);

    const forbidden = await app.request('/api/org/switch', {
      method: 'POST',
      headers: {
        cookie: SESSION_COOKIE,
        'content-type': 'application/json',
        'x-csrf-token': 'csrf-token',
      },
      body: JSON.stringify({ organizationId: 'org_other' }),
    });
    expect(forbidden.status).toBe(403);
  });
});
