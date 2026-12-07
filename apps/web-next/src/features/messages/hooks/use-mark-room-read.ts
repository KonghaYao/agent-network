import { useCallback, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { RoomsResponse } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { ROOM_LIST_LIMIT, markRoomRead } from '../api';
import type { RoomDetail } from '../api/types';
import { compareSeq } from '../lib/seq';

/**
 * Best-effort read marker. It only moves forward, never exceeds the room head,
 * and is skipped while the tab is hidden.
 */
export function useMarkRoomRead(roomId: string) {
  const queryClient = useQueryClient();
  const lastSentRef = useRef<string | null>(null);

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
            if (compareSeq(lastReadSeq, room.headSeq) < 0) return room;
            return { ...room, unreadCount: 0 };
          }),
        };
      });

      queryClient.setQueryData<RoomDetail>(queryKeys.rooms.detail(roomId), (current) => {
        if (current === undefined) return current;
        if (compareSeq(lastReadSeq, current.headSeq) < 0) return current;
        return { ...current, unreadCount: 0 };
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
