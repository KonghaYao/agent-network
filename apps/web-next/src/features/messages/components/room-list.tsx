import { useDeferredValue, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MessagesSquare, RotateCcw, Search, UsersRound } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { getInitials } from '@/lib/utils/initials';
import { cn } from '@/lib/utils/cn';
import { formatConversationTime } from '@/lib/utils/format';
import { getRoomTitle, roomsQueryOptions } from '../api/rooms';

export function RoomList() {
  const rooms = useQuery(roomsQueryOptions);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim().toLocaleLowerCase('zh-CN'));
  const list = (rooms.data?.rooms ?? []).filter((room) => room.kind !== 'meeting');
  const visible =
    deferredSearch.length === 0
      ? list
      : list.filter((room) =>
          `${getRoomTitle(room)} ${room.lastMessagePreview ?? ''}`
            .toLocaleLowerCase('zh-CN')
            .includes(deferredSearch),
        );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="shrink-0 border-b p-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
            placeholder="搜会话"
            aria-label="搜索会话"
            className="h-9 bg-muted/40 pr-3 pl-8 text-[13px] shadow-none [&::-webkit-search-cancel-button]:hidden"
          />
        </div>
      </div>

      <div className="scrollbar-subtle min-h-0 flex-1 overflow-y-auto">
        {rooms.isPending ? (
          <div className="space-y-1 p-2">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="flex items-center gap-3 rounded-lg px-2 py-2.5">
                <Skeleton className="size-10 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3 w-2/5" />
                  <Skeleton className="h-2.5 w-3/5" />
                </div>
              </div>
            ))}
          </div>
        ) : rooms.isError ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium">无法加载会话</p>
            <p className="mt-1 text-xs text-muted-foreground">请检查网络后重试。</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-4"
              onClick={() => void rooms.refetch()}
            >
              <RotateCcw />
              重试
            </Button>
          </div>
        ) : visible.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <div className="mx-auto grid size-11 place-items-center rounded-xl border bg-muted text-muted-foreground">
              <MessagesSquare className="size-5" aria-hidden="true" />
            </div>
            <p className="mt-4 text-sm font-medium">
              {deferredSearch.length === 0 ? '暂无会话' : '没有匹配的会话'}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {deferredSearch.length === 0 ? '有新的协作时会显示在这里。' : '换个关键词试试。'}
            </p>
          </div>
        ) : (
          <nav aria-label="会话列表" className="p-1.5">
            <ul className="space-y-0.5">
              {visible.map((room) => {
                const title = getRoomTitle(room);
                return (
                  <li key={room.id}>
                    <NavLink
                      to={`/messages/${encodeURIComponent(room.id)}`}
                      className={({ isActive }) =>
                        cn(
                          'flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors',
                          isActive ? 'bg-accent' : 'hover:bg-muted/70',
                        )
                      }
                    >
                      {room.kind === 'group' ? (
                        <span className="grid size-10 shrink-0 place-items-center rounded-full border bg-muted text-muted-foreground">
                          <UsersRound className="size-4" aria-hidden="true" />
                        </span>
                      ) : (
                        <Avatar className="size-10">
                          <AvatarFallback>
                            {getInitials(room.directPeer?.displayName ?? title)}
                          </AvatarFallback>
                        </Avatar>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-medium">{title}</span>
                          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground tabular-nums">
                            {formatConversationTime(room.lastMessageAt)}
                          </span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-2">
                          <span className="truncate text-[11px] text-muted-foreground">
                            {room.lastMessagePreview ?? '暂无消息'}
                          </span>
                          {room.unreadCount > 0 ? (
                            <span className="ml-auto grid size-4 shrink-0 place-items-center rounded-full bg-rose-500 text-[9px] font-semibold text-white tabular-nums">
                              {room.unreadCount > 99 ? '99+' : room.unreadCount}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}
      </div>
    </div>
  );
}
