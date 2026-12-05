/**
 * Measures the real MCP tool path (`network_read`, `network_rooms`) against the
 * isolated 10k dataset. Auth is a fixed test principal in this harness; the
 * tool handlers, validation, SQL and payload shaping are the production ones.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createDb } from '@webots/db';
import { createLogger } from '@webots/kernel';
import { createNetworkService, type NetworkService } from '@webots/network';
import { createMcpService } from '../../apps/server/src/mcp/service.ts';
import { AGENT_A, HUMAN_1, ORG_ID, principal, writeJson } from './fixture.ts';

const OUT = process.env.M205_OUT ?? 'evidence/m2-05';
const GROUP_ROOM = process.env.M205_GROUP_ROOM ?? '';
const DIRECT_ROOM = process.env.M205_DIRECT_ROOM ?? '';

interface TimedPage {
  readonly page: number;
  readonly messages: number;
  readonly ms: number;
  readonly firstSeq: string;
  readonly lastSeq: string;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index]!;
}

function parse(result: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  if (result.isError === true) {
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '{}';
    throw new Error(`tool error: ${text}`);
  }
  const text = result.content[0]?.type === 'text' ? result.content[0].text : '{}';
  return JSON.parse(text) as Record<string, unknown>;
}

async function withMcp<T>(
  network: NetworkService,
  principalUserId: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const service = createMcpService({
    name: 'm205-mcp',
    version: '0.1.0',
    logger: createLogger({ service: 'm205', sink: () => undefined }),
    network,
  });
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) =>
      service.handle(request, {
        token: 'm205-fixed-test-principal',
        clientId: 'm205-harness',
        scopes: ['network:read', 'network:write'],
        expiresAt: 1_900_000_000,
        extra: {
          agentPrincipal: {
            userId: principalUserId,
            kind: 'agent',
            name:
              principalUserId === HUMAN_1
                ? '载荷测试·小周'
                : 'Agent 青禾',
            organization: { id: ORG_ID, name: 'M2-05 Load Isolated Org' },
            roles: ['Agent'],
            scopes: ['network:read', 'network:write'],
            agentProfile: null,
            agentSession: null,
            device: null,
          },
        },
      }),
  });
  const client = new Client(
    { name: 'm205-harness', version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${server.port}/mcp`),
    { requestInit: { headers: { authorization: 'Bearer m205-fixed-test-principal' } } },
  );
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
    await service.close();
    server.stop(true);
  }
}

async function readAll(
  client: Client,
  limit: number,
  maxPages = 1000,
): Promise<{
  pages: TimedPage[];
  ids: string[];
  seqs: string[];
  truncated: number;
  totalMs: number;
  payloadBytes: number;
}> {
  const pages: TimedPage[] = [];
  const ids: string[] = [];
  const seqs: string[] = [];
  let truncated = 0;
  let payloadBytes = 0;
  let cursor: string | null = null;
  const started = performance.now();
  for (let page = 1; page <= maxPages; page += 1) {
    const pageStarted = performance.now();
    const result = await client.callTool({
      name: 'network_read',
      arguments: {
        room_id: GROUP_ROOM,
        limit,
        ...(cursor === null ? {} : { cursor }),
      },
    });
    const ms = performance.now() - pageStarted;
    const payload = parse(result);
    const messages = payload.messages as {
      message_id: string;
      room_seq: string;
      body_truncated: boolean;
    }[];
    for (const message of messages) {
      if (message.body_truncated) truncated += 1;
    }
    ids.unshift(...messages.map((message) => message.message_id));
    seqs.unshift(...messages.map((message) => message.room_seq));
    payloadBytes += JSON.stringify(payload).length;
    pages.push({
      page,
      messages: messages.length,
      ms,
      firstSeq: messages[0]?.room_seq ?? '',
      lastSeq: messages[messages.length - 1]?.room_seq ?? '',
    });
    cursor = typeof payload.next_cursor === 'string' ? payload.next_cursor : null;
    if (payload.eof === true) break;
    if (cursor === null) throw new Error('page is not eof but has no next_cursor');
  }
  return {
    pages,
    ids,
    seqs,
    truncated,
    totalMs: performance.now() - started,
    payloadBytes,
  };
}

async function main(): Promise<void> {
  if (!GROUP_ROOM || !DIRECT_ROOM) throw new Error('room ids are required');
  const url = process.env.M205_DATABASE_URL;
  if (!url) throw new Error('M205_DATABASE_URL is required');
  const db = createDb(url, { max: 10 });
  const network = createNetworkService(db);

  // A long message at the head of the direct room exercises the 240-char
  // preview truncation without touching the 10k group dataset.
  const longProbe = `# 摘要截断探针\n\n${'中文预览与长文本截断验证。'.repeat(400)}`;
  const probe = await network.messages.sendMessage(principal(HUMAN_1), DIRECT_ROOM, {
    clientMessageId: `m205-preview-${Date.now()}`,
    body: longProbe,
    bodyFormat: 'markdown',
  });

  const results: Record<string, unknown> = {
    measuredAt: new Date().toISOString(),
    principal: { userId: AGENT_A, kind: 'agent' },
    roomId: GROUP_ROOM,
    previewProbe: {
      messageId: probe.message.id,
      roomSeq: probe.message.roomSeq,
      bodyChars: probe.message.body.length,
    },
  };

  await withMcp(network, AGENT_A, async (client) => {
    for (const limit of [50, 200]) {
      const run = await readAll(client, limit);
      const numeric = run.seqs.map(Number);
      const contiguous = numeric.every((seq, index) => seq === index + 1);
      const duplicates = run.ids.length - new Set(run.ids).size;
      results[`read_limit_${String(limit)}`] = {
        limit,
        pages: run.pages.length,
        messages: run.ids.length,
        uniqueMessages: new Set(run.ids).size,
        duplicates,
        contiguousFrom1To10000:
          contiguous && numeric.length === 10_000 && numeric[0] === 1 && numeric[numeric.length - 1] === 10_000,
        truncatedBodies: run.truncated,
        totalMs: Math.round(run.totalMs * 10) / 10,
        payloadBytes: run.payloadBytes,
        pageMs: {
          p50: Math.round(percentile(run.pages.map((page) => page.ms), 50) * 10) / 10,
          p95: Math.round(percentile(run.pages.map((page) => page.ms), 95) * 10) / 10,
          max: Math.round(Math.max(...run.pages.map((page) => page.ms)) * 10) / 10,
        },
        firstPage: run.pages[0],
        lastPage: run.pages[run.pages.length - 1],
      };
    }

    // Long body chunking: read one known 4k Chinese message in 1000-char chunks.
    const longMessageId = process.env.M205_LONG_MESSAGE_ID;
    if (longMessageId) {
      const chunks: string[] = [];
      let cursor: string | null = null;
      let chunksCount = 0;
      let bodyLength = 0;
      const started = performance.now();
      for (let index = 0; index < 20; index += 1) {
        const result = await client.callTool({
          name: 'network_read',
          arguments: {
            room_id: GROUP_ROOM,
            message_id: longMessageId,
            chunk_chars: 1000,
            ...(cursor === null ? {} : { cursor }),
          },
        });
        const payload = parse(result);
        chunks.push(String(payload.body ?? ''));
        chunksCount += 1;
        bodyLength = Number(payload.body_length ?? 0);
        cursor = typeof payload.next_cursor === 'string' ? payload.next_cursor : null;
        if (payload.eof === true) break;
      }
      results.longBodyRead = {
        messageId: longMessageId,
        chunks: chunksCount,
        joinedChars: chunks.join('').length,
        bodyLength,
        identicalLength: chunks.join('').length === bodyLength,
        totalMs: Math.round((performance.now() - started) * 10) / 10,
      };
    }
  });

  await withMcp(network, HUMAN_1, async (client) => {
    const roomTimings: number[] = [];
    for (let index = 0; index < 100; index += 1) {
      const started = performance.now();
      const result = await client.callTool({
        name: 'network_rooms',
        arguments: { limit: 50 },
      });
      const payload = parse(result);
      roomTimings.push(performance.now() - started);
      if (index === 0) {
        const rooms = payload.rooms as Record<string, unknown>[];
        results.roomsList = {
          count: rooms.length,
          nextCursor: payload.next_cursor,
          eof: payload.eof,
          previews: rooms.map((room) => ({
            roomId: room.room_id,
            headSeq: room.head_seq,
            unreadCount: room.unread_count,
            memberCount: room.member_count,
            lastMessageSeq: room.last_message_seq,
            previewPresent: typeof room.last_message_preview === 'string',
            previewChars:
              typeof room.last_message_preview === 'string'
                ? room.last_message_preview.length
                : null,
            preview: room.last_message_preview ?? null,
          })),
        };
      }
    }
    results.roomsListTiming = {
      iterations: roomTimings.length,
      p50: Math.round(percentile(roomTimings, 50) * 10) / 10,
      p95: Math.round(percentile(roomTimings, 95) * 10) / 10,
      max: Math.round(Math.max(...roomTimings) * 10) / 10,
    };

    const detailTimings: number[] = [];
    for (let index = 0; index < 100; index += 1) {
      const started = performance.now();
      await client.callTool({
        name: 'network_rooms',
        arguments: { room_id: GROUP_ROOM },
      });
      detailTimings.push(performance.now() - started);
    }
    results.roomsDetailTiming = {
      iterations: detailTimings.length,
      p50: Math.round(percentile(detailTimings, 50) * 10) / 10,
      p95: Math.round(percentile(detailTimings, 95) * 10) / 10,
      max: Math.round(Math.max(...detailTimings) * 10) / 10,
    };
  });

  await writeJson(`${OUT}/mcp-results.json`, results);
  console.log(JSON.stringify(results, null, 2));
  await db.end({ timeout: 4 });
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
