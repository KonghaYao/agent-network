import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { Db } from '@webots/db';
import { createDb, runMigrations } from '@webots/db';
import { createNetworkService, type NetworkService } from './index.ts';
import {
  buildTestApp,
  expectAppError,
  fetchAgentToken,
  HAS_LOGTO_TOKEN,
  ORG_ID,
  principal,
  seedFixture,
} from './network.integration.support.ts';

const TEST_URL = process.env.TEST_SOCIAL_DATABASE_URL;
const DB_ENABLED =
  TEST_URL !== undefined && /\/webots_social_test(\?|$)/.test(TEST_URL);
const describeDb = DB_ENABLED ? describe : describe.skip;

let db: Db | undefined;
let network: NetworkService | undefined;

describeDb('contacts, blocks and reports (real PostgreSQL)', () => {
  beforeAll(async () => {
    if (TEST_URL === undefined) throw new Error('TEST_SOCIAL_DATABASE_URL is required');
    const bootstrap = createDb(TEST_URL, { max: 1, searchPath: 'public' });
    try {
      const rows = (await bootstrap`select current_database() as name`) as unknown as {
        name: string;
      }[];
      if (rows[0]?.name !== 'webots_social_test') {
        throw new Error('refusing to reset a database other than webots_social_test');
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

  test('accepting a request creates mutual contacts and replays safely', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const sent = await requireNetwork().contacts.sendRequest(
      principal(fixture.human1),
      { targetUserId: fixture.human2, message: '你好' },
    );
    expect(sent.request.status).toBe('pending');
    expect(sent.replayed).toBe(false);

    const repeat = await requireNetwork().contacts.sendRequest(
      principal(fixture.human1),
      { targetUserId: fixture.human2 },
    );
    expect(repeat.request.id).toBe(sent.request.id);
    expect(repeat.replayed).toBe(true);

    const accepted = await requireNetwork().contacts.acceptRequest(
      principal(fixture.human2),
      sent.request.id,
    );
    expect(accepted.request.status).toBe('accepted');
    const replay = await requireNetwork().contacts.acceptRequest(
      principal(fixture.human2),
      sent.request.id,
    );
    expect(replay.replayed).toBe(true);

    const first = await requireNetwork().contacts.listContacts(principal(fixture.human1));
    const second = await requireNetwork().contacts.listContacts(principal(fixture.human2));
    expect(first.map((item) => item.userId)).toEqual([fixture.human2]);
    expect(second.map((item) => item.userId)).toEqual([fixture.human1]);
    const links = (await requireDb()`
      select count(*)::int as count from contact_links
    `) as unknown as { count: number }[];
    expect(links[0]?.count).toBe(2);

    const afterAccepted = await requireNetwork().contacts.sendRequest(
      principal(fixture.human1),
      { targetUserId: fixture.human2 },
    );
    expect(afterAccepted.request.id).toBe(sent.request.id);
    expect(afterAccepted.request.status).toBe('accepted');
    expect(afterAccepted.replayed).toBe(true);
  });

  test('self, outsider and reverse requests are rejected', async () => {
    const fixture = await seedFixture(requireDb(), false);
    await expectAppError(
      requireNetwork().contacts.sendRequest(principal(fixture.human1), {
        targetUserId: fixture.human1,
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().contacts.sendRequest(principal(fixture.human1), {
        targetUserId: fixture.outsider,
      }),
      'TARGET_INVALID',
    );

    const first = await requireNetwork().contacts.sendRequest(
      principal(fixture.human1),
      { targetUserId: fixture.human2 },
    );
    await expectAppError(
      requireNetwork().contacts.sendRequest(principal(fixture.human2), {
        targetUserId: fixture.human1,
      }),
      'CONFLICT',
    );
    await expectAppError(
      requireNetwork().contacts.acceptRequest(principal(fixture.human1), first.request.id),
      'NOT_FOUND',
    );
    await expectAppError(
      requireNetwork().contacts.declineRequest(principal(fixture.agentA), first.request.id),
      'NOT_FOUND',
    );

    const cancelled = await requireNetwork().contacts.cancelRequest(
      principal(fixture.human1),
      first.request.id,
    );
    expect(cancelled.request.status).toBe('cancelled');
    const cancelReplay = await requireNetwork().contacts.cancelRequest(
      principal(fixture.human1),
      first.request.id,
    );
    expect(cancelReplay.replayed).toBe(true);

    const second = await requireNetwork().contacts.sendRequest(
      principal(fixture.human1),
      { targetUserId: fixture.human2 },
    );
    const declined = await requireNetwork().contacts.declineRequest(
      principal(fixture.human2),
      second.request.id,
    );
    expect(declined.request.status).toBe('declined');
    await expectAppError(
      requireNetwork().contacts.acceptRequest(
        principal(fixture.human2),
        second.request.id,
      ),
      'CONFLICT',
    );
  });

  test('blocking removes contacts, cancels requests and blocks direct messages', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const request = await requireNetwork().contacts.sendRequest(
      principal(fixture.human1),
      { targetUserId: fixture.human2 },
    );
    await requireNetwork().contacts.acceptRequest(principal(fixture.human2), request.request.id);
    const room = await requireNetwork().rooms.createDirect(principal(fixture.human1), {
      peerUserId: fixture.human2,
    });
    const before = await requireNetwork().messages.sendMessage(
      principal(fixture.human1),
      room.id,
      { clientMessageId: 'before-block', body: 'hello' },
    );
    expect(before.message.roomSeq).toBe('1');

    const block = await requireNetwork().contacts.block(principal(fixture.human1), {
      userId: fixture.human2,
      reason: 'spam',
    });
    expect(block.userId).toBe(fixture.human2);
    expect(await requireNetwork().contacts.listContacts(principal(fixture.human1))).toEqual([]);
    expect(await requireNetwork().contacts.listContacts(principal(fixture.human2))).toEqual([]);
    await expectAppError(
      requireNetwork().messages.sendMessage(principal(fixture.human1), room.id, {
        clientMessageId: 'after-block-a',
        body: 'blocked',
      }),
      'FORBIDDEN',
    );
    await expectAppError(
      requireNetwork().messages.sendMessage(principal(fixture.human2), room.id, {
        clientMessageId: 'after-block-b',
        body: 'blocked',
      }),
      'FORBIDDEN',
    );
    await expectAppError(
      requireNetwork().rooms.createDirect(principal(fixture.human2), {
        peerUserId: fixture.human1,
      }),
      'FORBIDDEN',
    );

    const unblocked = await requireNetwork().contacts.unblock(
      principal(fixture.human1),
      fixture.human2,
    );
    expect(unblocked).toBe(true);
    const after = await requireNetwork().messages.sendMessage(
      principal(fixture.human2),
      room.id,
      { clientMessageId: 'after-unblock', body: 'ok' },
    );
    expect(after.message.roomSeq).toBe('2');
  });

  test('blocking cancels a pending contact request without notifying the blocker', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const request = await requireNetwork().contacts.sendRequest(
      principal(fixture.human1),
      { targetUserId: fixture.human2 },
    );
    await requireNetwork().contacts.block(principal(fixture.human2), {
      userId: fixture.human1,
    });
    const rows = (await requireDb()`
      select status from contact_requests where id = ${request.request.id}
    `) as unknown as { status: string }[];
    expect(rows[0]?.status).toBe('cancelled');
    expect(
      await requireNetwork().contacts.listRequests(principal(fixture.human2), {
        direction: 'incoming',
      }),
    ).toEqual([
      expect.objectContaining({ id: request.request.id, status: 'cancelled' }),
    ]);
    const blocks = await requireNetwork().contacts.listBlocks(principal(fixture.human2));
    expect(blocks.map((row) => row.userId)).toEqual([fixture.human1]);
  });

  test('reports store a minimal moderation record and reject invalid targets', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const report = await requireNetwork().contacts.report(principal(fixture.human1), {
      targetUserId: fixture.human2,
      reason: 'harassment',
    });
    expect(report.targetUserId).toBe(fixture.human2);
    const rows = (await requireDb()`
      select reporter_user_id, target_user_id, reason from contact_reports
    `) as unknown as {
      reporter_user_id: string;
      target_user_id: string;
      reason: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe('harassment');
    const inbox = (await requireDb()`
      select count(*)::int as count from events where stream_key = ${`inbox:${fixture.human2}`}
    `) as unknown as { count: number }[];
    expect(inbox[0]?.count).toBe(0);

    await expectAppError(
      requireNetwork().contacts.report(principal(fixture.human1), {
        targetUserId: fixture.human1,
        reason: 'self',
      }),
      'INVALID_ARGUMENT',
    );
    await expectAppError(
      requireNetwork().contacts.report(principal(fixture.human1), {
        targetUserId: fixture.outsider,
        reason: 'outside',
      }),
      'TARGET_INVALID',
    );
  });

  test('contact search returns only visible contacts and hides blocked users', async () => {
    const fixture = await seedFixture(requireDb(), false);
    for (const target of [fixture.human2, fixture.agentA]) {
      const request = await requireNetwork().contacts.sendRequest(
        principal(fixture.human1),
        { targetUserId: target },
      );
      const targetPrincipal = target === fixture.agentA
        ? principal(target, 'agent')
        : principal(target);
      await requireNetwork().contacts.acceptRequest(targetPrincipal, request.request.id);
    }
    const humans = await requireNetwork().search.search(principal(fixture.human1), {
      query: 'Human',
      scopes: ['contacts'],
    });
    expect(humans.contacts.map((hit) => hit.userId)).toEqual([fixture.human2]);
    const agents = await requireNetwork().search.search(principal(fixture.human1), {
      query: 'Agent',
      scopes: ['contacts'],
    });
    expect(agents.contacts.map((hit) => hit.userId)).toEqual([fixture.agentA]);
    const outsider = await requireNetwork().search.search(principal(fixture.human1), {
      query: 'Outsider',
      scopes: ['contacts'],
    });
    expect(outsider.contacts).toEqual([]);

    await requireNetwork().contacts.block(principal(fixture.human1), {
      userId: fixture.human2,
    });
    const blocked = await requireNetwork().search.search(principal(fixture.human1), {
      query: 'Human',
      scopes: ['contacts'],
    });
    expect(blocked.contacts).toEqual([]);
  });

  test('removing a contact removes both directions', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const request = await requireNetwork().contacts.sendRequest(
      principal(fixture.human1),
      { targetUserId: fixture.human2 },
    );
    await requireNetwork().contacts.acceptRequest(principal(fixture.human2), request.request.id);
    expect(
      await requireNetwork().contacts.removeContact(principal(fixture.human1), fixture.human2),
    ).toBe(true);
    expect(await requireNetwork().contacts.listContacts(principal(fixture.human1))).toEqual([]);
    expect(await requireNetwork().contacts.listContacts(principal(fixture.human2))).toEqual([]);
  });

  test('representative scope cannot manage private contacts', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const representative = {
      ...principal(fixture.agentA, 'agent'),
      representative: {
        bindingId: crypto.randomUUID(),
        coordinatorUserId: fixture.agentA,
        requestingUserId: fixture.human1,
        organizationId: ORG_ID,
        projectId: crypto.randomUUID(),
        directRoomId: crypto.randomUUID(),
      },
    };
    await expectAppError(
      requireNetwork().contacts.listContacts(representative),
      'FORBIDDEN',
    );
    await expectAppError(
      requireNetwork().contacts.sendRequest(representative, {
        targetUserId: fixture.human2,
      }),
      'FORBIDDEN',
    );
  });

  test('contact HTTP routes enforce session, CSRF and Agent Bearer', async () => {
    const fixture = await seedFixture(requireDb(), false);
    const app = buildTestApp(requireDb(), requireNetwork());
    const session1 = await seedSession(requireDb(), fixture.human1);
    const session2 = await seedSession(requireDb(), fixture.human2);

    const noCsrf = await app.request('/api/network/contact-requests', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: session1.cookie,
      },
      body: JSON.stringify({ targetUserId: fixture.human2 }),
    });
    expect(noCsrf.status).toBe(403);

    const sent = await app.request('/api/network/contact-requests', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: session1.cookie,
        'x-csrf-token': session1.csrf,
      },
      body: JSON.stringify({ targetUserId: fixture.human2, message: 'http' }),
    });
    expect(sent.status).toBe(200);
    const sentBody = (await sent.json()) as { request: { id: string } };

    const incoming = await app.request('/api/network/contact-requests?direction=incoming', {
      headers: { cookie: session2.cookie },
    });
    expect(incoming.status).toBe(200);
    const incomingBody = (await incoming.json()) as { requests: { id: string }[] };
    expect(incomingBody.requests.map((row) => row.id)).toContain(sentBody.request.id);

    const accepted = await app.request(
      `/api/network/contact-requests/${sentBody.request.id}/accept`,
      {
        method: 'POST',
        headers: { cookie: session2.cookie, 'x-csrf-token': session2.csrf },
      },
    );
    expect(accepted.status).toBe(200);
    const contacts = await app.request('/api/network/contacts', {
      headers: { cookie: session1.cookie },
    });
    const contactsBody = (await contacts.json()) as { contacts: { userId: string }[] };
    expect(contactsBody.contacts.map((row) => row.userId)).toEqual([fixture.human2]);

    if (!HAS_LOGTO_TOKEN) return;
    const tokenA = await fetchAgentToken('A');
    const tokenB = await fetchAgentToken('B');
    const agentSent = await app.request('/api/network/contact-requests', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ targetUserId: fixture.agentB }),
    });
    expect(agentSent.status).toBe(200);
    const agentRequestBody = (await agentSent.json()) as { request: { id: string } };
    const agentAccepted = await app.request(
      `/api/network/contact-requests/${agentRequestBody.request.id}/accept`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenB}` },
      },
    );
    expect(agentAccepted.status).toBe(200);
    const agentContacts = await app.request('/api/network/contacts', {
      headers: { authorization: `Bearer ${tokenA}` },
    });
    const agentContactsBody = (await agentContacts.json()) as {
      contacts: { userId: string }[];
    };
    expect(agentContactsBody.contacts.map((row) => row.userId)).toEqual([fixture.agentB]);
  });
});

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
