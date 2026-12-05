import { AppError } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type {
  DeliveryStatus,
  InboxCategory,
  MessageTargetInput,
  NetworkPrincipal,
  NetworkService,
  StreamSyncInput,
} from '@webots/network';
import type { Context, Hono } from 'hono';
import type { AuthConfig } from '../../config.ts';
import type { AuthService } from '../../auth/types.ts';
import { requireCsrf, readSessionId } from '../../auth/cookies.ts';
import type { McpAuthService } from '../../mcp/auth.ts';
import type { AppEnv } from '../types.ts';

export interface NetworkRouteOptions {
  readonly config: AuthConfig;
  readonly auth: AuthService;
  readonly agentAuthenticator: McpAuthService | null;
  readonly network: NetworkService;
  readonly logger: Logger;
}

const READ_SCOPE = 'network:read';
const WRITE_SCOPE = 'network:write';

export function registerNetworkRoutes(
  app: Hono<AppEnv>,
  options: NetworkRouteOptions,
): void {
  const { config, auth, agentAuthenticator, network, logger } = options;

  app.use('/api/network/*', async (c, next) => {
    c.header('cache-control', 'no-store');
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
    const authorization = c.req.header('authorization');
    let principal: NetworkPrincipal;

    if (authorization !== undefined) {
      if (agentAuthenticator === null) {
        throw new AppError('UNAUTHORIZED', 'Agent authentication is not configured');
      }
      const outcome = await agentAuthenticator.authenticate(authorization);
      if (!outcome.ok) {
        logger.warn('network_agent_auth_denied', {
          request_id: c.get('requestId'),
          reason: outcome.reason,
        });
        throw outcome.appError;
      }
      principal = {
        userId: outcome.principal.userId,
        organizationId: outcome.principal.organization.id,
        kind: 'agent',
        scopes: outcome.principal.scopes,
      };
    } else {
      const sessionId = readSessionId(c);
      const me = sessionId === undefined ? null : await auth.getMe(sessionId);
      if (me === null) {
        throw new AppError('UNAUTHORIZED', 'Authentication required');
      }
      if (me.organization === null) {
        throw new AppError('FORBIDDEN', 'An active organization is required');
      }
      if (mutating) requireCsrf(c, config);
      principal = {
        userId: me.user.id,
        organizationId: me.organization.id,
        kind: 'human',
        scopes: me.scopes,
      };
    }

    requireScope(principal, mutating ? WRITE_SCOPE : READ_SCOPE);
    c.set('networkPrincipal', principal);
    await next();
  });

  app.get('/api/network/rooms', async (c) => {
    const rooms = await network.rooms.listRooms(principalOf(c), {
      limit: optionalNumber(c.req.query('limit')),
    });
    return c.json({ rooms });
  });

  app.post('/api/network/devices/pairing-codes', async (c) => {
    const body = await readBody(c);
    const pairing = await network.devices.createPairingCode(principalOf(c), {
      deviceName: requireStringField(body, 'deviceName'),
      ...(body.ttlSeconds === undefined
        ? {}
        : { ttlSeconds: body.ttlSeconds as number }),
    });
    return c.json({ pairing });
  });

  // The pairing code travels in the body, never the path, so request logs
  // cannot capture a one-time credential.
  app.post('/api/network/devices/pairing-codes/confirm', async (c) => {
    const body = await readBody(c);
    const result = await network.devices.confirmPairingCode(
      principalOf(c),
      requireStringField(body, 'code'),
      {
        ...(body.deviceName === undefined
          ? {}
          : { deviceName: body.deviceName as string | null }),
      },
    );
    return c.json(result);
  });

  app.post('/api/network/devices/pairing-codes/:pairingCodeId/cancel', async (c) => {
    await network.devices.cancelPairingCode(
      principalOf(c),
      c.req.param('pairingCodeId'),
    );
    return c.json({ ok: true });
  });

  app.get('/api/network/devices', async (c) => {
    const devices = await network.devices.listDevices(principalOf(c));
    return c.json({ devices });
  });

  app.get('/api/network/devices/:deviceId', async (c) => {
    const device = await network.devices.getDevice(
      principalOf(c),
      c.req.param('deviceId'),
    );
    return c.json({ device });
  });

  app.delete('/api/network/devices/:deviceId', async (c) => {
    const device = await network.devices.revokeDevice(
      principalOf(c),
      c.req.param('deviceId'),
    );
    return c.json({ device });
  });

  app.post('/api/network/devices/:deviceId/connections', async (c) => {
    const body = await readOptionalBody(c);
    const connection = await network.devices.openConnection(
      principalOf(c),
      c.req.param('deviceId'),
      {
        ...(body.bindingId === undefined
          ? {}
          : { bindingId: body.bindingId as string | null }),
      },
    );
    return c.json({ connection });
  });

  app.post('/api/network/connections/:connectionId/close', async (c) => {
    const connection = await network.devices.closeConnection(
      principalOf(c),
      c.req.param('connectionId'),
    );
    return c.json({ connection });
  });

  app.post('/api/network/connections/:connectionId/heartbeat', async (c) => {
    const connection = await network.devices.touchConnection(
      principalOf(c),
      c.req.param('connectionId'),
    );
    return c.json({ connection });
  });

  app.get('/api/network/streams/room/:roomId/events', async (c) => {
    const page = await network.streams.sync(
      principalOf(c),
      { kind: 'room', roomId: c.req.param('roomId') },
      streamInput(c),
    );
    return c.json(page);
  });

  app.get('/api/network/streams/inbox/events', async (c) => {
    const page = await network.streams.sync(
      principalOf(c),
      { kind: 'inbox' },
      streamInput(c),
    );
    return c.json(page);
  });

  app.get('/api/network/deliveries', async (c) => {
    const status = c.req.query('status');
    if (
      status !== undefined &&
      !['pending', 'claimed', 'completed', 'failed', 'cancelled'].includes(status)
    ) {
      throw new AppError('INVALID_ARGUMENT', 'status is invalid');
    }
    const deliveries = await network.deliveries.listDeliveries(principalOf(c), {
      ...(status === undefined ? {} : { status: status as DeliveryStatus }),
      ...(c.req.query('limit') === undefined
        ? {}
        : { limit: optionalNumber(c.req.query('limit')) }),
    });
    return c.json({ deliveries });
  });

  app.get('/api/network/deliveries/:deliveryId', async (c) => {
    const delivery = await network.deliveries.getDelivery(
      principalOf(c),
      c.req.param('deliveryId'),
    );
    return c.json({ delivery });
  });

  app.get('/api/network/rooms/:roomId/sent-deliveries', async (c) => {
    const deliveries = await network.deliveries.listSentInRoom(
      principalOf(c),
      c.req.param('roomId'),
      {
        ...(c.req.query('limit') === undefined
          ? {}
          : { limit: optionalNumber(c.req.query('limit')) }),
      },
    );
    return c.json({ deliveries });
  });

  app.post('/api/network/rooms/direct', async (c) => {
    const body = await readBody(c);
    const room = await network.rooms.createDirect(principalOf(c), {
      peerUserId: requireStringField(body, 'peerUserId'),
    });
    return c.json({ room });
  });

  app.post('/api/network/rooms/group', async (c) => {
    const body = await readBody(c);
    const members = body.memberUserIds;
    if (!Array.isArray(members)) {
      throw new AppError('INVALID_ARGUMENT', 'memberUserIds must be an array');
    }
    const room = await network.rooms.createGroup(principalOf(c), {
      memberUserIds: members.map((value, index) => {
        if (typeof value !== 'string') {
          throw new AppError('INVALID_ARGUMENT', `memberUserIds[${index}] must be a UUID`);
        }
        return value;
      }),
      ...(body.title === undefined ? {} : { title: body.title as string | null }),
    });
    return c.json({ room });
  });

  app.get('/api/network/rooms/:roomId', async (c) => {
    const room = await network.rooms.getRoom(principalOf(c), c.req.param('roomId'));
    return c.json({ room });
  });

  app.post('/api/network/rooms/:roomId/members', async (c) => {
    const body = await readBody(c);
    const member = await network.rooms.addMember(
      principalOf(c),
      c.req.param('roomId'),
      requireStringField(body, 'userId'),
    );
    return c.json({ member });
  });

  app.delete('/api/network/rooms/:roomId/members/:userId', async (c) => {
    await network.rooms.removeMember(
      principalOf(c),
      c.req.param('roomId'),
      c.req.param('userId'),
    );
    return c.json({ ok: true });
  });

  app.post('/api/network/rooms/:roomId/messages', async (c) => {
    const body = await readBody(c);
    const result = await network.messages.sendMessage(principalOf(c), c.req.param('roomId'), {
      ...(body.requestId === undefined ? {} : { requestId: body.requestId as string }),
      clientMessageId: requireStringField(body, 'clientMessageId'),
      ...(body.senderMembershipGeneration === undefined
        ? {}
        : { senderMembershipGeneration: body.senderMembershipGeneration as string | number }),
      ...(body.body === undefined ? {} : { body: body.body as string }),
      ...(body.bodyFormat === undefined
        ? {}
        : { bodyFormat: body.bodyFormat as 'markdown' | 'text' }),
      ...(body.replyToMessageId === undefined
        ? {}
        : { replyToMessageId: body.replyToMessageId as string | null }),
      ...(body.targets === undefined
        ? {}
        : { targets: body.targets as readonly MessageTargetInput[] }),
    });
    return c.json(result);
  });

  app.get('/api/network/rooms/:roomId/messages', async (c) => {
    const page = await network.messages.listMessages(
      principalOf(c),
      c.req.param('roomId'),
      {
        ...(c.req.query('beforeSeq') === undefined
          ? {}
          : { beforeSeq: c.req.query('beforeSeq') }),
        ...(c.req.query('afterSeq') === undefined
          ? {}
          : { afterSeq: c.req.query('afterSeq') }),
        ...(c.req.query('limit') === undefined
          ? {}
          : { limit: optionalNumber(c.req.query('limit')) }),
      },
    );
    return c.json(page);
  });

  app.post('/api/network/rooms/:roomId/read', async (c) => {
    const body = await readBody(c);
    const result = await network.messages.markRead(
      principalOf(c),
      c.req.param('roomId'),
      { lastReadSeq: requireStringOrNumberField(body, 'lastReadSeq') },
    );
    return c.json(result);
  });

  app.get('/api/network/inbox', async (c) => {
    const category = c.req.query('category');
    if (
      category !== undefined &&
      !['all', 'notification', 'pending', 'receipt'].includes(category)
    ) {
      throw new AppError('INVALID_ARGUMENT', 'category is invalid');
    }
    const page = await network.deliveries.listInbox(principalOf(c), {
      ...(category === undefined ? {} : { category: category as InboxCategory }),
      ...(c.req.query('afterSeq') === undefined
        ? {}
        : { afterSeq: c.req.query('afterSeq') }),
      ...(c.req.query('limit') === undefined
        ? {}
        : { limit: optionalNumber(c.req.query('limit')) }),
    });
    return c.json(page);
  });

  app.post('/api/network/deliveries/:deliveryId/claim', async (c) => {
    const body = await readOptionalBody(c);
    const delivery = await network.deliveries.claim(
      principalOf(c),
      c.req.param('deliveryId'),
      {
        ...(body.deviceId === undefined ? {} : { deviceId: body.deviceId as string | null }),
        ...(body.connectionId === undefined
          ? {}
          : { connectionId: body.connectionId as string | null }),
        ...(body.leaseSeconds === undefined
          ? {}
          : { leaseSeconds: body.leaseSeconds as number }),
      },
    );
    return c.json({ delivery });
  });

  app.post('/api/network/deliveries/:deliveryId/renew', async (c) => {
    const body = await readBody(c);
    const delivery = await network.deliveries.renew(
      principalOf(c),
      c.req.param('deliveryId'),
      progressInput(body),
    );
    return c.json({ delivery });
  });

  app.post('/api/network/deliveries/:deliveryId/finish', async (c) => {
    const body = await readBody(c);
    const delivery = await network.deliveries.finish(
      principalOf(c),
      c.req.param('deliveryId'),
      {
        ...progressInput(body),
        ...(body.report === undefined ? {} : { report: body.report as string | null }),
      },
    );
    return c.json({ delivery });
  });

  app.post('/api/network/deliveries/:deliveryId/fail', async (c) => {
    const body = await readBody(c);
    const delivery = await network.deliveries.fail(
      principalOf(c),
      c.req.param('deliveryId'),
      {
        ...progressInput(body),
        ...(body.reason === undefined ? {} : { reason: body.reason as string | null }),
      },
    );
    return c.json({ delivery });
  });

  app.post('/api/network/deliveries/:deliveryId/retry', async (c) => {
    const body = await readBody(c);
    const delivery = await network.deliveries.retry(
      principalOf(c),
      c.req.param('deliveryId'),
      progressInput(body),
    );
    return c.json({ delivery });
  });
}

function principalOf(c: Context<AppEnv>): NetworkPrincipal {
  return c.get('networkPrincipal');
}

function requireScope(principal: NetworkPrincipal, scope: string): void {
  if (!principal.scopes.includes(scope)) {
    throw new AppError('FORBIDDEN', `Missing required scope: ${scope}`);
  }
}

async function readBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'Request body must be JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('INVALID_ARGUMENT', 'Invalid request body');
  }
  return value as Record<string, unknown>;
}

async function readOptionalBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (text.trim() === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'Request body must be JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('INVALID_ARGUMENT', 'Invalid request body');
  }
  return value as Record<string, unknown>;
}

function requireStringField(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  }
  return value;
}

function requireStringOrNumberField(
  body: Record<string, unknown>,
  field: string,
): string | number {
  const value = body[field];
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  }
  return value;
}

function optionalNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new AppError('INVALID_ARGUMENT', 'limit must be an integer');
  }
  return Number(value);
}

function streamInput(c: Context<AppEnv>): StreamSyncInput {
  return {
    deviceId: requireQuery(c, 'deviceId'),
    connectionId: requireQuery(c, 'connectionId'),
    ...(c.req.query('cursor') === undefined ? {} : { cursor: c.req.query('cursor') }),
    ...(c.req.query('limit') === undefined
      ? {}
      : { limit: optionalNumber(c.req.query('limit')) }),
    ...(c.req.query('waitMs') === undefined
      ? {}
      : { waitMs: optionalNumber(c.req.query('waitMs')) }),
  };
}

function requireQuery(c: Context<AppEnv>, name: string): string {
  const value = c.req.query(name);
  if (value === undefined || value === '') {
    throw new AppError('INVALID_ARGUMENT', `${name} is required`);
  }
  return value;
}

function progressInput(body: Record<string, unknown>): {
  attempt: number;
  claimId: string;
  leaseSeconds?: number;
} {
  const attempt = body.attempt;
  if (typeof attempt !== 'number') {
    throw new AppError('INVALID_ARGUMENT', 'attempt is required');
  }
  return {
    attempt,
    claimId: requireStringField(body, 'claimId'),
    ...(body.leaseSeconds === undefined
      ? {}
      : { leaseSeconds: body.leaseSeconds as number }),
  };
}
