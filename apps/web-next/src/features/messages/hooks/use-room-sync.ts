import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { RoomsResponse } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import {
  listMessages,
  ROOM_LIST_LIMIT,
  TIMELINE_HISTORY_PAGE_SIZE,
  TIMELINE_PAGE_SIZE,
} from '../api';
import type {
  ChatMessage,
  DeliveryStatus,
  MessageDelivery,
  MessagePage,
  RoomDetail,
} from '../api/types';
import { patchRoomDetailAfterSend, patchRoomsAfterSend } from '../lib/room-cache';
import { maxSeq } from '../lib/seq';
import { subscribeSse, type SseSubscription } from '../lib/sse';
import {
  appendNewerMessages,
  clearQuotesForRecalledParent,
  dedupeMessages,
  patchTimelineDeliveryState,
  patchTimelineMessage,
  type TimelineData,
} from '../lib/timeline-cache';

/** Only used when SSE is unavailable or keeps failing. */
const FALLBACK_POLL_MS = 20_000;
const MAX_SYNC_PAGES = 20;
const SYNC_DEBOUNCE_MS = 30;
const MEMBERSHIP_RECONNECT_MS = 1_000;

const ROOM_EVENTS = [
  'room.message.created',
  'room.message.pinned',
  'room.message.unpinned',
  'message.recalled',
  'delivery.claimed',
  'delivery.renewed',
  'delivery.progress',
  'delivery.completed',
  'delivery.failed',
  'delivery.cancelled',
  'delivery.retried',
  'room.dissolved',
  'room.membership.added',
  'room.membership.removed',
  'room.membership.role_changed',
  'room.owner.transferred',
  'room.policy.updated',
  'room.announcement.updated',
  'meeting.created',
  'meeting.ended',
  'meeting.archived',
  'meeting.summary.ready',
  'meeting.summary.failed',
  'membership',
  'reset',
] as const;

const DELIVERY_STATUSES: readonly DeliveryStatus[] = [
  'pending',
  'claimed',
  'completed',
  'failed',
  'cancelled',
];

interface DeliveryEvent {
  readonly deliveryId: string;
  readonly messageId: string;
  readonly recipientUserId: string | null;
  readonly status: DeliveryStatus;
  readonly previousStatus: DeliveryStatus | null;
  readonly attempt: number | null;
  readonly claimId: string | null;
  readonly reason: string | null;
}

function asDeliveryStatus(value: unknown): DeliveryStatus | null {
  return typeof value === 'string' && DELIVERY_STATUSES.includes(value as DeliveryStatus)
    ? (value as DeliveryStatus)
    : null;
}

function asDeliveryEvent(value: unknown): DeliveryEvent | null {
  const payload = asEventPayload(value);
  if (payload === null) return null;
  const deliveryId = payload.deliveryId;
  const status = asDeliveryStatus(payload.status);
  if (typeof deliveryId !== 'string' || status === null) return null;
  const messageId = payload.messageId ?? payload.sourceMessageId;
  if (typeof messageId !== 'string') return null;
  return {
    deliveryId,
    messageId,
    recipientUserId: typeof payload.recipientUserId === 'string' ? payload.recipientUserId : null,
    status,
    previousStatus: asDeliveryStatus(payload.previousStatus),
    attempt: typeof payload.attempt === 'number' ? payload.attempt : null,
    claimId: typeof payload.claimId === 'string' ? payload.claimId : null,
    reason: typeof payload.reason === 'string' ? payload.reason : null,
  };
}

export type MembershipChangeReason = 'self' | 'access_lost';

interface UseRoomSyncOptions {
  readonly roomId: string;
  readonly currentUserId: string;
  readonly enabled: boolean;
  readonly currentSeq: string | null;
  readonly membershipGeneration: string | null;
  readonly isNearBottom: () => boolean;
  readonly onNewMessages: (count: number) => void;
  /** A committed message, including the sender's own event/replay. */
  readonly onMessageCommitted?: (message: ChatMessage) => void;
  readonly onMembershipChanged: (reason: MembershipChangeReason) => void;
  /** Room-level member list/role change; messages stay valid. */
  readonly onRoomMembersChanged?: () => void;
  readonly onReset?: () => void;
}

interface SyncResult {
  readonly messages: readonly ChatMessage[];
  readonly watermark: string;
  readonly membershipGeneration: string;
  readonly latestSeq: string | null;
  /**
   * True only when the `afterSeq` walk reached the current head. When the page
   * budget is exhausted the client keeps `latestSeq` at the last message it
   * actually read and schedules another pass; it never treats `watermark` as
   * read/covered.
   */
  readonly reachedHead: boolean;
}

interface ReadyPayload {
  readonly streamKey: string;
  readonly headSeq: string;
  readonly readableFromSeq: string;
  readonly membershipGeneration: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Server events use a stable envelope: `{ seq, type, payload, ... }` with the
 * full message view attached at the top level only for `room.message.created`.
 * Older tests and a few call sites pass the payload directly, so accept both
 * shapes instead of reading the wrong level.
 */
function asEventPayload(value: unknown): Record<string, unknown> | null {
  const event = asRecord(value);
  if (event === null) return null;
  return asRecord(event.payload) ?? event;
}

/** Drop a room from every sidebar cache as soon as access is revoked. */
function removeRoomFromSidebar(queryClient: QueryClient, roomId: string): void {
  queryClient.setQueryData<RoomsResponse>(queryKeys.rooms.list(ROOM_LIST_LIMIT), (current) =>
    current === undefined
      ? current
      : { ...current, rooms: current.rooms.filter((room) => room.id !== roomId) },
  );
  queryClient.removeQueries({ queryKey: queryKeys.rooms.detail(roomId) });
  queryClient.removeQueries({ queryKey: queryKeys.messages.room(roomId) });
}

function asReadyPayload(value: unknown): ReadyPayload | null {
  const record = asRecord(value);
  if (record === null) return null;
  if (
    typeof record.streamKey !== 'string' ||
    typeof record.headSeq !== 'string' ||
    typeof record.readableFromSeq !== 'string' ||
    typeof record.membershipGeneration !== 'string'
  ) {
    return null;
  }
  return {
    streamKey: record.streamKey,
    headSeq: record.headSeq,
    readableFromSeq: record.readableFromSeq,
    membershipGeneration: record.membershipGeneration,
  };
}

function asChatMessage(value: unknown): ChatMessage | null {
  const record = asRecord(value);
  if (record === null) return null;
  if (
    typeof record.id !== 'string' ||
    typeof record.roomId !== 'string' ||
    typeof record.senderUserId !== 'string' ||
    typeof record.senderDisplayName !== 'string' ||
    (record.senderKind !== 'human' && record.senderKind !== 'agent') ||
    typeof record.roomSeq !== 'string' ||
    !/^\d+$/.test(record.roomSeq) ||
    typeof record.clientMessageId !== 'string' ||
    typeof record.body !== 'string' ||
    (record.bodyFormat !== 'markdown' && record.bodyFormat !== 'text') ||
    (record.replyToMessageId !== null && typeof record.replyToMessageId !== 'string') ||
    typeof record.tombstone !== 'boolean' ||
    typeof record.pinned !== 'boolean' ||
    (record.recalledAt !== null && typeof record.recalledAt !== 'string') ||
    (record.recalledByUserId !== null && typeof record.recalledByUserId !== 'string') ||
    typeof record.createdAt !== 'string' ||
    !Array.isArray(record.targets) ||
    !Array.isArray(record.attachments)
  ) {
    return null;
  }
  return value as ChatMessage;
}

/**
 * Room sync over the browser SSE endpoint. `room.message.created` triggers an
 * incremental afterSeq fetch so only new rows are merged into pages[0]; loaded
 * history, virtualizer measurements and scroll position stay intact. The 3s
 * poll is replaced by EventSource, with a 20s poll only when the stream keeps
 * failing.
 */
export function useRoomSync({
  roomId,
  currentUserId,
  enabled,
  currentSeq,
  membershipGeneration,
  isNearBottom,
  onNewMessages,
  onMessageCommitted,
  onMembershipChanged,
  onRoomMembersChanged,
  onReset,
}: UseRoomSyncOptions) {
  const queryClient = useQueryClient();
  const [syncError, setSyncError] = useState<string | null>(null);
  const [catchingUp, setCatchingUp] = useState(false);
  const latestSeqRef = useRef<string | null>(currentSeq);
  const membershipRef = useRef<string | null>(membershipGeneration);
  const currentUserIdRef = useRef(currentUserId);
  const isNearBottomRef = useRef(isNearBottom);
  const onNewMessagesRef = useRef(onNewMessages);
  const onMessageCommittedRef = useRef(onMessageCommitted);
  const onMembershipChangedRef = useRef(onMembershipChanged);
  const onRoomMembersChangedRef = useRef(onRoomMembersChanged);
  const onResetRef = useRef(onReset);
  const syncNowRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    latestSeqRef.current = maxSeq(latestSeqRef.current, currentSeq);
  }, [currentSeq]);
  useEffect(() => {
    membershipRef.current = membershipGeneration;
  }, [membershipGeneration]);
  useEffect(() => {
    currentUserIdRef.current = currentUserId;
  }, [currentUserId]);
  useEffect(() => {
    isNearBottomRef.current = isNearBottom;
  }, [isNearBottom]);
  useEffect(() => {
    onNewMessagesRef.current = onNewMessages;
  }, [onNewMessages]);
  useEffect(() => {
    onMessageCommittedRef.current = onMessageCommitted;
  }, [onMessageCommitted]);
  useEffect(() => {
    onMembershipChangedRef.current = onMembershipChanged;
  }, [onMembershipChanged]);
  useEffect(() => {
    onRoomMembersChangedRef.current = onRoomMembersChanged;
  }, [onRoomMembersChanged]);
  useEffect(() => {
    onResetRef.current = onReset;
  }, [onReset]);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let subscription: SseSubscription | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let running = false;
    let queued = false;
    let degraded = false;

    const clearPoll = () => {
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    };
    const clearSyncTimer = () => {
      if (syncTimer !== null) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
    };

    const fetchNewer = async (cursor: string): Promise<SyncResult | null> => {
      const collected: ChatMessage[] = [];
      let nextCursor = cursor;
      let lastPage: MessagePage | null = null;
      let reachedHead = false;

      for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
        const result = await listMessages(roomId, {
          afterSeq: nextCursor,
          limit: TIMELINE_HISTORY_PAGE_SIZE,
          ...(controller === null ? {} : { signal: controller.signal }),
        });

        if (
          membershipRef.current !== null &&
          result.membershipGeneration !== membershipRef.current
        ) {
          onMembershipChangedRef.current('self');
          return null;
        }

        lastPage = result;
        if (result.messages.length === 0) {
          reachedHead = !result.hasMore;
          break;
        }
        collected.push(...result.messages);
        const newest = result.messages[result.messages.length - 1];
        if (newest !== undefined) nextCursor = newest.roomSeq;
        if (!result.hasMore) {
          reachedHead = true;
          break;
        }
      }

      if (lastPage === null) return null;
      const messages = dedupeMessages(collected);
      const newest = messages[messages.length - 1];
      return {
        messages,
        watermark: lastPage.watermark,
        membershipGeneration: lastPage.membershipGeneration,
        latestSeq: newest?.roomSeq ?? null,
        reachedHead,
      };
    };

    const runSync = async () => {
      if (cancelled || running) {
        if (running) queued = true;
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (latestSeqRef.current === null) return;

      running = true;
      controller = new AbortController();
      try {
        const result = await fetchNewer(latestSeqRef.current);
        if (cancelled || result === null) return;

        if (result.messages.length > 0) {
          for (const message of result.messages) {
            onMessageCommittedRef.current?.(message);
          }
          queryClient.setQueryData<TimelineData>(
            queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE),
            (current) =>
              appendNewerMessages(current, result.messages, {
                watermark: result.watermark,
                membershipGeneration: result.membershipGeneration,
              }),
          );
          const newest = result.messages[result.messages.length - 1];
          if (newest !== undefined) {
            queryClient.setQueryData<RoomsResponse>(
              queryKeys.rooms.list(ROOM_LIST_LIMIT),
              (current) => patchRoomsAfterSend(current, roomId, newest, currentUserIdRef.current),
            );
            queryClient.setQueryData<RoomDetail>(queryKeys.rooms.detail(roomId), (current) =>
              patchRoomDetailAfterSend(current, newest, currentUserIdRef.current),
            );
          }
          if (!isNearBottomRef.current()) {
            onNewMessagesRef.current(result.messages.length);
          }
        }
        // Only a completed walk may advance to the server watermark. A capped
        // walk stops at the last message actually fetched and immediately
        // schedules the next page so no gap is silently skipped.
        latestSeqRef.current = maxSeq(
          latestSeqRef.current,
          result.latestSeq,
          result.reachedHead ? result.watermark : null,
        );
        setCatchingUp(!result.reachedHead);
        if (!result.reachedHead && result.messages.length > 0) scheduleSync(0);
        setSyncError(null);
      } catch (error) {
        if (cancelled || (error instanceof DOMException && error.name === 'AbortError')) return;
        setSyncError('实时连接中断，正在降级同步');
      } finally {
        running = false;
        controller = null;
        if (queued && !cancelled) {
          queued = false;
          scheduleSync(0);
        }
      }
    };

    const mergeMessage = (message: ChatMessage) => {
      if (message.roomId !== roomId) return;
      const timelineKey = queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE);
      const current = queryClient.getQueryData<TimelineData>(timelineKey);
      const known =
        current?.pages.some((page) =>
          page.messages.some((candidate) => candidate.id === message.id),
        ) ?? false;
      if (known) return;

      queryClient.setQueryData<TimelineData>(timelineKey, (data) => {
        const page = data?.pages[0];
        if (data === undefined || page === undefined) return data;
        return appendNewerMessages(data, [message], {
          watermark: maxSeq(page.watermark, message.roomSeq) ?? page.watermark,
          membershipGeneration: page.membershipGeneration,
        });
      });
      latestSeqRef.current = maxSeq(latestSeqRef.current, message.roomSeq);
      queryClient.setQueryData<RoomsResponse>(queryKeys.rooms.list(ROOM_LIST_LIMIT), (rooms) =>
        patchRoomsAfterSend(rooms, roomId, message, currentUserIdRef.current),
      );
      queryClient.setQueryData<RoomDetail>(queryKeys.rooms.detail(roomId), (detail) =>
        patchRoomDetailAfterSend(detail, message, currentUserIdRef.current),
      );
      if (!isNearBottomRef.current()) onNewMessagesRef.current(1);
    };

    /**
     * Delivery receipts arrive on the room stream (never on `rooms.head_seq`),
     * so patch both the sender's receipt list and the loaded message view. No
     * refetch or page refresh is needed for the chip to move between states.
     */
    const applyDeliveryEvent = (event: DeliveryEvent) => {
      const at = new Date().toISOString();
      const deliveriesKey = queryKeys.messages.deliveries(roomId);
      const current = queryClient.getQueryData<readonly MessageDelivery[]>(deliveriesKey);
      let previousStatus = event.previousStatus;

      if (current !== undefined) {
        const index = current.findIndex((delivery) => delivery.id === event.deliveryId);
        if (index === -1) {
          void queryClient.invalidateQueries({ queryKey: deliveriesKey });
        } else {
          const target = current[index];
          if (target !== undefined) {
            previousStatus = target.status;
            const updated: MessageDelivery = {
              ...target,
              status: event.status,
              attempt: event.attempt ?? target.attempt,
              claimId: event.claimId ?? target.claimId,
              claimedAt: event.status === 'claimed' ? (target.claimedAt ?? at) : target.claimedAt,
              completedAt: event.status === 'completed' ? at : target.completedAt,
              cancelledAt: event.status === 'cancelled' ? at : target.cancelledAt,
              lastError: event.reason ?? (event.status === 'failed' ? target.lastError : null),
              updatedAt: at,
            };
            const next = [...current];
            next[index] = updated;
            queryClient.setQueryData(deliveriesKey, next);
          }
        }
      }

      queryClient.setQueryData<TimelineData>(
        queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE),
        (timeline) =>
          patchTimelineDeliveryState(
            timeline,
            event.messageId,
            previousStatus,
            event.status,
            at,
            event.recipientUserId === null
              ? undefined
              : {
                  deliveryId: event.deliveryId,
                  recipientUserId: event.recipientUserId,
                  attempt: event.attempt,
                },
          ),
      );
    };

    const scheduleSync = (delay = SYNC_DEBOUNCE_MS) => {
      if (cancelled || syncTimer !== null) return;
      syncTimer = setTimeout(() => {
        syncTimer = null;
        void runSync();
      }, delay);
    };

    const startFallback = () => {
      if (degraded) return;
      degraded = true;
      const tick = () => {
        pollTimer = setTimeout(() => {
          pollTimer = null;
          if (cancelled) return;
          void runSync();
          if (!cancelled) tick();
        }, FALLBACK_POLL_MS);
      };
      void runSync();
      tick();
    };

    const stopFallback = () => {
      degraded = false;
      clearPoll();
    };

    subscription = subscribeSse({
      url: `/api/network/streams/web/rooms/${encodeURIComponent(roomId)}`,
      events: ROOM_EVENTS,
      onReady: (data) => {
        if (cancelled) return;
        const ready = asReadyPayload(data);
        if (
          ready !== null &&
          membershipRef.current !== null &&
          ready.membershipGeneration !== membershipRef.current
        ) {
          onMembershipChangedRef.current('self');
        }
        // Close the gap between the timeline fetch and the stream's head.
        scheduleSync(0);
      },
      onEvent: (type, data) => {
        if (cancelled) return;
        if (
          type === 'meeting.created' ||
          type === 'meeting.ended' ||
          type === 'meeting.archived' ||
          type === 'meeting.summary.ready' ||
          type === 'meeting.summary.failed'
        ) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.meetings.all });
          void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.detail(roomId) });
          return;
        }
        if (type === 'membership') {
          const reason = asEventPayload(data)?.reason === 'access_lost' ? 'access_lost' : 'self';
          if (reason === 'access_lost') {
            // Remove the sidebar entry before the 30s list poll so a revoked
            // member never keeps the title or last-message preview on screen.
            removeRoomFromSidebar(queryClient, roomId);
            onMembershipChangedRef.current(reason);
            subscription?.close();
            return;
          }
          onMembershipChangedRef.current(reason);
          subscription?.restart(MEMBERSHIP_RECONNECT_MS, { fresh: true });
          return;
        }
        if (
          type === 'room.membership.added' ||
          type === 'room.membership.removed' ||
          type === 'room.membership.role_changed' ||
          type === 'room.owner.transferred'
        ) {
          if (
            type === 'room.membership.removed' &&
            asEventPayload(data)?.userId === currentUserIdRef.current
          ) {
            removeRoomFromSidebar(queryClient, roomId);
            onMembershipChangedRef.current('access_lost');
            subscription?.close();
            return;
          }
          // Room-level membership changes refresh the member list and
          // capabilities, but do not invalidate readable history.
          onRoomMembersChangedRef.current?.();
          return;
        }
        if (type.startsWith('delivery.')) {
          const delivery = asDeliveryEvent(data);
          if (delivery !== null) applyDeliveryEvent(delivery);
          return;
        }
        if (type === 'room.policy.updated' || type === 'room.announcement.updated') {
          // Policies may change history visibility and capabilities; the
          // announcement is fetched with room detail. Neither touches head_seq.
          void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.detail(roomId) });
          return;
        }
        if (type === 'reset') {
          onResetRef.current?.();
          subscription?.restart(0, { fresh: true });
          return;
        }
        if (type === 'room.dissolved') {
          removeRoomFromSidebar(queryClient, roomId);
          onMembershipChangedRef.current('access_lost');
          subscription?.close();
          return;
        }
        if (type === 'room.message.pinned' || type === 'room.message.unpinned') {
          const messageId = asEventPayload(data)?.messageId;
          if (typeof messageId === 'string') {
            queryClient.setQueryData<TimelineData>(
              queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE),
              (timeline) =>
                patchTimelineMessage(timeline, messageId, {
                  pinned: type === 'room.message.pinned',
                }),
            );
          }
          void queryClient.invalidateQueries({ queryKey: queryKeys.messages.pins(roomId) });
          return;
        }
        if (type === 'room.message.created') {
          const view = asChatMessage(asRecord(data)?.message);
          if (view !== null) {
            onMessageCommittedRef.current?.(view);
            mergeMessage(view);
            return;
          }
          scheduleSync(SYNC_DEBOUNCE_MS);
        }
        if (type === 'message.recalled') {
          const payload = asEventPayload(data);
          const messageId = payload?.messageId;
          const recalledByUserId = payload?.recalledByUserId;
          if (typeof messageId === 'string') {
            queryClient.setQueryData<TimelineData>(
              queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE),
              (timeline) =>
                clearQuotesForRecalledParent(
                  patchTimelineMessage(timeline, messageId, {
                    body: '',
                    tombstone: true,
                    pinned: false,
                    recalledAt: new Date().toISOString(),
                    recalledByUserId:
                      typeof recalledByUserId === 'string' ? recalledByUserId : null,
                  }),
                  messageId,
                ),
            );
            void queryClient.invalidateQueries({ queryKey: queryKeys.messages.pins(roomId) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.list(ROOM_LIST_LIMIT) });
          }
        }
      },
      onStatus: (status) => {
        if (status === 'open') {
          stopFallback();
          setSyncError(null);
        } else if (status === 'degraded') {
          startFallback();
        } else if (status === 'paused' || status === 'closed') {
          stopFallback();
        }
      },
    });

    syncNowRef.current = () => {
      scheduleSync(0);
    };

    return () => {
      cancelled = true;
      clearPoll();
      clearSyncTimer();
      controller?.abort();
      subscription?.close();
      syncNowRef.current = null;
    };
  }, [enabled, queryClient, roomId]);

  const syncNow = useCallback(() => {
    syncNowRef.current?.();
  }, []);

  return { syncError, catchingUp, syncNow };
}
