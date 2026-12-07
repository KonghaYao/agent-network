import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';

import { rememberActorAvatars } from '../lib/actor-avatars';
import { callTool } from '../lib/mcp-client';
import { queryKeys } from '../lib/query-keys';
import { summarizeRoomPages, type RoomSummary, type RoomsPage } from '../lib/rooms';
import { useRemarks } from './useRemarks';
import { useWebSession } from './useWebSession';

const PAGE_SIZE = 50;

export interface RoomsState {
  rooms: RoomSummary[];
  /** 服务端指定顺序下的全部已加载会话；过滤/排序由页面完成。 */
  hasMore: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMoreError: string | null;
  refetch: () => Promise<unknown>;
  loadMore: () => Promise<unknown>;
}

/**
 * 会话列表：游标分页的只读 server state。
 *
 * 后台刷新（SSE ack 或新事件）调用 `refetch`，React Query 会重读所有已
 * 加载页；这比旧实现只替换第一页更简单，也不会丢失用户翻过的页。
 */
export function useRooms(enabled = true): RoomsState {
  const { session } = useWebSession();
  const token = session?.token ?? null;
  const actorId = session?.identity.actor_id ?? null;

  const query = useInfiniteQuery({
    queryKey: queryKeys.rooms(actorId),
    enabled: enabled && Boolean(token),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      callTool<RoomsPage>(
        'network_rooms_list',
        pageParam ? { limit: PAGE_SIZE, cursor: pageParam } : { limit: PAGE_SIZE },
        { token: token ?? undefined, signal },
      ),
    getNextPageParam: (last) => (last.has_more ? (last.next_cursor ?? undefined) : undefined),
  });

  const baseRooms = useMemo(
    () => summarizeRoomPages(query.data?.pages ?? []),
    [query.data],
  );
  const peerIds = useMemo(
    () =>
      baseRooms
        .map((room) => room.peer_actor_id)
        .filter((id): id is string => Boolean(id)),
    [baseRooms],
  );
  // 备注只影响 direct 显示名；失败时保留真实名称，不阻塞会话列表。
  const remarks = useRemarks(peerIds);
  const rooms = useMemo(
    () => summarizeRoomPages(query.data?.pages ?? [], remarks.byActor),
    [query.data, remarks.byActor],
  );

  const lastPage = query.data?.pages[query.data.pages.length - 1];
  const failure = query.error as { message?: string } | null;

  // direct 对端资料进入 actor 头像缓存；消息据此补图。
  useEffect(() => {
    rememberActorAvatars(
      rooms
        .filter((room) => room.peer_actor_id)
        .map((room) => ({
          actor_id: room.peer_actor_id!,
          name: room.name,
          avatar_url: room.peer_avatar_url ?? null,
        })),
    );
  }, [rooms]);

  return {
    rooms,
    hasMore: Boolean(lastPage?.has_more && lastPage.next_cursor),
    loadingMore: query.isFetchingNextPage,
    error: query.data ? null : failure?.message || '读取会话失败',
    loadMoreError:
      query.isFetchNextPageError && failure?.message
        ? failure.message
        : null,
    refetch: () => query.refetch(),
    loadMore: () => query.fetchNextPage(),
  };
}
