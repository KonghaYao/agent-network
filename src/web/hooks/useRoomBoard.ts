import { useQuery } from '@tanstack/react-query';
import type { RoomBoardResult } from '../../contracts/room-board';
import { callTool } from '../lib/mcp-client';

/** 打开时与房间 head 变化时读取；不轮询，不提供任何成员写接口。 */
export function useRoomBoard(roomId: string, token: string | null, enabled: boolean, head?: string, actor?: string) {
  return useQuery({
    queryKey: ['room-board', actor, roomId, head],
    enabled: enabled && Boolean(token),
    queryFn: () => callTool<RoomBoardResult>('network_room_board_get', { room_id: roomId }, { token: token! }),
    retry: false,
    staleTime: 0,
  });
}
