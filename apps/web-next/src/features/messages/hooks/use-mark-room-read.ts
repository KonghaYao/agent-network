import { useCallback, useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { RoomsResponse } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { ROOM_LIST_LIMIT, markRoomRead } from '../api';
import type { RoomDetail } from '../api/types';
import { compareSeq } from '../lib/seq';
import { patchUnreadAfterRead } from '../lib/room-cache';

interface UseMarkRoomReadOptions {
  /**
   * Changes when the caller's membership generation or room changes. A new
   * readable window must not be blocked by a watermark sent for the old one.
   */
  readonly resetKey?: string | null;
}

/**
 * Best-effort read marker. It only moves forward, never exceeds the room head,
 * and is skipped while the tab is hidden. The server clamps the value to
 * `[readableFrom, head]` and returns the persisted position; caches are patched
 * from that response instead of assuming the room became fully read.
 */
export function useMarkRoomRead(roomId: string, options: UseMarkRoomReadOptions = {}) {
  const queryClient = useQueryClient();
  const lastSentRef = useRef<string | null>(null);
  const resetKey = options.resetKey ?? null;

  useEffect(() => {
    lastSentRef.current = null;
  }, [resetKey, roomId]);

  const mutation = useMutation({
    mutationFn: (lastReadSeq: string) => markRoomRead(roomId, lastReadSeq),
    onSuccess: (result) => {
      const lastReadSeq = result.lastReadSeq;

      queryClient.setQueryData<RoomsResponse>(queryKeys.rooms.list(ROOM_LIST_LIMIT), (current) => {
        if (current === undefined) return current;
        return {
          ...current,
          rooms: current.rooms.map((room) => {
            if (room.id !== roomId) return room;
            return {
              ...room,
              unreadCount: patchUnreadAfterRead(
                room.unreadCount,
                room.headSeq,
                lastReadSeq,
                // Lists do not expose the boundary; the server already
                // clamped `lastReadSeq` above it.
                '0',
              ),
            };
          }),
        };
      });

      queryClient.setQueryData<RoomDetail>(queryKeys.rooms.detail(roomId), (current) => {
        if (current === undefined) return current;
        const unreadCount = patchUnreadAfterRead(
          current.unreadCount,
          current.headSeq,
          lastReadSeq,
          current.readableFromSeq,
        );
        return {
          ...current,
          unreadCount,
          unreadFromSeq:
            unreadCount > 0 && compareSeq(lastReadSeq, current.readableFromSeq) >= 0
              ? String(BigInt(lastReadSeq) + 1n)
              : null,
        };
      });
    },
    onError: () => {
      // Allow a later pass to retry; never surface a read marker as a blocking error.
      lastSentRef.current = null;
    },
  });

  const markRead = useCallback(
    (lastReadSeq: string | null) => {
      if (lastReadSeq === null || lastReadSeq.length === 0) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const previous = lastSentRef.current;
      if (previous !== null && compareSeq(lastReadSeq, previous) <= 0) return;
      lastSentRef.current = lastReadSeq;
      mutation.mutate(lastReadSeq);
    },
    [mutation],
  );

  return { markRead, isPending: mutation.isPending };
}
