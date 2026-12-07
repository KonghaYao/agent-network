import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import type { NetworkRoomSummary, RoomsResponse } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import type { LeaveRoomResult, RoomDetail } from './types';

export const ROOM_LIST_LIMIT = 50;

export function fetchRooms(limit = ROOM_LIST_LIMIT): Promise<RoomsResponse> {
  return apiRequest<RoomsResponse>(`/api/network/rooms?limit=${String(limit)}`);
}

export const roomsQueryOptions = queryOptions({
  queryKey: queryKeys.rooms.list(ROOM_LIST_LIMIT),
  queryFn: () => fetchRooms(ROOM_LIST_LIMIT),
  staleTime: 20_000,
  refetchInterval: 30_000,
});

export async function fetchRoomDetail(roomId: string): Promise<RoomDetail> {
  const body = await apiRequest<{ room: RoomDetail }>(
    `/api/network/rooms/${encodeURIComponent(roomId)}`,
  );
  return body.room;
}

export function roomDetailQueryOptions(roomId: string) {
  return queryOptions({
    queryKey: queryKeys.rooms.detail(roomId),
    queryFn: () => fetchRoomDetail(roomId),
    staleTime: 15_000,
  });
}

export function getRoomTitle(room: NetworkRoomSummary): string {
  if (room.title !== null && room.title.trim().length > 0) return room.title;
  if (room.directPeer !== null) return room.directPeer.displayName;
  return '未命名会话';
}

export async function createDirectRoom(peerUserId: string): Promise<RoomDetail> {
  const body = await apiRequest<{ room: RoomDetail }>('/api/network/rooms/direct', {
    method: 'POST',
    body: JSON.stringify({ peerUserId }),
  });
  return body.room;
}

export function leaveRoom(roomId: string): Promise<LeaveRoomResult> {
  return apiRequest<LeaveRoomResult>(`/api/network/rooms/${encodeURIComponent(roomId)}/leave`, {
    method: 'POST',
  });
}
