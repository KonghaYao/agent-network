import { describe, expect, test } from 'bun:test';
import { AppError } from '@webots/contracts';
import { createLogger } from '@webots/kernel';
import type { MeetingService } from '@webots/meetings';
import type { NetworkService } from '@webots/network';
import { createApp } from '../../app.ts';
import type { AuthService } from '../../auth/types.ts';
import { loadConfig } from '../../config.ts';
import type { McpAuthService } from '../../mcp/auth.ts';

const CONFIG = loadConfig({
  DATABASE_URL: 'postgres://user:password@localhost/webots',
  LOGTO_ISSUER: 'http://localhost:18081',
  LOGTO_CLIENT_ID: 'test-client',
  LOGTO_CLIENT_SECRET: 'test-secret',
  SESSION_SECRET: 'session-secret-0123456789abcdef0123456789abcdef',
});
const ROOM_ID = '11111111-1111-4111-8111-111111111111';
const MEETING_ID = '22222222-2222-4222-8222-222222222222';

function makeApp(kind: 'human' | 'agent' = 'human', withMeetingNetwork = false) {
  const calls: string[] = [];
  const auth = {
    getMe: async (sessionId: string) => sessionId === 'session-1' ? {
      user: { id: 'user-1', displayName: 'Test', avatarUrl: null },
      organization: { id: 'org-1', name: 'Test', roles: ['Owner'] },
      organizations: [],
      scopes: ['network:read', 'network:write'],
    } : null,
  } as unknown as AuthService;
  const agentAuthenticator = {
    authenticate: async () => ({
      ok: true,
      principal: { userId: 'agent-1', organization: { id: 'org-1' }, scopes: ['network:read', 'network:write'] },
    }),
  } as unknown as McpAuthService;
  const meetings = {
    eligibleAgents: async (_principal: unknown, parentRoomId: string) => {
      calls.push(`eligible:${parentRoomId}`);
      return [{ userId: 'agent-2', displayName: 'Agent' }];
    },
    create: async (_principal: unknown, input: unknown) => {
      calls.push(`create:${JSON.stringify(input)}`);
      return { meeting: { id: MEETING_ID }, replayed: true };
    },
    list: async (_principal: unknown, input: { cursor?: unknown }) => {
      calls.push(`list:${JSON.stringify(input)}`);
      return { meetings: [], nextCursor: null, hasMore: false };
    },
    get: async (_principal: unknown, id: string) => { calls.push(`get:${id}`); return { id }; },
    end: async () => ({ meeting: { id: MEETING_ID }, replayed: true }),
    addParticipant: async () => ({ id: MEETING_ID }),
    removeParticipant: async () => ({ id: MEETING_ID }),
    summary: { retry: async () => ({ id: MEETING_ID }), runOnce: async () => ({ generated: 0, notified: 0 }) },
  } as unknown as MeetingService;
  const network = withMeetingNetwork ? ({
    rooms: {
      getRoom: async () => ({ kind: 'meeting' }),
    },
  } as unknown as NetworkService) : undefined;
  const app = createApp({
    config: CONFIG,
    auth,
    ...(network === undefined ? {} : { network }),
    webDistDir: null,
    logger: createLogger({ service: 'meeting-test', sink: () => undefined }),
    ...(kind === 'agent' ? { mcp: { authenticator: agentAuthenticator, service: { handle: async () => new Response(), close: async () => undefined } as never } } : {}),
    meetings,
  });
  return { app, calls };
}

const HUMAN_HEADERS = { cookie: 'webots_session=session-1; webots_csrf=csrf', 'x-csrf-token': 'csrf', 'content-type': 'application/json' };

describe('meeting HTTP routes', () => {
  test('authenticates and rejects agent principals on management endpoints', async () => {
    const { app } = makeApp('agent');
    const response = await app.request(`/api/meetings/${MEETING_ID}`, { headers: { authorization: 'Bearer test-token' } });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('FORBIDDEN');
  });

  test('registers eligible-agents before the meeting id route and validates UUIDs', async () => {
    const { app, calls } = makeApp();
    const eligible = await app.request(`/api/meetings/eligible-agents?parentRoomId=${ROOM_ID}`, { headers: HUMAN_HEADERS });
    expect(eligible.status).toBe(200);
    expect(calls).toEqual([`eligible:${ROOM_ID}`]);
    const invalid = await app.request('/api/meetings/not-a-uuid', { headers: HUMAN_HEADERS });
    expect(invalid.status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  test('passes JSON cursors through to the meeting list service', async () => {
    const { app, calls } = makeApp();
    const cursor = { startedAt: '2026-12-09T12:00:00.000Z', id: MEETING_ID };
    const response = await app.request(`/api/meetings?parentRoomId=${ROOM_ID}&cursor=${encodeURIComponent(JSON.stringify(cursor))}`, { headers: HUMAN_HEADERS });
    expect(response.status).toBe(200);
    expect(calls[0]).toContain(JSON.stringify({ parentRoomId: ROOM_ID, cursor }));
  });

  test('forwards create idempotency key and returns replay status', async () => {
    const { app, calls } = makeApp();
    const response = await app.request('/api/meetings', {
      method: 'POST', headers: HUMAN_HEADERS,
      body: JSON.stringify({ parentRoomId: ROOM_ID, participantUserIds: [], requestId: 'request-123' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ meeting: { id: MEETING_ID }, replayed: true });
    expect(calls[0]).toContain('"requestId":"request-123"');
  });

  test('returns archived end replay without changing status semantics', async () => {
    const { app } = makeApp();
    const response = await app.request(`/api/meetings/${MEETING_ID}/end`, {
      method: 'POST', headers: HUMAN_HEADERS, body: '{}',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ meeting: { id: MEETING_ID }, replayed: true });
  });

  test('rejects attachment and workspace retry for meeting rooms', async () => {
    const { app } = makeApp('human', true);
    for (const path of [
      `/api/network/rooms/${ROOM_ID}/attachments`,
      `/api/network/rooms/${ROOM_ID}/workspace/retry`,
    ]) {
      const response = await app.request(path, {
        method: 'POST', headers: HUMAN_HEADERS, body: path.endsWith('/attachments') ? '{}' : undefined,
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_ARGUMENT');
    }
  });

  test('returns unauthorized without a human session', async () => {
    const { app } = makeApp();
    const response = await app.request(`/api/meetings/${MEETING_ID}`);
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe('UNAUTHORIZED');
  });
});
