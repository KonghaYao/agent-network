import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createDb, runMigrations } from '@webots/db';
import { createNetworkService } from './index.ts';
import {
  buildTestApp,
  createGroup,
  ORG_ID,
  principal,
  seedFixture,
  sendLegacyHumanDelivery,
  sendTo,
  type DatabaseHandle,
} from './network.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_network_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

let handle: DatabaseHandle | undefined;

const TIMING = { pollIntervalMs: 40, heartbeatMs: 160 } as const;

interface SseFrame {
  readonly event: string;
  readonly id: string | null;
  readonly data: string;
  readonly comment: boolean;
}

interface SseReader {
  readonly response: Response;
  readUntil: (predicate: (frame: SseFrame) => boolean) => Promise<SseFrame>;
  expectNoFrame: (ms: number) => Promise<void>;
  close: () => Promise<void>;
}

function parseFrame(raw: string): SseFrame {
  let event = 'message';
  let id: string | null = null;
  const data: string[] = [];
  let comment = false;
  for (const line of raw.split('\n')) {
    if (line.startsWith(':')) {
      comment = true;
      continue;
    }
    if (line.startsWith('event:')) event = line.slice('event:'.length).trim();
    else if (line.startsWith('id:')) id = line.slice('id:'.length).trim();
    else if (line.startsWith('data:')) data.push(line.slice('data:'.length).trimStart());
  }
  return { event, id, data: data.join('\n'), comment };
}

function sseReader(
  response: Response,
  abort: () => void,
): SseReader {
  const body = response.body;
  if (body === null) throw new Error('stream response has no body');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const queue: SseFrame[] = [];
  const waiters: ((frame: SseFrame | null) => void)[] = [];
  let ended = false;

  const dispatch = (frame: SseFrame | null) => {
    const waiter = waiters.shift();
    if (waiter !== undefined) waiter(frame);
    else if (frame !== null) queue.push(frame);
  };

  const pump = async () => {
    let buffer = '';
    while (!ended) {
      const chunk = await reader.read().catch(() => ({ done: true as const, value: undefined }));
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      while (true) {
        const split = buffer.indexOf('\n\n');
        if (split < 0) break;
        const raw = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        if (raw.trim() === '') continue;
        dispatch(parseFrame(raw));
      }
    }
    ended = true;
    while (waiters.length > 0) {
      const waiter = waiters.shift();
      waiter?.(null);
    }
  };
  void pump();

  const nextFrame = (timeoutMs = 250): Promise<SseFrame | null> =>
    new Promise((resolve) => {
      const queued = queue.shift();
      if (queued !== undefined) {
        resolve(queued);
        return;
      }
      if (ended) {
        resolve(null);
        return;
      }
      let settled = false;
      const waiter = (frame: SseFrame | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(frame);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        resolve(null);
      }, timeoutMs);
      waiters.push(waiter);
    });

  const readUntil = async (predicate: (frame: SseFrame) => boolean): Promise<SseFrame> => {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const frame = await nextFrame();
      if (frame !== null && predicate(frame)) return frame;
    }
    throw new Error('timed out waiting for stream frame');
  };

  const expectNoFrame = async (ms: number): Promise<void> => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const frame = await nextFrame(Math.min(100, deadline - Date.now()));
      if (frame !== null && frame.event !== 'ready' && !frame.comment) {
        throw new Error(`unexpected stream event: ${frame.event}`);
      }
    }
  };

  return {
    response,
    readUntil,
    expectNoFrame,
    close: async () => {
      abort();
      const deadline = Date.now() + 1_000;
      while (!ended && Date.now() < deadline) {
        // Wait for the server loop to observe the abort and release its
        // transaction before the next test truncates tables.
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await reader.cancel().catch(() => undefined);
    },
  };
}

async function openStream(
  app: ReturnType<typeof buildTestApp>,
  path: string,
  sessionId?: string,
  headers: Record<string, string> = {},
): Promise<SseReader> {
  const controller = new AbortController();
  const response = await app.request(path, {
    headers: {
      ...(sessionId === undefined ? {} : { cookie: `webots_session=${sessionId}; webots_csrf=test` }),
      ...headers,
    },
    signal: controller.signal,
  });
  return sseReader(response, () => {
    controller.abort();
  });
}

async function issueSession(
  db: DatabaseHandle['db'],
  userId: string,
): Promise<string> {
  const sessionId = crypto.randomUUID();
  await db`
    insert into web_sessions (
      id, user_id, active_organization_id, refresh_token_enc,
      scopes, last_seen_at, expires_at
    ) values (
      ${sessionId}, ${userId}, ${ORG_ID}, decode('00', 'hex'),
      array['network:read', 'network:write'], now(), now() + interval '1 hour'
    )
  `;
  return sessionId;
}

describeDb('web SSE streams (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_DATABASE_URL is required');
    const bootstrap = createDb(TEST_URL, { max: 1, searchPath: 'public' });
    try {
      const rows = (await bootstrap`select current_database() as name`) as unknown as {
        name: string;
      }[];
      if (rows[0]?.name !== 'webots_network_test') {
        throw new Error('refusing to reset a database other than webots_network_test');
      }
      await bootstrap.unsafe('drop schema if exists webots cascade');
      await bootstrap.unsafe('create schema webots');
    } finally {
      await bootstrap.end({ timeout: 2 });
    }

    const db = createDb(TEST_URL, { max: 10 });
    await runMigrations(db);
    handle = { db, network: createNetworkService(db) };
  });

  afterAll(async () => {
    await handle?.db.end({ timeout: 4 });
  });

  beforeEach(async () => {
    await requireHandle().db.unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('unauthenticated and non-member calls keep the JSON auth contract', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network, { webStreamTiming: TIMING });
    const room = await createGroup(handle!, fixture.human2, [fixture.agentA]);

    const anonymous = await app.request('/api/network/streams/web/inbox');
    expect(anonymous.status).toBe(401);

    const nonMember = await app.request(`/api/network/streams/web/rooms/${room.id}`, {
      headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` },
    });
    expect(nonMember.status).toBe(404);
    expect(nonMember.headers.get('content-type')).toContain('application/json');
    expect(await nonMember.text()).not.toContain(room.id);
  });

  test('ready then event frames carry seq ids, SSE headers and merged payloads', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network, { webStreamTiming: TIMING });
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const stream = await openStream(
      app,
      `/api/network/streams/web/rooms/${room.id}`,
      fixture.sessionId,
    );

    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get('content-type')).toContain('text/event-stream');
    expect(stream.response.headers.get('cache-control')).toBe('no-store');
    expect(stream.response.headers.get('x-accel-buffering')).toBe('no');

    const ready = await stream.readUntil((frame) => frame.event === 'ready');
    const readyBody = JSON.parse(ready.data) as {
      streamKey: string;
      headSeq: string;
      membershipGeneration: string;
      readableFromSeq: string;
    };
    expect(readyBody.streamKey).toBe(`room:${room.id}`);
    expect(readyBody.headSeq).toBe(ready.id ?? '');
    expect(readyBody.readableFromSeq).toMatch(/^\d+$/);

    const sent = await sendTo(handle!, room.id, fixture.human2, fixture.human1, {
      clientMessageId: 'sse-normal',
      body: 'hello over sse',
    });
    const created = await stream.readUntil(
      (frame) => frame.event === 'room.message.created',
    );
    const payload = JSON.parse(created.data) as {
      seq: string;
      payload: { messageId: string; roomSeq: string };
      message?: { id: string; body: string; senderDisplayName: string };
    };
    expect(created.id).toBe(payload.seq);
    expect(BigInt(payload.seq)).toBeGreaterThan(BigInt(readyBody.headSeq));
    expect(payload.payload.messageId).toBe(sent.message.id);
    expect(payload.message?.id).toBe(sent.message.id);
    expect(payload.message?.body).toBe('hello over sse');
    expect(payload.message?.senderDisplayName).toBe('Human Two');
    await stream.close();
  });

  test('afterSeq and Last-Event-ID resume without replaying consumed events', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network, { webStreamTiming: TIMING });
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const first = await sendTo(handle!, room.id, fixture.human2, fixture.human1, {
      clientMessageId: 'sse-resume-1',
    });

    const resumable = await openStream(
      app,
      `/api/network/streams/web/rooms/${room.id}?afterSeq=0`,
      fixture.sessionId,
    );
    const replayed = await resumable.readUntil(
      (frame) => frame.event === 'room.message.created',
    );
    const replayPayload = JSON.parse(replayed.data) as {
      payload: { messageId: string };
    };
    expect(replayPayload.payload.messageId).toBe(first.message.id);
    await resumable.close();

    const resumed = await openStream(
      app,
      `/api/network/streams/web/rooms/${room.id}`,
      fixture.sessionId,
      { 'last-event-id': replayed.id ?? '0' },
    );
    const ready = await resumed.readUntil((frame) => frame.event === 'ready');
    expect(ready.id).toBe(replayed.id ?? '');
    await resumed.expectNoFrame(200);

    const second = await sendTo(handle!, room.id, fixture.human2, fixture.human1, {
      clientMessageId: 'sse-resume-2',
    });
    const next = await resumed.readUntil(
      (frame) => frame.event === 'room.message.created',
    );
    const nextPayload = JSON.parse(next.data) as {
      seq: string;
      payload: { messageId: string };
    };
    expect(nextPayload.payload.messageId).toBe(second.message.id);
    if (replayed.id !== null) {
      expect(BigInt(nextPayload.seq)).toBeGreaterThan(BigInt(replayed.id));
    }
    await resumed.close();
  });

  test('out-of-range cursors emit reset and close the stream', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network, { webStreamTiming: TIMING });
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const stream = await openStream(
      app,
      `/api/network/streams/web/rooms/${room.id}?afterSeq=999999`,
      fixture.sessionId,
    );

    await stream.readUntil((frame) => frame.event === 'ready');
    const reset = await stream.readUntil((frame) => frame.event === 'reset');
    expect(JSON.parse(reset.data)).toMatchObject({
      streamKey: `room:${room.id}`,
      reason: 'cursor_ahead_of_watermark',
    });
    await stream.close();
  });

  test('emits a 15s-style heartbeat comment while idle', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network, { webStreamTiming: TIMING });
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const stream = await openStream(
      app,
      `/api/network/streams/web/rooms/${room.id}`,
      fixture.sessionId,
    );

    await stream.readUntil((frame) => frame.event === 'ready');
    await stream.readUntil((frame) => frame.comment);
    await stream.close();
  });

  test('membership generation changes emit membership and end the stream', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network, { webStreamTiming: TIMING });
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const stream = await openStream(
      app,
      `/api/network/streams/web/rooms/${room.id}`,
      fixture.sessionId,
    );
    const ready = await stream.readUntil((frame) => frame.event === 'ready');
    const before = JSON.parse(ready.data) as { membershipGeneration: string };

    await db`
      update room_memberships
      set generation = generation + 1
      where room_id = ${room.id} and user_id = ${fixture.human1}
    `;
    const membership = await stream.readUntil(
      (frame) => frame.event === 'membership',
    );
    const body = JSON.parse(membership.data) as {
      streamKey: string;
      membershipGeneration: string;
    };
    expect(body.streamKey).toBe(`room:${room.id}`);
    expect(body.membershipGeneration).not.toBe(before.membershipGeneration);
    await stream.close();
  });

  test('removing the subscriber ends the stream without leaking room data', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network, { webStreamTiming: TIMING });
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const sessionId = await issueSession(db, fixture.human2);
    const stream = await openStream(
      app,
      `/api/network/streams/web/rooms/${room.id}`,
      sessionId,
    );
    await stream.readUntil((frame) => frame.event === 'ready');

    await network.rooms.removeMember(principal(fixture.human1), room.id, fixture.human2);
    const membership = await stream.readUntil(
      (frame) => frame.event === 'membership',
    );
    expect(JSON.parse(membership.data)).toMatchObject({ reason: 'access_lost' });
    await stream.close();
  });

  test('inbox streams are derived from the caller and never cross owners', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network, { webStreamTiming: TIMING });
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const human2Session = await issueSession(db, fixture.human2);

    const human1 = await openStream(
      app,
      '/api/network/streams/web/inbox',
      fixture.sessionId,
    );
    const human2 = await openStream(
      app,
      '/api/network/streams/web/inbox',
      human2Session,
    );
    const ready1 = await human1.readUntil((frame) => frame.event === 'ready');
    const ready2 = await human2.readUntil((frame) => frame.event === 'ready');
    expect(JSON.parse(ready1.data)).toMatchObject({
      streamKey: `inbox:${fixture.human1}`,
    });
    expect(JSON.parse(ready2.data)).toMatchObject({
      streamKey: `inbox:${fixture.human2}`,
    });

    await sendLegacyHumanDelivery(handle!, room.id, fixture.human1, fixture.human2, {
      clientMessageId: 'sse-inbox-owner',
      body: 'for human two',
    });
    const delivered = await human2.readUntil(
      (frame) => frame.event === 'delivery.created',
    );
    const payload = JSON.parse(delivered.data) as {
      streamKey: string;
      payload: { roomId: string };
    };
    expect(payload.streamKey).toBe(`inbox:${fixture.human2}`);
    expect(payload.payload.roomId).toBe(room.id);
    await human1.expectNoFrame(300);
    await human1.close();
    await human2.close();
  });
});

function requireHandle(): DatabaseHandle {
  if (handle === undefined) throw new Error('database handle is not initialized');
  return handle;
}
