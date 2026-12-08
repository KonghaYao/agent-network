import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { AppError } from '@webots/contracts';
import { createDb, runMigrations } from '@webots/db';
import {
  NetworkClient,
  NetworkTransportError,
  emptyState,
  MemoryStateStore,
} from '@webots/sdk';
import { createNetworkService, type NetworkService } from './index.ts';
import {
  buildTestApp,
  createGroup,
  expectAppError,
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

interface DeviceHarness {
  readonly deviceId: string;
  readonly bindingId: string;
  readonly connectionId: string;
}

describeDb('devices, event sync and SDK (real PostgreSQL)', () => {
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
    const result = await runMigrations(db);
    expect(result.applied).toContain('0004_device_connections.sql');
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

  test('pairing codes are hashed, single-use, cancellable and expiring', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const user = principal(fixture.human1);

    const pairing = await network.devices.createPairingCode(user, {
      deviceName: 'Laptop',
      ttlSeconds: 60,
    });
    const rows = (await db`
      select code_hash, consumed_at, cancelled_at, expires_at
      from device_pairing_codes where id = ${pairing.id}
    `) as unknown as { code_hash: string; consumed_at: unknown; cancelled_at: unknown }[];
    expect(rows[0]?.code_hash).not.toBe(pairing.code);
    expect(rows[0]?.code_hash).toMatch(/^[0-9a-f]{64}$/);

    const confirmed = await network.devices.confirmPairingCode(user, pairing.code);
    expect(confirmed.device.status).toBe('active');
    expect(confirmed.binding.status).toBe('active');
    expect(confirmed.binding.connectionGeneration).toBe('0');
    await expectAppError(
      network.devices.confirmPairingCode(user, pairing.code),
      'CONFLICT',
    );

    const cancelled = await network.devices.createPairingCode(user, {
      deviceName: 'Cancelled',
    });
    await network.devices.cancelPairingCode(user, cancelled.id);
    await expectAppError(
      network.devices.confirmPairingCode(user, cancelled.code),
      'CONFLICT',
    );

    const expired = await network.devices.createPairingCode(user, {
      deviceName: 'Expired',
    });
    await db`
      update device_pairing_codes
      set expires_at = clock_timestamp() - interval '1 second'
      where id = ${expired.id}
    `;
    await expectAppError(
      network.devices.confirmPairingCode(user, expired.code),
      'CONFLICT',
    );

    const foreign = await network.devices.createPairingCode(user, {
      deviceName: 'Foreign',
    });
    await expectAppError(
      network.devices.confirmPairingCode(
        principal(fixture.agentA, 'agent'),
        foreign.code,
      ),
      'NOT_FOUND',
    );
    await expectAppError(
      network.devices.createPairingCode(user, { deviceName: 'x', ttlSeconds: 0 }),
      'INVALID_ARGUMENT',
    );
  });

  test('devices list bindings and recent connection activity', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const first = await pairDevice(network, fixture.agentA, 'agent', 'Worker A');
    const second = await network.devices.openConnection(
      principal(fixture.agentA, 'agent'),
      first.deviceId,
    );
    expect(Number(second.generation)).toBe(2);

    const devices = await network.devices.listDevices(principal(fixture.agentA, 'agent'));
    expect(devices).toHaveLength(1);
    expect(devices[0]?.name).toBe('Worker A');
    expect(devices[0]?.bindings).toHaveLength(1);
    expect(devices[0]?.activeConnectionCount).toBe(2);
    expect(devices[0]?.recentConnections.map((item) => item.generation)).toEqual([
      '2',
      '1',
    ]);
    expect(devices[0]?.lastSeenAt).not.toBeNull();

    await network.devices.closeConnection(
      principal(fixture.agentA, 'agent'),
      first.connectionId,
    );
    const afterClose = await network.devices.getDevice(
      principal(fixture.agentA, 'agent'),
      first.deviceId,
    );
    expect(afterClose.activeConnectionCount).toBe(1);
    expect(afterClose.recentConnections.find((item) => item.id === first.connectionId)
      ?.closedAt).not.toBeNull();
  });

  test('two devices of one user race for a claim; exactly one wins', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(handle!, fixture.human1, [fixture.agentA]);
    const sent = await sendTo(handle!, room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'race-claim',
    });
    const delivery = sent.deliveries[0]!;
    const first = await pairDevice(network, fixture.agentA, 'agent', 'Device A');
    const second = await pairDevice(network, fixture.agentA, 'agent', 'Device B');

    const results = await Promise.allSettled([
      network.deliveries.claim(principal(fixture.agentA, 'agent'), delivery.id, {
        deviceId: first.deviceId,
        connectionId: first.connectionId,
      }),
      network.deliveries.claim(principal(fixture.agentA, 'agent'), delivery.id, {
        deviceId: second.deviceId,
        connectionId: second.connectionId,
      }),
    ]);
    const fulfilled = results.filter((item) => item.status === 'fulfilled');
    const rejected = results.filter((item) => item.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = rejected[0] as PromiseRejectedResult;
    expect(reason.reason).toBeInstanceOf(AppError);
    expect((reason.reason as AppError).code).toBe('CLAIM_CONFLICT');

    const attempts = (await db`
      select count(*)::int as count from delivery_attempts where delivery_id = ${delivery.id}
    `) as unknown as { count: number }[];
    expect(attempts[0]?.count).toBe(1);
  });

  test('lease expiry allows takeover and the old device gets STALE_ATTEMPT', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(handle!, fixture.human1, [fixture.agentA]);
    const sent = await sendTo(handle!, room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'lease-takeover',
    });
    const delivery = sent.deliveries[0]!;
    const first = await pairDevice(network, fixture.agentA, 'agent', 'Device A');
    const second = await pairDevice(network, fixture.agentA, 'agent', 'Device B');

    const claimed = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      delivery.id,
      { deviceId: first.deviceId, connectionId: first.connectionId, leaseSeconds: 30 },
    );
    await expectAppError(
      network.deliveries.claim(principal(fixture.agentA, 'agent'), delivery.id, {
        deviceId: second.deviceId,
        connectionId: second.connectionId,
      }),
      'CLAIM_CONFLICT',
    );

    await db`
      update deliveries set lease_expires_at = clock_timestamp() - interval '1 second'
      where id = ${delivery.id}
    `;
    const taken = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      delivery.id,
      { deviceId: second.deviceId, connectionId: second.connectionId, leaseSeconds: 30 },
    );
    expect(taken.attempt).toBe(2);
    expect(taken.claimedByDeviceId).toBe(second.deviceId);

    await expectAppError(
      network.deliveries.renew(principal(fixture.agentA, 'agent'), delivery.id, {
        attempt: claimed.attempt,
        claimId: claimed.claimId!,
      }),
      'STALE_ATTEMPT',
    );
    await expectAppError(
      network.deliveries.finish(principal(fixture.agentA, 'agent'), delivery.id, {
        attempt: claimed.attempt,
        claimId: claimed.claimId!,
      }),
      'STALE_ATTEMPT',
    );
    const completed = await network.deliveries.finish(
      principal(fixture.agentA, 'agent'),
      delivery.id,
      { attempt: taken.attempt, claimId: taken.claimId! },
    );
    expect(completed.status).toBe('completed');
  });

  test('revoking one device releases its claim and the other device continues', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(handle!, fixture.human1, [fixture.agentA]);
    const sent = await sendTo(handle!, room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'device-revoke',
    });
    const delivery = sent.deliveries[0]!;
    const first = await pairDevice(network, fixture.agentA, 'agent', 'Device A');
    const second = await pairDevice(network, fixture.agentA, 'agent', 'Device B');
    const claimed = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      delivery.id,
      { deviceId: first.deviceId, connectionId: first.connectionId },
    );

    const revoked = await network.devices.revokeDevice(
      principal(fixture.agentA, 'agent'),
      first.deviceId,
    );
    expect(revoked.status).toBe('revoked');
    expect(revoked.bindings[0]?.status).toBe('revoked');
    expect(revoked.activeConnectionCount).toBe(0);

    const released = await network.deliveries.getDelivery(
      principal(fixture.agentA, 'agent'),
      delivery.id,
    );
    expect(released.status).toBe('pending');
    expect(released.claimId).toBeNull();
    expect(released.claimedByDeviceId).toBeNull();

    await expectAppError(
      network.streams.sync(
        principal(fixture.agentA, 'agent'),
        { kind: 'inbox' },
        { deviceId: first.deviceId, connectionId: first.connectionId },
      ),
      'UNAUTHORIZED',
    );

    const taken = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      delivery.id,
      { deviceId: second.deviceId, connectionId: second.connectionId },
    );
    expect(taken.attempt).toBe(2);
    await expectAppError(
      network.deliveries.finish(principal(fixture.agentA, 'agent'), delivery.id, {
        attempt: claimed.attempt,
        claimId: claimed.claimId!,
      }),
      'STALE_ATTEMPT',
    );
    const completed = await network.deliveries.finish(
      principal(fixture.agentA, 'agent'),
      delivery.id,
      { attempt: taken.attempt, claimId: taken.claimId! },
    );
    expect(completed.status).toBe('completed');

    const activity = (await db`
      select type from events
      where stream_key = ${`inbox:${fixture.agentA}`}
      order by stream_seq
    `) as unknown as { type: string }[];
    expect(activity.map((row) => row.type)).toEqual(
      expect.arrayContaining(['delivery.released', 'device.revoked']),
    );
    const pending = (await db`
      select pending_count from inbox_state where user_id = ${fixture.agentA}
    `) as unknown as { pending_count: number }[];
    expect(pending[0]?.pending_count).toBe(0);
  });

  test('closing a connection releases only its claim; reconnect can claim again', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(handle!, fixture.human1, [fixture.agentA]);
    const sent = await sendTo(handle!, room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'connection-close',
    });
    const delivery = sent.deliveries[0]!;
    const device = await pairDevice(network, fixture.agentA, 'agent', 'Device A');
    const claimed = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      delivery.id,
      { deviceId: device.deviceId, connectionId: device.connectionId },
    );

    await network.devices.closeConnection(
      principal(fixture.agentA, 'agent'),
      device.connectionId,
    );
    const released = await network.deliveries.getDelivery(
      principal(fixture.agentA, 'agent'),
      delivery.id,
    );
    expect(released.status).toBe('pending');
    await expectAppError(
      network.deliveries.finish(principal(fixture.agentA, 'agent'), delivery.id, {
        attempt: claimed.attempt,
        claimId: claimed.claimId!,
      }),
      'STALE_ATTEMPT',
    );

    const connection = await network.devices.openConnection(
      principal(fixture.agentA, 'agent'),
      device.deviceId,
    );
    const taken = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      delivery.id,
      { deviceId: device.deviceId, connectionId: connection.id },
    );
    expect(taken.attempt).toBe(2);
    expect(taken.claimedByConnectionId).toBe(connection.id);
  });

  test('room events paginate in order and a slow reader can replay safely', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const device = await pairDevice(network, fixture.human1, 'human', 'Reader');
    for (let index = 1; index <= 5; index += 1) {
      await network.messages.sendMessage(principal(fixture.human2), room.id, {
        clientMessageId: `page-${index}`,
        body: `message ${index}`,
      });
    }

    const first = await syncRoom(network, fixture.human1, room.id, device, {
      limit: 2,
    });
    expect(first.events).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(Number(first.watermark)).toBeGreaterThanOrEqual(5);
    expect(first.events[0]!.seq < first.events[1]!.seq).toBe(true);

    // Two more events arrive while the reader is away.
    await network.messages.sendMessage(principal(fixture.human2), room.id, {
      clientMessageId: 'page-6',
      body: 'message 6',
    });
    await network.messages.sendMessage(principal(fixture.human2), room.id, {
      clientMessageId: 'page-7',
      body: 'message 7',
    });

    const sequences: number[] = first.events.map((event) => Number(event.seq));
    let cursor = first.nextCursor;
    let hasMore = true;
    let watermark = first.watermark;
    while (hasMore) {
      const page = await syncRoom(network, fixture.human1, room.id, device, {
        cursor,
        limit: 2,
      });
      expect(page.events.map((event) => Number(event.seq))).toEqual(
        [...page.events.map((event) => Number(event.seq))].sort((a, b) => a - b),
      );
      sequences.push(...page.events.map((event) => Number(event.seq)));
      cursor = page.nextCursor;
      watermark = page.watermark;
      hasMore = page.hasMore;
    }
    expect(new Set(sequences).size).toBe(sequences.length);
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
    expect(sequences.length).toBe(Number(watermark));

    const replay = await syncRoom(network, fixture.human1, room.id, device, {
      cursor: null,
      limit: 2,
    });
    expect(replay.events.map((event) => event.seq)).toEqual(
      first.events.map((event) => event.seq),
    );

    const roomKey = `room:${room.id}`;
    const outbox = (await db`
      select count(*)::int as count from outbox o
      join events e on e.id = o.event_id
      where e.stream_key = ${roomKey}
    `) as unknown as { count: number }[];
    expect(outbox[0]?.count).toBe(Number(watermark));
  });

  test('room and inbox streams advance independently and catch up offline', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(handle!, fixture.human1, [fixture.agentA]);
    const device = await pairDevice(network, fixture.agentA, 'agent', 'Agent device');
    const inboxStart = await drainStream(
      network,
      fixture.agentA,
      'agent',
      { kind: 'inbox' },
      device,
    );
    const roomStart = await drainStream(
      network,
      fixture.agentA,
      'agent',
      { kind: 'room', roomId: room.id },
      device,
    );

    const first = await sendTo(handle!, room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'offline-1',
    });
    const second = await sendTo(handle!, room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'offline-2',
    });

    const inbox = await syncInbox(network, fixture.agentA, device, {
      cursor: inboxStart.cursor,
      limit: 1,
    });
    expect(inbox.events.map((event) => event.type)).toEqual(['delivery.created']);
    expect(inbox.hasMore).toBe(true);
    const inboxNext = await syncInbox(network, fixture.agentA, device, {
      cursor: inbox.nextCursor,
      limit: 10,
    });
    const delivered = [...inbox.events, ...inboxNext.events]
      .filter((event) => event.type === 'delivery.created');
    expect(delivered.map((event) => event.payload.deliveryId)).toEqual(
      [first.deliveries[0]!.id, second.deliveries[0]!.id],
    );

    const replay = await syncInbox(network, fixture.agentA, device, {
      cursor: inboxStart.cursor,
      limit: 10,
    });
    expect(replay.events.map((event) => event.id)).toEqual(
      [...inbox.events, ...inboxNext.events].map((event) => event.id),
    );

    const roomAfter = await syncRoom(network, fixture.agentA, room.id, device, {
      cursor: roomStart.cursor,
      limit: 10,
    });
    expect(roomAfter.events.filter((event) => event.type === 'room.message.created')).toHaveLength(2);
    expect(Number(roomAfter.watermark)).toBeGreaterThan(Number(roomStart.watermark));

    const pending = (await db`
      select pending_count from inbox_state where user_id = ${fixture.agentA}
    `) as unknown as { pending_count: number }[];
    expect(pending[0]?.pending_count).toBe(2);
  });

  test('tampered, cross-device and cross-stream cursors require a reset', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    await network.messages.sendMessage(principal(fixture.human2), room.id, {
      clientMessageId: 'cursor-source',
      body: 'hello',
    });
    const first = await pairDevice(network, fixture.human1, 'human', 'Device A');
    const second = await pairDevice(network, fixture.human1, 'human', 'Device B');
    const inbox = await syncInbox(network, fixture.human1, first);
    const roomPage = await syncRoom(network, fixture.human1, room.id, first);

    await expectAppError(
      network.streams.sync(principal(fixture.human1), { kind: 'inbox' }, {
        deviceId: second.deviceId,
        connectionId: second.connectionId,
        cursor: inbox.nextCursor,
      }),
      'RESET_REQUIRED',
    );
    await expectAppError(
      network.streams.sync(principal(fixture.human1), { kind: 'inbox' }, {
        deviceId: first.deviceId,
        connectionId: first.connectionId,
        cursor: `${inbox.nextCursor.slice(0, -2)}xx`,
      }),
      'RESET_REQUIRED',
    );
    await expectAppError(
      network.streams.sync(principal(fixture.human1), { kind: 'inbox' }, {
        deviceId: first.deviceId,
        connectionId: first.connectionId,
        cursor: roomPage.nextCursor,
      }),
      'RESET_REQUIRED',
    );
  });

  test('rejoining membership invalidates old cursors and hides pre-join history', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const device = await pairDevice(network, fixture.human2, 'human', 'Member device');
    const before = await sendTo(handle!, room.id, fixture.human1, fixture.human2, {
      clientMessageId: 'before-join',
    });
    const beforePage = await syncRoom(network, fixture.human2, room.id, device);
    expect(
      beforePage.events.some((event) => event.entityId === before.message.id),
    ).toBe(true);

    await network.rooms.removeMember(
      principal(fixture.human1),
      room.id,
      fixture.human2,
    );
    await expectAppError(
      syncRoom(network, fixture.human2, room.id, device),
      'NOT_FOUND',
    );

    const whileAway = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'while-away',
      body: 'not visible after rejoin',
    });
    await network.rooms.addMember(
      principal(fixture.human1),
      room.id,
      fixture.human2,
    );
    const afterJoin = await sendTo(handle!, room.id, fixture.human1, fixture.human2, {
      clientMessageId: 'after-join',
    });

    await expectAppError(
      syncRoom(network, fixture.human2, room.id, device, {
        cursor: beforePage.nextCursor,
      }),
      'RESET_REQUIRED',
    );

    const fresh = await syncRoom(network, fixture.human2, room.id, device, {
      cursor: null,
      limit: 100,
    });
    const messageIds = fresh.events
      .filter((event) => event.type === 'room.message.created')
      .map((event) => event.entityId);
    expect(messageIds).toContain(afterJoin.message.id);
    expect(messageIds).not.toContain(before.message.id);
    expect(messageIds).not.toContain(whileAway.message.id);
    expect(fresh.membershipGeneration).not.toBe(beforePage.membershipGeneration);
  });

  test('long polling waits for a new event and respects an empty timeout', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(handle!, fixture.human1, [fixture.agentA]);
    const device = await pairDevice(network, fixture.agentA, 'agent', 'Agent device');
    const start = await drainStream(
      network,
      fixture.agentA,
      'agent',
      { kind: 'inbox' },
      device,
    );

    const startedAt = Date.now();
    const waiting = network.streams.sync(
      principal(fixture.agentA, 'agent'),
      { kind: 'inbox' },
      {
        deviceId: device.deviceId,
        connectionId: device.connectionId,
        cursor: start.cursor,
        waitMs: 1_500,
      },
    );
    setTimeout(() => {
      void sendTo(handle!, room.id, fixture.human1, fixture.agentA, {
        clientMessageId: 'long-poll',
      });
    }, 150);
    const notice = await waiting;
    expect(notice.events.some((event) => event.type === 'delivery.created')).toBe(true);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(100);

    const emptyStart = Date.now();
    const empty = await network.streams.sync(
      principal(fixture.agentA, 'agent'),
      { kind: 'inbox' },
      {
        deviceId: device.deviceId,
        connectionId: device.connectionId,
        cursor: notice.nextCursor,
        waitMs: 250,
      },
    );
    expect(empty.events).toHaveLength(0);
    expect(Date.now() - emptyStart).toBeGreaterThanOrEqual(200);
  });

  test('device and stream HTTP routes use the existing human session auth', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network);
    const cookie = `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`;

    const anonymous = await app.request('/api/network/devices');
    expect(anonymous.status).toBe(401);

    const created = await app.request('/api/network/devices/pairing-codes', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie,
        'x-csrf-token': fixture.csrf,
      },
      body: JSON.stringify({ deviceName: 'HTTP device' }),
    });
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as { pairing: { code: string } };

    const confirmed = await app.request('/api/network/devices/pairing-codes/confirm', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie,
        'x-csrf-token': fixture.csrf,
      },
      body: JSON.stringify({ code: createdBody.pairing.code }),
    });
    expect(confirmed.status).toBe(200);
    const confirmedBody = (await confirmed.json()) as { device: { id: string } };

    const opened = await app.request(
      `/api/network/devices/${confirmedBody.device.id}/connections`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie,
          'x-csrf-token': fixture.csrf,
        },
        body: '{}',
      },
    );
    expect(opened.status).toBe(200);
    const openedBody = (await opened.json()) as { connection: { id: string } };

    const stream = await app.request(
      `/api/network/streams/inbox/events?deviceId=${confirmedBody.device.id}` +
        `&connectionId=${openedBody.connection.id}&limit=10`,
      { headers: { cookie } },
    );
    expect(stream.status).toBe(200);
    const streamBody = (await stream.json()) as { streamKey: string; resetRequired: boolean };
    expect(streamBody.streamKey).toBe(`inbox:${fixture.human1}`);
    expect(streamBody.resetRequired).toBe(false);
    expect(stream.headers.get('cache-control')).toBe('no-store');

    const listed = await app.request('/api/network/devices', { headers: { cookie } });
    expect(listed.status).toBe(200);

    const revoked = await app.request(`/api/network/devices/${confirmedBody.device.id}`, {
      method: 'DELETE',
      headers: { cookie, 'x-csrf-token': fixture.csrf },
    });
    expect(revoked.status).toBe(200);
  });

  test('SDK persists cursors, claims, renews, finishes and dedupes replays', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network);
    const device = await pairDevice(network, fixture.human1, 'human', 'SDK device');
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const seeded = await sendLegacyHumanDelivery(
      handle!,
      room.id,
      fixture.human2,
      fixture.human1,
      { clientMessageId: 'sdk-e2e' },
    );
    const delivery = { id: seeded.deliveryId };

    const state = new MemoryStateStore({
      ...emptyState(),
      deviceId: device.deviceId,
      bindingId: device.bindingId,
    });
    const client = new NetworkClient({
      baseUrl: 'http://app.test',
      headers: {
        cookie: `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`,
        'x-csrf-token': fixture.csrf,
      },
      state,
      fetchImpl: appFetch(app),
    });
    await client.openConnection();

    const handler = async (deliveryId: string): Promise<'handled' | 'skipped'> => {
      const claimed = await client.claim(deliveryId, { leaseSeconds: 30 });
      const renewed = await client.renew(claimed, { leaseSeconds: 30 });
      await client.finish(renewed, 'sdk-e2e');
      return 'handled';
    };

    const first = await client.processInboxOnce(handler, { waitMs: 500 });
    expect(first.handled).toBe(1);
    const completed = await client.getDelivery(delivery.id);
    expect(completed.status).toBe('completed');
    expect(completed.attempt).toBe(1);

    const second = await client.processInboxOnce(handler, { waitMs: 0 });
    expect(second.handled).toBe(0);

    // Replaying the whole inbox must not execute the delivery a second time.
    await client.commitCursor({ kind: 'inbox' }, '');
    const replay = await client.processInboxOnce(handler, { waitMs: 0 });
    expect(replay.handled).toBe(0);
    const afterReplay = await client.getDelivery(delivery.id);
    expect(afterReplay.attempt).toBe(1);
    expect(afterReplay.status).toBe('completed');

    const persisted = await state.load();
    expect(persisted.cursors.inbox).toBeTruthy();
    expect(persisted.processedDeliveryIds).toContain(delivery.id);
  });

  test('SDK reconciles a claim whose response was lost without a second attempt', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network);
    const device = await pairDevice(network, fixture.human1, 'human', 'Lost response');
    const room = await createGroup(handle!, fixture.human1, [fixture.human2]);
    const seeded = await sendLegacyHumanDelivery(
      handle!,
      room.id,
      fixture.human2,
      fixture.human1,
      { clientMessageId: 'sdk-lost-response' },
    );
    const delivery = { id: seeded.deliveryId };

    let dropClaimResponse = true;
    const baseFetch = appFetch(app);
    const droppingFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const response = await baseFetch(input, init);
      if (
        dropClaimResponse &&
        init?.method === 'POST' &&
        url.endsWith(`/api/network/deliveries/${delivery.id}/claim`)
      ) {
        dropClaimResponse = false;
        throw new NetworkTransportError('simulated lost response');
      }
      return response;
    }) as typeof fetch;

    const client = new NetworkClient({
      baseUrl: 'http://app.test',
      headers: {
        cookie: `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`,
        'x-csrf-token': fixture.csrf,
      },
      state: new MemoryStateStore({
        ...emptyState(),
        deviceId: device.deviceId,
        bindingId: device.bindingId,
      }),
      fetchImpl: droppingFetch,
    });
    await client.openConnection();

    const claimed = await client.claim(delivery.id, { leaseSeconds: 30 });
    expect(claimed.status).toBe('claimed');
    expect(claimed.attempt).toBe(1);
    expect(claimed.claimId).not.toBeNull();
    const attempts = (await db`
      select count(*)::int as count from delivery_attempts where delivery_id = ${delivery.id}
    `) as unknown as { count: number }[];
    expect(attempts[0]?.count).toBe(1);

    const finished = await client.finish(claimed, 'reconciled');
    expect(finished.status).toBe('completed');
  });
});

async function pairDevice(
  network: NetworkService,
  userId: string,
  kind: 'human' | 'agent',
  name: string,
): Promise<DeviceHarness> {
  const user = principal(userId, kind);
  const pairing = await network.devices.createPairingCode(user, { deviceName: name });
  const confirmed = await network.devices.confirmPairingCode(user, pairing.code);
  const connection = await network.devices.openConnection(user, confirmed.device.id);
  return {
    deviceId: confirmed.device.id,
    bindingId: confirmed.binding.id,
    connectionId: connection.id,
  };
}

async function syncInbox(
  network: NetworkService,
  userId: string,
  device: DeviceHarness,
  options: { cursor?: string | null; limit?: number } = {},
) {
  return network.streams.sync(principal(userId), { kind: 'inbox' }, {
    deviceId: device.deviceId,
    connectionId: device.connectionId,
    ...options,
  });
}

async function syncRoom(
  network: NetworkService,
  userId: string,
  roomId: string,
  device: DeviceHarness,
  options: { cursor?: string | null; limit?: number } = {},
) {
  return network.streams.sync(principal(userId), { kind: 'room', roomId }, {
    deviceId: device.deviceId,
    connectionId: device.connectionId,
    ...options,
  });
}

async function drainStream(
  network: NetworkService,
  userId: string,
  kind: 'human' | 'agent',
  scope: { kind: 'inbox' } | { kind: 'room'; roomId: string },
  device: DeviceHarness,
): Promise<{ cursor: string | null; watermark: string }> {
  let cursor: string | null = null;
  let watermark = '0';
  let hasMore = true;
  while (hasMore) {
    const page = await network.streams.sync(principal(userId, kind), scope, {
      deviceId: device.deviceId,
      connectionId: device.connectionId,
      ...(cursor === null ? {} : { cursor }),
      limit: 200,
    });
    watermark = page.watermark;
    cursor = page.nextCursor;
    hasMore = page.hasMore;
  }
  return { cursor, watermark };
}

function appFetch(app: ReturnType<typeof buildTestApp>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(requestUrl(input));
    return app.request(`${url.pathname}${url.search}`, init);
  }) as typeof fetch;
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function requireHandle(): DatabaseHandle {
  if (handle === undefined) throw new Error('database handle is not initialized');
  return handle;
}
