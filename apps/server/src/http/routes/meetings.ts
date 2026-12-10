import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type { MeetingService } from '@webots/meetings';
import type { Context, Hono } from 'hono';
import type { AuthConfig } from '../../config.ts';
import type { AuthService } from '../../auth/types.ts';
import type { McpAuthService } from '../../mcp/auth.ts';
import { resolveApiPrincipal } from '../principal.ts';
import type { AppEnv } from '../types.ts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MeetingRouteOptions {
  readonly config: AuthConfig;
  readonly auth: AuthService;
  readonly agentAuthenticator: McpAuthService | null;
  readonly meetings: MeetingService;
  readonly logger: Logger;
}

export function registerMeetingRoutes(app: Hono<AppEnv>, options: MeetingRouteOptions): void {
  for (const path of ['/api/meetings', '/api/meetings/*']) {
    app.use(path, async (c, next) => {
      c.header('cache-control', 'no-store');
      const principal = await resolveApiPrincipal(c, {
        config: options.config,
        auth: options.auth,
        agentAuthenticator: options.agentAuthenticator,
        readScope: 'network:read',
        writeScope: 'network:write',
        logger: options.logger,
        deniedLogEvent: 'meeting_agent_auth_denied',
      });
      if (principal.kind !== 'human') throw new AppError('FORBIDDEN', 'Meeting management requires a human principal');
      c.set('principal', principal);
      await next();
    });
  }

  const requireParentRoomId = (c: Context<AppEnv>): string => requireUuid(c.req.query('parentRoomId'), 'parentRoomId');

  app.get('/api/meetings/eligible-agents', async (c) => {
    return c.json({ agents: await options.meetings.eligibleAgents(principalOf(c), requireParentRoomId(c)) });
  });

  app.post('/api/meetings', async (c) => {
    const body = await readBody(c);
    const result = await options.meetings.create(principalOf(c), {
      parentRoomId: requireUuid(body.parentRoomId, 'parentRoomId'),
      ...(body.title === undefined ? {} : { title: nullableString(body.title, 'title') }),
      participantUserIds:
        body.participantUserIds === undefined
          ? undefined
          : stringArray(body.participantUserIds, 'participantUserIds'),
      requestId: requireString(body.requestId, 'requestId'),
    });
    return c.json(result, result.replayed ? 200 : 201);
  });

  app.get('/api/meetings', async (c) => {
    const cursorRaw = c.req.query('cursor');
    let cursor: { startedAt: string; id: string } | null | undefined;
    if (cursorRaw !== undefined) {
      try {
        const decoded: unknown = JSON.parse(cursorRaw);
        if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) throw new Error();
        const value = decoded as Record<string, unknown>;
        cursor = { startedAt: requireString(value.startedAt, 'cursor.startedAt'), id: requireUuid(value.id, 'cursor.id') };
      } catch {
        throw new AppError('INVALID_ARGUMENT', 'cursor 无效');
      }
    }
    const limitRaw = c.req.query('limit');
    const limit = limitRaw === undefined ? undefined : parseInteger(limitRaw, 'limit');
    const status = optionalStatus(c.req.query('status'));
    return c.json(await options.meetings.list(principalOf(c), {
      parentRoomId: requireParentRoomId(c),
      ...(status === undefined ? {} : { status: status as 'active' | 'archived' | 'all' }),
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
    }));
  });

  app.get('/api/meetings/:meetingId', async (c) => {
    const meetingId = requireUuid(c.req.param('meetingId'), 'meetingId');
    return c.json({ meeting: await options.meetings.get(principalOf(c), meetingId) });
  });

  app.post('/api/meetings/:meetingId/end', async (c) => {
    const meetingId = requireUuid(c.req.param('meetingId'), 'meetingId');
    await readBody(c);
    const result = await options.meetings.end(principalOf(c), meetingId);
    if (!result.replayed) {
      void options.meetings.summary.runOnce().catch((error: unknown) => {
        options.logger.warn('meeting_summary_run_failed', {
          error_name: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }
    return c.json(result);
  });

  app.post('/api/meetings/:meetingId/participants', async (c) => {
    const meetingId = requireUuid(c.req.param('meetingId'), 'meetingId');
    const body = await readBody(c);
    const meeting = await options.meetings.addParticipant(principalOf(c), meetingId, requireString(body.userId, 'userId'));
    return c.json({ meeting });
  });

  app.delete('/api/meetings/:meetingId/participants/:userId', async (c) => {
    const meetingId = requireUuid(c.req.param('meetingId'), 'meetingId');
    const userId = requireUuid(c.req.param('userId'), 'userId');
    return c.json({ meeting: await options.meetings.removeParticipant(principalOf(c), meetingId, userId) });
  });

  app.post('/api/meetings/:meetingId/summary/retry', async (c) => {
    const meetingId = requireUuid(c.req.param('meetingId'), 'meetingId');
    await readBody(c);
    return c.json({ meeting: await options.meetings.summary.retry(principalOf(c), meetingId) });
  });
}

function principalOf(c: Context<AppEnv>): ActorPrincipal { return c.get('principal'); }
function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new AppError('INVALID_ARGUMENT', `${field} must be a UUID`);
  return value;
}
function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  return value;
}
function nullableString(value: unknown, field: string): string | null {
  if (value === null) return null;
  return requireString(value, field);
}
function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new AppError('INVALID_ARGUMENT', `${field} must be an array of strings`);
  return value;
}
function optionalStatus(value: string | undefined): 'active' | 'archived' | 'all' | undefined {
  if (value === undefined) return undefined;
  if (value !== 'active' && value !== 'archived' && value !== 'all') {
    throw new AppError('INVALID_ARGUMENT', 'status 无效');
  }
  return value;
}

function parseInteger(value: string, field: string): number {
  if (!/^\d+$/.test(value)) throw new AppError('INVALID_ARGUMENT', `${field} must be an integer`);
  return Number(value);
}
async function readBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  let body: unknown;
  try { body = await c.req.json(); } catch { throw new AppError('INVALID_ARGUMENT', 'Request body must be JSON'); }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new AppError('INVALID_ARGUMENT', 'Invalid request body');
  return body as Record<string, unknown>;
}
