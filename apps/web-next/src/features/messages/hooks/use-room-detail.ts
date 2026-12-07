import { useQuery } from '@tanstack/react-query';
import { roomDetailQueryOptions } from '../api';

export function useRoomDetail(roomId: string) {
  return useQuery(roomDetailQueryOptions(roomId));
}
