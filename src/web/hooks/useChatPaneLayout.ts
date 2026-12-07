import { useEffect, useRef } from 'react';

type OverlayPane = 'board' | 'files' | 'members';

const overlayFocusTarget: Record<OverlayPane, string> = {
  board: 'board-toggle',
  files: 'files-toggle',
  members: 'members-button',
};

/** 第三栏切换统一处理窄屏遮蔽、Escape 与焦点返回。 */
export function useChatPaneLayout({ filesVisible, boardVisible, membersVisible, mobile, tablet, overlayPane, closeOverlay }: {
  filesVisible: boolean; boardVisible: boolean; membersVisible: boolean;
  mobile: boolean; tablet: boolean;
  overlayPane: OverlayPane | null; closeOverlay: () => void;
}) {
  const wasBoardVisible = useRef(false);
  const wasMembersVisible = useRef(false);
  useEffect(() => {
    const closed = wasBoardVisible.current && !boardVisible;
    wasBoardVisible.current = boardVisible;
    // 切到资料库/成员不是“关闭右栏”，焦点应跟随新的工作区 Tab。
    if (!closed || filesVisible || membersVisible) return;
    // 移动端聊天区重新可见后再还焦，否则 display:none 内的按钮无法聚焦。
    const frame = requestAnimationFrame(() => document.getElementById('board-toggle')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [boardVisible, filesVisible, membersVisible]);
  useEffect(() => {
    const closed = wasMembersVisible.current && !membersVisible;
    wasMembersVisible.current = membersVisible;
    // 切到资料库/看板不是“关闭右栏”，焦点应跟随新的工作区 Tab。
    if (!closed || filesVisible || boardVisible) return;
    // 成员面板没有头部开关，关闭后回到群头部“群成员”入口。
    const frame = requestAnimationFrame(() =>
      (document.getElementById('members-button') ?? document.getElementById('files-toggle'))?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [membersVisible, filesVisible, boardVisible]);
  useEffect(() => {
    const body = document.body;
    body.classList.toggle('files-drawer-open', tablet && filesVisible);
    body.classList.toggle('board-drawer-open', tablet && boardVisible);
    body.classList.toggle('members-drawer-open', tablet && membersVisible);
    body.classList.toggle('files-page-open', mobile && filesVisible);
    body.classList.toggle('board-page-open', mobile && boardVisible);
    body.classList.toggle('members-page-open', mobile && membersVisible);
    return () => body.classList.remove(
      'files-drawer-open',
      'board-drawer-open',
      'members-drawer-open',
      'files-page-open',
      'board-page-open',
      'members-page-open',
    );
  }, [filesVisible, mobile, boardVisible, membersVisible, tablet]);
  useEffect(() => {
    if (!overlayPane) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      closeOverlay();
      document.getElementById(overlayFocusTarget[overlayPane])?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [overlayPane, closeOverlay]);
  useEffect(() => {
    if (!mobile) return;
    if (filesVisible) document.getElementById('files-close')?.focus();
    else if (boardVisible) document.getElementById('board-close')?.focus();
    else if (membersVisible) document.getElementById('members-pane-close')?.focus();
  }, [filesVisible, mobile, boardVisible, membersVisible]);
}
