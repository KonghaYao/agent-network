import { useEffect, useRef } from 'react';

export function readPreference(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === '1';
  } catch { return fallback; }
}
export function writePreference(key: string, value: boolean): void {
  try { localStorage.setItem(key, value ? '1' : '0'); }
  catch { /* 隐私模式只影响偏好记忆。 */ }
}

/** 第三栏切换统一处理窄屏遮蔽、Escape 与焦点返回。 */
export function useChatPaneLayout({ filesVisible, boardVisible, mobile, tablet, overlayPane, closeOverlay }: {
  filesVisible: boolean; boardVisible: boolean; mobile: boolean; tablet: boolean;
  overlayPane: 'files' | 'board' | null; closeOverlay: () => void;
}) {
  const wasBoardVisible = useRef(false);
  useEffect(() => {
    const closed = wasBoardVisible.current && !boardVisible;
    wasBoardVisible.current = boardVisible;
    if (!closed) return;
    // 移动端聊天区重新可见后再还焦，否则 display:none 内的按钮无法聚焦。
    const frame = requestAnimationFrame(() => document.getElementById('board-toggle')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [boardVisible]);
  useEffect(() => {
    const body = document.body;
    body.classList.toggle('files-drawer-open', tablet && filesVisible);
    body.classList.toggle('board-drawer-open', tablet && boardVisible);
    body.classList.toggle('files-page-open', mobile && filesVisible);
    body.classList.toggle('board-page-open', mobile && boardVisible);
    return () => body.classList.remove('files-drawer-open', 'board-drawer-open', 'files-page-open', 'board-page-open');
  }, [filesVisible, mobile, boardVisible, tablet]);
  useEffect(() => {
    if (!overlayPane) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      closeOverlay();
      document.getElementById(`${overlayPane}-toggle`)?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [overlayPane, closeOverlay]);
  useEffect(() => {
    if (!mobile) return;
    if (filesVisible) document.getElementById('files-close')?.focus();
    else if (boardVisible) document.getElementById('board-close')?.focus();
  }, [filesVisible, mobile, boardVisible]);
}
