import { useCallback } from 'react';

import { openActorIntro } from './intro-store';

/**
 * direct 会话资料入口：把对端与服务端返回焦点绑定为回调。
 *
 * 群聊或加载中（peer 为 null）返回 null，由头部/菜单自行隐藏入口；
 * 不用显示名、备注或 direct 房间存在性推断可读目标。
 */
export function useViewIntro(
  peer: { actor_id: string; name: string } | null,
  returnFocus: () => HTMLElement | null,
): (() => void) | null {
  const open = useCallback(() => {
    if (!peer) return;
    openActorIntro({ actor_id: peer.actor_id, name: peer.name }, { returnFocus });
  }, [peer, returnFocus]);
  return peer ? open : null;
}
