/**
 * HTTP/BFF measurements for the isolated M2-05 dataset. Uses a seeded web
 * session but never prints or persists the session id.
 */
import { writeJson } from './fixture.ts';

const BASE = process.env.M205_APP_URL ?? 'http://127.0.0.1:18090';
const OUT = process.env.M205_OUT ?? 'evidence/m2-05';
const SESSION = process.env.M205_SESSION_ID ?? '';
const GROUP_ROOM = process.env.M205_GROUP_ROOM ?? '';
const DIRECT_ROOM = process.env.M205_DIRECT_ROOM ?? '';

interface PageResult {
  readonly page: number;
  readonly count: number;
  readonly ms: number;
  readonly firstSeq: string | null;
  readonly lastSeq: string | null;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly watermark: string;
}

interface Message {
  readonly id: string;
  readonly roomSeq: string;
  readonly body: string;
  readonly senderDisplayName: string;
  readonly targets: readonly { mention: boolean; invoke: boolean }[];
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index]!;
}

async function api<T>(path: string): Promise<{ value: T; ms: number; status: number; bytes: number }> {
  const started = performance.now();
  const response = await fetch(`${BASE}${path}`, {
    headers: { cookie: `webots_session=${SESSION}`, accept: 'application/json' },
  });
  const text = await response.text();
  const ms = performance.now() - started;
  if (!response.ok) throw new Error(`${path} -> ${String(response.status)} ${text}`);
  return {
    value: JSON.parse(text) as T,
    ms,
    status: response.status,
    bytes: Buffer.byteLength(text, 'utf8'),
  };
}

async function main(): Promise<void> {
  if (!SESSION) throw new Error('M205_SESSION_ID is required');
  const me = await api<{ user: { id: string; displayName: string }; organization: { id: string } }>(
    '/api/me',
  );
  const result: Record<string, unknown> = {
    measuredAt: new Date().toISOString(),
    appUrl: BASE,
    me: { userId: me.value.user.id, displayName: me.value.user.displayName },
    firstScreen: {},
  };

  // What the page loads on `/messages/<room>`: list + detail + latest 30 + sent deliveries.
  const roomListOnce = await api<{ rooms: Record<string, unknown>[] }>(
    '/api/network/rooms?limit=50',
  );
  const detailOnce = await api<{ room: Record<string, unknown> }>(
    `/api/network/rooms/${GROUP_ROOM}`,
  );
  const firstPage = await api<{
    messages: Message[];
    hasMore: boolean;
    nextCursor: string | null;
    watermark: string;
  }>(`/api/network/rooms/${GROUP_ROOM}/messages?limit=30`);
  const sentOnce = await api<{ deliveries: unknown[] }>(
    `/api/network/rooms/${GROUP_ROOM}/sent-deliveries?limit=200`,
  );
  result.firstScreen = {
    roomListMs: Math.round(roomListOnce.ms * 10) / 10,
    roomListBytes: roomListOnce.bytes,
    detailMs: Math.round(detailOnce.ms * 10) / 10,
    messagesMs: Math.round(firstPage.ms * 10) / 10,
    messagesBytes: firstPage.bytes,
    sentDeliveriesMs: Math.round(sentOnce.ms * 10) / 10,
    firstPageCount: firstPage.value.messages.length,
    firstPageFirstSeq: firstPage.value.messages[0]?.roomSeq ?? null,
    firstPageLastSeq: firstPage.value.messages[firstPage.value.messages.length - 1]?.roomSeq ?? null,
    firstPageHasMore: firstPage.value.hasMore,
    watermark: firstPage.value.watermark,
    roomSummaries: roomListOnce.value.rooms.map((room) => ({
      roomId: room.id,
      kind: room.kind,
      title: room.title,
      headSeq: room.headSeq,
      unreadCount: room.unreadCount,
      lastMessagePreviewChars:
        typeof room.lastMessagePreview === 'string' ? room.lastMessagePreview.length : null,
      lastMessagePreview:
        typeof room.lastMessagePreview === 'string' ? room.lastMessagePreview : null,
      lastMessageSenderName: room.lastMessageSenderName,
    })),
  };

  // Older pagination: mirror the page's `beforeSeq` loop at limit 30.
  const olderPages: PageResult[] = [];
  const olderSeqs: string[] = firstPage.value.messages.map((message) => message.roomSeq);
  let cursor: string | null = firstPage.value.nextCursor;
  const olderStarted = performance.now();
  for (let page = 1; cursor !== null && page <= 400; page += 1) {
    const one = await api<{
      messages: Message[];
      hasMore: boolean;
      nextCursor: string | null;
      watermark: string;
    }>(`/api/network/rooms/${GROUP_ROOM}/messages?limit=30&beforeSeq=${encodeURIComponent(cursor)}`);
    olderSeqs.unshift(...one.value.messages.map((message) => message.roomSeq));
    olderPages.push({
      page,
      count: one.value.messages.length,
      ms: one.ms,
      firstSeq: one.value.messages[0]?.roomSeq ?? null,
      lastSeq: one.value.messages[one.value.messages.length - 1]?.roomSeq ?? null,
      hasMore: one.value.hasMore,
      nextCursor: one.value.nextCursor,
      watermark: one.value.watermark,
    });
    cursor = one.value.nextCursor;
    if (!one.value.hasMore) break;
  }
  const olderTotalMs = performance.now() - olderStarted;
  const olderNumeric = olderSeqs.map(Number);
  result.olderPagination = {
    initialPage: firstPage.value.messages.length,
    olderPages: olderPages.length,
    messages: olderSeqs.length,
    duplicates: olderSeqs.length - new Set(olderSeqs).size,
    contiguousFrom1To10000:
      olderNumeric.length === 10_000 &&
      olderNumeric.every((seq, index) => seq === index + 1),
    totalMs: Math.round(olderTotalMs * 10) / 10,
    pageMs: {
      p50: Math.round(percentile(olderPages.map((page) => page.ms), 50) * 10) / 10,
      p95: Math.round(percentile(olderPages.map((page) => page.ms), 95) * 10) / 10,
      max: Math.round(Math.max(...olderPages.map((page) => page.ms)) * 10) / 10,
    },
    firstPage: olderPages[0],
    lastPage: olderPages[olderPages.length - 1],
  };

  // Newer catch-up: 1,000 messages after seq 9000, in 20 pages of 50.
  const newerPages: PageResult[] = [];
  const newerSeqs: string[] = [];
  let after = 9000;
  const newerStarted = performance.now();
  for (let page = 1; page <= 40; page += 1) {
    const one = await api<{
      messages: Message[];
      hasMore: boolean;
      nextCursor: string | null;
      watermark: string;
    }>(`/api/network/rooms/${GROUP_ROOM}/messages?limit=50&afterSeq=${String(after)}`);
    for (const message of one.value.messages) newerSeqs.push(message.roomSeq);
    newerPages.push({
      page,
      count: one.value.messages.length,
      ms: one.ms,
      firstSeq: one.value.messages[0]?.roomSeq ?? null,
      lastSeq: one.value.messages[one.value.messages.length - 1]?.roomSeq ?? null,
      hasMore: one.value.hasMore,
      nextCursor: one.value.nextCursor,
      watermark: one.value.watermark,
    });
    if (one.value.messages.length === 0 || !one.value.hasMore) break;
    after = Number(one.value.messages[one.value.messages.length - 1]?.roomSeq ?? after);
  }
  result.newerCatchUp = {
    requestedAfterSeq: 9000,
    pages: newerPages.length,
    messages: newerSeqs.length,
    firstSeq: newerSeqs[0] ?? null,
    lastSeq: newerSeqs[newerSeqs.length - 1] ?? null,
    contiguous: newerSeqs.every((seq, index) => Number(seq) === 9001 + index),
    duplicates: newerSeqs.length - new Set(newerSeqs).size,
    totalMs: Math.round((performance.now() - newerStarted) * 10) / 10,
    pageMs: {
      p50: Math.round(percentile(newerPages.map((page) => page.ms), 50) * 10) / 10,
      p95: Math.round(percentile(newerPages.map((page) => page.ms), 95) * 10) / 10,
      max: Math.round(Math.max(...newerPages.map((page) => page.ms)) * 10) / 10,
    },
  };

  // Room list latency and preview truncation at the head of the direct room.
  const listTimings: number[] = [];
  let directSummary: Record<string, unknown> | null = null;
  for (let index = 0; index < 100; index += 1) {
    const one = await api<{ rooms: Record<string, unknown>[] }>('/api/network/rooms?limit=50');
    listTimings.push(one.ms);
    if (index === 0) {
      directSummary = one.value.rooms.find((room) => room.id === DIRECT_ROOM) ?? null;
    }
  }
  result.roomListTiming = {
    iterations: listTimings.length,
    p50: Math.round(percentile(listTimings, 50) * 10) / 10,
    p95: Math.round(percentile(listTimings, 95) * 10) / 10,
    max: Math.round(Math.max(...listTimings) * 10) / 10,
  };
  result.previewTruncation = {
    directRoomId: DIRECT_ROOM,
    present: directSummary !== null,
    previewChars:
      typeof directSummary?.lastMessagePreview === 'string'
        ? directSummary.lastMessagePreview.length
        : null,
    senderName: directSummary?.lastMessageSenderName ?? null,
  };

  // Validate the page-size bound is enforced without changing the contract.
  const capResponse = await fetch(
    `${BASE}/api/network/rooms/${GROUP_ROOM}/messages?limit=999`,
    { headers: { cookie: `webots_session=${SESSION}`, accept: 'application/json' } },
  );
  const capBody = (await capResponse.json().catch(() => null)) as
    | { error?: { code?: string; message?: string } }
    | null;
  result.pageSizeCap = {
    requested: 999,
    status: capResponse.status,
    code: capBody?.error?.code ?? null,
    message: capBody?.error?.message ?? null,
  };

  await writeJson(`${OUT}/http-results.json`, result);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
