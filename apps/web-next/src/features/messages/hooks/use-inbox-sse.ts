import { useEffect } from 'react';
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';
import { listInbox } from '../api/inbox';
import type { InboxEvent, InboxPage } from '../api/types';
import { compareSeq, maxSeq } from '../lib/seq';
import { subscribeSse } from '../lib/sse';

const INBOX_EVENTS = [
  'delivery.created',
  'mention.reminder',
  'delivery.claimed',
  'delivery.progress',
  'delivery.completed',
  'delivery.failed',
  'delivery.retried',
  'delivery.released',
  'delivery.cancelled',
  'room.invitation.created',
  'room.invitation.accepted',
  'room.invitation.declined',
  'room.invitation.cancelled',
  'room.join_request.created',
  'room.join_request.approved',
  'room.join_request.rejected',
  'room.join_request.cancelled',
  'room.membership.added',
  'room.membership.removed',
  'room.membership.role_changed',
  'room.owner.transferred',
  'contact.request.created',
  'contact.request.accepted',
  'contact.request.declined',
  'contact.request.cancelled',
  'device.paired',
  'device.revoked',
  'membership',
  'reset',
] as const;

const RECEIPT_TYPES = new Set([
  'delivery.claimed',
  'delivery.progress',
  'delivery.completed',
  'delivery.failed',
  'delivery.retried',
  'delivery.released',
  'delivery.cancelled',
]);

type InboxData = InfiniteData<InboxPage, string | null>;

interface InboxReadyPayload {
  readonly afterSeq: string | null;
  readonly headSeq: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asInboxEvent(value: unknown): InboxEvent | null {
  const record = asRecord(value);
  if (record === null) return null;
  if (
    typeof record.id !== 'string' ||
    typeof record.streamKey !== 'string' ||
    typeof record.seq !== 'string' ||
    typeof record.type !== 'string' ||
    typeof record.createdAt !== 'string' ||
    !/^\d+$/.test(record.seq)
  ) {
    return null;
  }
  const entityType =
    record.entityType === null || typeof record.entityType === 'string' ? record.entityType : null;
  const entityId =
    record.entityId === null || typeof record.entityId === 'string' ? record.entityId : null;
  const payload = asRecord(record.payload);
  if (payload === null) return null;
  return {
    id: record.id,
    streamKey: record.streamKey,
    seq: record.seq,
    type: record.type,
    entityType,
    entityId,
    payload,
    createdAt: record.createdAt,
  };
}

function pendingDelta(type: string): number {
  if (type === 'delivery.created') return 1;
  if (type === 'delivery.retried') return 1;
  if (type === 'delivery.claimed') return -1;
  return 0;
}

/**
 * Appends the newest event to the tail page. Inbox pages are ascending and
 * `flattenInbox` reverses them for display, so the newest row belongs at the
 * end; older page cursors stay untouched.
 */
export function appendInboxEvent(
  data: InboxData | undefined,
  event: InboxEvent,
  delta = 0,
): InboxData | undefined {
  if (data === undefined || data.pages.length === 0) return data;
  for (const page of data.pages) {
    if (page.events.some((candidate) => candidate.id === event.id)) return data;
  }
  const lastIndex = data.pages.length - 1;
  const last = data.pages[lastIndex];
  if (last === undefined || compareSeq(event.seq, last.watermark) <= 0) return data;

  const nextPages = data.pages.map((page) => ({
    ...page,
    pendingCount: Math.max(0, page.pendingCount + delta),
  }));
  nextPages[lastIndex] = {
    ...nextPages[lastIndex]!,
    events: [...last.events, event],
    nextCursor: event.seq,
    watermark: maxSeq(last.watermark, event.seq) ?? last.watermark,
  };
  return { ...data, pages: nextPages };
}

const invalidationTimers = new WeakMap<QueryClient, ReturnType<typeof setTimeout>>();

function scheduleInvalidation(queryClient: QueryClient, invitationEvent: boolean): void {
  if (invitationEvent) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.invitations.mine() });
  }
  if (invalidationTimers.has(queryClient)) return;
  const timer = setTimeout(() => {
    invalidationTimers.delete(queryClient);
    void queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all });
  }, 250);
  invalidationTimers.set(queryClient, timer);
}

/**
 * Merges the raw event into every loaded inbox category and updates the badge
 * immediately; a debounced invalidation then reconciles server-side filters
 * such as `pending`. The open panel is refetched, never the whole page.
 */
export function applyInboxEvent(queryClient: QueryClient, event: InboxEvent): void {
  const known = queryClient.getQueryData<InboxData>(queryKeys.inbox.category('all'));
  if (known?.pages.some((page) => page.events.some((item) => item.id === event.id)) === true) {
    return;
  }

  const delta = pendingDelta(event.type);
  if (delta !== 0) {
    queryClient.setQueryData<InboxPage>(queryKeys.inbox.pendingCount(), (current) =>
      current === undefined
        ? current
        : { ...current, pendingCount: Math.max(0, current.pendingCount + delta) },
    );
  }

  const categories = ['all'];
  if (event.type === 'delivery.created' || event.type === 'mention.reminder') {
    categories.push('notification');
  }
  if (RECEIPT_TYPES.has(event.type)) categories.push('receipt');
  for (const category of categories) {
    queryClient.setQueryData<InboxData>(queryKeys.inbox.category(category), (current) =>
      appendInboxEvent(current, event, delta),
    );
  }

  scheduleInvalidation(
    queryClient,
    event.type.startsWith('room.invitation.') ||
      event.type.startsWith('room.join_request.') ||
      event.type.startsWith('contact.request.'),
  );
}

function asInboxReady(value: unknown): InboxReadyPayload | null {
  const record = asRecord(value);
  if (record === null) return null;
  const afterSeq =
    typeof record.afterSeq === 'string' && /^\d+$/.test(record.afterSeq) ? record.afterSeq : null;
  const headSeq =
    typeof record.headSeq === 'string' && /^\d+$/.test(record.headSeq) ? record.headSeq : null;
  if (afterSeq === null && headSeq === null) return null;
  return { afterSeq, headSeq };
}

/** Highest cursor already represented in any loaded inbox/pending cache. */
function loadedInboxSeq(queryClient: QueryClient): string | null {
  const entries = queryClient.getQueriesData<unknown>({
    queryKey: queryKeys.inbox.all,
  });
  let latest: string | null = null;
  for (const [, data] of entries) {
    const record = asRecord(data);
    if (record === null) continue;
    const pages = Array.isArray(record.pages) ? record.pages : [record];
    for (const page of pages) {
      const pageRecord = asRecord(page);
      if (pageRecord === null) continue;
      if (typeof pageRecord.watermark === 'string' && /^\d+$/.test(pageRecord.watermark)) {
        latest = maxSeq(latest, pageRecord.watermark);
      }
      const events = Array.isArray(pageRecord.events) ? pageRecord.events : [];
      for (const event of events) {
        const eventRecord = asRecord(event);
        if (eventRecord !== null && typeof eventRecord.seq === 'string') {
          latest = maxSeq(latest, eventRecord.seq);
        }
      }
    }
  }
  return latest;
}

/**
 * Close the gap between the last inbox page fetched before the subscription
 * was ready and the stream cursor reported by `ready`. This is the inbox
 * analogue of the room stream's ready handshake: without it, a delivery
 * created between the first query and `ready` waits for the 20/30s poll.
 */
export async function closeInboxGap(
  queryClient: QueryClient,
  ready: InboxReadyPayload,
): Promise<void> {
  const head = ready.afterSeq ?? ready.headSeq;
  if (head === null) return;
  const tail = loadedInboxSeq(queryClient);
  if (tail === null) {
    await queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all });
    return;
  }
  if (compareSeq(head, tail) <= 0) return;

  let cursor = tail;
  for (let page = 0; page < 10; page += 1) {
    let result: InboxPage;
    try {
      result = await listInbox({ category: 'all', afterSeq: cursor, limit: 200 });
    } catch {
      await queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all });
      return;
    }
    for (const event of result.events) applyInboxEvent(queryClient, event);
    queryClient.setQueryData<InboxPage>(queryKeys.inbox.pendingCount(), (current) =>
      current === undefined ? current : { ...current, pendingCount: result.pendingCount },
    );
    const last = result.events[result.events.length - 1];
    if (!result.hasMore || last === undefined || compareSeq(last.seq, cursor) <= 0) break;
    cursor = last.seq;
  }
  if (cursor !== null && compareSeq(head, cursor) > 0) {
    await queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all });
  }
}

export function useInboxSse(enabled = true): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    let subscription: ReturnType<typeof subscribeSse> | null = null;
    subscription = subscribeSse({
      url: '/api/network/streams/web/inbox',
      events: INBOX_EVENTS,
      onReady: (data) => {
        const ready = asInboxReady(data);
        if (ready === null) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all });
          return;
        }
        void closeInboxGap(queryClient, ready);
      },
      onEvent: (type, data) => {
        if (type === 'membership' || type === 'reset') {
          void queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all });
          subscription?.restart(0, { fresh: true });
          return;
        }
        const event = asInboxEvent(data);
        if (event === null) return;
        applyInboxEvent(queryClient, event);
      },
    });
    return () => {
      subscription?.close();
    };
  }, [enabled, queryClient]);
}
