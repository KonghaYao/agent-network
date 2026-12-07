import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';

import { navigate, Link } from '../../app/router';
import { useRoomPreferences } from '../../hooks/useRoomPreferences';
import { useRooms } from '../../hooks/useRooms';
import { useWebSession } from '../../hooks/useWebSession';
import { groupColorFor, groupColorStyle } from '../../lib/group-colors';
import { queryKeys } from '../../lib/query-keys';
import { isUnread } from '../../lib/rooms';
import { roomPreference } from '../../lib/room-preferences';
import { nextTabAfterClose } from '../../stores/room-tabs';

const UNKNOWN_TITLE = '会话';

/**
 * 中间会话 Tab 条。
 *
 * 这是路由导航而不是 `role=tab` 面板：每个 Tab 是真实链接，`aria-current`
 * 跟随 URL；修饰键/中键保留浏览器默认（中键被接管为关闭）。只挂载当前
 * ChatPage，后台 Tab 不订阅、不拉历史；未读直接复用 rooms 缓存。
 */
export function RoomTabs({
  tabs,
  activeRoomId,
  activeTitle,
  onClose,
}: {
  tabs: readonly string[];
  activeRoomId: string;
  /** 房间列表未覆盖当前深链时的标题兜底。 */
  activeTitle: string;
  onClose: (roomId: string) => void;
}) {
  const session = useWebSession();
  const actorId = session.session?.identity.actor_id ?? null;
  const roomsState = useRooms();
  const roomPreferences = useRoomPreferences(actorId);
  const queryClient = useQueryClient();
  const humanTimeline = session.session?.identity.kind === 'human';
  const activeRef = useRef<HTMLDivElement>(null);

  const roomMap = useMemo(
    () => new Map(roomsState.rooms.map((room) => [room.room_id, room])),
    [roomsState.rooms],
  );
  // 深链或超出 rooms 分页的房间不阻塞渲染：当前会话始终可见。
  const displayTabs = useMemo(
    () => (tabs.includes(activeRoomId) ? tabs : [...tabs, activeRoomId]),
    [tabs, activeRoomId],
  );

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeRoomId, displayTabs.length]);

  const titleFor = (roomId: string): string => {
    const room = roomMap.get(roomId);
    if (room) return room.displayName;
    if (roomId === activeRoomId) return activeTitle || UNKNOWN_TITLE;
    return UNKNOWN_TITLE;
  };

  const focusTab = (roomId: string | null) => {
    requestAnimationFrame(() => {
      if (roomId) {
        document.querySelector<HTMLElement>(`[data-room-tab-id="${roomId}"] a`)?.focus();
      } else {
        document.getElementById('room-search')?.focus();
      }
    });
  };

  const closeTab = (roomId: string) => {
    const isActive = roomId === activeRoomId;
    const index = displayTabs.indexOf(roomId);
    const remaining = displayTabs.filter((tab) => tab !== roomId);
    // 关闭后台 Tab 不导航，但焦点仍落到右邻/左邻；没有 Tab 时交给搜索框。
    const focusTarget = remaining[Math.min(index, remaining.length - 1)] ?? null;
    const next = nextTabAfterClose(displayTabs, roomId, activeRoomId);
    onClose(roomId);
    if (isActive) {
      navigate(next ? `/c/${encodeURIComponent(next)}` : '/', { replace: true });
    }
    focusTab(focusTarget);
  };

  return (
    <nav className="room-tabs" id="room-tabs" aria-label="打开的会话">
      {displayTabs.map((roomId) => {
        const room = roomMap.get(roomId);
        const active = roomId === activeRoomId;
        const title = titleFor(roomId);
        const unread = room ? isUnread(room) : false;
        const muted = roomPreference(roomPreferences.preferences, roomId).muted;
        const groupColor = room?.kind === 'group' ? groupColorFor(roomId) : null;
        return (
          <div
            className={`room-tab${active ? ' active' : ''}`}
            key={roomId}
            data-room-tab-id={roomId}
            ref={active ? activeRef : undefined}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              closeTab(roomId);
            }}
          >
            <Link
              className="room-tab-link"
              to={`/c/${encodeURIComponent(roomId)}`}
              aria-current={active ? 'page' : undefined}
              title={title}
              onClick={() => {
                // 后台 Tab 的未读来自 rooms 失效；历史缓存可能仍在 staleTime 内，
                // 直接进入会读不到新消息而无法推进已读。打开未读 Tab 时标脏，
                // 让 ChatPage 挂载后按正常查询路径重读（不新增订阅/轮询）。
                if (active || !unread) return;
                void queryClient
                  .invalidateQueries({
                    queryKey: queryKeys.history(roomId, humanTimeline),
                    exact: true,
                  })
                  .catch(() => undefined);
              }}
            >
              {groupColor ? (
                <span
                  className="room-tab-color"
                  data-group-color={groupColor.index}
                  style={groupColorStyle(groupColor)}
                  aria-hidden="true"
                />
              ) : null}
              {unread ? (
                <span
                  className={muted ? 'room-tab-unread muted' : 'room-tab-unread'}
                  aria-label={muted ? '未读，消息免打扰' : '未读'}
                />
              ) : null}
              <span className="room-tab-label">{title}</span>
            </Link>
            <button
              type="button"
              className="room-tab-close"
              aria-label={`关闭会话 ${title}`}
              title={`关闭 ${title}`}
              onClick={() => closeTab(roomId)}
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
        );
      })}
    </nav>
  );
}
