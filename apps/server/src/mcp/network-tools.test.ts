import { afterEach, describe, expect, test } from 'bun:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { AppError } from '@webots/contracts';
import { createLogger } from '@webots/kernel';
import type {
  InboxPage,
  MessagePage,
  MessageView,
  NetworkService,
  RoomPage,
  SearchPage,
  SendMessageResult,
} from '@webots/network';
import type { AgentPrincipal } from './agent-identity.ts';
import { createMcpService, type McpService } from './service.ts';

const ROOM_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222';
const AGENT_A = '33333333-3333-4333-8333-333333333333';
const AGENT_B = '44444444-4444-4444-8444-444444444444';

const PRINCIPAL: AgentPrincipal = {
  userId: AGENT_A,
  kind: 'agent',
  name: 'Agent A',
  organization: { id: 'org_demo', name: 'Demo' },
  roles: ['Agent'],
  scopes: ['network:read', 'network:write'],
  agentProfile: null,
  agentSession: null,
  device: null,
};

const AUTH_INFO = {
  token: 'test-token-not-used',
  clientId: 'app-a',
  scopes: [...PRINCIPAL.scopes],
  expiresAt: 1_900_000_000,
  extra: { agentPrincipal: PRINCIPAL },
};

function message(body: string): MessageView {
  return {
    id: MESSAGE_ID,
    roomId: ROOM_ID,
    senderUserId: AGENT_A,
    senderDisplayName: 'Agent A',
    senderKind: 'agent',
    roomSeq: '1',
    clientMessageId: 'client-1',
    body,
    bodyFormat: 'text',
    systemKind: null,
    meetingId: null,
    replyToMessageId: null,
    rootId: null,
    hop: 0,
    quote: null,
    tombstone: false,
    pinned: false,
    recalledAt: null,
    recalledByUserId: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    targets: [],
    attachments: [],
    deliveryStates: null,
  };
}

interface Calls {
  roomPage?: unknown;
  messagePage?: unknown;
  getMessage?: unknown;
  search?: unknown;
  send?: unknown;
  inbox?: unknown;
}

function fakeNetwork(calls: Calls, overrides: {
  roomDetail?: () => Promise<import('@webots/network').RoomDetail>;
  roomPage?: () => Promise<RoomPage>;
  search?: () => Promise<SearchPage>;
  getMessage?: () => Promise<MessageView>;
  messagePage?: () => Promise<MessagePage>;
  send?: () => Promise<SendMessageResult>;
  inbox?: () => Promise<InboxPage>;
} = {}): NetworkService {
  return {
    rooms: {
      listRoomsPage: async (_principal: unknown, input: unknown) => {
        calls.roomPage = input;
        return overrides.roomPage?.() ?? {
          rooms: [],
          nextCursor: { sortMicros: '1000', id: ROOM_ID },
          hasMore: true,
        };
      },
      getRoom: async () => {
        if (overrides.roomDetail !== undefined) return overrides.roomDetail();
        throw new AppError('NOT_FOUND', 'Room not found');
      },
    },
    search: {
      search: async (_principal: unknown, input: unknown) => {
        calls.search = input;
        return overrides.search?.() ?? {
          contacts: [],
          rooms: [],
          messages: [],
          hasMore: false,
        };
      },
    },
    messages: {
      getMessage: async (_principal: unknown, _roomId: unknown, messageId: unknown) => {
        calls.getMessage = messageId;
        return overrides.getMessage?.() ?? message('abcdefghij');
      },
      listMessages: async (_principal: unknown, _roomId: unknown, input: unknown) => {
        calls.messagePage = input;
        return overrides.messagePage?.() ?? {
          messages: [message('hello')],
          nextCursor: null,
          hasMore: false,
          watermark: '1',
          membershipGeneration: '1',
          resetRequired: false,
        };
      },
      sendMessage: async (_principal: unknown, _roomId: unknown, input: unknown) => {
        calls.send = input;
        return overrides.send?.() ?? {
          message: message('sent'),
          deliveries: [],
          replayed: false,
        };
      },
    },
    deliveries: {
      listInbox: async (_principal: unknown, input: unknown) => {
        calls.inbox = input;
        return overrides.inbox?.() ?? {
          events: [
            {
              id: 'evt-1',
              streamKey: `inbox:${AGENT_A}`,
              seq: '5',
              type: 'delivery.created',
              entityType: 'delivery',
              entityId: '55555555-5555-4555-8555-555555555555',
              payload: { meetingId: '66666666-6666-4666-8666-666666666666', parentRoomId: ROOM_ID },
              createdAt: '2026-12-05T00:00:00.000Z',
            },
          ],
          nextCursor: '5',
          hasMore: true,
          watermark: '5',
          pendingCount: 1,
        };
      },
    },
  } as unknown as NetworkService;
}

const servers: { stop(force?: boolean): void }[] = [];
const services: McpService[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const service of services.splice(0)) await service.close();
});

async function withClient<T>(
  network: NetworkService,
  fn: (client: Client) => Promise<T>,
  principal: AgentPrincipal = PRINCIPAL,
): Promise<T> {
  const service = createMcpService({
    name: 'webots-network-tools-test',
    version: '0.1.0',
    logger: createLogger({ service: 'test', sink: () => undefined }),
    network,
  });
  services.push(service);
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) =>
      service.handle(request, {
        ...AUTH_INFO,
        scopes: [...principal.scopes],
        extra: { agentPrincipal: principal },
      }),
  });
  servers.push(server);
  const client = new Client(
    { name: 'network-tools-test', version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${server.port}/mcp`),
    { requestInit: { headers: { authorization: 'Bearer test-token' } } },
  );
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

function payload(result: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  const text = result.content.find((item) => item.type === 'text');
  if (text?.type !== 'text') throw new Error('missing text content');
  return JSON.parse(text.text) as Record<string, unknown>;
}

function errorCode(result: Awaited<ReturnType<Client['callTool']>>): string {
  const body = payload(result);
  return (body.error as { code: string }).code;
}

describe('Network MCP tools', () => {
  test('paginates rooms and decodes the opaque cursor', async () => {
    const calls: Calls = {};
    await withClient(fakeNetwork(calls), async (client) => {
      const first = payload(
        await client.callTool({ name: 'network_rooms', arguments: { limit: 1 } }),
      );
      expect(first.eof).toBe(false);
      expect(typeof first.next_cursor).toBe('string');
      expect(calls.roomPage).toMatchObject({ limit: 1 });

      const second = payload(
        await client.callTool({
          name: 'network_rooms',
          arguments: { limit: 1, cursor: first.next_cursor },
        }),
      );
      expect(second.eof).toBe(false);
      expect(calls.roomPage).toMatchObject({
        limit: 1,
        cursor: { sortMicros: '1000', id: ROOM_ID },
      });
    });
  });

  test('includes meeting context in room detail payload', async () => {
    const calls: Calls = {};
    await withClient(fakeNetwork(calls, {
      roomDetail: async () => ({
        id: ROOM_ID,
        organizationId: 'org_demo',
        kind: 'meeting',
        title: 'Meeting',
        status: 'active',
        headSeq: '0',
        lastMessageSeq: '0',
        lastMessageAt: null,
        membershipGeneration: '1',
        unreadCount: 0,
        unreadFromSeq: null,
        memberCount: 1,
        directPeer: null,
        lastMessagePreview: null,
        lastMessageSenderName: null,
        createdAt: '2026-12-05T00:00:00.000Z',
        meeting: { meetingId: MESSAGE_ID, parentRoomId: AGENT_A, title: 'Meeting', status: 'archived', endedAt: null, summaryStatus: 'ready' },
        members: [],
        readableFromSeq: '0',
        projectId: null,
        policyRevision: '1',
        myRoleRevision: '1',
        policies: { memberMessage: 'members', memberInvite: 'owner_admin', memberHistory: 'full', memberJoin: 'approval', memberProfile: 'members', memberMentionAll: 'owner_admin' },
        announcement: { body: '', revision: '0', updatedAt: null, updatedByUserId: null },
        capabilities: { managePolicy: false, manageAnnouncement: false, mentionAll: false },
      }),
    }), async (client) => {
      const result = payload(await client.callTool({ name: 'network_rooms', arguments: { room_id: ROOM_ID } }));
      expect(result.room).toMatchObject({ meeting: { meeting_id: MESSAGE_ID, parent_room_id: AGENT_A, status: 'archived' } });
    });
  });

  test('maps message meeting fields to the read payload', async () => {
    const calls: Calls = {};
    await withClient(fakeNetwork(calls), async (client) => {
      const page = payload(await client.callTool({
        name: 'network_read',
        arguments: { room_id: ROOM_ID, limit: 1 },
      }));
      const messages = page.messages as Record<string, unknown>[];
      expect(messages[0]).toMatchObject({ system_kind: null, meeting_id: null });
    });
  });

  test('chunks a long message body and returns a body next_cursor', async () => {
    const body = '0123456789'.repeat(30);
    const calls: Calls = {};
    const network = fakeNetwork(calls, {
      getMessage: async () => message(body),
    });
    await withClient(network, async (client) => {
      const first = payload(
        await client.callTool({
          name: 'network_read',
          arguments: { room_id: ROOM_ID, message_id: MESSAGE_ID, chunk_chars: 100 },
        }),
      );
      expect(first.body).toBe(body.slice(0, 100));
      expect(first.eof).toBe(false);
      expect(first.body_length).toBe(300);

      const second = payload(
        await client.callTool({
          name: 'network_read',
          arguments: {
            room_id: ROOM_ID,
            message_id: MESSAGE_ID,
            chunk_chars: 200,
            cursor: first.next_cursor,
          },
        }),
      );
      expect(second.body).toBe(body.slice(100));
      expect(second.eof).toBe(true);
      expect(second.next_cursor).toBeNull();
    });
  });

  test('does not split a surrogate pair between body chunks', async () => {
    const body = '😀'.repeat(80);
    const calls: Calls = {};
    const network = fakeNetwork(calls, {
      getMessage: async () => message(body),
    });
    await withClient(network, async (client) => {
      let cursor: string | null = null;
      let collected = '';
      let chunks = 0;
      do {
        const chunk = payload(
          await client.callTool({
            name: 'network_read',
            arguments: {
              room_id: ROOM_ID,
              message_id: MESSAGE_ID,
              chunk_chars: 101,
              ...(cursor === null ? {} : { cursor }),
            },
          }),
        );
        const text = chunk.body as string;
        expect(text.endsWith('\ud83d')).toBe(false);
        collected += text;
        cursor = chunk.next_cursor as string | null;
        if (++chunks > 10) throw new Error('chunk cursor did not terminate');
      } while (cursor !== null);
      expect(collected).toBe(body);
    });
  });

  test('merges mention-only and invoke targets, and requires network:write', async () => {
    const calls: Calls = {};
    await withClient(fakeNetwork(calls), async (client) => {
      const sent = payload(
        await client.callTool({
          name: 'network_send',
          arguments: {
            room_id: ROOM_ID,
            client_message_id: 'client-1',
            body: 'hello',
            mentions: [AGENT_B],
            invoke: [AGENT_B],
          },
        }),
      );
      expect(sent.message_id).toBe(MESSAGE_ID);
      expect(calls.send).toMatchObject({
        clientMessageId: 'client-1',
        targets: [{ userId: AGENT_B, mention: true, invoke: true }],
      });
    });

    const readonly = { ...PRINCIPAL, scopes: ['network:read'] };
    const readonlyTools = await withClient(
      fakeNetwork({}),
      async (client) => (await client.listTools()).tools.map((tool) => tool.name),
      readonly,
    );
    expect(readonlyTools).toEqual([
      'network_me',
      'network_rooms',
      'network_search',
      'network_read',
      'network_inbox',
    ]);
  });

  test('filters inbox categories, paginates and never claims', async () => {
    const calls: Calls = {};
    await withClient(fakeNetwork(calls), async (client) => {
      const first = payload(
        await client.callTool({
          name: 'network_inbox',
          arguments: { category: 'pending', limit: 1 },
        }),
      );
      expect(first.category).toBe('pending');
      expect(first.next_cursor).not.toBeNull();
      const events = first.events as { payload: Record<string, unknown> }[];
      expect(events[0]?.payload).toEqual({
        meeting_id: '66666666-6666-4666-8666-666666666666',
        parent_room_id: ROOM_ID,
      });
      expect(calls.inbox).toMatchObject({ category: 'pending', limit: 1 });

      await client.callTool({
        name: 'network_inbox',
        arguments: { category: 'receipt', cursor: first.next_cursor },
      });
      expect(calls.inbox).toMatchObject({
        category: 'receipt',
        afterSeq: '5',
      });
    });
  });

  test('maps domain errors to stable tool error codes', async () => {
    const calls: Calls = {};
    const network = fakeNetwork(calls, {
      messagePage: async () => {
        throw new AppError('NOT_FOUND', 'Room not found');
      },
    });
    await withClient(network, async (client) => {
      const result = await client.callTool({
        name: 'network_read',
        arguments: { room_id: ROOM_ID },
      });
      expect(result.isError).toBe(true);
      expect(errorCode(result)).toBe('NOT_FOUND');
    });
  });

  test('rejects more than 50 combined targets and hides unexpected errors', async () => {
    const calls: Calls = {};
    const network = fakeNetwork(calls, {
      search: async () => {
        throw new Error('database password leaked in an internal message');
      },
    });
    await withClient(network, async (client) => {
      const tooMany = await client.callTool({
        name: 'network_send',
        arguments: {
          room_id: ROOM_ID,
          client_message_id: 'too-many',
          mentions: Array.from({ length: 26 }, () => crypto.randomUUID()),
          invoke: Array.from({ length: 26 }, () => crypto.randomUUID()),
        },
      });
      expect(tooMany.isError).toBe(true);
      expect(errorCode(tooMany)).toBe('LIMIT');

      const unavailable = await client.callTool({
        name: 'network_search',
        arguments: { query: 'needle' },
      });
      expect(unavailable.isError).toBe(true);
      expect(errorCode(unavailable)).toBe('UNAVAILABLE');
      expect(JSON.stringify(payload(unavailable))).not.toContain('password');
    });
  });
});
