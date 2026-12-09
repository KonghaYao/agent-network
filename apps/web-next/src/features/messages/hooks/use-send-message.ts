import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { redirectToLogin } from '@/features/auth/lib/login';
import { ApiError } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import type { RoomsResponse } from '@/lib/api/types';
import { getMessageSendStatus, ROOM_LIST_LIMIT, roomDetailQueryOptions, sendMessage } from '../api';
import { TIMELINE_PAGE_SIZE } from '../api/query-options';
import type { ChatMessage, MessageDelivery, SendMessageResult, RoomDetail } from '../api/types';
import type { OutgoingMessage } from '../lib/composer-draft';
import { toMessageTargets } from '../lib/composer-draft';
import { describeMessageError } from '../lib/message-errors';
import {
  entryFromOutgoing,
  outgoingFromEntry,
  patchOutbox,
  readOutbox,
  removeOutbox,
  upsertOutbox,
  visibleOutbox,
  type OutboxEntry,
} from '../lib/message-outbox';
import {
  makeOptimisticMessage,
  optimisticMessageId,
  type OptimisticMessage,
} from '../lib/optimistic';
import { rememberRecalledDraft } from '../lib/recalled-drafts';
import { patchRoomDetailAfterSend, patchRoomsAfterSend } from '../lib/room-cache';
import { appendNewerMessages, latestLoadedSeq, type TimelineData } from '../lib/timeline-cache';

interface UseSendMessageOptions {
  readonly roomId: string;
  readonly currentUserId: string;
  readonly currentUserName: string;
  readonly headSeq: string | null;
  /**
   * The sender's own `room_memberships.generation`. The server compares this
   * against the sender's membership row, not the room-level counter.
   */
  readonly senderMembershipGeneration: string | null;
  /** Room-level generation, used only for timeline metadata (never sent). */
  readonly roomMembershipGeneration: string | null;
  readonly onSent?: (message: ChatMessage) => void;
}

export interface SendMessageHandle {
  readonly sending: boolean;
  readonly pending: readonly OptimisticMessage[];
  /** Failed/uncertain intents restored from localStorage for this room. */
  readonly outbox: readonly OutboxEntry[];
  readonly send: (outgoing: OutgoingMessage) => Promise<void>;
  readonly retryOutbox: (clientMessageId: string) => Promise<void>;
  readonly dismissOutbox: (clientMessageId: string) => void;
  readonly reconcileOutboxMessage: (message: ChatMessage) => void;
}

const OUTBOX_RECONCILE_LIMIT = 20;

/**
 * One in-flight send per room. Pending rows never enter the server cache; the
 * successful response replaces them by `clientMessageId`.
 *
 * Every intent is mirrored to a 24h localStorage outbox before the POST. A
 * retry (composer or outbox bar) first asks `send-status` for the commit. A
 * lost response therefore converges on the original message instead of a
 * second `clientMessageId`.
 */
export function useSendMessage({
  roomId,
  currentUserId,
  currentUserName,
  headSeq,
  senderMembershipGeneration,
  roomMembershipGeneration,
  onSent,
}: UseSendMessageOptions): SendMessageHandle {
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<readonly OptimisticMessage[]>([]);
  const [outbox, setOutbox] = useState<readonly OutboxEntry[]>(() =>
    visibleOutbox(currentUserId, roomId),
  );
  const sendingRef = useRef(false);
  const outboxRef = useRef<readonly OutboxEntry[]>(outbox);
  const reconcilingRef = useRef(false);
  const onSentRef = useRef(onSent);
  const roomGenerationRef = useRef(roomMembershipGeneration);

  useEffect(() => {
    onSentRef.current = onSent;
  }, [onSent]);
  useEffect(() => {
    roomGenerationRef.current = roomMembershipGeneration;
  }, [roomMembershipGeneration]);

  const publishOutbox = useCallback(
    (entries: readonly OutboxEntry[]) => {
      outboxRef.current = entries;
      setOutbox(entries.filter((entry) => entry.roomId === roomId && entry.state !== 'sent'));
    },
    [roomId],
  );

  const reloadOutbox = useCallback(() => {
    publishOutbox(readOutbox(currentUserId));
  }, [currentUserId, publishOutbox]);

  const applyResult = useCallback(
    (result: SendMessageResult, optimisticId: string | null) => {
      if (optimisticId !== null) {
        setPending((current) => current.filter((item) => item.id !== optimisticId));
      }

      const timelineKey = queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE);
      const page = queryClient.getQueryData<TimelineData>(timelineKey);
      if (page === undefined) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.room(roomId) });
      } else {
        queryClient.setQueryData<TimelineData>(
          timelineKey,
          appendNewerMessages(page, [result.message], {
            watermark: result.message.roomSeq,
            membershipGeneration:
              queryClient.getQueryData<RoomDetail>(queryKeys.rooms.detail(roomId))
                ?.membershipGeneration ??
              roomGenerationRef.current ??
              page.pages[0]?.membershipGeneration ??
              '0',
          }),
        );
      }

      queryClient.setQueryData<RoomsResponse>(queryKeys.rooms.list(ROOM_LIST_LIMIT), (current) =>
        patchRoomsAfterSend(current, roomId, result.message, currentUserId),
      );
      queryClient.setQueryData<RoomDetail>(queryKeys.rooms.detail(roomId), (current) =>
        patchRoomDetailAfterSend(current, result.message, currentUserId),
      );

      if (result.deliveries.length > 0) {
        const ids = new Set(result.deliveries.map((delivery) => delivery.id));
        queryClient.setQueryData<readonly MessageDelivery[]>(
          queryKeys.messages.deliveries(roomId),
          (current) => [
            ...result.deliveries,
            ...(current ?? []).filter((delivery) => !ids.has(delivery.id)),
          ],
        );
      } else {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.messages.deliveries(roomId),
        });
      }

      // A successful send may have added @ history; the next picker open
      // should rank the new mention counts without a manual refresh.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.messages.mentionSuggestions(roomId),
      });

      onSentRef.current?.(result.message);
    },
    [currentUserId, queryClient, roomId],
  );

  const markSent = useCallback(
    (clientMessageId: string, result: SendMessageResult) => {
      publishOutbox(
        patchOutbox(currentUserId, clientMessageId, {
          state: 'sent',
          error: null,
          retryable: false,
          messageId: result.message.id,
          roomSeq: result.message.roomSeq,
        }),
      );
    },
    [currentUserId, publishOutbox],
  );

  const markFailed = useCallback(
    (clientMessageId: string, error: unknown) => {
      const described = describeMessageError(error);
      publishOutbox(
        patchOutbox(currentUserId, clientMessageId, {
          state: 'failed',
          error: described.message,
          retryable: described.retryable,
        }),
      );
      return described;
    },
    [currentUserId, publishOutbox],
  );

  const runSend = useCallback(
    async (outgoing: OutgoingMessage, optimisticId: string): Promise<void> => {
      try {
        const existing = readOutbox(currentUserId).find(
          (entry) => entry.id === outgoing.identity.clientMessageId,
        );

        if (existing !== undefined) {
          // Never resend before asking the server whether the previous attempt
          // committed. This is the V1 send_status rule.
          const status = await getMessageSendStatus(roomId, outgoing.identity.clientMessageId);
          if (status.status === 'sent') {
            rememberRecalledDraft(currentUserId, status.result.message.id, outgoing.body);
            markSent(outgoing.identity.clientMessageId, status.result);
            applyResult(status.result, optimisticId);
            return;
          }
        } else {
          publishOutbox(upsertOutbox(currentUserId, entryFromOutgoing(roomId, outgoing)));
        }
        publishOutbox(
          patchOutbox(currentUserId, outgoing.identity.clientMessageId, {
            state: 'pending',
            error: null,
            retryable: true,
          }),
        );

        const submit = (senderGeneration: string | null) =>
          sendMessage(roomId, {
            requestId: outgoing.identity.requestId,
            clientMessageId: outgoing.identity.clientMessageId,
            ...(senderGeneration === null ? {} : { senderMembershipGeneration: senderGeneration }),
            body: outgoing.body,
            bodyFormat: outgoing.bodyFormat,
            replyToMessageId: outgoing.replyToMessageId,
            targets: toMessageTargets(outgoing.targets),
            attachments: outgoing.attachments,
          });

        let result: SendMessageResult;
        try {
          result = await submit(senderMembershipGeneration);
        } catch (firstError) {
          if (!describeMessageError(firstError).staleMembership) throw firstError;

          // Membership changed after this detail was cached. Refetch it and
          // retry once with the sender's own fresh generation; both attempts
          // reuse requestId/clientMessageId, so a replay cannot duplicate the
          // message. No loop: a second stale failure falls through to the
          // normal error path below.
          void queryClient.invalidateQueries({ queryKey: queryKeys.messages.room(roomId) });
          const detail = await queryClient
            .fetchQuery({ ...roomDetailQueryOptions(roomId), staleTime: 0 })
            .catch(() => null);
          const freshMember =
            detail?.members.find((member) => member.userId === currentUserId) ?? null;
          if (freshMember === null || freshMember.generation === senderMembershipGeneration) {
            throw firstError;
          }
          result = await submit(freshMember.generation);
        }

        markSent(outgoing.identity.clientMessageId, result);
        rememberRecalledDraft(currentUserId, result.message.id, outgoing.body);
        applyResult(result, optimisticId);
      } catch (error) {
        // An SSE `room.message.created` may have observed the commit before
        // the POST response failed. The event is authoritative; do not turn a
        // committed message into a failed outbox row.
        const observed = readOutbox(currentUserId).find(
          (entry) => entry.id === outgoing.identity.clientMessageId,
        );
        if (observed?.state === 'sent') {
          setPending((current) => current.filter((item) => item.id !== optimisticId));
          return;
        }
        const described = markFailed(outgoing.identity.clientMessageId, error);
        setPending((current) =>
          current.map((item) =>
            item.id === optimisticId
              ? { ...item, optimisticState: 'failed', optimisticError: described.message }
              : item,
          ),
        );

        // Membership/targets changed: the next retry must read fresh members
        // and a fresh generation. The draft and its ids stay untouched.
        if (described.staleMembership || described.targetInvalid) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.detail(roomId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.messages.room(roomId) });
        }
        if (described.status === 401) redirectToLogin();
        throw error instanceof Error ? error : new Error(described.message);
      }
    },
    [
      applyResult,
      currentUserId,
      markFailed,
      markSent,
      publishOutbox,
      queryClient,
      roomId,
      senderMembershipGeneration,
    ],
  );

  const runWithOptimistic = useCallback(
    async (outgoing: OutgoingMessage): Promise<void> => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      setSending(true);

      const optimisticId = optimisticMessageId(outgoing.identity.clientMessageId);
      const timelineKey = queryKeys.messages.infinite(roomId, TIMELINE_PAGE_SIZE);
      const timeline = queryClient.getQueryData<TimelineData>(timelineKey);
      const baseSeq = latestLoadedSeq(timeline, headSeq);
      const optimistic = makeOptimisticMessage({
        roomId,
        currentUserId,
        currentUserName,
        baseSeq,
        outgoing,
      });

      setPending((current) => {
        const without = current.filter(
          (item) => item.id !== optimisticId && item.optimisticState !== 'failed',
        );
        return [...without, optimistic];
      });

      try {
        await runSend(outgoing, optimisticId);
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [currentUserId, currentUserName, headSeq, queryClient, roomId, runSend],
  );

  const send = useCallback(
    async (outgoing: OutgoingMessage): Promise<void> => {
      await runWithOptimistic(outgoing);
    },
    [runWithOptimistic],
  );

  const retryOutbox = useCallback(
    async (clientMessageId: string): Promise<void> => {
      const entry = readOutbox(currentUserId).find((item) => item.id === clientMessageId);
      if (entry === undefined || entry.state === 'sent') return;
      try {
        await runWithOptimistic(outgoingFromEntry(entry));
      } catch {
        // runSend already recorded the failure in the outbox; the bar shows it.
      }
    },
    [currentUserId, runWithOptimistic],
  );

  const dismissOutbox = useCallback(
    (clientMessageId: string) => {
      publishOutbox(removeOutbox(currentUserId, clientMessageId));
    },
    [currentUserId, publishOutbox],
  );

  /**
   * Event/outbox reconciliation: a committed `room.message.created` carrying
   * our clientMessageId is proof the send landed, even if the POST response
   * was lost. The timeline merge is owned by useRoomSync.
   */
  const reconcileOutboxMessage = useCallback(
    (message: ChatMessage) => {
      if (message.senderUserId !== currentUserId) return;
      const entry = readOutbox(currentUserId).find(
        (item) => item.id === message.clientMessageId && item.roomId === roomId,
      );
      if (entry === undefined || entry.state === 'sent') return;
      markSent(entry.id, { message, deliveries: [], replayed: true });
      rememberRecalledDraft(currentUserId, message.id, entry.body);
    },
    [currentUserId, markSent, roomId],
  );

  const reconcileVisible = useCallback(async () => {
    if (reconcilingRef.current) return;
    reconcilingRef.current = true;
    try {
      const candidates = visibleOutbox(currentUserId, roomId)
        .filter(
          (entry) => entry.state === 'pending' || (entry.state === 'failed' && entry.retryable),
        )
        .slice(0, OUTBOX_RECONCILE_LIMIT);
      for (const entry of candidates) {
        try {
          const status = await getMessageSendStatus(roomId, entry.id);
          if (status.status === 'sent') {
            markSent(entry.id, status.result);
            rememberRecalledDraft(currentUserId, status.result.message.id, entry.body);
            applyResult(status.result, optimisticMessageId(entry.id));
          } else if (entry.state === 'pending') {
            publishOutbox(
              patchOutbox(currentUserId, entry.id, {
                state: 'failed',
                error: '上次发送状态未确认，请重试。',
                retryable: true,
              }),
            );
          }
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) {
            redirectToLogin();
            return;
          }
          if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
            const described = describeMessageError(error);
            publishOutbox(
              patchOutbox(currentUserId, entry.id, {
                state: 'failed',
                error: described.message,
                retryable: false,
              }),
            );
            continue;
          }
          // Keep the entry pending; a later focus/reload retries reconciliation.
        }
      }
    } finally {
      reconcilingRef.current = false;
    }
  }, [applyResult, currentUserId, markSent, publishOutbox, roomId]);

  const reconcileRef = useRef(reconcileVisible);
  useEffect(() => {
    reconcileRef.current = reconcileVisible;
  }, [reconcileVisible]);

  useEffect(() => {
    // Defer the storage read so the effect does not synchronously set state
    // during the initial render. The initial state already came from storage.
    const reload = setTimeout(reloadOutbox, 0);
    void reconcileRef.current();
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key.includes(currentUserId)) reloadOutbox();
    };
    const onFocus = (): void => {
      reloadOutbox();
      void reconcileRef.current();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage);
      window.addEventListener('focus', onFocus);
    }
    return () => {
      clearTimeout(reload);
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage);
        window.removeEventListener('focus', onFocus);
      }
    };
  }, [currentUserId, reloadOutbox, roomId]);

  return {
    sending,
    pending,
    outbox,
    send,
    retryOutbox,
    dismissOutbox,
    reconcileOutboxMessage,
  };
}
