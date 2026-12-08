import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { redirectToLogin } from '@/features/auth/lib/login';
import { queryKeys } from '@/lib/query/keys';
import type { RoomsResponse } from '@/lib/api/types';
import { ROOM_LIST_LIMIT, roomDetailQueryOptions, sendMessage } from '../api';
import { TIMELINE_PAGE_SIZE } from '../api/query-options';
import type { ChatMessage, MessageDelivery, RoomDetail } from '../api/types';
import type { OutgoingMessage } from '../lib/composer-draft';
import { toMessageTargets } from '../lib/composer-draft';
import { describeMessageError } from '../lib/message-errors';
import {
  makeOptimisticMessage,
  optimisticMessageId,
  type OptimisticMessage,
} from '../lib/optimistic';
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
  readonly send: (outgoing: OutgoingMessage) => Promise<void>;
}

/**
 * One in-flight send per room. Pending rows never enter the server cache; the
 * successful response replaces them by `clientMessageId`.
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
  const sendingRef = useRef(false);

  const send = useCallback(
    async (outgoing: OutgoingMessage): Promise<void> => {
      // Guard against double-click/Enter before React has re-rendered buttons.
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

      try {
        let result: Awaited<ReturnType<typeof sendMessage>>;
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

        setPending((current) => current.filter((item) => item.id !== optimisticId));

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
                roomMembershipGeneration ??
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

        onSent?.(result.message);
      } catch (error) {
        const described = describeMessageError(error);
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
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [
      currentUserId,
      currentUserName,
      headSeq,
      onSent,
      queryClient,
      roomId,
      roomMembershipGeneration,
      senderMembershipGeneration,
    ],
  );

  return { sending, pending, send };
}
