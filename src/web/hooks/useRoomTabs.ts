import { useCallback, useEffect, useRef, useState } from 'react';

import {
  addRoomTab,
  readRoomTabs,
  removeRoomTab,
  writeRoomTabs,
} from '../stores/room-tabs';

/**
 * 当前 actor 的中间 Tab 集合。
 *
 * localStorage 是跨刷新的事实来源；组件内用 ref 承接同一帧内的连续打开/关闭，
 * 避免快照闭包把刚写入的集合覆盖掉。切号时重新读取对应 actor 的切片。
 */
export function useRoomTabs(actorId: string | null): {
  tabs: readonly string[];
  /** 打开成功（含已存在）返回 true；达到上限且是新房间返回 false。 */
  open: (roomId: string) => boolean;
  close: (roomId: string) => void;
} {
  const [tabs, setTabs] = useState<readonly string[]>(() => readRoomTabs(actorId));
  const tabsRef = useRef(tabs);

  const apply = useCallback(
    (next: readonly string[]) => {
      tabsRef.current = next;
      setTabs(next);
      writeRoomTabs(actorId, next);
    },
    [actorId],
  );

  useEffect(() => {
    const next = readRoomTabs(actorId);
    tabsRef.current = next;
    setTabs(next);
  }, [actorId]);

  const open = useCallback(
    (roomId: string) => {
      const result = addRoomTab(tabsRef.current, roomId);
      if (!result.opened) return false;
      if (result.tabs !== tabsRef.current) apply(result.tabs);
      return true;
    },
    [apply],
  );

  const close = useCallback(
    (roomId: string) => {
      const next = removeRoomTab(tabsRef.current, roomId);
      if (next !== tabsRef.current) apply(next);
    },
    [apply],
  );

  return { tabs, open, close };
}
