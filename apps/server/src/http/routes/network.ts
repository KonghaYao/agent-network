import { AppError } from '@webots/contracts';
import type { FileService } from '@webots/files';
import type { Logger } from '@webots/kernel';
import {
  NETWORK_LIMITS,
  type ContactRequestStatus,
  type DeliveryStatus,
  type EventStreamScope,
  type GroupHistoryPolicy,
  type GroupJoinPolicy,
  type GroupMemberPolicy,
  type InboxCategory,
  type MessageAttachmentInput,
  type MessageTargetInput,
  type MessageView,
  type NetworkPrincipal,
  type NetworkService,
  type RoomInvitationStatus,
  type RoomJoinRequestStatus,
  type StreamEventView,
  type StreamSyncInput,
  type WebStreamRead,
} from '@webots/network';
import type { Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { AuthConfig } from '../../config.ts';
import type { AuthService } from '../../auth/types.ts';
import type { McpAuthService } from '../../mcp/auth.ts';
import { resolveApiPrincipal } from '../principal.ts';
import type { AppEnv } from '../types.ts';
import { registerAnnotationRoutes } from './annotations.ts';

/** Test-only overrides; production timing comes from NETWORK_LIMITS. */
export interface WebStreamTiming {
  readonly pollIntervalMs?: number;
  readonly heartbeatMs?: number;
}

export interface NetworkRouteOptions {
  readonly config: AuthConfig;
  readonly auth: AuthService;
  readonly agentAuthenticator: McpAuthService | null;
  readonly network: NetworkService;
  readonly files: FileService | null;
  readonly logger: Logger;
  readonly webStreamTiming?: WebStreamTiming;
}

const READ_SCOPE = 'network:read';
const WRITE_SCOPE = 'network:write';

export function registerNetworkRoutes(
  app: Hono<AppEnv>,
  options: NetworkRouteOptions,
): void {
  const { config, auth, agentAuthenticator, network, files, logger } = options;

  app.use('/api/network/*', async (c, next) => {
    c.header('cache-control', 'no-store');
    const principal = await resolveApiPrincipal(c, {
      config,
      auth,
      agentAuthenticator,
      readScope: READ_SCOPE,
      writeScope: WRITE_SCOPE,
      logger,
      deniedLogEvent: 'network_agent_auth_denied',
    });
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

  const pollIntervalMs =
    options.webStreamTiming?.pollIntervalMs ?? NETWORK_LIMITS.webStreamPollIntervalMs;
  const heartbeatMs =
    options.webStreamTiming?.heartbeatMs ?? NETWORK_LIMITS.webStreamHeartbeatMs;
  let activeWebStreams = 0;

  /**
   * Human browser SSE. Auth and the first membership check happen before any
   * stream bytes are written, so unauthorized callers still get the normal
   * 401/403/404 JSON contract and cannot probe room existence through HTML.
   */
  const openWebStream = async (
    c: Context<AppEnv>,
    scope: EventStreamScope,
  ): Promise<Response> => {
    const principal = principalOf(c);
    if (principal.kind !== 'human') {
      throw new AppError('FORBIDDEN', 'Web streams require a human session');
    }
    if (activeWebStreams >= NETWORK_LIMITS.webStreamMaxConnections) {
      throw new AppError('LIMIT', 'Too many concurrent web streams');
    }

    const queryAfter = c.req.query('afterSeq');
    const lastEventId = c.req.header('last-event-id');
    const afterSeq = queryAfter ?? lastEventId ?? null;
    const initial = await network.streams.readWebStream(principal, scope, {
      ...(afterSeq === null ? {} : { afterSeq }),
    });

    activeWebStreams += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeWebStreams -= 1;
    };

    const response = streamSSE(c, async (stream) => {
      const stop = new AbortController();
      const abort = () => {
        stop.abort();
      };
      stream.onAbort(abort);
      const requestSignal = c.req.raw.signal;
      requestSignal.addEventListener('abort', abort, { once: true });

      const wait = (ms: number): Promise<void> =>
        new Promise((resolve) => {
          if (stop.signal.aborted) {
            resolve();
            return;
          }
          const finish = () => {
            clearTimeout(timer);
            stop.signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, ms);
          stop.signal.addEventListener('abort', finish, { once: true });
        });

      const writeEvents = async (
        events: readonly StreamEventView[],
        messages: readonly MessageView[],
      ): Promise<string> => {
        const messageById = new Map(messages.map((message) => [message.id, message]));
        let cursor = '';
        for (const event of events) {
          if (stop.signal.aborted) break;
          const message =
            event.type === 'room.message.created' && event.entityId !== null
              ? messageById.get(event.entityId)
              : undefined;
          await stream.writeSSE({
            event: event.type,
            id: event.seq,
            data: JSON.stringify(
              message === undefined ? event : { ...event, message },
            ),
          });
          cursor = event.seq;
        }
        return cursor;
      };

      const writeReset = async (reason: string, headSeq: string): Promise<void> => {
        await stream.writeSSE({
          event: 'reset',
          id: headSeq,
          data: JSON.stringify({ streamKey: initial.streamKey, reason, headSeq }),
        });
      };

      const readBatch = async (after: string): Promise<WebStreamRead | null> => {
        try {
          return await network.streams.readWebStream(principal, scope, {
            afterSeq: after,
          });
        } catch (error) {
          if (error instanceof AppError && error.code === 'NOT_FOUND') {
            // The stream is already authorized, so ending it is not a room
            // existence probe. The client refreshes membership and reconnects.
            await stream.writeSSE({
              event: 'membership',
              data: JSON.stringify({
                streamKey: initial.streamKey,
                membershipGeneration: null,
                headSeq: null,
                reason: 'access_lost',
              }),
            });
            return null;
          }
          logger.warn('network_web_stream_failed', {
            request_id: c.get('requestId'),
            stream_key: initial.streamKey,
            error_code: error instanceof AppError ? error.code : 'UNAVAILABLE',
          });
          await stream.writeSSE({
            event: 'error',
            data: JSON.stringify({ code: 'UNAVAILABLE', retryable: true }),
          });
          return null;
        }
      };

      try {
        let cursor =
          initial.reset === null && afterSeq !== null && afterSeq !== ''
            ? afterSeq
            : initial.headSeq;
        let lastWrite = Date.now();

        await stream.writeSSE({
          event: 'ready',
          id: cursor,
          data: JSON.stringify({
            streamKey: initial.streamKey,
            headSeq: initial.headSeq,
            readableFromSeq: initial.readableFromSeq,
            membershipGeneration: initial.membershipGeneration,
            afterSeq: cursor,
          }),
        });

        if (initial.reset !== null) {
          await writeReset(initial.reset.reason, initial.headSeq);
          return;
        }

        const baselineGeneration = initial.membershipGeneration;
        let batch: WebStreamRead | null = initial;

        while (!stop.signal.aborted && batch !== null) {
          if (batch.reset !== null) {
            await writeReset(batch.reset.reason, batch.headSeq);
            return;
          }
          if (batch.membershipGeneration !== baselineGeneration) {
            await stream.writeSSE({
              event: 'membership',
              data: JSON.stringify({
                streamKey: batch.streamKey,
                membershipGeneration: batch.membershipGeneration,
                headSeq: batch.headSeq,
              }),
            });
            return;
          }

          if (batch.events.length > 0) {
            const nextCursor = await writeEvents(batch.events, batch.messages);
            if (nextCursor !== '') cursor = nextCursor;
            lastWrite = Date.now();
            if (batch.hasMore) {
              batch = await readBatch(cursor);
              continue;
            }
          }

          await wait(pollIntervalMs);
          if (stop.signal.aborted) return;
          if (Date.now() - lastWrite >= heartbeatMs) {
            await stream.write(': ping\n\n');
            lastWrite = Date.now();
          }
          batch = await readBatch(cursor);
        }
      } finally {
        requestSignal.removeEventListener('abort', abort);
        release();
      }
    });

    // streamSSE defaults to no-cache; browsers and nginx need no-store and
    // buffering disabled for long-lived event streams.
    response.headers.set('cache-control', 'no-store');
    response.headers.set('x-accel-buffering', 'no');
    return response;
  };

  app.get('/api/network/streams/web/rooms/:roomId', async (c) =>
    openWebStream(c, { kind: 'room', roomId: c.req.param('roomId') }),
  );

  app.get('/api/network/streams/web/inbox', async (c) =>
    openWebStream(c, { kind: 'inbox' }),
  );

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

  app.post('/api/network/rooms/:roomId/attachments', async (c) => {
    const room = await network.rooms.getRoom(principalOf(c), c.req.param('roomId'));
    if (room.kind === 'meeting') throw new AppError('INVALID_ARGUMENT', '会议不支持附件');
    const service = requireFiles(files);
    const contentLength = c.req.header('content-length');
    if (contentLength !== undefined && Number(contentLength) > 18 * 1024 * 1024) {
      throw new AppError('INVALID_ARGUMENT', 'Attachment exceeds the 16 MiB limit', {
        httpStatus: 413,
      });
    }
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw new AppError('INVALID_ARGUMENT', 'Attachment upload must be multipart form data');
    }
    const file = form.get('file');
    if (!(file instanceof File)) {
      throw new AppError('INVALID_ARGUMENT', 'file is required');
    }
    if (file.size > 16 * 1024 * 1024) {
      throw new AppError('INVALID_ARGUMENT', 'Attachment exceeds the 16 MiB limit', {
        httpStatus: 413,
      });
    }
    const requestId = form.get('request_id');
    if (typeof requestId !== 'string') {
      throw new AppError('INVALID_ARGUMENT', 'request_id is required');
    }
    const attachment = await service.roomWorkspaces.upload(
      principalOf(c),
      c.req.param('roomId'),
      {
        requestId,
        fileName: file.name,
        mimeType: file.type,
        data: new Uint8Array(await file.arrayBuffer()),
      },
    );
    return c.json({ attachment }, 201);
  });

  app.get('/api/network/rooms/:roomId/attachments/:fileRefId', async (c) => {
    const service = requireFiles(files);
    return c.json(
      await service.roomWorkspaces.read(
        principalOf(c),
        c.req.param('roomId'),
        c.req.param('fileRefId'),
      ),
    );
  });

  app.get('/api/network/rooms/:roomId/attachments/:fileRefId/content', async (c) => {
    const service = requireFiles(files);
    const content = await service.roomWorkspaces.content(
      principalOf(c),
      c.req.param('roomId'),
      c.req.param('fileRefId'),
    );
    const inline = c.req.query('download') !== '1' && isInlineSafe(content.contentType);
    return new Response(new Uint8Array(content.data), {
      status: 200,
      headers: {
        'content-type': content.contentType,
        'content-length': String(content.data.byteLength),
        'content-disposition': contentDisposition(content.fileName, inline),
        'x-content-type-options': 'nosniff',
        // Chrome's built-in PDF viewer runs in its own sandbox; an extra
        // response sandbox prevents the viewer from loading at all.
        ...(content.contentType === 'application/pdf'
          ? {}
          : { 'content-security-policy': 'sandbox' }),
        'cache-control': 'private, no-store',
      },
    });
  });

  app.post('/api/network/rooms/:roomId/workspace/retry', async (c) => {
    const room = await network.rooms.getRoom(principalOf(c), c.req.param('roomId'));
    if (room.kind === 'meeting') throw new AppError('INVALID_ARGUMENT', '会议不支持附件');
    const service = requireFiles(files);
    const space = await service.roomWorkspaces.retry(
      principalOf(c),
      c.req.param('roomId'),
    );
    return c.json({ space });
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

  app.get('/api/network/contacts', async (c) => {
    const contacts = await network.contacts.listContacts(principalOf(c));
    return c.json({ contacts });
  });

  app.get('/api/network/contacts/search', async (c) => {
    const query = c.req.query('query');
    if (query === undefined) {
      throw new AppError('INVALID_ARGUMENT', 'query is required');
    }
    const page = await network.search.search(principalOf(c), {
      query,
      scopes: ['contacts'],
      ...(c.req.query('limit') === undefined
        ? {}
        : { limit: optionalNumber(c.req.query('limit')) }),
    });
    return c.json({ contacts: page.contacts, hasMore: page.hasMore });
  });

  app.delete('/api/network/contacts/:userId', async (c) => {
    const removed = await network.contacts.removeContact(
      principalOf(c),
      c.req.param('userId'),
    );
    return c.json({ removed });
  });

  app.get('/api/network/contact-requests', async (c) => {
    const direction = c.req.query('direction');
    if (direction !== undefined && direction !== 'incoming' && direction !== 'outgoing') {
      throw new AppError('INVALID_ARGUMENT', 'direction is invalid');
    }
    const status = enumQuery(c, 'status', CONTACT_REQUEST_STATUSES);
    const requests = await network.contacts.listRequests(principalOf(c), {
      ...(direction === undefined
        ? {}
        : { direction: direction as 'incoming' | 'outgoing' }),
      ...(status === undefined
        ? {}
        : { status: status as ContactRequestStatus }),
      ...(c.req.query('limit') === undefined
        ? {}
        : { limit: optionalNumber(c.req.query('limit')) }),
    });
    return c.json({ requests });
  });

  app.post('/api/network/contact-requests', async (c) => {
    const body = await readBody(c);
    const result = await network.contacts.sendRequest(principalOf(c), {
      targetUserId: requireStringField(body, 'targetUserId'),
      ...(body.message === undefined ? {} : { message: body.message as string | null }),
    });
    return c.json(result);
  });

  app.post('/api/network/contact-requests/:requestId/accept', async (c) => {
    const result = await network.contacts.acceptRequest(
      principalOf(c),
      c.req.param('requestId'),
    );
    return c.json(result);
  });

  app.post('/api/network/contact-requests/:requestId/decline', async (c) => {
    const result = await network.contacts.declineRequest(
      principalOf(c),
      c.req.param('requestId'),
    );
    return c.json(result);
  });

  app.post('/api/network/contact-requests/:requestId/cancel', async (c) => {
    const result = await network.contacts.cancelRequest(
      principalOf(c),
      c.req.param('requestId'),
    );
    return c.json(result);
  });

  app.get('/api/network/blocks', async (c) => {
    const blocks = await network.contacts.listBlocks(principalOf(c));
    return c.json({ blocks });
  });

  app.post('/api/network/blocks', async (c) => {
    const body = await readBody(c);
    const block = await network.contacts.block(principalOf(c), {
      userId: requireStringField(body, 'userId'),
      ...(body.reason === undefined ? {} : { reason: body.reason as string | null }),
    });
    return c.json({ block });
  });

  app.delete('/api/network/blocks/:userId', async (c) => {
    const removed = await network.contacts.unblock(
      principalOf(c),
      c.req.param('userId'),
    );
    return c.json({ removed });
  });

  app.post('/api/network/reports', async (c) => {
    const body = await readBody(c);
    const report = await network.contacts.report(principalOf(c), {
      targetUserId: requireStringField(body, 'targetUserId'),
      reason: requireStringField(body, 'reason'),
      ...(body.roomId === undefined ? {} : { roomId: body.roomId as string | null }),
      ...(body.messageId === undefined
        ? {}
        : { messageId: body.messageId as string | null }),
    });
    return c.json({ report });
  });

  app.get('/api/network/invitations', async (c) => {
    const status = enumQuery(c, 'status', INVITATION_STATUSES);
    const invitations = await network.invitations.listMine(
      principalOf(c),
      (status ?? 'pending') as RoomInvitationStatus,
    );
    return c.json({ invitations });
  });

  app.get('/api/network/rooms/:roomId/invitations', async (c) => {
    const status = enumQuery(c, 'status', INVITATION_STATUSES);
    const invitations = await network.invitations.listForRoom(
      principalOf(c),
      c.req.param('roomId'),
      (status ?? 'pending') as RoomInvitationStatus,
    );
    return c.json({ invitations });
  });

  app.post('/api/network/rooms/:roomId/invitations', async (c) => {
    const body = await readBody(c);
    const role = body.role;
    if (role !== undefined && role !== 'admin' && role !== 'member') {
      throw new AppError('INVALID_ARGUMENT', 'role must be admin or member');
    }
    const result = await network.invitations.invite(principalOf(c), c.req.param('roomId'), {
      inviteeUserId: requireStringField(body, 'inviteeUserId'),
      ...(role === undefined ? {} : { role }),
    });
    return c.json(result);
  });

  app.post('/api/network/invitations/:invitationId/accept', async (c) => {
    const room = await network.invitations.accept(
      principalOf(c),
      c.req.param('invitationId'),
    );
    return c.json({ room });
  });

  app.post('/api/network/invitations/:invitationId/decline', async (c) => {
    const invitation = await network.invitations.decline(
      principalOf(c),
      c.req.param('invitationId'),
    );
    return c.json({ invitation });
  });

  app.post('/api/network/invitations/:invitationId/cancel', async (c) => {
    const invitation = await network.invitations.cancel(
      principalOf(c),
      c.req.param('invitationId'),
    );
    return c.json({ invitation });
  });

  app.get('/api/network/rooms/:roomId/join-requests', async (c) => {
    const status = enumQuery(c, 'status', JOIN_REQUEST_STATUSES);
    const requests = await network.joinRequests.list(
      principalOf(c),
      c.req.param('roomId'),
      (status ?? 'pending') as RoomJoinRequestStatus,
    );
    return c.json({ requests });
  });

  app.post('/api/network/rooms/:roomId/join-requests', async (c) => {
    const body = await readOptionalBody(c);
    const result = await network.joinRequests.request(
      principalOf(c),
      c.req.param('roomId'),
      {
        ...(body.message === undefined ? {} : { message: body.message as string | null }),
      },
    );
    return c.json(result);
  });

  app.post('/api/network/rooms/:roomId/join-requests/:requestId/approve', async (c) => {
    const member = await network.joinRequests.approve(
      principalOf(c),
      c.req.param('roomId'),
      c.req.param('requestId'),
    );
    return c.json({ member });
  });

  app.post('/api/network/rooms/:roomId/join-requests/:requestId/reject', async (c) => {
    const request = await network.joinRequests.reject(
      principalOf(c),
      c.req.param('roomId'),
      c.req.param('requestId'),
    );
    return c.json({ request });
  });

  app.post('/api/network/rooms/:roomId/join-requests/:requestId/cancel', async (c) => {
    const request = await network.joinRequests.cancel(
      principalOf(c),
      c.req.param('roomId'),
      c.req.param('requestId'),
    );
    return c.json({ request });
  });

  app.patch('/api/network/rooms/:roomId/members/:userId', async (c) => {
    const body = await readBody(c);
    const role = requireStringField(body, 'role');
    if (role !== 'admin' && role !== 'member') {
      throw new AppError('INVALID_ARGUMENT', 'role must be admin or member');
    }
    const expectedRoleRevision = optionalStringField(body, 'expectedRoleRevision');
    const member = await network.governance.setMemberRole(
      principalOf(c),
      c.req.param('roomId'),
      c.req.param('userId'),
      role,
      expectedRoleRevision,
    );
    return c.json({ member });
  });

  app.patch('/api/network/rooms/:roomId/policies', async (c) => {
    const body = await readBody(c);
    const result = await network.governance.setPolicy(
      principalOf(c),
      c.req.param('roomId'),
      {
        ...(body.memberMessage === undefined
          ? {}
          : { memberMessage: memberPolicyField(body.memberMessage, 'memberMessage') }),
        ...(body.memberInvite === undefined
          ? {}
          : { memberInvite: memberPolicyField(body.memberInvite, 'memberInvite') }),
        ...(body.memberHistory === undefined
          ? {}
          : { memberHistory: historyPolicyField(body.memberHistory) }),
        ...(body.memberJoin === undefined
          ? {}
          : { memberJoin: joinPolicyField(body.memberJoin) }),
        ...(body.memberProfile === undefined
          ? {}
          : { memberProfile: memberPolicyField(body.memberProfile, 'memberProfile') }),
        ...(body.memberMentionAll === undefined
          ? {}
          : {
              memberMentionAll: memberPolicyField(
                body.memberMentionAll,
                'memberMentionAll',
              ),
            }),
        expectedPolicyRevision: requireStringField(body, 'expectedPolicyRevision'),
      },
    );
    return c.json(result);
  });

  app.patch('/api/network/rooms/:roomId/announcement', async (c) => {
    const body = await readBody(c);
    const result = await network.governance.setAnnouncement(
      principalOf(c),
      c.req.param('roomId'),
      {
        body: requireStringField(body, 'announcement'),
        expectedAnnouncementRevision: requireStringField(
          body,
          'expectedAnnouncementRevision',
        ),
      },
    );
    return c.json(result);
  });

  app.post('/api/network/rooms/:roomId/transfer', async (c) => {
    const body = await readBody(c);
    const result = await network.governance.transferOwnership(
      principalOf(c),
      c.req.param('roomId'),
      requireStringField(body, 'targetUserId'),
    );
    return c.json(result);
  });

  app.post('/api/network/rooms/:roomId/leave', async (c) => {
    const result = await network.governance.leave(
      principalOf(c),
      c.req.param('roomId'),
    );
    return c.json(result);
  });

  app.post('/api/network/rooms/:roomId/dissolve', async (c) => {
    const result = await network.governance.dissolve(
      principalOf(c),
      c.req.param('roomId'),
    );
    return c.json(result);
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
      ...(body.attachments === undefined
        ? {}
        : { attachments: body.attachments as readonly MessageAttachmentInput[] }),
    });
    return c.json(result);
  });

  app.get('/api/network/rooms/:roomId/messages/send-status', async (c) => {
    const clientMessageId = c.req.query('clientMessageId');
    if (clientMessageId === undefined || clientMessageId.trim() === '') {
      throw new AppError('INVALID_ARGUMENT', 'clientMessageId is required');
    }
    const status = await network.messages.getSendStatus(
      principalOf(c),
      c.req.param('roomId'),
      clientMessageId,
    );
    return c.json(status);
  });

  app.get('/api/network/rooms/:roomId/messages/search', async (c) => {
    const query = c.req.query('q') ?? c.req.query('query');
    if (query === undefined) {
      throw new AppError('INVALID_ARGUMENT', 'q is required');
    }
    const mode = enumQuery(c, 'mode', MESSAGE_SEARCH_MODES);
    const scope = enumQuery(c, 'scope', MESSAGE_SEARCH_SCOPES);
    const senderUserIds = senderQuery(c);
    const page = await network.messageSearch.search(
      principalOf(c),
      c.req.param('roomId'),
      {
        query,
        ...(mode === undefined ? {} : { mode }),
        ...(scope === undefined ? {} : { scope }),
        ...(c.req.query('from') === undefined ? {} : { from: c.req.query('from') }),
        ...(c.req.query('to') === undefined ? {} : { to: c.req.query('to') }),
        ...(senderUserIds.length === 0 ? {} : { senderUserIds }),
        ...(c.req.query('cursor') === undefined
          ? {}
          : { cursor: c.req.query('cursor') }),
        ...(c.req.query('limit') === undefined
          ? {}
          : { limit: optionalNumber(c.req.query('limit')) }),
      },
    );
    return c.json(page);
  });

  app.get('/api/network/rooms/:roomId/mention-suggestions', async (c) => {
    const suggestions = await network.mentionSuggestions.listForRoom(
      principalOf(c),
      c.req.param('roomId'),
      {
        ...(c.req.query('limit') === undefined
          ? {}
          : { limit: optionalNumber(c.req.query('limit')) }),
      },
    );
    return c.json({ suggestions });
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

  app.get('/api/network/rooms/:roomId/pins', async (c) => {
    const pins = await network.messages.listPins(
      principalOf(c),
      c.req.param('roomId'),
    );
    return c.json({ pins });
  });

  app.post('/api/network/messages/:messageId/pin', async (c) => {
    const result = await network.messages.pinMessage(
      principalOf(c),
      c.req.param('messageId'),
    );
    return c.json(result);
  });

  app.delete('/api/network/messages/:messageId/pin', async (c) => {
    const result = await network.messages.unpinMessage(
      principalOf(c),
      c.req.param('messageId'),
    );
    return c.json(result);
  });

  app.post('/api/network/messages/:messageId/recall', async (c) => {
    const body = await readOptionalBody(c);
    const message = await network.messages.recallMessage(
      principalOf(c),
      c.req.param('messageId'),
      {
        ...(body.reason === undefined ? {} : { reason: body.reason as string | null }),
      },
    );
    return c.json({ message });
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

  app.post('/api/network/deliveries/:deliveryId/report', async (c) => {
    const body = await readBody(c);
    const delivery = await network.deliveries.report(
      principalOf(c),
      c.req.param('deliveryId'),
      {
        ...progressInput(body),
        report: requireStringField(body, 'report'),
      },
    );
    return c.json({ delivery });
  });

  app.post('/api/network/deliveries/:deliveryId/cancel', async (c) => {
    const body = await readOptionalBody(c);
    const delivery = await network.deliveries.cancel(
      principalOf(c),
      c.req.param('deliveryId'),
      {
        ...(body.reason === undefined ? {} : { reason: body.reason as string | null }),
      },
    );
    return c.json({ delivery });
  });

  app.post('/api/network/deliveries/:deliveryId/retry', async (c) => {
    const body = await readBody(c);
    const attempt = body.attempt;
    if (typeof attempt !== 'number') {
      throw new AppError('INVALID_ARGUMENT', 'attempt is required');
    }
    const delivery = await network.deliveries.retry(
      principalOf(c),
      c.req.param('deliveryId'),
      {
        attempt,
        ...(body.claimId === undefined || body.claimId === null
          ? {}
          : { claimId: body.claimId as string }),
      },
    );
    return c.json({ delivery });
  });

  registerAnnotationRoutes(app, network);
}

function principalOf(c: Context<AppEnv>): NetworkPrincipal {
  return c.get('networkPrincipal');
}

const CONTACT_REQUEST_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'cancelled',
] as const;
const MESSAGE_SEARCH_MODES = ['exact', 'fuzzy'] as const;
const MESSAGE_SEARCH_SCOPES = ['room', 'all'] as const;
const INVITATION_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'cancelled',
  'expired',
] as const;
const JOIN_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'cancelled',
  'expired',
] as const;

function enumQuery<T extends string>(
  c: Context<AppEnv>,
  name: string,
  values: readonly T[],
): T | undefined {
  const value = c.req.query(name);
  if (value === undefined) return undefined;
  if (!(values as readonly string[]).includes(value)) {
    throw new AppError('INVALID_ARGUMENT', `${name} is invalid`);
  }
  return value as T;
}

/**
 * Sender filters accept `senderUserIds` and the shorter `sender` alias, both
 * repeated and/or comma separated: `senderUserIds=a,b&senderUserIds=c`.
 * Blank values are ignored so an empty selection means "every sender".
 */
function senderQuery(c: Context<AppEnv>): string[] {
  const raw = [
    ...(c.req.queries('senderUserIds') ?? []),
    ...(c.req.queries('sender') ?? []),
  ];
  return raw
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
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

function optionalStringField(
  body: Record<string, unknown>,
  field: string,
): string | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a string`);
  }
  return value;
}

function memberPolicyField(value: unknown, field: string): GroupMemberPolicy {
  if (value !== 'members' && value !== 'owner_admin') {
    throw new AppError('INVALID_ARGUMENT', `${field} must be members or owner_admin`);
  }
  return value;
}

function historyPolicyField(value: unknown): GroupHistoryPolicy {
  if (value !== 'from_join' && value !== 'full') {
    throw new AppError('INVALID_ARGUMENT', 'memberHistory must be from_join or full');
  }
  return value;
}

function joinPolicyField(value: unknown): GroupJoinPolicy {
  if (value !== 'open' && value !== 'approval') {
    throw new AppError('INVALID_ARGUMENT', 'memberJoin must be open or approval');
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

function requireFiles(files: FileService | null): FileService {
  if (files === null) {
    throw new AppError('UNAVAILABLE', 'File service is not configured');
  }
  return files;
}

function contentDisposition(fileName: string, inline: boolean): string {
  const fallback =
    fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_').slice(0, 180) ||
    'attachment';
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** HTML/SVG and unknown types are download-only; the CSP sandbox is defense in depth. */
function isInlineSafe(contentType: string): boolean {
  const mime = contentType.toLowerCase();
  return (
    (mime.startsWith('image/') && mime !== 'image/svg+xml') ||
    mime === 'application/pdf' ||
    mime === 'text/plain'
  );
}
