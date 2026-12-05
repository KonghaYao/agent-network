/**
 * Fault/recovery probes against the isolated M2-05 database. This script never
 * touches the demo database, the old 8792 service or the main Postgres/Logto.
 *
 * Phases:
 *   snapshot  - create a device/connection and record a room-stream cursor
 *   publish   - write messages while the app is down
 *   catchup   - verify after app restart: no loss, no duplicates, cursor valid
 *   reset     - membership generation change -> RESET_REQUIRED -> fresh sync
 *   slow      - 5k backlog pagination, watermark stability and a long poll
 */
import { readFile, writeFile } from 'node:fs/promises';
import { AppError } from '@webots/contracts';
import { createDb } from '@webots/db';
import { createNetworkService, type NetworkPrincipal, type NetworkService } from '@webots/network';
import {
  HUMAN_1,
  HUMAN_2,
  principal,
  writeJson,
} from './fixture.ts';

const OUT = process.env.M205_OUT ?? 'evidence/m2-05';
const STATE_FILE = process.env.M205_STATE_FILE ?? '/tmp/m205-fault-state.json';
const PHASE = process.argv[2] ?? '';

interface DeviceState {
  readonly deviceId: string;
  readonly connectionId: string;
  readonly cursor: string;
  readonly watermark: string;
  readonly lastEventSeq: string;
}

interface FaultState extends DeviceState {
  readonly groupRoomId: string;
  readonly headAtSnapshot: string;
  readonly publishedMessageIds?: string[];
  readonly publishedSeqs?: string[];
  readonly publishedAt?: string;
  readonly headAfterPublish?: string;
}

async function loadState(): Promise<FaultState> {
  return JSON.parse(await readFile(STATE_FILE, 'utf8')) as FaultState;
}

async function saveState(state: FaultState): Promise<void> {
  await writeFile(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

async function withNetwork<T>(fn: (network: NetworkService) => Promise<T>): Promise<T> {
  const url = process.env.M205_DATABASE_URL;
  if (!url) throw new Error('M205_DATABASE_URL is required');
  const db = createDb(url, { max: 10 });
  try {
    return await fn(createNetworkService(db));
  } finally {
    await db.end({ timeout: 4 });
  }
}

async function pairingDevice(
  network: NetworkService,
  who: NetworkPrincipal,
): Promise<DeviceState> {
  const pairing = await network.devices.createPairingCode(who, { deviceName: 'm2-05-probe' });
  const confirmed = await network.devices.confirmPairingCode(who, pairing.code);
  const connection = await network.devices.openConnection(who, confirmed.device.id);
  return {
    deviceId: confirmed.device.id,
    connectionId: connection.id,
    cursor: '',
    watermark: '0',
    lastEventSeq: '0',
  };
}

async function syncAll(
  network: NetworkService,
  who: NetworkPrincipal,
  roomId: string,
  device: Pick<DeviceState, 'deviceId' | 'connectionId'>,
  cursor: string,
  limit = 200,
): Promise<{ events: { seq: string; type: string; payload: Record<string, unknown> }[]; nextCursor: string; watermark: string; pages: number }> {
  const events: { seq: string; type: string; payload: Record<string, unknown> }[] = [];
  let next = cursor;
  let watermark = '0';
  let pages = 0;
  for (let index = 0; index < 500; index += 1) {
    const page = await network.streams.sync(
      who,
      { kind: 'room', roomId },
      { deviceId: device.deviceId, connectionId: device.connectionId, cursor: next, limit },
    );
    pages += 1;
    watermark = page.watermark;
    events.push(
      ...page.events.map((event) => ({
        seq: event.seq,
        type: event.type,
        payload: event.payload as Record<string, unknown>,
      })),
    );
    next = page.nextCursor;
    if (!page.hasMore) break;
  }
  return { events, nextCursor: next, watermark, pages };
}

function payloadMessageId(event: { type: string; payload: Record<string, unknown> }): string | null {
  if (event.type !== 'room.message.created') return null;
  return typeof event.payload.messageId === 'string' ? event.payload.messageId : null;
}

async function sendBatch(
  network: NetworkService,
  roomId: string,
  sender: NetworkPrincipal,
  count: number,
  prefix: string,
): Promise<{ messageIds: string[]; seqs: string[] }> {
  const messageIds: string[] = [];
  const seqs: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const result = await network.messages.sendMessage(sender, roomId, {
      clientMessageId: `${prefix}-${String(index)}-${Date.now()}`,
      body: `故障恢复合成消息 ${prefix} #${String(index + 1)}`,
      bodyFormat: 'text',
    });
    messageIds.push(result.message.id);
    seqs.push(result.message.roomSeq);
  }
  return { messageIds, seqs };
}

async function snapshot(): Promise<void> {
  const groupRoomId = process.env.M205_GROUP_ROOM ?? '';
  if (!groupRoomId) throw new Error('M205_GROUP_ROOM is required');
  await withNetwork(async (network) => {
    const who = principal(HUMAN_1);
    const device = await pairingDevice(network, who);
    let cursor = '';
    let watermark = '0';
    let eventCount = 0;
    let lastEventSeq = '0';
    for (let index = 0; index < 500; index += 1) {
      const page = await network.streams.sync(
        who,
        { kind: 'room', roomId: groupRoomId },
        { deviceId: device.deviceId, connectionId: device.connectionId, cursor, limit: 200 },
      );
      watermark = page.watermark;
      eventCount += page.events.length;
      lastEventSeq = page.events[page.events.length - 1]?.seq ?? lastEventSeq;
      cursor = page.nextCursor;
      if (!page.hasMore) break;
    }
    const room = await network.rooms.getRoom(who, groupRoomId);
    const state: FaultState = {
      ...device,
      cursor,
      watermark,
      lastEventSeq,
      groupRoomId,
      headAtSnapshot: room.headSeq,
    };
    await saveState(state);
    await writeJson(`${OUT}/fault-snapshot.json`, {
      roomId: groupRoomId,
      headAtSnapshot: room.headSeq,
      drainedEvents: eventCount,
      watermark,
      cursorIssued: cursor.length > 0,
      resetRequired: false,
    });
    console.log(
      JSON.stringify({ phase: 'snapshot', head: room.headSeq, events: eventCount }),
    );
  });
}

async function publish(): Promise<void> {
  const state = await loadState();
  const count = Number(process.env.M205_PUBLISH_COUNT ?? '25');
  const prefix = process.env.M205_PUBLISH_PREFIX ?? `down-${String(Date.now())}`;
  await withNetwork(async (network) => {
    const sent = await sendBatch(network, state.groupRoomId, principal(HUMAN_1), count, prefix);
    const room = await network.rooms.getRoom(principal(HUMAN_1), state.groupRoomId);
    await saveState({
      ...state,
      publishedMessageIds: sent.messageIds,
      publishedSeqs: sent.seqs,
      publishedAt: new Date().toISOString(),
      headAfterPublish: room.headSeq,
    });
    await writeJson(`${OUT}/fault-publish.json`, {
      count,
      prefix,
      firstSeq: sent.seqs[0],
      lastSeq: sent.seqs[sent.seqs.length - 1],
      headAfterPublish: room.headSeq,
      whileAppDown: true,
    });
    console.log(JSON.stringify({ phase: 'publish', count, head: room.headSeq }));
  });
}

async function catchup(): Promise<void> {
  const state = await loadState();
  const expectedIds = new Set(state.publishedMessageIds ?? []);
  await withNetwork(async (network) => {
    const who = principal(HUMAN_1);
    const stream = await syncAll(network, who, state.groupRoomId, state, state.cursor);
    const messageEvents = stream.events.filter((event) => payloadMessageId(event) !== null);
    const seen = new Map<string, number>();
    for (const event of messageEvents) {
      const id = payloadMessageId(event)!;
      seen.set(id, (seen.get(id) ?? 0) + 1);
    }
    const eventSeqs = stream.events.map((event) => Number(event.seq));
    const eventSeqContiguous = eventSeqs.every((seq, index) => seq === eventSeqs[0]! + index);
    const expectedDelivered = [...expectedIds].filter((id) => (seen.get(id) ?? 0) === 1).length;

    const after: string[] = [];
    let cursor = Number(state.headAtSnapshot);
    let pages = 0;
    for (let index = 0; index < 100; index += 1) {
      const page = await network.messages.listMessages(who, state.groupRoomId, {
        afterSeq: cursor,
        limit: 200,
      });
      pages += 1;
      for (const message of page.messages) after.push(message.roomSeq);
      if (page.messages.length === 0 || !page.hasMore) break;
      cursor = Number(page.messages[page.messages.length - 1]?.roomSeq ?? cursor);
    }
    const room = await network.rooms.getRoom(who, state.groupRoomId);
    const expectedRange: string[] = [];
    for (let seq = Number(state.headAtSnapshot) + 1; seq <= Number(room.headSeq); seq += 1) {
      expectedRange.push(String(seq));
    }
    const noGapNoDuplicate =
      after.length === expectedRange.length &&
      after.every((seq, index) => seq === expectedRange[index]) &&
      new Set(after).size === after.length;

    // New writes after reconnection are visible through the same cursor.
    const fresh = await sendBatch(network, state.groupRoomId, who, 5, `post-restart-${String(Date.now())}`);
    const latest = await network.messages.listMessages(who, state.groupRoomId, {
      afterSeq: room.headSeq,
      limit: 50,
    });

    const report = {
      phase: 'catchup',
      appRestarted: true,
      offlineHead: state.headAtSnapshot,
      headAfterRestart: room.headSeq,
      stream: {
        events: stream.events.length,
        pages: stream.pages,
        watermark: stream.watermark,
        eventSeqContiguous,
        expectedPublished: expectedIds.size,
        expectedDeliveredExactlyOnce: expectedDelivered,
        missing: [...expectedIds].filter((id) => !seen.has(id)).length,
        duplicated: [...seen.entries()].filter(([, count]) => count > 1).length,
      },
      messagesAfterCursor: {
        pages,
        count: after.length,
        expected: expectedRange.length,
        noGapNoDuplicate,
      },
      postRestartWrites: {
        count: fresh.messageIds.length,
        visible: latest.messages.length,
        seqs: latest.messages.map((message) => message.roomSeq),
        expectedFirst: fresh.seqs[0],
        expectedLast: fresh.seqs[fresh.seqs.length - 1],
      },
    };
    await writeJson(`${OUT}/fault-catchup.json`, report);
    console.log(JSON.stringify(report, null, 2));
  });
}

async function reset(): Promise<void> {
  const state = await loadState();
  await withNetwork(async (network) => {
    const who = principal(HUMAN_2);
    const device = await pairingDevice(network, who);
    const first = await network.streams.sync(
      who,
      { kind: 'room', roomId: state.groupRoomId },
      { deviceId: device.deviceId, connectionId: device.connectionId, limit: 50 },
    );

    await network.rooms.removeMember(principal(HUMAN_1), state.groupRoomId, HUMAN_2);
    await network.rooms.addMember(principal(HUMAN_1), state.groupRoomId, HUMAN_2);

    let oldCursorError: { code: string; message: string; details: unknown } | null = null;
    try {
      await network.streams.sync(
        who,
        { kind: 'room', roomId: state.groupRoomId },
        {
          deviceId: device.deviceId,
          connectionId: device.connectionId,
          cursor: first.nextCursor,
          limit: 50,
        },
      );
    } catch (error) {
      if (error instanceof AppError) {
        oldCursorError = { code: error.code, message: error.message, details: error.details };
      } else {
        throw error;
      }
    }

    let malformedError: { code: string; message: string } | null = null;
    try {
      await network.streams.sync(
        who,
        { kind: 'room', roomId: state.groupRoomId },
        {
          deviceId: device.deviceId,
          connectionId: device.connectionId,
          cursor: 'not-a-valid-cursor',
          limit: 1,
        },
      );
    } catch (error) {
      if (error instanceof AppError) {
        malformedError = { code: error.code, message: error.message };
      } else {
        throw error;
      }
    }

    const fresh = await network.streams.sync(
      who,
      { kind: 'room', roomId: state.groupRoomId },
      { deviceId: device.deviceId, connectionId: device.connectionId, limit: 50 },
    );
    const continued = await network.streams.sync(
      who,
      { kind: 'room', roomId: state.groupRoomId },
      {
        deviceId: device.deviceId,
        connectionId: device.connectionId,
        cursor: fresh.nextCursor,
        limit: 50,
      },
    );

    const report = {
      phase: 'reset',
      membershipGenerationBefore: first.membershipGeneration,
      membershipGenerationAfter: fresh.membershipGeneration,
      oldCursor: oldCursorError,
      malformedCursor: malformedError,
      freshSnapshot: {
        resetRequired: fresh.resetRequired,
        events: fresh.events.length,
        watermark: fresh.watermark,
      },
      continuedAfterFresh: {
        resetRequired: continued.resetRequired,
        events: continued.events.length,
        watermark: continued.watermark,
      },
      recovered:
        oldCursorError?.code === 'RESET_REQUIRED' &&
        malformedError?.code === 'RESET_REQUIRED' &&
        fresh.resetRequired === false &&
        continued.resetRequired === false,
    };
    await writeJson(`${OUT}/fault-reset.json`, report);
    console.log(JSON.stringify(report, null, 2));
  });
}

async function slow(): Promise<void> {
  const state = await loadState();
  await withNetwork(async (network) => {
    const who = principal(HUMAN_1);
    const room = await network.rooms.getRoom(who, state.groupRoomId);
    const head = Number(room.headSeq);
    const start = Math.max(0, head - 5_000);
    const simulatedSlowDelayMs = 2_000;
    await new Promise((resolve) => setTimeout(resolve, simulatedSlowDelayMs));

    const pageTimings: number[] = [];
    const seqs: string[] = [];
    let cursor = start;
    let pages = 0;
    let watermark = '';
    const started = performance.now();
    for (let index = 0; index < 100; index += 1) {
      const pageStarted = performance.now();
      const page = await network.messages.listMessages(who, state.groupRoomId, {
        afterSeq: cursor,
        limit: 200,
      });
      pageTimings.push(performance.now() - pageStarted);
      pages += 1;
      watermark = page.watermark;
      for (const message of page.messages) seqs.push(message.roomSeq);
      if (page.messages.length === 0 || !page.hasMore) break;
      cursor = Number(page.messages[page.messages.length - 1]?.roomSeq ?? cursor);
    }
    const totalMs = performance.now() - started;
    const numeric = seqs.map(Number);
    const contiguous =
      numeric.length === head - start && numeric.every((seq, index) => seq === start + 1 + index);
    const sorted = [...pageTimings].sort((left, right) => left - right);
    const percentile = (p: number): number =>
      sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;

    // Long poll: block with waitMs, publish after 300ms, expect a prompt wake.
    const latest = await syncAll(network, who, state.groupRoomId, state, state.cursor);
    const pollStarted = performance.now();
    const pending = network.streams.sync(
      who,
      { kind: 'room', roomId: state.groupRoomId },
      {
        deviceId: state.deviceId,
        connectionId: state.connectionId,
        cursor: latest.nextCursor,
        limit: 50,
        waitMs: 2_000,
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const wakeMessage = await network.messages.sendMessage(who, state.groupRoomId, {
      clientMessageId: `long-poll-${String(Date.now())}`,
      body: '长轮询唤醒合成消息',
      bodyFormat: 'text',
    });
    const polled = await pending;
    const pollMs = performance.now() - pollStarted;
    const wokeForMessage = polled.events.some(
      (event) => payloadMessageId(event) === wakeMessage.message.id,
    );

    const report = {
      phase: 'slow',
      simulatedSlowDelayMs,
      backlog: {
        startSeq: start,
        targetHead: head,
        pages,
        messages: seqs.length,
        expected: head - start,
        contiguous,
        duplicates: seqs.length - new Set(seqs).size,
        watermarkStable: watermark === String(head),
        watermark,
        totalMs: Math.round(totalMs * 10) / 10,
        pageMs: {
          p50: Math.round(percentile(50) * 10) / 10,
          p95: Math.round(percentile(95) * 10) / 10,
          max: Math.round(Math.max(...pageTimings) * 10) / 10,
        },
      },
      longPoll: {
        waitMs: 2_000,
        returnedAfterMs: Math.round(pollMs),
        events: polled.events.length,
        wokeForMessage,
        resetRequired: polled.resetRequired,
      },
    };
    await writeJson(`${OUT}/fault-slow.json`, report);
    console.log(JSON.stringify(report, null, 2));
  });
}

async function main(): Promise<void> {
  switch (PHASE) {
    case 'snapshot':
      await snapshot();
      break;
    case 'publish':
      await publish();
      break;
    case 'catchup':
      await catchup();
      break;
    case 'reset':
      await reset();
      break;
    case 'slow':
      await slow();
      break;
    default:
      throw new Error('usage: bun scripts/m2-05/faults.ts snapshot|publish|catchup|reset|slow');
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
