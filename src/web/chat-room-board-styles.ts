/** 群看板沿用文件第三栏比例；窄屏是抽屉/单栏，不嵌入外部网页。 */
export const ROOM_BOARD_STYLE = `
  .board-toggle { flex: 0 0 auto; }
  .board-pane { display: flex; flex-direction: column; min-height: 0; min-width: 0;
    width: 420px; max-width: 100%; background: var(--wx-sidebar); border-left: 1px solid var(--wx-line); }
  .board-pane[hidden], .board-backdrop[hidden] { display: none; }
  .board-toolbar { display: flex; gap: 8px; align-items: center; padding: 12px; border-bottom: 1px solid var(--wx-line); }
  .board-toolbar h2 { flex: 1; font-size: 16px; margin: 0; }
  .board-content { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 12px; overflow-wrap: anywhere; }
  .board-content h3 { font-size: 13px; color: var(--wx-muted); }
  .board-card { padding: 12px; margin: 8px 0; min-width: 0; }
  .board-card h4 { margin: 0 0 8px; }
  .board-card p { white-space: pre-wrap; }
  .board-card progress { display: block; width: 100%; max-width: 100%; }
  .board-card .focus-todo { display: flex; gap: 6px; }
  .board-empty { color: var(--wx-muted); }
  .board-backdrop { position: fixed; inset: 0; z-index: var(--app-z-pane-scrim); background: var(--lenso-scrim); }
  @media (min-width: 1200px) {
    .board-pane { flex: 0 0 calc((100% - var(--app-sidebar-width) - var(--pane-resizer-width)) * var(--right-pane-ratio, 0.5));
      width: calc((100% - var(--app-sidebar-width) - var(--pane-resizer-width)) * var(--right-pane-ratio, 0.5));
      min-width: var(--app-pane-min); max-width: calc(100% - var(--app-sidebar-width) - var(--pane-resizer-width) - var(--app-chat-min)); box-sizing: border-box; }
    .board-backdrop { display: none !important; }
  }
  @media (min-width: 760px) and (max-width: 1199px) {
    .board-pane { position: fixed; top: 0; right: 0; bottom: 0; z-index: var(--app-z-pane); height: 100dvh; box-shadow: -8px 0 28px var(--lenso-scrim); }
  }
  @media (max-width: 759px) {
    .board-pane { position: fixed; inset: 0; width: 100%; height: 100dvh; z-index: var(--app-z-legacy-modal);
      box-sizing: border-box; padding-top: env(safe-area-inset-top); padding-bottom: env(safe-area-inset-bottom); }
    body.board-page-open .chat-pane, body.board-page-open .sidebar { display: none; }
    .board-backdrop { display: none !important; }
  }
`;
