import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { RoomBoardPerson } from '../../contracts/room-board';
import type { ComposerReply } from '../features/chat/Composer';

/**
 * 看板 click 某人：同时 @ 该人并引用其在该事项中最新可见来源消息。
 * 平板/移动端看板是 overlay，先关闭再把焦点交回输入框；桌面保持看板打开。
 */
export function useRoomBoardQuote(
  desktop: boolean,
  setReply: Dispatch<SetStateAction<ComposerReply | null>>,
  setOverlayPane: Dispatch<SetStateAction<'files' | 'board' | null>>,
): (person: RoomBoardPerson) => void {
  return useCallback(
    (person: RoomBoardPerson) => {
      const source = person.latest_source;
      if (!source) return;
      setReply({
        messageId: source.message_id,
        label: `${person.name}：${source.preview.slice(0, 120)}`,
        mention: { actor_id: person.actor_id, name: person.name, kind: person.kind },
      });
      if (desktop) {
        document.getElementById('body')?.focus();
        return;
      }
      setOverlayPane(null);
      // 关闭 overlay 的同一帧内聊天区仍不可见；看板布局 effect 也会在下一帧
      // 把焦点还给 board-toggle，所以等它之后再聚焦输入框。
      requestAnimationFrame(() => {
        requestAnimationFrame(() => document.getElementById('body')?.focus());
      });
    },
    [desktop, setOverlayPane, setReply],
  );
}
