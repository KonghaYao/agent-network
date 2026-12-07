import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { queryKeys } from '@/lib/query/keys';
import {
  myInvitationsQueryOptions,
  roomInvitationsQueryOptions,
  roomJoinRequestsQueryOptions,
  acceptInvitation,
  declineInvitation,
} from '../api/governance';
import { ROOM_LIST_LIMIT } from '../api/rooms';
import type { RoomDetail } from '../api/types';
import { describeGovernanceError } from '../lib/governance-errors';

export function useMyInvitations(enabled = true) {
  return useQuery(myInvitationsQueryOptions(enabled));
}

export function useRoomInvitations(roomId: string, enabled = true) {
  return useQuery(roomInvitationsQueryOptions(roomId, enabled));
}

export function useJoinRequests(roomId: string, enabled = true) {
  return useQuery(roomJoinRequestsQueryOptions(roomId, enabled));
}

/**
 * Every governance write refreshes the room detail (members live there) and the
 * room list (memberCount). Invitation/request lists are invalidated too so the
 * manager tabs do not keep cancelled rows.
 */
export function useGovernanceActions(roomId: string) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.rooms.detail(roomId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.rooms.list(ROOM_LIST_LIMIT) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.invitations.room(roomId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.joinRequests.room(roomId) }),
    ]);
  }, [queryClient, roomId]);

  const run = useCallback(
    async (
      key: string,
      work: () => Promise<unknown>,
      successMessage: string | null,
    ): Promise<boolean> => {
      setBusy(key);
      try {
        await work();
        await refresh();
        if (successMessage !== null) toast.success(successMessage);
        return true;
      } catch (error) {
        toast.error(describeGovernanceError(error));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [refresh],
  );

  return { busy, run, refresh };
}

interface RespondInput {
  readonly invitationId: string;
  readonly action: 'accept' | 'decline';
}

/**
 * Accepting returns the joined room so the caller can navigate immediately;
 * declining returns the updated invitation. Both invalidate the room list.
 */
export function useRespondToInvitation() {
  const queryClient = useQueryClient();
  return useMutation<RoomDetail | null, Error, RespondInput>({
    mutationFn: async ({ invitationId, action }) => {
      if (action === 'accept') return acceptInvitation(invitationId);
      await declineInvitation(invitationId);
      return null;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.invitations.mine() }),
      ]);
    },
  });
}
