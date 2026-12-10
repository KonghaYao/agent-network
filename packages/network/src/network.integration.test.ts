import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { AppError } from '@webots/contracts';
import { createDb, runMigrations, type Db } from '@webots/db';
import { createNetworkService, type NetworkService } from './index.ts';
import {
  buildTestApp,
  createGroup,
  expectAppError,
  expectRejects,
  fetchAgentToken,
  HAS_LOGTO_TOKEN,
  ORG_ID,
  principal,
  roomState,
  seedFixture,
  sendTo,
  type DatabaseHandle,
} from './network.integration.support.ts';

const TEST_URL = process.env.TEST_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_network_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

let handle: DatabaseHandle | undefined;

describeDb('network core (real PostgreSQL)', () => {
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
    expect(result.applied).toEqual([
      '0001_identity_project.sql',
      '0002_files.sql',
      '0003_network_core.sql',
      '0004_device_connections.sql',
      '0005_project_board.sql',
      '0006_file_refs_foreign_keys.sql',
      '0007_coordinator.sql',
      '0008_agent_management.sql',
      '0009_social_governance.sql',
      '0010_room_workspace.sql',
      '0011_task_personal_hides.sql',
      '0012_contact_annotations.sql',
      '0013_coordinator_proactive.sql',
      '0014_message_thread_quote.sql',
      '0015_message_search.sql',
      '0016_room_policies.sql',
      '0017_attachment_cleanup.sql',
      '0018_meetings.sql',
    ]);
    const again = await runMigrations(db);
    expect(again.applied).toEqual([]);
    handle = { db, network: createNetworkService(db) };
  });

  afterAll(async () => {
    await handle?.db.end({ timeout: 4 });
  });

  beforeEach(async () => {
    const db = requireHandle().db;
    await db.unsafe(
      'truncate table users, organizations, event_streams restart identity cascade',
    );
  });

  test('0003 installs tables, unique constraints and rejects invalid shapes', async () => {
    const { db } = requireHandle();
    const fixture = await seedFixture(db, false);

    const tables = (await db`
      select table_name from information_schema.tables
      where table_schema = 'webots'
      order by table_name
    `) as unknown as { table_name: string }[];
    const names = tables.map((row) => row.table_name);
    for (const table of [
      'rooms',
      'room_memberships',
      'messages',
      'message_targets',
      'message_attachments',
      'read_positions',
      'deliveries',
      'delivery_attempts',
      'event_streams',
      'events',
      'outbox',
      'cursors',
      'inbox_state',
      'connections',
    ]) {
      expect(names).toContain(table);
    }

    const constraints = (await db`
      select conname from pg_constraint
      where conrelid = 'webots.messages'::regclass
    `) as unknown as { conname: string }[];
    expect(constraints.map((row) => row.conname)).toEqual(
      expect.arrayContaining([
        'messages_room_seq_key',
        'messages_client_message_key',
        'messages_reply_same_room_fkey',
      ]),
    );

    // Direct shape: a group cannot carry a direct pair.
    await expectRejects(db`
      insert into rooms (
        organization_id, kind, created_by, direct_user_low, direct_user_high
      ) values (
        ${ORG_ID}, 'group', ${fixture.human1}, ${fixture.human1}, ${fixture.human2}
      )
    `);


    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.human2,
      fixture.agentA,
    ]);
    const messageId = crypto.randomUUID();
    await db`
      insert into messages (
        id, room_id, sender_user_id, room_seq, client_message_id,
        content_hash, body
      ) values (
        ${messageId}, ${room.id}, ${fixture.human1}, 1,
        'm-1', ${'0'.repeat(64)}, 'hello'
      )
    `;
    await expectRejects(db`
      insert into messages (
        id, room_id, sender_user_id, room_seq, client_message_id,
        content_hash, body
      ) values (
        ${crypto.randomUUID()}, ${room.id}, ${fixture.human2}, 1,
        'm-2', ${'0'.repeat(64)}, 'duplicate seq'
      )
    `);
    await expectRejects(db`
      insert into message_targets (message_id, user_id, mention, invoke)
      values (${messageId}, ${fixture.human2}, false, false)
    `);
    await expectRejects(db`
      insert into read_positions (user_id, room_id, last_read_seq)
      values (${fixture.human1}, ${room.id}, -1)
    `);
  });

  test('direct rooms deduplicate the unordered user pair', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);

    const first = await network.rooms.createDirect(principal(fixture.human1), {
      peerUserId: fixture.human2,
    });
    const second = await network.rooms.createDirect(principal(fixture.human2), {
      peerUserId: fixture.human1,
    });

    expect(second.id).toBe(first.id);
    expect(first.kind).toBe('direct');
    expect(first.members).toHaveLength(2);
    expect(first.directPeer?.userId).toBe(fixture.human2);
    const rows = (await db`select count(*)::int as count from rooms`) as unknown as {
      count: number;
    }[];
    expect(rows[0]?.count).toBe(1);
  });

  test('group creation validates organization and room member boundaries', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);

    const room = await network.rooms.createGroup(principal(fixture.human1), {
      title: 'Core group',
      memberUserIds: [fixture.human2, fixture.agentA, fixture.agentA],
    });
    expect(room.kind).toBe('group');
    expect(room.title).toBe('Core group');
    expect(room.members).toHaveLength(3);
    expect(room.members.find((member) => member.userId === fixture.human1)?.role).toBe('owner');

    await expectAppError(
      network.rooms.createGroup(principal(fixture.human1), {
        memberUserIds: [fixture.outsider],
      }),
      'TARGET_INVALID',
    );
    await expectAppError(
      network.rooms.getRoom(principal(fixture.outsider), room.id),
      'NOT_FOUND',
    );
    await expectAppError(
      network.messages.listMessages(principal(fixture.outsider), room.id),
      'NOT_FOUND',
    );
    await expectAppError(
      network.messages.sendMessage(principal(fixture.outsider), room.id, {
        clientMessageId: crypto.randomUUID(),
        body: 'not allowed',
      }),
      'NOT_FOUND',
    );
  });

  test('Agent messages without targets auto-mention the latest active sender without dispatch', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.human2, fixture.agentA, fixture.agentB]);
    await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'auto-mention-seed', body: '先说一句',
    });

    const before = await network.deliveries.listInbox(principal(fixture.human1), {});
    const sent = await network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
      clientMessageId: 'auto-mention-agent', body: '收到',
    });
    expect(sent.message.body).toBe('收到\n@Human One');
    expect(sent.message.targets).toEqual([
      { userId: fixture.human1, displayName: 'Human One', kind: 'human', mention: true, invoke: false },
    ]);
    expect(sent.deliveries).toHaveLength(0);
    const after = await network.deliveries.listInbox(principal(fixture.human1), {});
    expect(after.pendingCount).toBe(before.pendingCount);

    const explicitEmpty = await network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
      clientMessageId: 'auto-mention-explicit-empty', body: '不追加', targets: [],
    });
    expect(explicitEmpty.message.body).toBe('不追加');
    expect(explicitEmpty.message.targets).toHaveLength(0);
    const explicitMention = await network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
      clientMessageId: 'auto-mention-explicit-mention', body: '不追加', targets: [{ userId: fixture.human2, mention: true }],
    });
    expect(explicitMention.message.body).toBe('不追加');
    expect(explicitMention.message.targets).toHaveLength(1);

    const alreadyMentioned = await network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
      clientMessageId: 'auto-mention-present', body: '回复 @Human One',
    });
    expect(alreadyMentioned.message.body).toBe('回复 @Human One');
    expect(alreadyMentioned.message.targets).toHaveLength(1);
  });

  test('Agent auto-mention ignores own latest messages and ambiguous sender names', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA, fixture.agentB]);
    await network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
      clientMessageId: 'auto-last-self', body: 'last from self', targets: [],
    });
    const ownLatest = await network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
      clientMessageId: 'auto-no-own', body: 'plain',
    });
    expect(ownLatest.message.targets).toHaveLength(0);

    const duplicateRoom = await createGroup(requireHandle(), fixture.human1, [fixture.human2, fixture.agentA]);
    await network.messages.sendMessage(principal(fixture.human1), duplicateRoom.id, {
      clientMessageId: 'auto-duplicate-seed', body: 'seed',
    });
    await db`update users set display_name = 'Human One' where id = ${fixture.human2}`;
    const ambiguous = await network.messages.sendMessage(principal(fixture.agentA, 'agent'), duplicateRoom.id, {
      clientMessageId: 'auto-duplicate', body: 'plain',
    });
    expect(ambiguous.message.targets).toHaveLength(0);
  });

  test('mentions remind without creating deliveries; only invoke dispatches', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.agentB,
    ]);

    const mentioned = await network.messages.sendMessage(
      principal(fixture.human1),
      room.id,
      {
        clientMessageId: 'mention-only',
        body: '@Agent A please read this',
        targets: [{ userId: fixture.agentA, mention: true }],
      },
    );
    expect(mentioned.deliveries).toHaveLength(0);
    expect(mentioned.message.targets).toHaveLength(1);
    expect(mentioned.message.targets[0]?.invoke).toBe(false);

    const invoked = await network.messages.sendMessage(
      principal(fixture.human1),
      room.id,
      {
        clientMessageId: 'invoke-both',
        body: 'work item',
        targets: [
          { userId: fixture.agentA, mention: true, invoke: true },
          { userId: fixture.agentB, invoke: true },
        ],
      },
    );
    expect(invoked.deliveries).toHaveLength(2);
    expect(new Set(invoked.deliveries.map((item) => item.recipientUserId))).toEqual(
      new Set([fixture.agentA, fixture.agentB]),
    );

    const deliveries = (await db`
      select recipient_user_id, status from deliveries order by recipient_user_id
    `) as unknown as { recipient_user_id: string; status: string }[];
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((row) => row.status === 'pending')).toBe(true);

    const inbox = (await db`
      select user_id, pending_count from inbox_state order by user_id
    `) as unknown as { user_id: string; pending_count: number }[];
    expect(inbox).toHaveLength(2);
    expect(inbox.every((row) => row.pending_count === 1)).toBe(true);
  });

  test('text @Agent dispatches when targets are omitted; replies do not', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.agentB,
    ]);

    const first = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'plain-1',
      body: '@Agent A 请处理',
    });
    expect(first.deliveries).toHaveLength(1);
    expect(first.deliveries[0]?.recipientUserId).toBe(fixture.agentA);
    expect(first.message.targets).toEqual([
      { userId: fixture.agentA, displayName: 'Agent A', kind: 'agent', mention: true, invoke: true },
    ]);

    const reply = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'plain-2',
      body: 'reply without invoke',
      replyToMessageId: first.message.id,
    });
    expect(reply.deliveries).toHaveLength(0);

    const rows = (await db`select count(*)::int as count from deliveries`) as unknown as {
      count: number;
    }[];
    expect(rows[0]?.count).toBe(1);
  });

  test('text @Human is mention-only and code/URL content is not an instruction', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.human2,
      fixture.agentA,
    ]);

    const mentioned = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'text-human',
      body: '@Human Two 看一下',
    });
    expect(mentioned.deliveries).toHaveLength(0);
    expect(mentioned.message.targets).toEqual([
      {
        userId: fixture.human2,
        displayName: 'Human Two',
        kind: 'human',
        mention: true,
        invoke: false,
      },
    ]);

    // V1 parity: a human mention is a personal reminder, not a delivery and
    // not pending work. It lands in the recipient's inbox stream with no
    // pending_count change.
    const reminders = (await db`
      select type, payload from events
      where stream_key = ${`inbox:${fixture.human2}`}
        and type = 'mention.reminder'
    `) as unknown as { type: string; payload: Record<string, unknown> }[];
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.payload.messageId).toBe(mentioned.message.id);
    expect(reminders[0]?.payload.roomId).toBe(room.id);
    const pending = (await db`
      select pending_count from inbox_state where user_id = ${fixture.human2}
    `) as unknown as { pending_count: number }[];
    expect(pending[0]?.pending_count ?? 0).toBe(0);

    const mentionInbox = await network.deliveries.listInbox(principal(fixture.human2), {
      category: 'notification',
    });
    expect(mentionInbox.events.map((event) => event.type)).toEqual(['mention.reminder']);
    expect(mentionInbox.pendingCount).toBe(0);

    const quoted = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'text-code',
      body: '```\n@Agent A 请看\n```\nhttps://example.test/@Agent A',
    });
    expect(quoted.deliveries).toHaveLength(0);
    expect(quoted.message.targets).toHaveLength(0);
  });

  test('explicit targets win over text mentions and do not duplicate', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.agentB,
    ]);

    const explicit = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'explicit-wins',
      body: '@Agent A 请看',
      targets: [{ userId: fixture.agentB, invoke: true }],
    });
    expect(explicit.deliveries).toHaveLength(1);
    expect(explicit.deliveries[0]?.recipientUserId).toBe(fixture.agentB);
    expect(explicit.message.targets).toHaveLength(1);
    expect(explicit.message.targets[0]?.userId).toBe(fixture.agentB);

    const explicitEmptyFromAgent = await network.messages.sendMessage(
      principal(fixture.agentA, 'agent'),
      room.id,
      {
        clientMessageId: 'agent-empty-targets',
        body: '@Agent B 请看',
        targets: [],
      },
    );
    expect(explicitEmptyFromAgent.deliveries).toHaveLength(0);
    expect(explicitEmptyFromAgent.message.targets).toHaveLength(0);
  });

  test('ambiguous text names, human invoke and self invoke are rejected', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.human2,
      fixture.agentA,
    ]);
    const duplicateA = await addMemberUser(network, db, room.id, fixture.human1, 'human', 'Same Name');
    await addMemberUser(network, db, room.id, fixture.human1, 'human', 'Same Name');

    await expectAppError(
      network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: 'ambiguous-name',
        body: '@Same Name 你好',
      }),
      'INVALID_ARGUMENT',
    );

    await expectAppError(
      network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: 'human-invoke',
        targets: [{ userId: fixture.human2, invoke: true }],
      }),
      'INVALID_ARGUMENT',
    );

    await expectAppError(
      network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: 'self-invoke',
        targets: [{ userId: fixture.human1, invoke: true }],
      }),
      'INVALID_ARGUMENT',
    );
    expect(typeof duplicateA).toBe('string');
  });

  test('invoke and mention lists are capped at eight', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.human2]);
    const agents: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      agents.push(
        await addMemberUser(
          network,
          db,
          room.id,
          fixture.human1,
          'agent',
          `Cap Agent ${String(index)}`,
        ),
      );
    }
    await expectAppError(
      network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: 'invoke-limit',
        targets: agents.map((userId) => ({ userId, invoke: true })),
      }),
      'INVALID_ARGUMENT',
    );

    const humans: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      humans.push(
        await addMemberUser(
          network,
          db,
          room.id,
          fixture.human1,
          'human',
          `Cap Human ${String(index)}`,
        ),
      );
    }
    await expectAppError(
      network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: 'mention-limit',
        targets: humans.map((userId) => ({ userId, mention: true })),
      }),
      'INVALID_ARGUMENT',
    );
  });

  test('post-commit message observers cannot fail a committed send', async () => {
    const { db } = requireHandle();
    const fixture = await seedFixture(db, false);
    let observed = 0;
    const hooked = createNetworkService(db, {
      onMessageCommitted: () => {
        observed += 1;
        throw new Error('observer failed');
      },
    });
    const room = await hooked.rooms.createGroup(principal(fixture.human1), {
      memberUserIds: [fixture.agentA],
    });

    const result = await hooked.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'post-commit-observer',
      body: 'observer must not roll back',
      targets: [{ userId: fixture.agentA, invoke: true }],
    });

    expect(observed).toBe(1);
    expect(result.deliveries).toHaveLength(1);
    const rows = (await db`
      select count(*)::int as count from messages where id = ${result.message.id}
    `) as unknown as { count: number }[];
    expect(rows[0]?.count).toBe(1);
  });

  test('room previews and sender delivery states respect visibility', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    await useFromJoin(room.id, fixture.human1);

    await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'preview-before-join',
      body: 'before human two joined',
      targets: [{ userId: fixture.agentA, mention: true }],
    });
    await network.rooms.addMember(principal(fixture.human1), room.id, fixture.human2);

    const joinedRooms = await network.rooms.listRooms(principal(fixture.human2));
    expect(joinedRooms.find((item) => item.id === room.id)?.lastMessagePreview).toBeNull();

    const invoked = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'preview-after-join',
      body: 'work item visible to all members',
      targets: [{ userId: fixture.agentA, invoke: true }],
    });
    const summary = (await network.rooms.listRooms(principal(fixture.human1))).find(
      (item) => item.id === room.id,
    );
    expect(summary?.lastMessagePreview).toBe('work item visible to all members');
    expect(summary?.lastMessageSenderName).toBe('Human One');
    const detail = await network.rooms.getRoom(principal(fixture.human1), room.id);
    expect(detail.lastMessagePreview).toBe('work item visible to all members');
    const joinedAfter = (await network.rooms.listRooms(principal(fixture.human2))).find(
      (item) => item.id === room.id,
    );
    expect(joinedAfter?.lastMessagePreview).toBe('work item visible to all members');

    const sent = await network.deliveries.listSentInRoom(principal(fixture.human1), room.id);
    expect(sent.map((delivery) => delivery.sourceMessageId)).toEqual([invoked.message.id]);
    expect(sent[0]?.status).toBe('pending');
    expect(await network.deliveries.listSentInRoom(principal(fixture.agentA), room.id)).toEqual([]);
    await expectAppError(
      network.deliveries.listSentInRoom(principal(fixture.outsider), room.id),
      'NOT_FOUND',
    );

    const claimed = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      invoked.deliveries[0]?.id ?? '',
      {},
    );
    expect(claimed.status).toBe('claimed');
    const afterClaim = await network.deliveries.listSentInRoom(
      principal(fixture.human1),
      room.id,
    );
    expect(afterClaim[0]?.status).toBe('claimed');
  });

  test('idempotent resend returns the original message and deliveries', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);

    const input = {
      requestId: 'req-send-1',
      clientMessageId: 'client-send-1',
      body: 'same request',
      targets: [{ userId: fixture.agentA, invoke: true }] as const,
    };
    const first = await network.messages.sendMessage(principal(fixture.human1), room.id, input);
    const second = await network.messages.sendMessage(principal(fixture.human1), room.id, input);

    expect(second.replayed).toBe(true);
    expect(second.message.id).toBe(first.message.id);
    expect(second.message.roomSeq).toBe(first.message.roomSeq);
    expect(second.deliveries.map((item) => item.id)).toEqual(
      first.deliveries.map((item) => item.id),
    );

    const messages = (await db`select count(*)::int as count from messages`) as unknown as {
      count: number;
    }[];
    expect(messages[0]?.count).toBe(1);
    const deliveries = (await db`
      select count(*)::int as count from deliveries
    `) as unknown as { count: number }[];
    expect(deliveries[0]?.count).toBe(1);

    await expectAppError(
      network.messages.sendMessage(principal(fixture.human1), room.id, {
        requestId: 'req-send-2',
        clientMessageId: 'client-send-1',
        body: 'different content',
      }),
      'CONFLICT',
    );
    await expectAppError(
      network.messages.sendMessage(principal(fixture.human1), room.id, {
        requestId: 'req-send-1',
        clientMessageId: 'client-send-2',
        body: 'same request key, different parameters',
      }),
      'CONFLICT',
    );
  });

  test('send status returns the committed message and never creates one', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'status-send-1',
      body: 'committed once',
      targets: [{ userId: fixture.agentA, invoke: true }],
    });

    const found = await network.messages.getSendStatus(
      principal(fixture.human1),
      room.id,
      'status-send-1',
    );
    expect(found.status).toBe('sent');
    if (found.status !== 'sent') throw new Error('expected sent');
    expect(found.result.replayed).toBe(true);
    expect(found.result.message.id).toBe(sent.message.id);
    expect(found.result.deliveries.map((item) => item.id)).toEqual(
      sent.deliveries.map((item) => item.id),
    );

    const missing = await network.messages.getSendStatus(
      principal(fixture.human1),
      room.id,
      'status-never-sent',
    );
    expect(missing).toEqual({ status: 'not_found' });

    const count = (await db`select count(*)::int as count from messages`) as unknown as {
      count: number;
    }[];
    expect(count[0]?.count).toBe(1);

    await network.messages.recallMessage(principal(fixture.human1), sent.message.id, {
      reason: 'status test',
    });
    const recalled = await network.messages.getSendStatus(
      principal(fixture.human1),
      room.id,
      'status-send-1',
    );
    expect(recalled.status).toBe('sent');
    if (recalled.status !== 'sent') throw new Error('expected sent');
    expect(recalled.result.message.tombstone).toBe(true);

    // A policy switch can move the readable window past an already committed
    // message. The sender's own reconciliation must still find it, otherwise a
    // lost response would turn into a permanent 500.
    await db`
      update room_memberships
      set readable_from_seq = ${BigInt(sent.message.roomSeq) + 1n}
      where room_id = ${room.id} and user_id = ${fixture.human1}
    `;
    const afterPolicy = await network.messages.getSendStatus(
      principal(fixture.human1),
      room.id,
      'status-send-1',
    );
    expect(afterPolicy.status).toBe('sent');
    if (afterPolicy.status !== 'sent') throw new Error('expected sent');
    expect(afterPolicy.result.message.id).toBe(sent.message.id);
  });

  test('stream and pin quote projection respect the from-join history boundary', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    await useFromJoin(room.id, fixture.human1);

    const parent = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'quote-parent-before-join',
      body: '加入前的父消息内容',
    });
    await network.rooms.addMember(principal(fixture.human1), room.id, fixture.human2);
    const reply = await network.messages.sendMessage(
      principal(fixture.agentA, 'agent'),
      room.id,
      {
        clientMessageId: 'quote-reply-after-join',
        body: '加入后的回复',
        replyToMessageId: parent.message.id,
      },
    );

    const membershipRows = (await db`
      select readable_from_event_seq
      from room_memberships
      where room_id = ${room.id} and user_id = ${fixture.human2} and left_at is null
      limit 1
    `) as unknown as { readable_from_event_seq: string | number | bigint }[];
    const boundary = BigInt(membershipRows[0]?.readable_from_event_seq ?? 1);
    const joinStream = await network.streams.readWebStream(
      principal(fixture.human2),
      { kind: 'room', roomId: room.id },
      { afterSeq: (boundary - 1n).toString(), limit: 50 },
    );
    const streamedReply = joinStream.messages.find((message) => message.id === reply.message.id);
    expect(streamedReply).toBeDefined();
    expect(streamedReply?.quote).toBeNull();

    const ownerStream = await network.streams.readWebStream(
      principal(fixture.human1),
      { kind: 'room', roomId: room.id },
      { afterSeq: '0', limit: 50 },
    );
    const ownerReply = ownerStream.messages.find((message) => message.id === reply.message.id);
    expect(ownerReply?.quote?.preview).toBe('加入前的父消息内容');

    await network.messages.pinMessage(principal(fixture.human1), reply.message.id);
    const joinedPins = await network.messages.listPins(principal(fixture.human2), room.id);
    expect(joinedPins).toHaveLength(1);
    expect(joinedPins[0]?.message.quote).toBeNull();
    const ownerPins = await network.messages.listPins(principal(fixture.human1), room.id);
    expect(ownerPins[0]?.message.quote?.preview).toBe('加入前的父消息内容');
  });

  test('Agent reply depth gates only new dispatch', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.agentB,
    ]);
    const root = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'depth-root',
      body: '协作深度根消息',
    });

    let parentId = root.message.id;
    let sender = fixture.agentA;
    let recipient = fixture.agentB;
    for (let hop = 1; hop <= 4; hop += 1) {
      const sent = await network.messages.sendMessage(principal(sender, 'agent'), room.id, {
        clientMessageId: `depth-${String(hop)}`,
        body: `第 ${String(hop)} 跳`,
        replyToMessageId: parentId,
        targets: [{ userId: recipient, invoke: true }],
      });
      expect(sent.message.hop).toBe(hop);
      expect(sent.message.rootId).toBe(root.message.id);
      parentId = sent.message.id;
      [sender, recipient] = [recipient, sender];
    }

    await expectAppError(
      network.messages.sendMessage(principal(sender, 'agent'), room.id, {
        clientMessageId: 'depth-5-dispatch',
        body: '超过深度的新派发',
        replyToMessageId: parentId,
        targets: [{ userId: recipient, invoke: true }],
      }),
      'CONFLICT',
    );
    const plain = await network.messages.sendMessage(principal(sender, 'agent'), room.id, {
      clientMessageId: 'depth-5-plain',
      body: '超过深度但只是回复',
      replyToMessageId: parentId,
    });
    expect(plain.message.hop).toBe(5);
    expect(plain.message.rootId).toBe(root.message.id);
    expect(plain.deliveries).toHaveLength(0);
  });

  test('a root exhausted its 32 deliveries rejects new dispatch but not plain replies', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.agentB,
    ]);
    const root = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'budget-root',
      body: 'root 预算根消息',
    });
    for (let index = 1; index <= 32; index += 1) {
      await network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
        clientMessageId: `budget-reply-${String(index)}`,
        body: `预算内回复 ${String(index)}`,
        replyToMessageId: root.message.id,
        targets: [{ userId: fixture.agentB, invoke: true }],
      });
    }

    await expectAppError(
      network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
        clientMessageId: 'budget-overflow',
        body: '超过 root 预算',
        replyToMessageId: root.message.id,
        targets: [{ userId: fixture.agentB, invoke: true }],
      }),
      'CONFLICT',
    );
    const plain = await network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
      clientMessageId: 'budget-plain',
      body: '预算外纯回复',
      replyToMessageId: root.message.id,
    });
    expect(plain.message.replyToMessageId).toBe(root.message.id);
    expect(plain.deliveries).toHaveLength(0);
  });

  test('an Agent reply can attach its active claim and continue root/hop', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.agentB,
    ]);
    const source = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'claim-source',
      body: '请处理这个任务',
    });
    const deliveryId = source.deliveries[0]?.id ?? '';
    const claimed = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      deliveryId,
      {},
    );
    expect(claimed.claimId).not.toBeNull();

    const claimReplyInput = {
      clientMessageId: 'claim-reply',
      body: '已接手，正在处理',
      claim: {
        deliveryId,
        attempt: claimed.attempt,
        claimId: claimed.claimId ?? '',
      },
    };
    const attached = await network.messages.sendMessage(
      principal(fixture.agentA, 'agent'),
      room.id,
      claimReplyInput,
    );
    expect(attached.message.replyToMessageId).toBe(source.message.id);
    expect(attached.message.rootId).toBe(source.message.id);
    expect(attached.message.hop).toBe(1);
    // Attaching a reply never changes delivery state.
    const sent = await network.deliveries.listSentInRoom(principal(fixture.human1), room.id);
    expect(sent.find((delivery) => delivery.id === deliveryId)?.status).toBe('claimed');

    await expectAppError(
      network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
        clientMessageId: 'claim-stale',
        body: '过期 claim',
        claim: {
          deliveryId,
          attempt: claimed.attempt + 1,
          claimId: claimed.claimId ?? '',
        },
      }),
      'STALE_ATTEMPT',
    );
    await expectAppError(
      network.messages.sendMessage(principal(fixture.agentB, 'agent'), room.id, {
        clientMessageId: 'claim-foreign',
        body: '别人的 claim',
        claim: {
          deliveryId,
          attempt: claimed.attempt,
          claimId: claimed.claimId ?? '',
        },
      }),
      'STALE_ATTEMPT',
    );

    await network.deliveries.finish(principal(fixture.agentA, 'agent'), deliveryId, {
      attempt: claimed.attempt,
      claimId: claimed.claimId ?? '',
    });
    await expectAppError(
      network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
        clientMessageId: 'claim-finished',
        body: '完成后的 claim',
        claim: {
          deliveryId,
          attempt: claimed.attempt,
          claimId: claimed.claimId ?? '',
        },
      }),
      'CLAIM_CONFLICT',
    );

    // A lost response retried after completion still replays the committed
    // message instead of failing on the now-finished claim.
    const replay = await network.messages.sendMessage(
      principal(fixture.agentA, 'agent'),
      room.id,
      claimReplyInput,
    );
    expect(replay.replayed).toBe(true);
    expect(replay.message.id).toBe(attached.message.id);
  });

  test('completing a delivery can write the final reply atomically', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const source = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'final-source',
      body: '请给出最终答复',
    });
    const deliveryId = source.deliveries[0]?.id ?? '';
    const claimed = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      deliveryId,
      {},
    );

    const finished = await network.deliveries.finish(
      principal(fixture.agentA, 'agent'),
      deliveryId,
      {
        attempt: claimed.attempt,
        claimId: claimed.claimId ?? '',
        finalBody: '最终答复：已完成',
        clientMessageId: 'final-reply',
      },
    );
    expect(finished.status).toBe('completed');

    const page = await network.messages.listMessages(principal(fixture.human1), room.id);
    const finalMessage = page.messages.find((message) => message.body === '最终答复：已完成');
    expect(finalMessage).toBeDefined();
    expect(finalMessage?.replyToMessageId).toBe(source.message.id);
    expect(finalMessage?.rootId).toBe(source.message.id);
    expect(finalMessage?.hop).toBe(1);
    // The final reply never dispatches new work.
    const deliveries = await db`
      select count(*)::int as count from deliveries where room_id = ${room.id}
    ` as unknown as { count: number }[];
    expect(deliveries[0]?.count).toBe(1);

    // Replaying the completed finish is idempotent and does not duplicate the reply.
    await network.deliveries.finish(principal(fixture.agentA, 'agent'), deliveryId, {
      attempt: claimed.attempt,
      claimId: claimed.claimId ?? '',
      finalBody: '最终答复：已完成',
      clientMessageId: 'final-reply',
    });
    const afterReplay = await network.messages.listMessages(
      principal(fixture.human1),
      room.id,
    );
    expect(
      afterReplay.messages.filter((message) => message.body === '最终答复：已完成'),
    ).toHaveLength(1);

    await expectAppError(
      network.deliveries.finish(principal(fixture.agentA, 'agent'), deliveryId, {
        attempt: claimed.attempt,
        claimId: claimed.claimId ?? '',
        finalBody: '另一条最终答复',
        clientMessageId: 'final-reply-other',
      }),
      'CONFLICT',
    );

    const second = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'final-source-2',
      body: '第二件工作',
    });
    const secondId = second.deliveries[0]?.id ?? '';
    const secondClaim = await network.deliveries.claim(
      principal(fixture.agentA, 'agent'),
      secondId,
      {},
    );
    await expectAppError(
      network.deliveries.finish(principal(fixture.agentA, 'agent'), secondId, {
        attempt: secondClaim.attempt,
        claimId: secondClaim.claimId ?? '',
        finalBody: '   ',
      }),
      'INVALID_ARGUMENT',
    );
  });

  test('an invalid target rejects the whole send and leaves no partial writes', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const before = await roomState(db, room.id);

    await expectAppError(
      network.messages.sendMessage(principal(fixture.human1), room.id, {
        requestId: 'req-invalid-target',
        clientMessageId: 'invalid-target',
        body: 'must not persist',
        targets: [
          { userId: fixture.agentA, invoke: true },
          { userId: fixture.outsider, invoke: true },
        ],
      }),
      'TARGET_INVALID',
    );

    expect(await roomState(db, room.id)).toEqual(before);
    const idempotency = (await db`
      select count(*)::int as count from idempotency_keys
    `) as unknown as { count: number }[];
    expect(idempotency[0]?.count).toBe(0);
  });

  test('a failure after the message insert rolls back every write', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const countWrites = async () => {
      const rows = (await db`
        select
          (select count(*)::int from messages) as messages,
          (select count(*)::int from message_targets) as targets,
          (select count(*)::int from deliveries) as deliveries,
          (select count(*)::int from events) as events,
          (select count(*)::int from outbox) as outbox,
          (select count(*)::int from idempotency_keys) as idempotency
      `) as unknown as {
        messages: number;
        targets: number;
        deliveries: number;
        events: number;
        outbox: number;
        idempotency: number;
      }[];
      return rows[0];
    };
    const baseline = await countWrites();

    await db.unsafe(`
      create function webots.test_fail_delivery_event() returns trigger
      language plpgsql as $$
      begin
        if new.type = 'delivery.created' then
          raise exception 'forced delivery event failure' using errcode = '23514';
        end if;
        return new;
      end
      $$
    `);
    await db.unsafe(`
      create trigger test_fail_delivery_event
      before insert on webots.events
      for each row execute function webots.test_fail_delivery_event()
    `);

    try {
      await expectRejects(
        network.messages.sendMessage(principal(fixture.human1), room.id, {
          requestId: 'req-rollback',
          clientMessageId: 'rollback',
          body: 'rollback me',
          targets: [{ userId: fixture.agentA, invoke: true }],
        }),
      );
    } finally {
      await db.unsafe('drop trigger if exists test_fail_delivery_event on webots.events');
      await db.unsafe('drop function if exists webots.test_fail_delivery_event()');
    }

    expect(await countWrites()).toEqual(baseline);
    const roomRows = (await db`
      select head_seq from rooms where id = ${room.id}
    `) as unknown as { head_seq: string | number }[];
    expect(String(roomRows[0]?.head_seq)).toBe('0');
  });

  test('delivery report records progress without ending the claim', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'report-progress',
    });
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');
    const agent = principal(fixture.agentA, 'agent');
    const claimed = await network.deliveries.claim(agent, delivery.id, {});

    const reported = await network.deliveries.report(agent, delivery.id, {
      attempt: claimed.attempt,
      claimId: claimed.claimId ?? '',
      report: '正在复现问题',
    });
    expect(reported.status).toBe('claimed');
    expect(reported.attempt).toBe(claimed.attempt);

    const attempts = (await db`
      select report, reported_at from delivery_attempts
      where delivery_id = ${delivery.id} and attempt = ${claimed.attempt}
    `) as unknown as { report: string | null; reported_at: Date | null }[];
    expect(attempts[0]?.report).toBe('正在复现问题');
    expect(attempts[0]?.reported_at).not.toBeNull();

    const roomEvents = (await db`
      select type, payload from events
      where stream_key = ${`room:${room.id}`} and type = 'delivery.progress'
      order by stream_seq
    `) as unknown as { type: string; payload: Record<string, unknown> }[];
    expect(roomEvents).toHaveLength(1);
    expect(roomEvents[0]?.payload.deliveryId).toBe(delivery.id);
    expect(roomEvents[0]?.payload.recipientUserId).toBe(fixture.agentA);
    expect(roomEvents[0]?.payload.report).toBe('正在复现问题');

    const pending = (await db`
      select pending_count from inbox_state where user_id = ${fixture.agentA}
    `) as unknown as { pending_count: number }[];
    expect(pending[0]?.pending_count).toBe(0);

    await expectAppError(
      network.deliveries.report(agent, delivery.id, {
        attempt: claimed.attempt,
        claimId: crypto.randomUUID(),
        report: 'stale',
      }),
      'STALE_ATTEMPT',
    );
  });

  test('sender can cancel and retry; recalled sources are never requeued', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.human2,
    ]);
    const sender = principal(fixture.human1);
    const agent = principal(fixture.agentA, 'agent');
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'cancel-retry',
    });
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');

    // A member who is neither recipient, sender nor owner cannot see/control it.
    await expectAppError(
      network.deliveries.cancel(principal(fixture.human2), delivery.id, {}),
      'NOT_FOUND',
    );

    const claimed = await network.deliveries.claim(agent, delivery.id, {});
    const cancelled = await network.deliveries.cancel(sender, delivery.id, {
      reason: '不再需要',
    });
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelledAt).not.toBeNull();
    await expectAppError(
      network.deliveries.claim(agent, delivery.id, {}),
      'CLAIM_CONFLICT',
    );
    const cancelledAgain = await network.deliveries.cancel(sender, delivery.id, {});
    expect(cancelledAgain.status).toBe('cancelled');

    const retried = await network.deliveries.retry(sender, delivery.id, {
      attempt: claimed.attempt,
    });
    expect(retried.status).toBe('pending');
    expect(retried.claimId).toBeNull();
    const claimedAgain = await network.deliveries.claim(agent, delivery.id, {});
    expect(claimedAgain.attempt).toBe(claimed.attempt + 1);

    await network.deliveries.fail(agent, delivery.id, {
      attempt: claimedAgain.attempt,
      claimId: claimedAgain.claimId ?? '',
      reason: '无法完成',
    });
    const retriedAfterFail = await network.deliveries.retry(sender, delivery.id, {
      attempt: claimedAgain.attempt,
    });
    expect(retriedAfterFail.status).toBe('pending');

    const second = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'cancel-retry-recalled',
    });
    const secondDelivery = second.deliveries[0];
    if (!secondDelivery) throw new Error('delivery missing');
    const secondClaim = await network.deliveries.claim(agent, secondDelivery.id, {});
    await network.deliveries.fail(agent, secondDelivery.id, {
      attempt: secondClaim.attempt,
      claimId: secondClaim.claimId ?? '',
      reason: 'failed before recall',
    });
    await network.messages.recallMessage(sender, second.message.id, {});
    const conflict = await expectAppError(
      network.deliveries.retry(sender, secondDelivery.id, {
        attempt: secondClaim.attempt,
      }),
      'CONFLICT',
    );
    expect(conflict.details?.[0]?.reason).toBe('message_recalled');
  });

  test('agent replies persist root/hop and quotes respect the reader boundary', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    await useFromJoin(room.id, fixture.human1);
    const human = principal(fixture.human1);
    const agent = principal(fixture.agentA, 'agent');

    const root = await network.messages.sendMessage(human, room.id, {
      clientMessageId: 'thread-root',
      body: '线程根消息',
    });
    // Join after the root, before the Agent reply: the reply itself is visible
    // but its parent quote must stay outside the new member's boundary.
    await network.rooms.addMember(human, room.id, fixture.human2);

    const reply1 = await network.messages.sendMessage(agent, room.id, {
      clientMessageId: 'thread-reply-1',
      body: 'Agent 回复根消息',
      replyToMessageId: root.message.id,
    });
    expect(reply1.message.rootId).toBe(root.message.id);
    expect(reply1.message.hop).toBe(1);

    const reply2 = await network.messages.sendMessage(agent, room.id, {
      clientMessageId: 'thread-reply-2',
      body: 'Agent 继续回复',
      replyToMessageId: reply1.message.id,
    });
    expect(reply2.message.rootId).toBe(root.message.id);
    expect(reply2.message.hop).toBe(2);
    expect(reply2.message.quote).toMatchObject({
      messageId: reply1.message.id,
      senderUserId: fixture.agentA,
      senderKind: 'agent',
      preview: 'Agent 回复根消息 @Human One',
    });

    const humanReply = await network.messages.sendMessage(human, room.id, {
      clientMessageId: 'thread-human-reply',
      body: '人类开启新一轮',
      replyToMessageId: reply2.message.id,
    });
    expect(humanReply.message.rootId).toBeNull();
    expect(humanReply.message.hop).toBe(0);

    const stored = (await db`
      select root_id, hop from messages
      where id = any(${[reply1.message.id, reply2.message.id, humanReply.message.id]}::uuid[])
      order by room_seq
    `) as unknown as { root_id: string | null; hop: number }[];
    expect(stored).toEqual([
      { root_id: root.message.id, hop: 1 },
      { root_id: root.message.id, hop: 2 },
      { root_id: null, hop: 0 },
    ]);

    const senderPage = await network.messages.listMessages(human, room.id, { limit: 10 });
    expect(
      senderPage.messages.find((message) => message.id === reply1.message.id)?.quote,
    ).toMatchObject({ messageId: root.message.id, senderDisplayName: 'Human One' });

    const newcomerPage = await network.messages.listMessages(
      principal(fixture.human2),
      room.id,
      { limit: 10 },
    );
    const newcomerReply = newcomerPage.messages.find(
      (message) => message.id === reply1.message.id,
    );
    expect(newcomerReply?.replyToMessageId).toBe(root.message.id);
    expect(newcomerReply?.quote).toBeNull();

    await network.messages.recallMessage(human, root.message.id, {});
    const afterRecall = await network.messages.listMessages(human, room.id, { limit: 10 });
    const recalledQuote = afterRecall.messages.find(
      (message) => message.id === reply1.message.id,
    );
    expect(recalledQuote?.replyToMessageId).toBe(root.message.id);
    expect(recalledQuote?.quote).toBeNull();
  });

  test('history projects per-recipient deliveries only to the sender', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.agentB,
    ]);
    const sent = await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'two-recipients',
      body: '两位 Agent 一起看',
      targets: [
        { userId: fixture.agentA, invoke: true },
        { userId: fixture.agentB, invoke: true },
      ],
    });
    expect(sent.deliveries).toHaveLength(2);
    const first = sent.deliveries.find((delivery) => delivery.recipientUserId === fixture.agentA);
    if (!first) throw new Error('delivery missing');
    await network.deliveries.claim(principal(fixture.agentA, 'agent'), first.id, {});

    const page = await network.messages.listMessages(principal(fixture.human1), room.id, {
      limit: 10,
    });
    const own = page.messages.find((message) => message.id === sent.message.id);
    expect(own?.deliveryStates).toMatchObject({
      total: 2,
      pending: 1,
      claimed: 1,
      recipients: expect.arrayContaining([
        expect.objectContaining({ recipientUserId: fixture.agentA, status: 'claimed' }),
        expect.objectContaining({ recipientUserId: fixture.agentB, status: 'pending' }),
      ]),
    });

    const other = await network.messages.listMessages(
      principal(fixture.agentA, 'agent'),
      room.id,
      { limit: 10 },
    );
    expect(other.messages.find((message) => message.id === sent.message.id)?.deliveryStates).toBeNull();
  });

  test('only one concurrent claim wins; attempts are unique', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'claim-race',
    });
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');

    const outcomes = await Promise.allSettled([
      network.deliveries.claim(principal(fixture.agentA, 'agent'), delivery.id, {}),
      network.deliveries.claim(principal(fixture.agentA, 'agent'), delivery.id, {}),
    ]);
    const fulfilled = outcomes.filter((item) => item.status === 'fulfilled');
    const rejected = outcomes.filter((item) => item.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const failure = rejected[0] as PromiseRejectedResult;
    expect(failure.reason).toBeInstanceOf(AppError);
    expect((failure.reason as AppError).code).toBe('CLAIM_CONFLICT');

    const attempts = (await db`
      select attempt, claim_id, outcome from delivery_attempts
    `) as unknown as { attempt: number; claim_id: string; outcome: string | null }[];
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.attempt).toBe(1);
    const current = (await db`
      select status, attempt, claim_id from deliveries where id = ${delivery.id}
    `) as unknown as { status: string; attempt: number; claim_id: string }[];
    expect(current[0]?.status).toBe('claimed');
    expect(current[0]?.attempt).toBe(1);
    expect(current[0]?.claim_id).toBe(attempts[0]?.claim_id);
  });

  test('stale attempts and expired leases are rejected', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'lease-race',
    });
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');
    const agent = principal(fixture.agentA, 'agent');

    const first = await network.deliveries.claim(agent, delivery.id, { leaseSeconds: 1 });
    await expectAppError(
      network.deliveries.finish(agent, delivery.id, {
        attempt: first.attempt,
        claimId: crypto.randomUUID(),
      }),
      'STALE_ATTEMPT',
    );

    await Bun.sleep(1100);
    const second = await network.deliveries.claim(agent, delivery.id, {});
    expect(second.attempt).toBe(2);
    expect(second.claimId).not.toBe(first.claimId);

    await expectAppError(
      network.deliveries.finish(agent, delivery.id, {
        attempt: first.attempt,
        claimId: first.claimId ?? '',
      }),
      'STALE_ATTEMPT',
    );

    const attempts = (await db`
      select attempt, outcome from delivery_attempts order by attempt
    `) as unknown as { attempt: number; outcome: string | null }[];
    expect(attempts.map((row) => row.attempt)).toEqual([1, 2]);
    expect(attempts[0]?.outcome).toBe('released');
  });

  test('finish, fail and retry follow the conditional state machine', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const agent = principal(fixture.agentA, 'agent');
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'state-machine',
    });
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');

    const claimed = await network.deliveries.claim(agent, delivery.id, {});
    const completed = await network.deliveries.finish(agent, delivery.id, {
      attempt: claimed.attempt,
      claimId: claimed.claimId ?? '',
      report: 'done',
    });
    expect(completed.status).toBe('completed');
    const replayed = await network.deliveries.finish(agent, delivery.id, {
      attempt: claimed.attempt,
      claimId: claimed.claimId ?? '',
    });
    expect(replayed.status).toBe('completed');
    await expectAppError(
      network.deliveries.fail(agent, delivery.id, {
        attempt: claimed.attempt,
        claimId: claimed.claimId ?? '',
        reason: 'late failure',
      }),
      'DELIVERY_STATE_INVALID',
    );

    const secondSend = await sendTo(
      requireHandle(),
      room.id,
      fixture.human1,
      fixture.agentA,
      { clientMessageId: 'state-machine-2' },
    );
    const secondDelivery = secondSend.deliveries[0];
    if (!secondDelivery) throw new Error('delivery missing');
    const pairing = await network.devices.createPairingCode(agent, {
      deviceName: 'state-machine',
    });
    const confirmed = await network.devices.confirmPairingCode(agent, pairing.code);
    const connection = await network.devices.openConnection(agent, confirmed.device.id);
    const secondClaim = await network.deliveries.claim(agent, secondDelivery.id, {
      deviceId: confirmed.device.id,
      connectionId: connection.id,
    });
    const failed = await network.deliveries.fail(agent, secondDelivery.id, {
      attempt: secondClaim.attempt,
      claimId: secondClaim.claimId ?? '',
      reason: 'retryable',
    });
    expect(failed.status).toBe('failed');
    expect(failed.lastError).toBe('retryable');

    const retried = await network.deliveries.retry(agent, secondDelivery.id, {
      attempt: secondClaim.attempt,
      claimId: secondClaim.claimId ?? '',
    });
    expect(retried.status).toBe('pending');
    expect(retried.claimId).toBeNull();
    const claimedAgain = await network.deliveries.claim(agent, secondDelivery.id, {});
    expect(claimedAgain.attempt).toBe(2);
    await network.deliveries.finish(agent, secondDelivery.id, {
      attempt: claimedAgain.attempt,
      claimId: claimedAgain.claimId ?? '',
    });

    const pending = (await db`
      select pending_count from inbox_state where user_id = ${fixture.agentA}
    `) as unknown as { pending_count: number }[];
    expect(pending[0]?.pending_count).toBe(0);
  });

  test('delivery state changes emit room receipts without advancing head or unread', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'delivery-events',
    });
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');
    const agent = principal(fixture.agentA, 'agent');
    const before = await roomState(db, room.id);
    const beforeRead = (await db`
      select coalesce(rp.last_read_seq, 0)::text as last_read_seq,
             (r.head_seq - coalesce(rp.last_read_seq, 0))::int as unread
      from rooms r
      left join read_positions rp
        on rp.room_id = r.id and rp.user_id = ${fixture.human1}
      where r.id = ${room.id}
    `) as unknown as { last_read_seq: string; unread: number }[];

    const claimed = await network.deliveries.claim(agent, delivery.id, {});
    await network.deliveries.renew(agent, delivery.id, {
      attempt: claimed.attempt,
      claimId: claimed.claimId ?? '',
    });
    await network.deliveries.fail(agent, delivery.id, {
      attempt: claimed.attempt,
      claimId: claimed.claimId ?? '',
      reason: 'needs another pass',
    });
    const retried = await network.deliveries.retry(agent, delivery.id, {
      attempt: claimed.attempt,
      claimId: claimed.claimId ?? '',
    });
    expect(retried.status).toBe('pending');
    const claimedAgain = await network.deliveries.claim(agent, delivery.id, {});
    const completed = await network.deliveries.finish(agent, delivery.id, {
      attempt: claimedAgain.attempt,
      claimId: claimedAgain.claimId ?? '',
    });
    expect(completed.status).toBe('completed');

    const roomEvents = (await db`
      select type, payload from events
      where stream_key = ${`room:${room.id}`}
        and type like 'delivery.%'
      order by stream_seq
    `) as unknown as { type: string; payload: Record<string, unknown> }[];
    expect(roomEvents.map((event) => event.type)).toEqual([
      'delivery.claimed',
      'delivery.renewed',
      'delivery.failed',
      'delivery.retried',
      'delivery.claimed',
      'delivery.completed',
    ]);
    for (const event of roomEvents) {
      expect(event.payload.deliveryId).toBe(delivery.id);
      expect(event.payload.messageId).toBe(sent.message.id);
      expect(event.payload.recipientUserId).toBe(fixture.agentA);
    }
    expect(roomEvents[2]?.payload.reason).toBe('needs another pass');
    expect(roomEvents[5]?.payload.attempt).toBe(2);

    const after = await roomState(db, room.id);
    expect(after.headSeq).toBe(before.headSeq);
    expect(after.messages).toBe(before.messages);
    expect(after.events).toBe(before.events + roomEvents.length);
    const afterRead = (await db`
      select coalesce(rp.last_read_seq, 0)::text as last_read_seq,
             (r.head_seq - coalesce(rp.last_read_seq, 0))::int as unread
      from rooms r
      left join read_positions rp
        on rp.room_id = r.id and rp.user_id = ${fixture.human1}
      where r.id = ${room.id}
    `) as unknown as { last_read_seq: string; unread: number }[];
    expect(afterRead[0]).toEqual(beforeRead[0]);

    const outbox = (await db`
      select count(*)::int as count from outbox o
      join events e on e.id = o.event_id
      where e.stream_key = ${`room:${room.id}`}
        and e.type like 'delivery.%'
    `) as unknown as { count: number }[];
    expect(outbox[0]?.count).toBe(roomEvents.length);
  });

  test('finalizeFromRun is idempotent and maps terminal run states', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const before = await roomState(db, room.id);

    const statuses = ['succeeded', 'failed', 'cancelled'] as const;
    const expected = ['completed', 'failed', 'cancelled'] as const;
    for (const [index, runStatus] of statuses.entries()) {
      const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
        clientMessageId: `finalize-${runStatus}`,
      });
      const delivery = sent.deliveries[0];
      if (!delivery) throw new Error('delivery missing');
      const runId = crypto.randomUUID();
      const result = await network.deliveries.finalizeFromRun({
        deliveryId: delivery.id,
        runId,
        runStatus,
        expectedRecipientUserId: fixture.agentA,
        expectedSourceMessageId: sent.message.id,
        reason: runStatus === 'failed' ? 'run_failed' : null,
      });
      expect(result?.changed).toBe(true);
      expect(result?.delivery.status).toBe(expected[index]);
      expect(result?.delivery.attempt).toBe(1);
      if (runStatus === 'failed') {
        expect(result?.delivery.lastError).toBe('run_failed');
      }

      const replay = await network.deliveries.finalizeFromRun({
        deliveryId: delivery.id,
        runId,
        runStatus,
        expectedRecipientUserId: fixture.agentA,
        expectedSourceMessageId: sent.message.id,
      });
      expect(replay?.changed).toBe(false);
      expect(replay?.delivery.status).toBe(expected[index]);

      const events = (await db`
        select type, payload from events
        where stream_key = ${`room:${room.id}`}
          and entity_id = ${delivery.id}
        order by stream_seq
      `) as unknown as { type: string; payload: Record<string, unknown> }[];
      expect(events).toHaveLength(1);
      expect(events[0]?.type).toBe(`delivery.${expected[index]}`);
      expect(events[0]?.payload.runId).toBe(runId);
    }

    const after = await roomState(db, room.id);
    expect(after.headSeq).toBe(String(Number(before.headSeq) + 3));
    expect(after.events).toBe(before.events + statuses.length * 2);
    const pending = (await db`
      select pending_count from inbox_state where user_id = ${fixture.agentA}
    `) as unknown as { pending_count: number }[];
    expect(pending[0]?.pending_count).toBe(0);
  });

  test('recall cancels open deliveries with a room receipt', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'recall-receipt',
    });
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');
    const before = await roomState(db, room.id);

    await network.messages.recallMessage(principal(fixture.human1), sent.message.id, {});

    const roomEvents = (await db`
      select type, payload from events
      where stream_key = ${`room:${room.id}`}
        and type = 'delivery.cancelled'
      order by stream_seq
    `) as unknown as { type: string; payload: Record<string, unknown> }[];
    expect(roomEvents).toHaveLength(1);
    expect(roomEvents[0]?.payload.deliveryId).toBe(delivery.id);
    expect(roomEvents[0]?.payload.reason).toBe('message_recalled');
    expect((await roomState(db, room.id)).headSeq).toBe(before.headSeq);
  });

  test('membership removal cancels the member deliveries with room receipts', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'membership-receipt',
    });
    await network.rooms.removeMember(principal(fixture.human1), room.id, fixture.agentA);

    const roomEvents = (await db`
      select type, payload from events
      where stream_key = ${`room:${room.id}`}
        and type = 'delivery.cancelled'
      order by stream_seq
    `) as unknown as { type: string; payload: Record<string, unknown> }[];
    expect(roomEvents).toHaveLength(1);
    expect(roomEvents[0]?.payload.deliveryId).toBe(sent.deliveries[0]?.id);
  });

  test('message views expose delivery_states only to the sender', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'delivery-projection',
    });
    await network.deliveries.claim(principal(fixture.agentA, 'agent'), sent.deliveries[0]?.id ?? '', {});

    const page = await network.messages.listMessages(principal(fixture.human1), room.id, {
      limit: 10,
    });
    const own = page.messages.find((message) => message.id === sent.message.id);
    expect(own?.deliveryStates).toEqual({
      total: 1,
      pending: 0,
      claimed: 1,
      completed: 0,
      failed: 0,
      cancelled: 0,
      claimedAt: expect.any(String),
      updatedAt: expect.any(String),
      recipients: [
        {
          deliveryId: sent.deliveries[0]!.id,
          recipientUserId: fixture.agentA,
          status: 'claimed',
          attempt: 1,
          claimedAt: expect.any(String),
          updatedAt: expect.any(String),
        },
      ],
    });

    const recipientPage = await network.messages.listMessages(
      principal(fixture.agentA, 'agent'),
      room.id,
      { limit: 10 },
    );
    const recipientView = recipientPage.messages.find((message) => message.id === sent.message.id);
    expect(recipientView?.deliveryStates).toBeNull();
  });

  test('membership removal cancels work and old generations cannot send', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'membership-removal',
    });
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');

    await network.rooms.removeMember(principal(fixture.human1), room.id, fixture.agentA);
    const cancelled = (await db`
      select status from deliveries where id = ${delivery.id}
    `) as unknown as { status: string }[];
    expect(cancelled[0]?.status).toBe('cancelled');

    await expectAppError(
      network.deliveries.claim(principal(fixture.agentA, 'agent'), delivery.id, {}),
      'CLAIM_CONFLICT',
    );
    await expectAppError(
      network.rooms.getRoom(principal(fixture.agentA, 'agent'), room.id),
      'NOT_FOUND',
    );

    const oldGeneration = sent.message.roomSeq;
    const added = await network.rooms.addMember(
      principal(fixture.human1),
      room.id,
      fixture.agentA,
    );
    expect(added.generation).not.toBe('1');

    await expectAppError(
      network.messages.sendMessage(principal(fixture.agentA, 'agent'), room.id, {
        clientMessageId: 'old-generation',
        senderMembershipGeneration: '1',
        body: 'stale member',
      }),
      'MEMBERSHIP_GENERATION_STALE',
    );
    const accepted = await network.messages.sendMessage(
      principal(fixture.agentA, 'agent'),
      room.id,
      {
        clientMessageId: 'new-generation',
        senderMembershipGeneration: added.generation,
        body: `fresh member after seq ${oldGeneration}`,
      },
    );
    expect(accepted.message.roomSeq).toBe('2');
  });

  test('history paginates by cursor and read positions only move forward', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    for (let index = 1; index <= 5; index += 1) {
      await network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: `page-${index}`,
        body: `message ${index}`,
      });
    }

    const firstPage = await network.messages.listMessages(principal(fixture.human1), room.id, {
      limit: 2,
    });
    expect(firstPage.messages.map((message) => message.roomSeq)).toEqual(['4', '5']);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).toBe('4');
    expect(firstPage.watermark).toBe('5');

    const secondPage = await network.messages.listMessages(principal(fixture.human1), room.id, {
      beforeSeq: firstPage.nextCursor ?? undefined,
      limit: 2,
    });
    expect(secondPage.messages.map((message) => message.roomSeq)).toEqual(['2', '3']);
    expect(secondPage.hasMore).toBe(true);
    expect(secondPage.nextCursor).toBe('2');

    const thirdPage = await network.messages.listMessages(principal(fixture.human1), room.id, {
      beforeSeq: secondPage.nextCursor ?? undefined,
      limit: 2,
    });
    expect(thirdPage.messages.map((message) => message.roomSeq)).toEqual(['1']);
    expect(thirdPage.hasMore).toBe(false);
    expect(thirdPage.nextCursor).toBeNull();

    const after = await network.messages.listMessages(principal(fixture.human1), room.id, {
      afterSeq: '3',
      limit: 10,
    });
    expect(after.messages.map((message) => message.roomSeq)).toEqual(['4', '5']);
    expect(after.hasMore).toBe(false);

    // Gap catch-up must hand the client an explicit continuation instead of
    // presenting the page watermark as fully read.
    const gapFirst = await network.messages.listMessages(principal(fixture.human1), room.id, {
      afterSeq: '1',
      limit: 2,
    });
    expect(gapFirst.messages.map((message) => message.roomSeq)).toEqual(['2', '3']);
    expect(gapFirst.hasMore).toBe(true);
    expect(gapFirst.nextCursor).toBe('3');
    const gapSecond = await network.messages.listMessages(principal(fixture.human1), room.id, {
      afterSeq: gapFirst.nextCursor ?? undefined,
      limit: 2,
    });
    expect(gapSecond.messages.map((message) => message.roomSeq)).toEqual(['4', '5']);
    expect(gapSecond.hasMore).toBe(false);

    expect(
      (await network.messages.markRead(principal(fixture.human1), room.id, {
        lastReadSeq: 2,
      })).lastReadSeq,
    ).toBe('2');
    expect(
      (await network.messages.markRead(principal(fixture.human1), room.id, {
        lastReadSeq: 1,
      })).lastReadSeq,
    ).toBe('2');
    expect(
      (await network.messages.markRead(principal(fixture.human1), room.id, {
        lastReadSeq: 5,
      })).lastReadSeq,
    ).toBe('5');
    // V1 parity: an out-of-range watermark is clamped to the room head, never
    // rejected and never allowed to jump past what exists.
    expect(
      (await network.messages.markRead(principal(fixture.human1), room.id, {
        lastReadSeq: 6,
      })).lastReadSeq,
    ).toBe('5');
  });

  test('unread respects readableFrom and a rejoin starts a fresh read window', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    await useFromJoin(room.id, fixture.human1);
    for (let index = 1; index <= 3; index += 1) {
      await network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: `pre-join-${index}`,
        body: `before join ${index}`,
      });
    }

    await network.rooms.addMember(principal(fixture.human1), room.id, fixture.human2);
    const joined = await network.rooms.getRoom(principal(fixture.human2), room.id);
    expect(joined.readableFromSeq).toBe('4');
    expect(joined.unreadCount).toBe(0);
    expect(joined.unreadFromSeq).toBeNull();
    const joinedList = await network.rooms.listRooms(principal(fixture.human2));
    expect(joinedList.find((candidate) => candidate.id === room.id)?.unreadCount).toBe(0);

    // Read the whole visible window, then leave and rejoin. The old watermark
    // must not leak into the new generation.
    expect(
      (await network.messages.markRead(principal(fixture.human2), room.id, {
        lastReadSeq: 3,
      })).lastReadSeq,
    ).toBe('4');
    await network.rooms.removeMember(principal(fixture.human1), room.id, fixture.human2);
    const reads = (await db`
      select last_read_seq from read_positions
      where room_id = ${room.id} and user_id = ${fixture.human2}
    `) as unknown as { last_read_seq: string | number | bigint }[];
    expect(reads).toHaveLength(0);

    await network.rooms.addMember(principal(fixture.human1), room.id, fixture.human2);
    // The boundary itself is readable: when the first post-join message
    // arrives at `head == readableFrom`, it must count as unread.
    await network.messages.sendMessage(principal(fixture.human1), room.id, {
      clientMessageId: 'post-join-4',
      body: 'after rejoin 4',
    });
    const firstReadable = await network.rooms.getRoom(principal(fixture.human2), room.id);
    expect(firstReadable.readableFromSeq).toBe('4');
    expect(firstReadable.unreadCount).toBe(1);
    expect(firstReadable.unreadFromSeq).toBe('4');
    const firstReadableList = await network.rooms.listRooms(principal(fixture.human2));
    expect(
      firstReadableList.find((candidate) => candidate.id === room.id)?.unreadCount,
    ).toBe(1);

    for (let index = 5; index <= 6; index += 1) {
      await network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: `post-join-${index}`,
        body: `after rejoin ${index}`,
      });
    }

    const detail = await network.rooms.getRoom(principal(fixture.human2), room.id);
    expect(detail.readableFromSeq).toBe('4');
    expect(detail.unreadCount).toBe(3);
    expect(detail.unreadFromSeq).toBe('4');
    const list = await network.rooms.listRooms(principal(fixture.human2));
    expect(list.find((candidate) => candidate.id === room.id)?.unreadCount).toBe(3);

    const page = await network.messages.listMessages(principal(fixture.human2), room.id, {
      limit: 10,
    });
    expect(page.messages.map((message) => message.roomSeq)).toEqual(['4', '5', '6']);

    // G09: the server clamps into [readableFrom, head] and returns what it
    // actually persisted. Reading the first readable message leaves 5 and 6.
    expect(
      (await network.messages.markRead(principal(fixture.human2), room.id, {
        lastReadSeq: 1,
      })).lastReadSeq,
    ).toBe('4');
    const partiallyRead = await network.rooms.getRoom(principal(fixture.human2), room.id);
    expect(partiallyRead.unreadCount).toBe(2);
    expect(partiallyRead.unreadFromSeq).toBe('5');
    expect(
      (await network.messages.markRead(principal(fixture.human2), room.id, {
        lastReadSeq: 999,
      })).lastReadSeq,
    ).toBe('6');
    const afterRead = await network.rooms.getRoom(principal(fixture.human2), room.id);
    expect(afterRead.unreadCount).toBe(0);
    expect(afterRead.unreadFromSeq).toBeNull();
  });

  test('room pages, message lookup and search respect membership boundaries', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const group = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    await useFromJoin(group.id, fixture.human1);
    const direct = await network.rooms.createDirect(principal(fixture.human1), {
      peerUserId: fixture.human2,
    });
    for (let index = 1; index <= 3; index += 1) {
      await network.messages.sendMessage(principal(fixture.human1), group.id, {
        clientMessageId: `search-${index}`,
        body: `unique needle ${index}`,
      });
    }

    const firstPage = await network.rooms.listRoomsPage(principal(fixture.human1), {
      limit: 1,
    });
    expect(firstPage.rooms).toHaveLength(1);
    expect(firstPage.nextCursor).not.toBeNull();
    const secondPage = await network.rooms.listRoomsPage(principal(fixture.human1), {
      limit: 1,
      cursor: firstPage.nextCursor,
    });
    expect(secondPage.rooms).toHaveLength(1);
    expect(secondPage.rooms[0]?.id).not.toBe(firstPage.rooms[0]?.id);
    expect(secondPage.hasMore).toBe(false);

    const detail = await network.rooms.getRoom(principal(fixture.human1), group.id);
    expect(detail.readableFromSeq).toBe('0');

    const located = await network.messages.getMessage(
      principal(fixture.agentA, 'agent'),
      group.id,
      (await network.messages.listMessages(principal(fixture.human1), group.id)).messages[0]
        ?.id ?? '',
    );
    expect(located.roomSeq).toBe('1');

    // A member added after history starts cannot read pre-join messages.
    await network.rooms.addMember(principal(fixture.human1), group.id, fixture.agentB);
    const newest = await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'post-join',
      body: 'post join needle',
    });
    await expectAppError(
      network.messages.getMessage(
        principal(fixture.agentB, 'agent'),
        group.id,
        located.id,
      ),
      'NOT_FOUND',
    );
    expect(
      (await network.messages.getMessage(
        principal(fixture.agentB, 'agent'),
        group.id,
        newest.message.id,
      )).id,
    ).toBe(newest.message.id);

    await db`
      insert into contact_links (owner_user_id, contact_user_id)
      values (${fixture.human1}, ${fixture.human2})
    `;
    const contacts = await network.search.search(principal(fixture.human1), {
      query: 'Human Two',
      scopes: ['contacts'],
    });
    expect(contacts.contacts.map((hit) => hit.userId)).toContain(fixture.human2);
    const notOwner = await network.search.search(principal(fixture.human2), {
      query: 'Human Two',
      scopes: ['contacts'],
    });
    expect(notOwner.contacts).toHaveLength(0);

    const visible = await network.search.search(principal(fixture.agentB, 'agent'), {
      query: 'post join needle',
      scopes: ['messages'],
    });
    expect(visible.messages.map((hit) => hit.messageId)).toContain(newest.message.id);
    const hidden = await network.search.search(principal(fixture.agentB, 'agent'), {
      query: 'unique needle 1',
      scopes: ['messages'],
    });
    expect(hidden.messages).toHaveLength(0);

    const roomHit = await network.search.search(principal(fixture.human1), {
      query: 'unique needle',
      scopes: ['rooms', 'messages'],
    });
    expect(roomHit.messages).toHaveLength(3);
    expect(direct.id).not.toBe(group.id);
  });

  test('inbox categories separate pending and receipts without claiming', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const first = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'inbox-1',
      body: 'first',
    });
    const second = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'inbox-2',
      body: 'second',
    });
    const firstDelivery = first.deliveries[0];
    const secondDelivery = second.deliveries[0];
    if (!firstDelivery || !secondDelivery) throw new Error('delivery missing');
    await network.deliveries.claim(principal(fixture.agentA, 'agent'), firstDelivery.id, {});

    const notifications = await network.deliveries.listInbox(
      principal(fixture.agentA, 'agent'),
      { category: 'notification', limit: 1 },
    );
    expect(notifications.events).toHaveLength(1);
    expect(notifications.events[0]?.type).toBe('delivery.created');
    expect(notifications.hasMore).toBe(true);

    const moreNotifications = await network.deliveries.listInbox(
      principal(fixture.agentA, 'agent'),
      { category: 'notification', afterSeq: notifications.nextCursor ?? undefined },
    );
    expect(moreNotifications.events).toHaveLength(1);

    const pending = await network.deliveries.listInbox(
      principal(fixture.agentA, 'agent'),
      { category: 'pending' },
    );
    expect(pending.events).toHaveLength(2);

    const receipts = await network.deliveries.listInbox(
      principal(fixture.agentA, 'agent'),
      { category: 'receipt' },
    );
    expect(receipts.events.map((event) => event.type)).toEqual(['delivery.claimed']);

    const statuses = (await db`
      select id, status from deliveries where id = any(${[firstDelivery.id, secondDelivery.id]}::uuid[])
    `) as unknown as { id: string; status: string }[];
    const statusById = new Map(statuses.map((row) => [row.id, row.status]));
    expect(statusById.get(firstDelivery.id)).toBe('claimed');
    expect(statusById.get(secondDelivery.id)).toBe('pending');
  });

  test('room and inbox streams advance independently and outbox matches events', async () => {
    const { network, db } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await sendTo(requireHandle(), room.id, fixture.human1, fixture.agentA, {
      clientMessageId: 'events-1',
      body: 'body must not enter event payloads',
    });
    const delivery = sent.deliveries[0];
    if (!delivery) throw new Error('delivery missing');
    await network.deliveries.claim(principal(fixture.agentA, 'agent'), delivery.id, {});

    const streams = (await db`
      select stream_key, head_seq from event_streams order by stream_key
    `) as unknown as { stream_key: string; head_seq: string | number }[];
    expect(streams).toHaveLength(2);
    expect(streams.find((row) => row.stream_key === `room:${room.id}`)?.head_seq).toBe('3');
    expect(
      streams.find((row) => row.stream_key === `inbox:${fixture.agentA}`)?.head_seq,
    ).toBe('2');

    const events = (await db`
      select stream_key, stream_seq, type, payload from events order by stream_key, stream_seq
    `) as unknown as { stream_key: string; stream_seq: string; type: string; payload: unknown }[];
    expect(events).toHaveLength(5);
    expect(events.map((row) => row.type)).toEqual([
      'delivery.created',
      'delivery.claimed',
      'room.created',
      'room.message.created',
      'delivery.claimed',
    ]);
    expect(JSON.stringify(events)).not.toContain('body must not enter event payloads');

    const outbox = (await db`select count(*)::int as count from outbox`) as unknown as {
      count: number;
    }[];
    expect(outbox[0]?.count).toBe(5);
    const published = (await db`
      select count(*)::int as count from outbox where published_at is not null
    `) as unknown as { count: number }[];
    expect(published[0]?.count).toBe(0);
  });

  test('human session and Agent Bearer share the HTTP network routes', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network);

    const unauthenticated = await app.request('/api/network/rooms');
    expect(unauthenticated.status).toBe(401);

    const noCsrf = await app.request('/api/network/rooms/direct', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`,
      },
      body: JSON.stringify({ peerUserId: fixture.human2 }),
    });
    expect(noCsrf.status).toBe(403);

    const human = await app.request('/api/network/rooms/direct', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`,
        'x-csrf-token': fixture.csrf,
      },
      body: JSON.stringify({ peerUserId: fixture.human2 }),
    });
    expect(human.status).toBe(200);
    const humanBody = (await human.json()) as { room: { id: string } };

    const humanList = await app.request('/api/network/rooms', {
      headers: { cookie: `webots_session=${fixture.sessionId}` },
    });
    expect(humanList.status).toBe(200);
    const listBody = (await humanList.json()) as { rooms: { id: string }[] };
    expect(listBody.rooms.map((room) => room.id)).toContain(humanBody.room.id);

    const humanGroup = await app.request('/api/network/rooms/group', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`,
        'x-csrf-token': fixture.csrf,
      },
      body: JSON.stringify({
        memberUserIds: [fixture.agentA, fixture.human2],
        title: 'Text mentions',
      }),
    });
    expect(humanGroup.status).toBe(200);
    const humanGroupBody = (await humanGroup.json()) as { room: { id: string } };
    // The web composer always sends `targets`, even as an empty array. Human
    // empty targets must still resolve the typed @Agent on the HTTP path.
    const textSend = await app.request(
      `/api/network/rooms/${humanGroupBody.room.id}/messages`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `webots_session=${fixture.sessionId}; webots_csrf=${fixture.csrf}`,
          'x-csrf-token': fixture.csrf,
        },
        body: JSON.stringify({
          clientMessageId: 'http-text-mention',
          body: '@Agent A please check',
          targets: [],
        }),
      },
    );
    expect(textSend.status).toBe(200);
    const textSent = (await textSend.json()) as {
      deliveries: { recipientUserId: string }[];
    };
    expect(textSent.deliveries).toHaveLength(1);
    expect(textSent.deliveries[0]?.recipientUserId).toBe(fixture.agentA);

    if (!HAS_LOGTO_TOKEN) return;
    const tokenA = await fetchAgentToken('A');
    const tokenB = await fetchAgentToken('B');
    const createGroup = await app.request('/api/network/rooms/group', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ memberUserIds: [fixture.agentB], title: 'Agents' }),
    });
    expect(createGroup.status).toBe(200);
    const group = (await createGroup.json()) as { room: { id: string } };

    const send = await app.request(`/api/network/rooms/${group.room.id}/messages`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        clientMessageId: 'bearer-send',
        body: 'agent to agent',
        targets: [{ userId: fixture.agentB, invoke: true }],
      }),
    });
    expect(send.status).toBe(200);
    const sent = (await send.json()) as {
      deliveries: { id: string; status: string }[];
    };
    expect(sent.deliveries).toHaveLength(1);

    const deliveryId = sent.deliveries[0]?.id;
    if (!deliveryId) throw new Error('delivery missing');
    const inbox = await app.request('/api/network/inbox', {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(inbox.status).toBe(200);
    const inboxBody = (await inbox.json()) as { events: { type: string }[] };
    expect(inboxBody.events.some((event) => event.type === 'delivery.created')).toBe(true);

    const claim = await app.request(`/api/network/deliveries/${deliveryId}/claim`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokenB}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(claim.status).toBe(200);
    const claimed = (await claim.json()) as {
      delivery: { attempt: number; claimId: string };
    };
    const finish = await app.request(`/api/network/deliveries/${deliveryId}/finish`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokenB}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        attempt: claimed.delivery.attempt,
        claimId: claimed.delivery.claimId,
        report: 'ok',
      }),
    });
    expect(finish.status).toBe(200);
    expect(((await finish.json()) as { delivery: { status: string } }).delivery.status).toBe(
      'completed',
    );
  });

  test('server message search returns bounded snippets, ranges and hides recall', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const group = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const longBody = `${'前缀'.repeat(80)}关键告警${'后缀'.repeat(80)}`;
    const first = await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'search-long',
      body: longBody,
    });
    const second = await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'search-short',
      body: '第二条 关键告警 记录',
    });
    const recalled = await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'search-recalled',
      body: '撤回后的关键告警',
    });
    await network.messages.recallMessage(principal(fixture.human1), recalled.message.id, {});

    const page = await network.messageSearch.search(principal(fixture.human1), group.id, {
      query: '关键告警',
      mode: 'exact',
      scope: 'room',
    });
    expect(page.hits.map((hit) => hit.messageId)).toEqual([second.message.id, first.message.id]);
    expect(page.scope).toBe('room');
    expect(page.mode).toBe('exact');
    expect(page.snapshot.headSeq).toBe('3');
    for (const hit of page.hits) {
      expect(hit.snippet.length).toBeLessThanOrEqual(162);
      expect(hit.matchRanges.length).toBeGreaterThan(0);
      expect(hit.matchRanges[0]?.start).toBeGreaterThanOrEqual(0);
      expect(hit.snippet.slice(hit.matchRanges[0]?.start, hit.matchRanges[0]?.end)).toBe(
        '关键告警',
      );
    }

    const agentPage = await network.messageSearch.search(
      principal(fixture.agentA, 'agent'),
      group.id,
      { query: '关键告警' },
    );
    expect(agentPage.hits.map((hit) => hit.messageId)).toContain(first.message.id);
    await expectAppError(
      network.messageSearch.search(principal(fixture.outsider), group.id, {
        query: '关键告警',
      }),
      'NOT_FOUND',
    );
  });

  test('server message search keeps fuzzy, Chinese and post-join boundaries', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const group = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    await useFromJoin(group.id, fixture.human1);
    await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'fuzzy-before-join',
      body: '拖拽失效，加入前的中文内容',
    });
    await network.rooms.addMember(principal(fixture.human1), group.id, fixture.human2);
    await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'fuzzy-after-join',
      body: '加入后 拉不动 的中文内容',
    });

    const fuzzy = await network.messageSearch.search(principal(fixture.human1), group.id, {
      query: '拉不动',
      mode: 'fuzzy',
      scope: 'room',
    });
    expect(fuzzy.hits).toHaveLength(2);
    expect(fuzzy.hits.some((hit) => hit.snippet.includes('拖拽失效'))).toBe(true);

    const chinese = await network.messageSearch.search(principal(fixture.human1), group.id, {
      query: '加入后',
      mode: 'exact',
      scope: 'room',
    });
    expect(chinese.hits).toHaveLength(1);
    expect(chinese.hits[0]?.snippet).toContain('加入后');

    // human2 joined after the first message, so pre-join history is invisible.
    const afterJoin = await network.messageSearch.search(principal(fixture.human2), group.id, {
      query: '中文内容',
      mode: 'exact',
      scope: 'room',
    });
    expect(afterJoin.hits).toHaveLength(1);
    expect(afterJoin.hits[0]?.snippet).toContain('加入后');
  });

  test('server message search cursor is stable while new matches arrive', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const group = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const originalIds: string[] = [];
    for (let index = 1; index <= 30; index += 1) {
      const body = index % 3 === 0 ? `目标消息 ${index}` : `其他消息 ${index}`;
      const sent = await network.messages.sendMessage(principal(fixture.human1), group.id, {
        clientMessageId: `cursor-${index}`,
        body,
      });
      if (index % 3 === 0) originalIds.push(sent.message.id);
    }

    const first = await network.messageSearch.search(principal(fixture.human1), group.id, {
      query: '目标消息',
      mode: 'exact',
      scope: 'room',
      limit: 5,
    });
    expect(first.hits).toHaveLength(5);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).not.toBeNull();

    await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'cursor-new',
      body: '目标消息 新增',
    });

    const seen = new Set(first.hits.map((hit) => hit.messageId));
    let cursor = first.nextCursor;
    while (cursor !== null) {
      const page = await network.messageSearch.search(principal(fixture.human1), group.id, {
        query: '目标消息',
        mode: 'exact',
        scope: 'room',
        limit: 5,
        cursor,
      });
      for (const hit of page.hits) {
        expect(seen.has(hit.messageId)).toBe(false);
        seen.add(hit.messageId);
      }
      cursor = page.nextCursor;
    }
    expect(seen.size).toBe(originalIds.length);
    expect([...seen].sort()).toEqual([...originalIds].sort());
  });

  test('server message search all-scope cursor excludes later messages', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const roomA = await network.rooms.createGroup(principal(fixture.human1), {
      title: '快照 A',
      memberUserIds: [fixture.agentA],
    });
    const roomB = await network.rooms.createGroup(principal(fixture.human1), {
      title: '快照 B',
      memberUserIds: [fixture.human2],
    });
    for (let index = 1; index <= 4; index += 1) {
      await network.messages.sendMessage(principal(fixture.human1), roomA.id, {
        clientMessageId: `snapshot-a-${index}`,
        body: `快照关键词 A${index}`,
      });
      await network.messages.sendMessage(principal(fixture.human1), roomB.id, {
        clientMessageId: `snapshot-b-${index}`,
        body: `快照关键词 B${index}`,
      });
    }

    const first = await network.messageSearch.search(principal(fixture.human1), roomA.id, {
      query: '快照关键词',
      mode: 'exact',
      scope: 'all',
      limit: 3,
    });
    expect(first.hits).toHaveLength(3);
    const seen = new Set(first.hits.map((hit) => hit.messageId));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await network.messages.sendMessage(principal(fixture.human1), roomA.id, {
      clientMessageId: 'snapshot-late',
      body: '快照关键词 晚到',
    });

    let cursor = first.nextCursor;
    while (cursor !== null) {
      const page = await network.messageSearch.search(principal(fixture.human1), roomA.id, {
        query: '快照关键词',
        mode: 'exact',
        scope: 'all',
        limit: 3,
        cursor,
      });
      for (const hit of page.hits) {
        expect(seen.has(hit.messageId)).toBe(false);
        seen.add(hit.messageId);
      }
      cursor = page.nextCursor;
    }
    expect(seen.size).toBe(8);
  });

  test('server message search all-scope cursor keeps microsecond ordering', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const room = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const ids: string[] = [];
    for (let index = 1; index <= 4; index += 1) {
      const sent = await network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: `micro-${index}`,
        body: `微秒关键词 ${index}`,
      });
      ids.push(sent.message.id);
    }
    const stamps = [
      '2026-01-01T00:00:00.123456Z',
      '2026-01-01T00:00:00.123457Z',
      '2026-01-01T00:00:00.123458Z',
      '2026-01-01T00:00:00.123459Z',
    ];
    for (let index = 0; index < ids.length; index += 1) {
      const stamp = stamps[index];
      const id = ids[index];
      if (stamp === undefined || id === undefined) continue;
      await db`
        update messages set created_at = ${stamp}::timestamptz
        where id = ${id}
      `;
    }

    const seen = new Set<string>();
    let page = await network.messageSearch.search(principal(fixture.human1), room.id, {
      query: '微秒关键词',
      mode: 'exact',
      scope: 'all',
      limit: 1,
    });
    for (;;) {
      for (const hit of page.hits) {
        expect(seen.has(hit.messageId)).toBe(false);
        seen.add(hit.messageId);
      }
      if (page.nextCursor === null) break;
      page = await network.messageSearch.search(principal(fixture.human1), room.id, {
        query: '微秒关键词',
        mode: 'exact',
        scope: 'all',
        limit: 1,
        cursor: page.nextCursor,
      });
    }
    expect(seen.size).toBe(ids.length);
  });

  test('server message search all scope only covers readable rooms', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const roomA = await network.rooms.createGroup(principal(fixture.human1), {
      title: '群 A',
      memberUserIds: [fixture.agentA],
    });
    const roomB = await network.rooms.createGroup(principal(fixture.human1), {
      title: '群 B',
      memberUserIds: [fixture.human2],
    });
    const roomC = await network.rooms.createGroup(principal(fixture.human1), {
      title: '群 C',
      memberUserIds: [fixture.agentB],
    });
    for (const [room, label] of [
      [roomA, 'A'],
      [roomB, 'B'],
      [roomC, 'C'],
    ] as const) {
      await network.messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: `all-scope-${label}`,
        body: `跨房关键词 ${label}`,
      });
    }

    const allA = await network.messageSearch.search(principal(fixture.human1), roomA.id, {
      query: '跨房关键词',
      mode: 'exact',
      scope: 'all',
      limit: 20,
    });
    expect(allA.hits).toHaveLength(3);
    expect(new Set(allA.hits.map((hit) => hit.roomId))).toEqual(
      new Set([roomA.id, roomB.id, roomC.id]),
    );
    expect(allA.hits.find((hit) => hit.roomId === roomA.id)?.roomTitle).toBe('群 A');

    const allB = await network.messageSearch.search(principal(fixture.human2), roomB.id, {
      query: '跨房关键词',
      mode: 'exact',
      scope: 'all',
    });
    expect(allB.hits).toHaveLength(1);
    expect(allB.hits[0]?.roomId).toBe(roomB.id);
  });

  test('server message search enforces the result limit and cursor binding', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const group = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    for (let index = 1; index <= 25; index += 1) {
      await network.messages.sendMessage(principal(fixture.human1), group.id, {
        clientMessageId: `limit-${index}`,
        body: `上限关键词 ${index}`,
      });
    }

    const page = await network.messageSearch.search(principal(fixture.human1), group.id, {
      query: '上限关键词',
      mode: 'exact',
      scope: 'room',
    });
    expect(page.hits).toHaveLength(20);
    expect(page.hasMore).toBe(true);
    await expectAppError(
      network.messageSearch.search(principal(fixture.human1), group.id, {
        query: '上限关键词',
        limit: 51,
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      network.messageSearch.search(principal(fixture.human1), group.id, {
        query: '上限关键词',
        mode: 'regex' as 'exact',
      }),
      'INVALID_ARGUMENT',
    );
    const firstCursor = page.nextCursor;
    if (firstCursor === null) throw new Error('cursor missing');
    await expectAppError(
      network.messageSearch.search(principal(fixture.human1), group.id, {
        query: '另一个词',
        cursor: firstCursor,
      }),
      'INVALID_ARGUMENT',
    );
  });

  test('server message search filters on inclusive/exclusive date bounds', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const group = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const stamps = [
      ['a', '2026-03-01T23:59:59Z'],
      ['b', '2026-03-02T00:00:00Z'],
      ['c', '2026-03-02T12:00:00Z'],
      ['d', '2026-03-03T00:00:00Z'],
    ] as const;
    const ids = new Map<string, string>();
    for (const [label, stamp] of stamps) {
      const sent = await network.messages.sendMessage(principal(fixture.human1), group.id, {
        clientMessageId: `date-${label}`,
        body: `日期过滤 ${label}`,
      });
      ids.set(label, sent.message.id);
      await db`
        update messages set created_at = ${stamp}::timestamptz
        where id = ${sent.message.id}
      `;
    }
    const search = (input: { from?: string; to?: string }) =>
      network.messageSearch.search(principal(fixture.human1), group.id, {
        query: '日期过滤',
        mode: 'exact',
        scope: 'room',
        ...input,
      });
    const order = (hits: readonly { messageId: string }[]) => hits.map((hit) => hit.messageId);
    const id = (label: string): string => {
      const value = ids.get(label);
      if (value === undefined) throw new Error(`missing message ${label}`);
      return value;
    };

    // `from` is inclusive: a message at exactly 00:00 is part of the day.
    expect(order((await search({ from: '2026-03-02' })).hits)).toEqual([
      id('d'),
      id('c'),
      id('b'),
    ]);
    // `to` is exclusive: the 00:00 boundary belongs to the next day.
    expect(order((await search({ to: '2026-03-02' })).hits)).toEqual([id('a')]);
    expect(order((await search({ from: '2026-03-02', to: '2026-03-03' })).hits)).toEqual([
      id('c'),
      id('b'),
    ]);
    // Half-open window: b (00:00) is in, c (12:00) is out.
    expect(
      order(
        (await search({ from: '2026-03-02T00:00:00Z', to: '2026-03-02T12:00:00Z' })).hits,
      ),
    ).toEqual([id('b')]);

    // Offsets and offset-less times resolve to the same instant, not host time.
    const plusEight = await search({
      from: '2026-03-02T08:00:00+08:00',
      to: '2026-03-03T08:00:00+08:00',
    });
    expect(order(plusEight.hits)).toEqual([id('c'), id('b')]);
    const noOffset = await search({ from: '2026-03-02T00:00:00', to: '2026-03-03' });
    expect(order(noOffset.hits)).toEqual([id('c'), id('b')]);
    // A UTC day equals that date everywhere in the filter, including date-only.
    expect(order((await search({ from: '2026-03-02T00:00:00Z' })).hits)).toEqual(
      order((await search({ from: '2026-03-02' })).hits),
    );

    await expectAppError(search({ from: 'not-a-date' }), 'INVALID_ARGUMENT');
    await expectAppError(search({ to: '2026-13-01' }), 'INVALID_ARGUMENT');
    await expectAppError(
      search({ from: '2026-03-03', to: '2026-03-03' }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      search({ from: '2026-03-04', to: '2026-03-02' }),
      'INVALID_ARGUMENT',
    );
  });

  test('server message search filters by one or many senders in both scopes', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const group = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.human2,
    ]);
    const fromHuman1 = await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'sender-h1-1',
      body: '发言人 一',
    });
    const fromAgent = await network.messages.sendMessage(
      principal(fixture.agentA, 'agent'),
      group.id,
      { clientMessageId: 'sender-a-1', body: '发言人 二' },
    );
    const fromHuman2 = await network.messages.sendMessage(principal(fixture.human2), group.id, {
      clientMessageId: 'sender-h2-1',
      body: '发言人 三',
    });
    const last = await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'sender-h1-2',
      body: '发言人 四',
    });

    const search = (input: {
      scope?: 'room' | 'all';
      senderUserIds?: readonly string[];
    }) =>
      network.messageSearch.search(principal(fixture.human1), group.id, {
        query: '发言人',
        mode: 'exact',
        ...input,
      });

    expect((await search({ senderUserIds: [fixture.agentA] })).hits.map((h) => h.messageId)).toEqual(
      [fromAgent.message.id],
    );
    expect(
      (await search({ senderUserIds: [fixture.human1, fixture.human2] })).hits.map(
        (h) => h.messageId,
      ),
    ).toEqual([last.message.id, fromHuman2.message.id, fromHuman1.message.id]);
    // A repeated id is de-duplicated, and an empty list means "every sender".
    expect(
      (await search({ senderUserIds: [fixture.agentA, fixture.agentA] })).hits,
    ).toHaveLength(1);
    expect((await search({ senderUserIds: [] })).hits).toHaveLength(4);
    expect(
      (await network.messageSearch.search(principal(fixture.human1), group.id, {
        query: '发言人',
        scope: 'all',
        senderUserIds: [fixture.agentA],
      })).hits.map((h) => h.messageId),
    ).toEqual([fromAgent.message.id]);

    // Senders outside the readable room set are rejected instead of returning [].
    await expectAppError(
      search({ senderUserIds: [fixture.outsider] }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      search({ scope: 'all', senderUserIds: [fixture.outsider] }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      search({ senderUserIds: ['not-a-uuid'] }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      search({
        senderUserIds: Array.from({ length: 51 }, () => crypto.randomUUID()),
      }),
      'INVALID_ARGUMENT',
    );

    // `scope=all` validates against every readable room, not only the path room.
    // human2 owns `otherRoom`; agentB belongs to no room human2 can read.
    const otherRoom = await network.rooms.createGroup(principal(fixture.human2), {
      title: '发言人另群',
      memberUserIds: [fixture.human1],
    });
    await network.messages.sendMessage(principal(fixture.human1), otherRoom.id, {
      clientMessageId: 'sender-other-room',
      body: '发言人 跨房',
    });
    const crossRoom = await network.messageSearch.search(
      principal(fixture.human2),
      otherRoom.id,
      { query: '发言人', scope: 'all', senderUserIds: [fixture.human1] },
    );
    expect(crossRoom.hits.length).toBeGreaterThan(0);
    expect(crossRoom.hits.every((hit) => hit.senderUserId === fixture.human1)).toBe(true);
    await expectAppError(
      network.messageSearch.search(principal(fixture.human2), otherRoom.id, {
        query: '发言人',
        scope: 'all',
        senderUserIds: [fixture.agentB],
      }),
      'INVALID_ARGUMENT',
    );
  });

  test('server message search cursor is bound to date and sender filters', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const group = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const senderIds: string[] = [];
    for (let index = 1; index <= 25; index += 1) {
      const sender = index % 2 === 0 ? fixture.human1 : fixture.agentA;
      const sent = await network.messages.sendMessage(
        principal(sender, sender === fixture.human1 ? 'human' : 'agent'),
        group.id,
        {
          clientMessageId: `cursor-filter-${index}`,
          body: `过滤游标 ${index}`,
        },
      );
      await db`
        update messages set created_at = ${`2026-04-01T00:${String(index).padStart(2, '0')}:00Z`}::timestamptz
        where id = ${sent.message.id}
      `;
      senderIds.push(sender);
    }
    const filters = {
      query: '过滤游标',
      mode: 'exact' as const,
      scope: 'room' as const,
      from: '2026-04-01',
      to: '2026-04-02',
      senderUserIds: [fixture.human1],
      limit: 5,
    };

    const seen = new Set<string>();
    let page = await network.messageSearch.search(principal(fixture.human1), group.id, filters);
    for (;;) {
      for (const hit of page.hits) {
        expect(seen.has(hit.messageId)).toBe(false);
        seen.add(hit.messageId);
        expect(hit.senderUserId).toBe(fixture.human1);
        expect(new Date(hit.createdAt).toISOString() >= '2026-04-01T00:00:00.000Z').toBe(true);
        expect(new Date(hit.createdAt).toISOString() < '2026-04-02T00:00:00.000Z').toBe(true);
      }
      if (page.nextCursor === null) break;
      page = await network.messageSearch.search(principal(fixture.human1), group.id, {
        ...filters,
        cursor: page.nextCursor,
      });
    }
    expect(seen.size).toBe(senderIds.filter((id) => id === fixture.human1).length);

    // Any filter change invalidates the snapshot cursor.
    const first = await network.messageSearch.search(principal(fixture.human1), group.id, filters);
    if (first.nextCursor === null) throw new Error('cursor missing');
    const stale = first.nextCursor;
    await expectAppError(
      network.messageSearch.search(principal(fixture.human1), group.id, {
        ...filters,
        cursor: stale,
        from: '2026-03-31',
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      network.messageSearch.search(principal(fixture.human1), group.id, {
        ...filters,
        cursor: stale,
        to: '2026-04-03',
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      network.messageSearch.search(principal(fixture.human1), group.id, {
        ...filters,
        cursor: stale,
        senderUserIds: [fixture.agentA],
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      network.messageSearch.search(principal(fixture.human1), group.id, {
        ...filters,
        cursor: stale,
        senderUserIds: [],
      }),
      'INVALID_ARGUMENT',
    );
    // Same filters resume cleanly and never repeat the first page.
    const resumed = await network.messageSearch.search(principal(fixture.human1), group.id, {
      ...filters,
      cursor: stale,
    });
    const firstPage = new Set(first.hits.map((hit) => hit.messageId));
    expect(resumed.hits.some((hit) => firstPage.has(hit.messageId))).toBe(false);
    expect(resumed.hits.length).toBeGreaterThan(0);
  });

  test('server message search combines query, date, sender and scope', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const roomA = await network.rooms.createGroup(principal(fixture.human1), {
      title: '组合 A',
      memberUserIds: [fixture.agentA],
    });
    const roomB = await network.rooms.createGroup(principal(fixture.human1), {
      title: '组合 B',
      memberUserIds: [fixture.agentA],
    });
    const sendAt = async (
      roomId: string,
      sender: string,
      label: string,
      stamp: string,
    ): Promise<string> => {
      const sent = await network.messages.sendMessage(
        principal(sender, sender === fixture.human1 ? 'human' : 'agent'),
        roomId,
        {
          clientMessageId: `combo-${label}`,
          body: `组合关键词 ${label}`,
        },
      );
      await db`update messages set created_at = ${stamp}::timestamptz where id = ${sent.message.id}`;
      return sent.message.id;
    };
    const inA = await sendAt(roomA.id, fixture.human1, 'a-in', '2026-05-01T10:00:00Z');
    await sendAt(roomA.id, fixture.agentA, 'a-agent', '2026-05-01T11:00:00Z');
    await sendAt(roomA.id, fixture.human1, 'a-late', '2026-05-02T10:00:00Z');
    const inB = await sendAt(roomB.id, fixture.human1, 'b-in', '2026-05-01T12:00:00Z');

    const all = await network.messageSearch.search(principal(fixture.human1), roomA.id, {
      query: '组合关键词',
      mode: 'exact',
      scope: 'all',
      from: '2026-05-01',
      to: '2026-05-02',
      senderUserIds: [fixture.human1],
    });
    expect(new Set(all.hits.map((hit) => hit.messageId))).toEqual(new Set([inA, inB]));
    const roomOnly = await network.messageSearch.search(principal(fixture.human1), roomA.id, {
      query: '组合关键词',
      mode: 'exact',
      scope: 'room',
      from: '2026-05-01',
      to: '2026-05-02',
      senderUserIds: [fixture.human1],
    });
    expect(roomOnly.hits.map((hit) => hit.messageId)).toEqual([inA]);
  });

  test('HTTP message search route parses mode/scope and keeps auth boundaries', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network);
    const group = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    const sent = await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'http-search',
      body: 'HTTP 搜索命中',
    });
    await db`
      update messages set created_at = '2026-06-01T09:00:00Z'::timestamptz
      where id = ${sent.message.id}
    `;
    const query = new URLSearchParams({
      q: 'HTTP 搜索',
      mode: 'exact',
      scope: 'room',
      limit: '5',
    });
    const response = await app.request(
      `/api/network/rooms/${group.id}/messages/search?${query.toString()}`,
      { headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` } },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      mode: string;
      scope: string;
      hits: { messageId: string; matchRanges: { start: number; end: number }[] }[];
    };
    expect(body.mode).toBe('exact');
    expect(body.scope).toBe('room');
    expect(body.hits).toHaveLength(1);
    expect(body.hits[0]?.matchRanges.length).toBeGreaterThan(0);

    // `from`/`to` and both sender spellings parse from the query string.
    const filtered = new URLSearchParams({
      q: 'HTTP 搜索',
      from: '2026-06-01',
      to: '2026-06-02',
      senderUserIds: fixture.human1,
    });
    const filteredResponse = await app.request(
      `/api/network/rooms/${group.id}/messages/search?${filtered.toString()}`,
      { headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` } },
    );
    expect(filteredResponse.status).toBe(200);
    expect(((await filteredResponse.json()) as { hits: unknown[] }).hits).toHaveLength(1);
    const alias = await app.request(
      `/api/network/rooms/${group.id}/messages/search?${new URLSearchParams({
        q: 'HTTP 搜索',
        from: '2026-06-02',
        sender: `${fixture.human1},${fixture.human1}`,
      }).toString()}`,
      { headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` } },
    );
    expect(alias.status).toBe(200);
    expect(((await alias.json()) as { hits: unknown[] }).hits).toHaveLength(0);

    const badDate = await app.request(
      `/api/network/rooms/${group.id}/messages/search?${new URLSearchParams({
        q: 'HTTP 搜索',
        from: '2026-13-40',
      }).toString()}`,
      { headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` } },
    );
    expect(badDate.status).toBe(400);
    const badSender = await app.request(
      `/api/network/rooms/${group.id}/messages/search?${new URLSearchParams({
        q: 'HTTP 搜索',
        senderUserIds: fixture.outsider,
      }).toString()}`,
      { headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` } },
    );
    expect(badSender.status).toBe(400);
    const inverted = await app.request(
      `/api/network/rooms/${group.id}/messages/search?${new URLSearchParams({
        q: 'HTTP 搜索',
        from: '2026-06-02',
        to: '2026-06-01',
      }).toString()}`,
      { headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` } },
    );
    expect(inverted.status).toBe(400);

    const anonymous = await app.request(`/api/network/rooms/${group.id}/messages/search?q=HTTP`);
    expect(anonymous.status).toBe(401);

    const invalid = await app.request(
      `/api/network/rooms/${group.id}/messages/search?q=HTTP&mode=regex`,
      { headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` } },
    );
    expect(invalid.status).toBe(400);
  });

  test('frequent mention suggestions aggregate only the viewer active members', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, false);
    const group = await createGroup(requireHandle(), fixture.human1, [
      fixture.agentA,
      fixture.agentB,
      fixture.human2,
    ]);
    const sendMention = (clientMessageId: string, userId: string) =>
      network.messages.sendMessage(principal(fixture.human1), group.id, {
        clientMessageId,
        body: clientMessageId,
        targets: [{ userId, mention: true }],
      });

    const first = await sendMention('mention-a-1', fixture.agentA);
    await sendMention('mention-a-2', fixture.agentA);
    await sendMention('mention-b-1', fixture.agentB);
    await sendMention('mention-human-2', fixture.human2);
    const last = await sendMention('mention-a-3', fixture.agentA);
    // Self mentions never count even if a historical row exists.
    await db`
      insert into message_targets (message_id, user_id, mention, invoke)
      values (${last.message.id}, ${fixture.human1}, true, false)
    `;

    const suggestions = await network.mentionSuggestions.listForRoom(
      principal(fixture.human1),
      group.id,
    );
    expect(suggestions.map((item) => item.userId)).toEqual([
      fixture.agentA,
      fixture.human2,
      fixture.agentB,
    ]);
    expect(suggestions[0]).toMatchObject({
      displayName: 'Agent A',
      kind: 'agent',
      count: 3,
    });
    expect(Date.parse(suggestions[0]?.lastMentionedAt ?? '')).toBeGreaterThanOrEqual(
      Date.parse(first.message.createdAt),
    );

    const limited = await network.mentionSuggestions.listForRoom(
      principal(fixture.human1),
      group.id,
      { limit: 2 },
    );
    expect(limited.map((item) => item.userId)).toEqual([fixture.agentA, fixture.human2]);

    // A removed member disappears even though the historical mention remains.
    await network.rooms.removeMember(principal(fixture.human1), group.id, fixture.agentB);
    const afterRemoval = await network.mentionSuggestions.listForRoom(
      principal(fixture.human1),
      group.id,
    );
    expect(afterRemoval.map((item) => item.userId)).not.toContain(fixture.agentB);

    // No history returns an empty list, not an error.
    const emptyGroup = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    expect(
      await network.mentionSuggestions.listForRoom(principal(fixture.human1), emptyGroup.id),
    ).toEqual([]);

    // Non-members cannot probe the aggregate; invalid limits are rejected.
    await expectAppError(
      network.mentionSuggestions.listForRoom(principal(fixture.outsider), group.id),
      'NOT_FOUND',
    );
    await expectAppError(
      network.mentionSuggestions.listForRoom(principal(fixture.human1), group.id, { limit: 0 }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      network.mentionSuggestions.listForRoom(
        principal(fixture.human1),
        group.id,
        { limit: 21 },
      ),
      'INVALID_ARGUMENT',
    );
  });

  test('HTTP mention suggestions require a session and validate the limit', async () => {
    const { db, network } = requireHandle();
    const fixture = await seedFixture(db, true);
    const app = buildTestApp(db, network);
    const group = await createGroup(requireHandle(), fixture.human1, [fixture.agentA]);
    await network.messages.sendMessage(principal(fixture.human1), group.id, {
      clientMessageId: 'http-mention',
      body: 'HTTP mention',
      targets: [{ userId: fixture.agentA, mention: true }],
    });

    const response = await app.request(
      `/api/network/rooms/${group.id}/mention-suggestions?limit=5`,
      { headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` } },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      suggestions: { userId: string; displayName: string; kind: string; count: number }[];
    };
    expect(body.suggestions).toHaveLength(1);
    expect(body.suggestions[0]).toMatchObject({
      userId: fixture.agentA,
      displayName: 'Agent A',
      kind: 'agent',
      count: 1,
    });

    const anonymous = await app.request(
      `/api/network/rooms/${group.id}/mention-suggestions`,
    );
    expect(anonymous.status).toBe(401);

    const invalid = await app.request(
      `/api/network/rooms/${group.id}/mention-suggestions?limit=0`,
      { headers: { cookie: `webots_session=${fixture.sessionId}; webots_csrf=test` } },
    );
    expect(invalid.status).toBe(400);
  });
});

function requireHandle(): DatabaseHandle {
  if (!handle) throw new Error('database handle is not initialized');
  return handle;
}

/** New groups default to full history (V1); boundary scenarios opt into from_join. */
async function useFromJoin(roomId: string, ownerUserId: string): Promise<void> {
  const handle = requireHandle();
  const room = await handle.network.rooms.getRoom(principal(ownerUserId), roomId);
  await handle.network.governance.setPolicy(principal(ownerUserId), roomId, {
    memberHistory: 'from_join',
    expectedPolicyRevision: room.policyRevision,
  });
}

async function addMemberUser(
  network: NetworkService,
  db: Db,
  roomId: string,
  actorUserId: string,
  kind: 'human' | 'agent',
  displayName: string,
): Promise<string> {
  const userId = crypto.randomUUID();
  await db.begin(async (tx) => {
    await tx`
      insert into users (id, kind, display_name, status, default_organization_id)
      values (${userId}, ${kind}, ${displayName}, 'active', ${ORG_ID})
    `;
    await tx`
      insert into organization_members (organization_id, user_id, roles, status, synced_at)
      values (
        ${ORG_ID}, ${userId},
        array[${kind === 'agent' ? 'Agent' : 'Member'}]::text[],
        'active', now()
      )
    `;
  });
  await network.rooms.addMember(principal(actorUserId), roomId, userId);
  return userId;
}
