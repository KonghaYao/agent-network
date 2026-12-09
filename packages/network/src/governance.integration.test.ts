import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { Db } from '@webots/db';
import { createDb, runMigrations } from '@webots/db';
import { createNetworkService, type NetworkService } from './index.ts';
import type { NetworkPrincipal } from './contracts.ts';
import {
  buildTestApp,
  createGroup,
  expectAppError,
  fetchAgentToken,
  HAS_LOGTO_TOKEN,
  ORG_ID,
  principal,
  seedFixture,
  sendTo,
} from './network.integration.support.ts';

const TEST_URL = process.env.TEST_GOVERNANCE_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_governance_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

let db: Db | undefined;
let network: NetworkService | undefined;

describeDb('room governance and message moderation (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_GOVERNANCE_DATABASE_URL is required');
    const bootstrap = createDb(TEST_URL, { max: 1, searchPath: 'public' });
    try {
      const rows = (await bootstrap`select current_database() as name`) as unknown as {
        name: string;
      }[];
      if (rows[0]?.name !== 'webots_governance_test') {
        throw new Error('refusing to reset a database other than webots_governance_test');
      }
      await bootstrap.unsafe('drop schema if exists webots cascade');
      await bootstrap.unsafe('create schema webots');
    } finally {
      await bootstrap.end({ timeout: 2 });
    }
    db = createDb(TEST_URL, { max: 10 });
    await runMigrations(db);
    network = createNetworkService(db);
  });

  afterAll(async () => {
    await db?.end({ timeout: 4 });
  });

  beforeEach(async () => {
    await requireDb().unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('invitation acceptance starts history after the invite boundary', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);

    // These scenarios exercise the V1 `from_join` boundary explicitly; the
    // default for new groups is full history.
    const policy = await requireNetwork().rooms.getRoom(principal(fixture.human1), room.id);
    await requireNetwork().governance.setPolicy(principal(fixture.human1), room.id, {
      memberHistory: 'from_join',
      expectedPolicyRevision: policy.policyRevision,
    });
    await sendTo(handle, room.id, fixture.human1, fixture.human2, {
      clientMessageId: 'before-invite',
      body: 'before invite secret',
    });

    const invite = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      room.id,
      { inviteeUserId: fixture.agentA },
    );
    expect(invite.invitation.status).toBe('pending');
    expect(invite.invitation.roomTitle).toBeNull();
    const replay = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      room.id,
      { inviteeUserId: fixture.agentA },
    );
    expect(replay.invitation.id).toBe(invite.invitation.id);
    expect(replay.replayed).toBe(true);

    const joined = await requireNetwork().invitations.accept(
      principal(fixture.agentA, 'agent'),
      invite.invitation.id,
    );
    expect(BigInt(joined.readableFromSeq)).toBe(2n);
    const pre = await requireNetwork().messages.listMessages(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    expect(pre.messages).toEqual([]);
    expect(await requireNetwork().invitations.accept(
      principal(fixture.agentA, 'agent'),
      invite.invitation.id,
    )).toBeDefined();
    const acceptedReplay = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      room.id,
      { inviteeUserId: fixture.agentA },
    );
    expect(acceptedReplay.invitation.id).toBe(invite.invitation.id);
    expect(acceptedReplay.replayed).toBe(true);

    const after = await requireNetwork().messages.sendMessage(
      principal(fixture.human1),
      room.id,
      { clientMessageId: 'after-invite', body: 'after' },
    );
    const visible = await requireNetwork().messages.listMessages(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    expect(visible.messages.map((message) => message.id)).toEqual([after.message.id]);
  });

  test('invitations enforce role, room kind and target rules', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const group = await createGroup(handle, fixture.human1, [fixture.human2]);
    await expectAppError(
      requireNetwork().invitations.invite(principal(fixture.human2), group.id, {
        inviteeUserId: fixture.agentA,
      }),
      'FORBIDDEN',
    );
    const direct = await requireNetwork().rooms.createDirect(principal(fixture.human1), {
      peerUserId: fixture.human2,
    });
    await expectAppError(
      requireNetwork().invitations.invite(principal(fixture.human1), direct.id, {
        inviteeUserId: fixture.agentA,
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().invitations.invite(principal(fixture.human1), group.id, {
        inviteeUserId: fixture.outsider,
      }),
      'TARGET_INVALID',
    );

    const invite = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      group.id,
      { inviteeUserId: fixture.agentA },
    );
    const cancelled = await requireNetwork().invitations.cancel(
      principal(fixture.human1),
      invite.invitation.id,
    );
    expect(cancelled.status).toBe('cancelled');
    await expectAppError(
      requireNetwork().invitations.accept(
        principal(fixture.agentA, 'agent'),
        invite.invitation.id,
      ),
      'CONFLICT',
    );

    const second = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      group.id,
      { inviteeUserId: fixture.agentA },
    );
    const declined = await requireNetwork().invitations.decline(
      principal(fixture.agentA, 'agent'),
      second.invitation.id,
    );
    expect(declined.status).toBe('declined');

    const expiring = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      group.id,
      { inviteeUserId: fixture.agentB },
    );
    await requireDb()`
      update room_invitations
      set expires_at = now() - interval '1 hour'
      where id = ${expiring.invitation.id}
    `;
    await expectAppError(
      requireNetwork().invitations.accept(
        principal(fixture.agentB, 'agent'),
        expiring.invitation.id,
      ),
      'CONFLICT',
    );
    const expired = (await requireDb()`
      select status from room_invitations where id = ${expiring.invitation.id}
    `) as unknown as { status: string }[];
    expect(expired[0]?.status).toBe('expired');

    const blockedGroup = await createGroup(handle, fixture.human1, [fixture.agentB]);
    await requireNetwork().contacts.block(principal(fixture.human1), {
      userId: fixture.agentA,
    });
    await expectAppError(
      requireNetwork().invitations.invite(principal(fixture.human1), blockedGroup.id, {
        inviteeUserId: fixture.agentA,
      }),
      'FORBIDDEN',
    );
  });

  test('join requests are approved with a new history boundary', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);

    // These scenarios exercise the V1 `from_join` boundary explicitly; the
    // default for new groups is full history.
    const policy = await requireNetwork().rooms.getRoom(principal(fixture.human1), room.id);
    await requireNetwork().governance.setPolicy(principal(fixture.human1), room.id, {
      memberHistory: 'from_join',
      expectedPolicyRevision: policy.policyRevision,
    });
    await sendTo(handle, room.id, fixture.human1, fixture.human2, {
      clientMessageId: 'join-before',
      body: 'before join',
    });

    const request = await requireNetwork().joinRequests.request(
      principal(fixture.agentA, 'agent'),
      room.id,
      { message: 'let me in' },
    );
    expect(request.request.message).toBe('let me in');
    const replay = await requireNetwork().joinRequests.request(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    expect(replay.request.id).toBe(request.request.id);
    expect(replay.replayed).toBe(true);

    await expectAppError(
      requireNetwork().joinRequests.list(principal(fixture.human2), room.id),
      'FORBIDDEN',
    );
    const listed = await requireNetwork().joinRequests.list(
      principal(fixture.human1),
      room.id,
    );
    expect(listed.map((row) => row.id)).toEqual([request.request.id]);

    const member = await requireNetwork().joinRequests.approve(
      principal(fixture.human1),
      room.id,
      request.request.id,
    );
    expect(member.userId).toBe(fixture.agentA);
    const history = await requireNetwork().messages.listMessages(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    expect(history.messages).toEqual([]);

    const second = await requireNetwork().joinRequests.request(
      principal(fixture.agentB, 'agent'),
      room.id,
    );
    const rejected = await requireNetwork().joinRequests.reject(
      principal(fixture.human1),
      room.id,
      second.request.id,
    );
    expect(rejected.status).toBe('rejected');
    const third = await requireNetwork().joinRequests.request(
      principal(fixture.agentB, 'agent'),
      room.id,
    );
    const cancelled = await requireNetwork().joinRequests.cancel(
      principal(fixture.agentB, 'agent'),
      room.id,
      third.request.id,
    );
    expect(cancelled.status).toBe('cancelled');
  });

  test('owner and admin roles gate invitations and removal', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [
      fixture.human2,
      fixture.agentA,
    ]);
    const admin = await requireNetwork().governance.setMemberRole(
      principal(fixture.human1),
      room.id,
      fixture.human2,
      'admin',
    );
    expect(admin.role).toBe('admin');
    const invite = await requireNetwork().invitations.invite(
      principal(fixture.human2),
      room.id,
      { inviteeUserId: fixture.agentB },
    );
    await requireNetwork().invitations.accept(
      principal(fixture.agentB, 'agent'),
      invite.invitation.id,
    );
    await requireNetwork().rooms.removeMember(
      principal(fixture.human2),
      room.id,
      fixture.agentB,
    );
    await requireNetwork().rooms.removeMember(
      principal(fixture.human2),
      room.id,
      fixture.agentB,
    );
    await expectAppError(
      requireNetwork().invitations.invite(principal(fixture.agentA, 'agent'), room.id, {
        inviteeUserId: fixture.agentB,
      }),
      'FORBIDDEN',
    );

    const demoted = await requireNetwork().governance.setMemberRole(
      principal(fixture.human1),
      room.id,
      fixture.human2,
      'member',
    );
    expect(demoted.role).toBe('member');
    await expectAppError(
      requireNetwork().invitations.invite(principal(fixture.human2), room.id, {
        inviteeUserId: fixture.agentB,
      }),
      'FORBIDDEN',
    );
  });

  test('ownership transfer is exclusive and reversible only by the new owner', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);
    const transferred = await requireNetwork().governance.transferOwnership(
      principal(fixture.human1),
      room.id,
      fixture.human2,
    );
    expect(transferred.previousOwnerUserId).toBe(fixture.human1);
    expect(transferred.newOwnerUserId).toBe(fixture.human2);
    const detail = await requireNetwork().rooms.getRoom(principal(fixture.human1), room.id);
    expect(detail.members.find((row) => row.userId === fixture.human2)?.role).toBe('owner');
    expect(detail.members.find((row) => row.userId === fixture.human1)?.role).toBe('admin');

    await expectAppError(
      requireNetwork().governance.transferOwnership(
        principal(fixture.human1),
        room.id,
        fixture.human2,
      ),
      'FORBIDDEN',
    );
    const replay = await requireNetwork().governance.transferOwnership(
      principal(fixture.human2),
      room.id,
      fixture.human2,
    );
    expect(replay.replayed).toBe(true);

    const direct = await requireNetwork().rooms.createDirect(principal(fixture.human1), {
      peerUserId: fixture.human2,
    });
    await expectAppError(
      requireNetwork().governance.transferOwnership(
        principal(fixture.human1),
        direct.id,
        fixture.human2,
      ),
      'INVALID_ARGUMENT',
    );
  });

  test('leaving removes access, reloads history on rejoin and transfers an owner', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);

    // These scenarios exercise the V1 `from_join` boundary explicitly; the
    // default for new groups is full history.
    const policy = await requireNetwork().rooms.getRoom(principal(fixture.human1), room.id);
    await requireNetwork().governance.setPolicy(principal(fixture.human1), room.id, {
      memberHistory: 'from_join',
      expectedPolicyRevision: policy.policyRevision,
    });
    await sendTo(handle, room.id, fixture.human1, fixture.human2, {
      clientMessageId: 'leave-before',
      body: 'old history',
    });
    const device = await createDevice(principal(fixture.human2));
    const firstPage = await requireNetwork().streams.sync(
      principal(fixture.human2),
      { kind: 'room', roomId: room.id },
      { ...device, waitMs: 0 },
    );

    const left = await requireNetwork().governance.leave(principal(fixture.human2), room.id);
    expect(left.left).toBe(true);
    const replay = await requireNetwork().governance.leave(principal(fixture.human2), room.id);
    expect(replay.replayed).toBe(true);
    await expectAppError(
      requireNetwork().rooms.getRoom(principal(fixture.human2), room.id),
      'NOT_FOUND',
    );
    await expectAppError(
      requireNetwork().streams.sync(
        principal(fixture.human2),
        { kind: 'room', roomId: room.id },
        { ...device, cursor: firstPage.nextCursor, waitMs: 0 },
      ),
      'NOT_FOUND',
    );

    const invite = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      room.id,
      { inviteeUserId: fixture.human2 },
    );
    const rejoined = await requireNetwork().invitations.accept(
      principal(fixture.human2),
      invite.invitation.id,
    );
    expect(BigInt(rejoined.readableFromSeq)).toBeGreaterThan(1n);
    const history = await requireNetwork().messages.listMessages(
      principal(fixture.human2),
      room.id,
    );
    expect(history.messages).toEqual([]);
    await expectAppError(
      requireNetwork().streams.sync(
        principal(fixture.human2),
        { kind: 'room', roomId: room.id },
        { ...device, cursor: firstPage.nextCursor, waitMs: 0 },
      ),
      'RESET_REQUIRED',
    );

    const ownerLeave = await requireNetwork().governance.leave(principal(fixture.human1), room.id);
    expect(ownerLeave.transferredToUserId).toBe(fixture.human2);
    const after = await requireNetwork().rooms.getRoom(principal(fixture.human2), room.id);
    expect(after.members.find((row) => row.userId === fixture.human2)?.role).toBe('owner');

    const sole = await createGroup(handle, fixture.human1, [fixture.human2]);
    await requireNetwork().governance.leave(principal(fixture.human2), sole.id);
    await expectAppError(
      requireNetwork().governance.leave(principal(fixture.human1), sole.id),
      'CONFLICT',
    );
  });

  test('dissolution preserves history while revoking access and deliveries', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [
      fixture.human2,
      fixture.agentA,
    ]);
    const sent = await sendTo(handle, room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'before-dissolve',
      body: 'kept in the database only',
    });
    const deliveryId = sent.deliveries[0]?.id;
    if (!deliveryId) throw new Error('delivery missing');
    const device = await createDevice(principal(fixture.human2));
    const streamPage = await requireNetwork().streams.sync(
      principal(fixture.human2),
      { kind: 'room', roomId: room.id },
      { ...device, waitMs: 0 },
    );

    const result = await requireNetwork().governance.dissolve(
      principal(fixture.human1),
      room.id,
    );
    expect(result.dissolved).toBe(true);
    expect([...result.memberUserIds].sort()).toEqual(
      [fixture.human1, fixture.human2, fixture.agentA].sort(),
    );
    const replay = await requireNetwork().governance.dissolve(
      principal(fixture.human1),
      room.id,
    );
    expect(replay.replayed).toBe(true);
    await expectAppError(
      requireNetwork().rooms.getRoom(principal(fixture.human1), room.id),
      'NOT_FOUND',
    );
    await expectAppError(
      requireNetwork().streams.sync(
        principal(fixture.human2),
        { kind: 'room', roomId: room.id },
        { ...device, cursor: streamPage.nextCursor, waitMs: 0 },
      ),
      'NOT_FOUND',
    );
    const rooms = await requireNetwork().rooms.listRooms(principal(fixture.human1));
    expect(rooms.map((row) => row.id)).not.toContain(room.id);

    const stored = (await requireDb()`
      select
        r.status,
        (select count(*)::int from messages where room_id = r.id) as messages,
        (select count(*)::int from room_memberships
          where room_id = r.id and left_at is null) as active_members
      from rooms r where r.id = ${room.id}
    `) as unknown as { status: string; messages: number; active_members: number }[];
    expect(stored[0]).toEqual({ status: 'dissolved', messages: 1, active_members: 0 });
    const deliveries = (await requireDb()`
      select status from deliveries where id = ${deliveryId}
    `) as unknown as { status: string }[];
    expect(deliveries[0]?.status).toBe('cancelled');
    const inbox = (await requireDb()`
      select type from events where stream_key = ${`inbox:${fixture.agentA}`}
    `) as unknown as { type: string }[];
    expect(inbox.map((row) => row.type)).toContain('room.dissolved');
    expect(inbox.map((row) => row.type)).toContain('delivery.cancelled');
    const outbox = (await requireDb()`
      select count(*)::int as count
      from outbox o
      join events e on e.id = o.event_id
      where e.stream_key = ${`room:${room.id}`}
    `) as unknown as { count: number }[];
    expect(outbox[0]?.count ?? 0).toBeGreaterThan(0);

    await expectAppError(
      requireNetwork().governance.dissolve(principal(fixture.human2), room.id),
      'NOT_FOUND',
    );
    const direct = await requireNetwork().rooms.createDirect(principal(fixture.human1), {
      peerUserId: fixture.human2,
    });
    await expectAppError(
      requireNetwork().governance.dissolve(principal(fixture.human1), direct.id),
      'INVALID_ARGUMENT',
    );
  });

  test('pins follow owner rules and disappear with recall', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [
      fixture.human2,
      fixture.agentA,
    ]);
    await requireNetwork().governance.setMemberRole(
      principal(fixture.human1),
      room.id,
      fixture.human2,
      'admin',
    );
    const message = await requireNetwork().messages.sendMessage(
      principal(fixture.human1),
      room.id,
      { clientMessageId: 'pin-me', body: 'pin this' },
    );
    await expectAppError(
      requireNetwork().messages.pinMessage(principal(fixture.agentA, 'agent'), message.message.id),
      'FORBIDDEN',
    );
    // V1 parity: admin does not inherit the owner's pin permission.
    await expectAppError(
      requireNetwork().messages.pinMessage(principal(fixture.human2), message.message.id),
      'FORBIDDEN',
    );
    const pinned = await requireNetwork().messages.pinMessage(
      principal(fixture.human1),
      message.message.id,
    );
    expect(pinned.pin.messageId).toBe(message.message.id);
    const pinnedReplay = await requireNetwork().messages.pinMessage(
      principal(fixture.human1),
      message.message.id,
    );
    expect(pinnedReplay.replayed).toBe(true);
    const pins = await requireNetwork().messages.listPins(principal(fixture.human2), room.id);
    expect(pins).toHaveLength(1);
    const viewed = await requireNetwork().messages.getMessage(
      principal(fixture.human2),
      room.id,
      message.message.id,
    );
    expect(viewed.pinned).toBe(true);
    await expectAppError(
      requireNetwork().messages.unpinMessage(principal(fixture.human2), message.message.id),
      'FORBIDDEN',
    );

    const recalled = await requireNetwork().messages.recallMessage(
      principal(fixture.human1),
      message.message.id,
    );
    expect(recalled.tombstone).toBe(true);
    expect(recalled.body).toBe('');
    expect(recalled.senderUserId).toBe(fixture.human1);
    expect(await requireNetwork().messages.listPins(principal(fixture.human1), room.id)).toEqual([]);
    await expectAppError(
      requireNetwork().messages.pinMessage(principal(fixture.human1), message.message.id),
      'CONFLICT',
    );

    const direct = await requireNetwork().rooms.createDirect(principal(fixture.human1), {
      peerUserId: fixture.human2,
    });
    const directMessage = await requireNetwork().messages.sendMessage(
      principal(fixture.human1),
      direct.id,
      { clientMessageId: 'direct-pin', body: 'direct' },
    );
    await expectAppError(
      requireNetwork().messages.pinMessage(principal(fixture.human2), directMessage.message.id),
      'INVALID_ARGUMENT',
    );
  });

  test('a group can pin at most three messages', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);
    const messages = [];
    for (let index = 1; index <= 4; index += 1) {
      messages.push(
        await requireNetwork().messages.sendMessage(principal(fixture.human1), room.id, {
          clientMessageId: `pin-limit-${index}`,
          body: `pin limit ${index}`,
        }),
      );
    }
    for (const message of messages.slice(0, 3)) {
      await requireNetwork().messages.pinMessage(principal(fixture.human1), message.message.id);
    }
    await expectAppError(
      requireNetwork().messages.pinMessage(
        principal(fixture.human1),
        messages[3]?.message.id ?? '',
      ),
      'LIMIT',
    );
    expect(
      await requireNetwork().messages.listPins(principal(fixture.human1), room.id),
    ).toHaveLength(3);
  });

  test('recall enforces the author window, moderators and inbox/search effects', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [
      fixture.human2,
      fixture.agentA,
    ]);
    const sent = await sendTo(handle, room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'recall-me',
      body: 'top secret body',
    });
    const messageId = sent.message.id;
    const deliveryId = sent.deliveries[0]?.id;
    if (!deliveryId) throw new Error('delivery missing');

    // V1 parity: admin does not inherit the owner's recall moderation.
    await requireNetwork().governance.setMemberRole(
      principal(fixture.human1),
      room.id,
      fixture.human2,
      'admin',
    );
    await expectAppError(
      requireNetwork().messages.recallMessage(principal(fixture.human2), messageId),
      'FORBIDDEN',
    );

    await expectAppError(
      requireNetwork().messages.recallMessage(
        principal(fixture.agentA, 'agent'),
        messageId,
      ),
      'FORBIDDEN',
    );
    const recalled = await requireNetwork().messages.recallMessage(
      principal(fixture.human1),
      messageId,
      { reason: 'wrong text' },
    );
    expect(recalled.tombstone).toBe(true);
    expect(recalled.body).toBe('');
    expect(recalled.recalledByUserId).toBe(fixture.human1);
    expect(recalled.recalledAt).not.toBeNull();
    const replay = await requireNetwork().messages.recallMessage(
      principal(fixture.human1),
      messageId,
    );
    expect(replay.tombstone).toBe(true);

    const stored = (await requireDb()`
      select body, tombstone, recalled_by from messages where id = ${messageId}
    `) as unknown as { body: string; tombstone: boolean; recalled_by: string }[];
    expect(stored[0]).toEqual({
      body: '',
      tombstone: true,
      recalled_by: fixture.human1,
    });
    const search = await requireNetwork().search.search(principal(fixture.human1), {
      query: 'secret',
      scopes: ['messages'],
    });
    expect(search.messages).toEqual([]);
    const page = await requireNetwork().messages.listMessages(
      principal(fixture.human1),
      room.id,
    );
    expect(page.messages.map((row) => row.id)).toContain(messageId);
    expect(page.messages.find((row) => row.id === messageId)?.body).toBe('');
    const delivery = (await requireDb()`
      select status from deliveries where id = ${deliveryId}
    `) as unknown as { status: string }[];
    expect(delivery[0]?.status).toBe('cancelled');
    const state = (await requireDb()`
      select pending_count from inbox_state where user_id = ${fixture.agentA}
    `) as unknown as { pending_count: number }[];
    expect(state[0]?.pending_count ?? 0).toBe(0);
    const inbox = (await requireDb()`
      select type, payload from events where stream_key = ${`inbox:${fixture.agentA}`}
    `) as unknown as { type: string; payload: Record<string, unknown> }[];
    expect(
      inbox.some(
        (row) =>
          row.type === 'delivery.cancelled' &&
          row.payload.reason === 'message_recalled',
      ),
    ).toBe(true);
    await expectAppError(
      requireNetwork().messages.sendMessage(principal(fixture.human2), room.id, {
        clientMessageId: 'reply-recalled',
        body: 'reply',
        replyToMessageId: messageId,
      }),
      'INVALID_ARGUMENT',
    );

    const old = await sendTo(handle, room.id, fixture.human2, fixture.agentA, {
      clientMessageId: 'old-message',
      body: 'old',
    });
    await requireDb()`
      update messages set created_at = now() - interval '1 hour' where id = ${old.message.id}
    `;
    await expectAppError(
      requireNetwork().messages.recallMessage(principal(fixture.human2), old.message.id),
      'FORBIDDEN',
    );
    const moderated = await requireNetwork().messages.recallMessage(
      principal(fixture.human1),
      old.message.id,
      { reason: 'moderation' },
    );
    expect(moderated.tombstone).toBe(true);
    const event = (await requireDb()`
      select payload from events
      where stream_key = ${`room:${room.id}`} and type = 'message.recalled'
      order by stream_seq desc limit 1
    `) as unknown as { payload: Record<string, unknown> }[];
    expect(event[0]?.payload.scope).toBe('moderator');
  });

  test('project groups reject non-project members and record project activity', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const projectId = crypto.randomUUID();
    await requireDb().begin(async (tx) => {
      await tx`
        insert into projects (id, organization_id, name, status, created_by)
        values (${projectId}, ${ORG_ID}, 'Governance Project', 'active', ${fixture.human1})
      `;
      await tx`
        insert into project_members (project_id, user_id, role)
        values
          (${projectId}, ${fixture.human1}, 'owner'),
          (${projectId}, ${fixture.human2}, 'member')
      `;
    });
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);
    await requireDb()`
      insert into project_rooms (project_id, room_id, linked_by)
      values (${projectId}, ${room.id}, ${fixture.human1})
    `;

    await expectAppError(
      requireNetwork().invitations.invite(principal(fixture.human1), room.id, {
        inviteeUserId: fixture.agentA,
      }),
      'TARGET_INVALID',
    );
    await expectAppError(
      requireNetwork().rooms.addMember(principal(fixture.human1), room.id, fixture.agentA),
      'TARGET_INVALID',
    );
    await expectAppError(
      requireNetwork().joinRequests.request(
        principal(fixture.agentB, 'agent'),
        room.id,
      ),
      'TARGET_INVALID',
    );

    await requireDb()`
      insert into project_members (project_id, user_id, role)
      values (${projectId}, ${fixture.agentA}, 'member')
    `;
    const invite = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      room.id,
      { inviteeUserId: fixture.agentA },
    );
    await requireNetwork().invitations.accept(
      principal(fixture.agentA, 'agent'),
      invite.invitation.id,
    );
    await requireNetwork().governance.transferOwnership(
      principal(fixture.human1),
      room.id,
      fixture.agentA,
    );
    await requireNetwork().governance.dissolve(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    const activity = (await requireDb()`
      select action from activity where project_id = ${projectId} order by created_at, id
    `) as unknown as { action: string }[];
    expect(activity.map((row) => row.action)).toEqual(
      expect.arrayContaining(['project.room.owner_transferred', 'project.room.dissolved']),
    );
    const events = (await requireDb()`
      select type from events where stream_key = ${`project:${projectId}`}
    `) as unknown as { type: string }[];
    expect(events.map((row) => row.type)).toEqual(
      expect.arrayContaining(['project.room.member_added', 'project.room.dissolved']),
    );
  });

  test('group policies are owner-only and guarded by policy_revision', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);

    const initial = await requireNetwork().rooms.getRoom(principal(fixture.human1), room.id);
    expect(initial.policies).toEqual({
      memberMessage: 'members',
      memberInvite: 'owner_admin',
      memberHistory: 'full',
      memberJoin: 'open',
      memberProfile: 'owner_admin',
      memberMentionAll: 'owner_admin',
    });
    expect(initial.policyRevision).toBe('1');
    expect(initial.myRoleRevision).toBe('1');

    await expectAppError(
      requireNetwork().governance.setPolicy(principal(fixture.human2), room.id, {
        memberMessage: 'owner_admin',
        expectedPolicyRevision: '1',
      }),
      'FORBIDDEN',
    );

    const updated = await requireNetwork().governance.setPolicy(
      principal(fixture.human1),
      room.id,
      { memberMessage: 'owner_admin', expectedPolicyRevision: '1' },
    );
    expect(updated.room.policies.memberMessage).toBe('owner_admin');
    expect(updated.room.policyRevision).toBe('2');
    expect(updated.affectedMemberCount).toBe(0);

    const stale = await expectAppError(
      requireNetwork().governance.setPolicy(principal(fixture.human1), room.id, {
        memberInvite: 'members',
        expectedPolicyRevision: '1',
      }),
      'STALE_REVISION',
    );
    expect(stale.details?.[0]?.field).toBe('policyRevision');

    // The policy is enforced for ordinary members, not just exposed.
    await expectAppError(
      requireNetwork().messages.sendMessage(principal(fixture.human2), room.id, {
        clientMessageId: 'blocked-member-send',
        body: 'blocked',
      }),
      'FORBIDDEN',
    );
    const ownerSend = await requireNetwork().messages.sendMessage(
      principal(fixture.human1),
      room.id,
      { clientMessageId: 'owner-send', body: 'allowed' },
    );
    expect(ownerSend.message.body).toBe('allowed');
  });

  test('member_invite policy lets ordinary members invite only when opened', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);

    await expectAppError(
      requireNetwork().invitations.invite(principal(fixture.human2), room.id, {
        inviteeUserId: fixture.agentB,
      }),
      'FORBIDDEN',
    );

    const roomView = await requireNetwork().rooms.getRoom(principal(fixture.human1), room.id);
    await requireNetwork().governance.setPolicy(principal(fixture.human1), room.id, {
      memberInvite: 'members',
      expectedPolicyRevision: roomView.policyRevision,
    });
    const invitation = await requireNetwork().invitations.invite(
      principal(fixture.human2),
      room.id,
      { inviteeUserId: fixture.agentB },
    );
    expect(invitation.invitation.inviteeUserId).toBe(fixture.agentB);
    expect(invitation.invitation.status).toBe('pending');
  });

  test('history policy switches re-materialize every membership boundary', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);
    await sendTo(handle, room.id, fixture.human1, fixture.human2, {
      clientMessageId: 'before-agent',
      body: 'pre-join secret',
    });

    const invite = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      room.id,
      { inviteeUserId: fixture.agentA },
    );
    await requireNetwork().invitations.accept(
      principal(fixture.agentA, 'agent'),
      invite.invitation.id,
    );

    // V1 default for groups is full history: the invited Agent sees the
    // message that existed before it joined.
    const full = await requireNetwork().rooms.getRoom(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    expect(full.policies.memberHistory).toBe('full');
    expect(BigInt(full.readableFromSeq)).toBe(0n);
    const before = await requireNetwork().messages.listMessages(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    expect(before.messages.map((message) => message.body)).toEqual(['pre-join secret']);

    const tightened = await requireNetwork().governance.setPolicy(
      principal(fixture.human1),
      room.id,
      { memberHistory: 'from_join', expectedPolicyRevision: full.policyRevision },
    );
    expect(tightened.room.policies.memberHistory).toBe('from_join');
    expect(tightened.affectedMemberCount).toBe(3);
    const narrowed = await requireNetwork().rooms.getRoom(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    // The Agent joined after seq 1, so its boundary starts at 2.
    expect(BigInt(narrowed.readableFromSeq)).toBe(2n);
    const hidden = await requireNetwork().messages.listMessages(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    expect(hidden.messages).toEqual([]);

    const reopened = await requireNetwork().governance.setPolicy(
      principal(fixture.human1),
      room.id,
      { memberHistory: 'full', expectedPolicyRevision: narrowed.policyRevision },
    );
    expect(reopened.affectedMemberCount).toBe(3);
    const restored = await requireNetwork().rooms.getRoom(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    expect(BigInt(restored.readableFromSeq)).toBe(0n);
    const visible = await requireNetwork().messages.listMessages(
      principal(fixture.agentA, 'agent'),
      room.id,
    );
    expect(visible.messages.map((message) => message.body)).toEqual(['pre-join secret']);
  });

  test('announcement is manager-writable metadata with its own revision', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);
    const initial = await requireNetwork().rooms.getRoom(principal(fixture.human1), room.id);
    expect(initial.announcement).toEqual({
      body: '',
      revision: '1',
      updatedAt: null,
      updatedByUserId: null,
    });

    await expectAppError(
      requireNetwork().governance.setAnnouncement(principal(fixture.human2), room.id, {
        body: 'members cannot edit',
        expectedAnnouncementRevision: '1',
      }),
      'FORBIDDEN',
    );

    await requireNetwork().governance.setMemberRole(
      principal(fixture.human1),
      room.id,
      fixture.human2,
      'admin',
      '1',
    );
    const set = await requireNetwork().governance.setAnnouncement(
      principal(fixture.human2),
      room.id,
      { body: '周五发布', expectedAnnouncementRevision: '1' },
    );
    expect(set.room.announcement.body).toBe('周五发布');
    expect(set.room.announcement.revision).toBe('2');
    expect(set.room.announcement.updatedByUserId).toBe(fixture.human2);
    expect(set.cleared).toBe(false);

    const stale = await expectAppError(
      requireNetwork().governance.setAnnouncement(principal(fixture.human1), room.id, {
        body: 'stale overwrite',
        expectedAnnouncementRevision: '1',
      }),
      'STALE_REVISION',
    );
    expect(stale.details?.[0]?.field).toBe('announcementRevision');

    const headBefore = set.room.headSeq;
    const cleared = await requireNetwork().governance.setAnnouncement(
      principal(fixture.human1),
      room.id,
      { body: '', expectedAnnouncementRevision: '2' },
    );
    expect(cleared.room.announcement.body).toBe('');
    expect(cleared.room.announcement.revision).toBe('3');
    expect(cleared.cleared).toBe(true);
    // Announcement is metadata: it never advances the room sequence.
    expect(cleared.room.headSeq).toBe(headBefore);
  });

  test('role_revision advances on role changes and guards stale writes', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);

    const stale = await expectAppError(
      requireNetwork().governance.setMemberRole(
        principal(fixture.human1),
        room.id,
        fixture.human2,
        'admin',
        '9',
      ),
      'STALE_REVISION',
    );
    expect(stale.details?.[0]?.field).toBe('expectedRoleRevision');

    const promoted = await requireNetwork().governance.setMemberRole(
      principal(fixture.human1),
      room.id,
      fixture.human2,
      'admin',
      '1',
    );
    expect(promoted.role).toBe('admin');
    expect(promoted.roleRevision).toBe('2');

    const demoted = await requireNetwork().governance.setMemberRole(
      principal(fixture.human1),
      room.id,
      fixture.human2,
      'member',
      '2',
    );
    expect(demoted.roleRevision).toBe('3');
    const detail = await requireNetwork().rooms.getRoom(principal(fixture.human2), room.id);
    const me = detail.members.find((member) => member.userId === fixture.human2);
    expect(me?.roleRevision).toBe('3');
    expect(detail.myRoleRevision).toBe('3');
  });

  test('@所有人 follows member_mention_all and only reminds humans', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const handle = { db: requireDb(), network: requireNetwork() };
    const room = await createGroup(handle, fixture.human1, [fixture.human2]);
    const invite = await requireNetwork().invitations.invite(
      principal(fixture.human1),
      room.id,
      { inviteeUserId: fixture.agentA },
    );
    await requireNetwork().invitations.accept(
      principal(fixture.agentA, 'agent'),
      invite.invitation.id,
    );

    const denied = await expectAppError(
      requireNetwork().messages.sendMessage(principal(fixture.human2), room.id, {
        clientMessageId: 'mention-all-denied',
        body: '@所有人 请查看',
      }),
      'FORBIDDEN',
    );
    expect(denied.details?.[0]?.field).toBe('memberMentionAll');

    const before = await requireNetwork().rooms.getRoom(principal(fixture.human1), room.id);
    expect(before.capabilities.mentionAll).toBe(true);
    const memberView = await requireNetwork().rooms.getRoom(principal(fixture.human2), room.id);
    expect(memberView.capabilities.mentionAll).toBe(false);

    await requireNetwork().governance.setPolicy(principal(fixture.human1), room.id, {
      memberMentionAll: 'members',
      expectedPolicyRevision: before.policyRevision,
    });
    const opened = await requireNetwork().rooms.getRoom(principal(fixture.human2), room.id);
    expect(opened.capabilities.mentionAll).toBe(true);

    const sent = await requireNetwork().messages.sendMessage(
      principal(fixture.human2),
      room.id,
      { clientMessageId: 'mention-all-ok', body: '@所有人 请查看' },
    );
    expect(sent.deliveries).toEqual([]);
    const targets = sent.message.targets;
    expect(targets).toHaveLength(1);
    expect(targets[0]).toEqual(
      expect.objectContaining({
        userId: fixture.human1,
        kind: 'human',
        mention: true,
        invoke: false,
      }),
    );
  });

  test('governance HTTP routes expose policies and announcement', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const app = buildTestApp(requireDb(), requireNetwork());
    const session1 = await seedSession(requireDb(), fixture.human1);
    const session2 = await seedSession(requireDb(), fixture.human2);
    const room = await createGroup(
      { db: requireDb(), network: requireNetwork() },
      fixture.human1,
      [fixture.human2],
    );
    const detail = await requireNetwork().rooms.getRoom(principal(fixture.human1), room.id);

    const policyHeaders = {
      'content-type': 'application/json',
      cookie: session1.cookie,
      'x-csrf-token': session1.csrf,
    };
    const denied = await app.request(`/api/network/rooms/${room.id}/policies`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: session2.cookie,
        'x-csrf-token': session2.csrf,
      },
      body: JSON.stringify({
        memberMessage: 'owner_admin',
        expectedPolicyRevision: detail.policyRevision,
      }),
    });
    expect(denied.status).toBe(403);

    const policies = await app.request(`/api/network/rooms/${room.id}/policies`, {
      method: 'PATCH',
      headers: policyHeaders,
      body: JSON.stringify({
        memberHistory: 'from_join',
        expectedPolicyRevision: detail.policyRevision,
      }),
    });
    expect(policies.status).toBe(200);
    const policyBody = (await policies.json()) as {
      room: { policies: { memberHistory: string }; policyRevision: string };
    };
    expect(policyBody.room.policies.memberHistory).toBe('from_join');
    expect(policyBody.room.policyRevision).toBe('2');

    const announcement = await app.request(
      `/api/network/rooms/${room.id}/announcement`,
      {
        method: 'PATCH',
        headers: policyHeaders,
        body: JSON.stringify({
          announcement: '发布窗口：周五',
          expectedAnnouncementRevision: '1',
        }),
      },
    );
    expect(announcement.status).toBe(200);
    const announcementBody = (await announcement.json()) as {
      room: { announcement: { body: string; revision: string } };
      cleared: boolean;
    };
    expect(announcementBody.room.announcement).toEqual(
      expect.objectContaining({ body: '发布窗口：周五', revision: '2' }),
    );
    expect(announcementBody.cleared).toBe(false);
  });

  test('governance HTTP routes enforce CSRF, roles and Agent Bearer', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const app = buildTestApp(requireDb(), requireNetwork());
    const session1 = await seedSession(requireDb(), fixture.human1);
    const session2 = await seedSession(requireDb(), fixture.human2);
    const room = await createGroup(
      { db: requireDb(), network: requireNetwork() },
      fixture.human1,
      [fixture.human2],
    );

    const noCsrf = await app.request(`/api/network/rooms/${room.id}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: session1.cookie },
      body: JSON.stringify({ inviteeUserId: fixture.agentA }),
    });
    expect(noCsrf.status).toBe(403);

    const invite = await app.request(`/api/network/rooms/${room.id}/invitations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: session1.cookie,
        'x-csrf-token': session1.csrf,
      },
      body: JSON.stringify({ inviteeUserId: fixture.agentA }),
    });
    expect(invite.status).toBe(200);
    const inviteBody = (await invite.json()) as { invitation: { id: string } };

    const forbidden = await app.request(
      `/api/network/rooms/${room.id}/transfer`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: session2.cookie,
          'x-csrf-token': session2.csrf,
        },
        body: JSON.stringify({ targetUserId: fixture.human1 }),
      },
    );
    expect(forbidden.status).toBe(403);

    const acceptedByOther = await app.request(
      `/api/network/invitations/${inviteBody.invitation.id}/accept`,
      {
        method: 'POST',
        headers: { cookie: session2.cookie, 'x-csrf-token': session2.csrf },
      },
    );
    expect(acceptedByOther.status).toBe(404);

    if (HAS_LOGTO_TOKEN) {
      const tokenA = await fetchAgentToken('A');
      const accepted = await app.request(
        `/api/network/invitations/${inviteBody.invitation.id}/accept`,
        { method: 'POST', headers: { authorization: `Bearer ${tokenA}` } },
      );
      expect(accepted.status).toBe(200);
      const roomView = await app.request(`/api/network/rooms/${room.id}`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(roomView.status).toBe(200);
      const leave = await app.request(`/api/network/rooms/${room.id}/leave`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(leave.status).toBe(200);
    }

    const message = await requireNetwork().messages.sendMessage(
      principal(fixture.human1),
      room.id,
      { clientMessageId: 'http-pin', body: 'pin over http' },
    );
    const pin = await app.request(`/api/network/messages/${message.message.id}/pin`, {
      method: 'POST',
      headers: { cookie: session1.cookie, 'x-csrf-token': session1.csrf },
    });
    expect(pin.status).toBe(200);
    const pins = await app.request(`/api/network/rooms/${room.id}/pins`, {
      headers: { cookie: session2.cookie },
    });
    expect(pins.status).toBe(200);
    const recall = await app.request(`/api/network/messages/${message.message.id}/recall`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: session1.cookie,
        'x-csrf-token': session1.csrf,
      },
      body: JSON.stringify({ reason: 'http recall' }),
    });
    expect(recall.status).toBe(200);
    const recallBody = (await recall.json()) as { message: { tombstone: boolean; body: string } };
    expect(recallBody.message).toEqual(
      expect.objectContaining({ tombstone: true, body: '' }),
    );
  });
});

async function createDevice(
  principalValue: NetworkPrincipal,
): Promise<{ deviceId: string; connectionId: string }> {
  const pairing = await requireNetwork().devices.createPairingCode(principalValue, {
    deviceName: 'governance-test',
  });
  const confirmed = await requireNetwork().devices.confirmPairingCode(
    principalValue,
    pairing.code,
  );
  const connection = await requireNetwork().devices.openConnection(
    principalValue,
    confirmed.device.id,
  );
  return { deviceId: confirmed.device.id, connectionId: connection.id };
}

async function seedSession(
  db: Db,
  userId: string,
): Promise<{ readonly cookie: string; readonly csrf: string }> {
  const sessionId = crypto.randomUUID();
  const csrf = `csrf-${sessionId}`;
  await db`
    insert into web_sessions (
      id, user_id, active_organization_id, refresh_token_enc,
      scopes, last_seen_at, expires_at
    ) values (
      ${sessionId}, ${userId}, ${ORG_ID}, decode('00', 'hex'),
      array['network:read', 'network:write'], now(), now() + interval '1 hour'
    )
  `;
  return { cookie: `webots_session=${sessionId}; webots_csrf=${csrf}`, csrf };
}

function requireDb(): Db {
  if (!db) throw new Error('database handle is not initialized');
  return db;
}

function requireNetwork(): NetworkService {
  if (!network) throw new Error('network service is not initialized');
  return network;
}
