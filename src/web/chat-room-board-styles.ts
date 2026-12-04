/** 群看板沿用文件第三栏比例；窄屏是抽屉/单栏，不嵌入外部网页。 */
export const ROOM_BOARD_STYLE = `
  .board-toggle { flex: 0 0 auto; }
  .board-pane { display: flex; flex-direction: column; min-height: 0; min-width: 0;
    width: 420px; max-width: 100%; background: var(--wx-sidebar); border-left: 1px solid var(--wx-line); }
  .board-pane[hidden], .board-backdrop[hidden] { display: none; }
  .board-toolbar { display: flex; gap: 8px; align-items: center; padding: 12px; border-bottom: 1px solid var(--wx-line); }
  .board-toolbar h2 { flex: 1; font-size: 16px; margin: 0; }
  .board-content { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 10px 12px; overflow-wrap: anywhere; }
  .board-content h3 { margin: 8px 0 4px; font-size: 12px; font-weight: 600; color: var(--wx-muted); }
  .board-content section:first-child h3 { margin-top: 2px; }
  .board-card { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; margin: 6px 0; min-width: 0; }
  .board-card-head { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .board-card h4 { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.35;
    letter-spacing: -0.1px; overflow-wrap: anywhere; }
  .board-card .board-card-desc { margin: 0; color: var(--wx-muted); font-size: 12px; line-height: 1.4; }
  .board-card p { white-space: pre-wrap; }
  .board-card .board-card-todos { margin: 0; gap: 4px; }
  .board-card .board-card-done { display: grid; gap: 4px; }
  .board-card .board-card-done[hidden] { display: none; }
  .board-card .focus-todo { display: flex; gap: 5px; font-size: 12px; line-height: 1.4; }
  .board-card-done-toggle { display: inline-flex; align-items: center; align-self: flex-start; gap: 2px;
    min-height: 32px; margin: -2px 0 -2px -6px; padding: 0 6px; border: 0; border-radius: 6px;
    background: transparent; color: var(--wx-link); font: inherit; font-size: 11px; font-weight: 600;
    cursor: pointer; }
  .board-card-done-toggle:hover { background: var(--wx-hover); }
  .board-card-done-toggle:focus-visible { outline: 2px solid var(--wx-green); outline-offset: 1px; }
  .board-card-done-caret { font-size: 10px; line-height: 1; }
  @media (pointer: coarse) { .board-card-done-toggle { min-height: 44px; } }
  .board-card progress { display: block; width: 100%; max-width: 100%; height: 4px; border: 0;
    border-radius: 999px; appearance: none; -webkit-appearance: none; overflow: hidden;
    background: var(--wx-active); accent-color: var(--wx-green); }
  .board-card progress::-webkit-progress-bar { border-radius: 999px; background: var(--wx-active); }
  .board-card progress::-webkit-progress-value { border-radius: 999px; background: var(--wx-green); }
  .board-card progress::-moz-progress-bar { border-radius: 999px; background: var(--wx-green); }
  .board-card .board-card-progress-label { display: block; color: var(--wx-muted); font-size: 11px;
    line-height: 1.4; font-variant-numeric: tabular-nums; }
  .board-card .board-card-next, .board-card .board-card-wait, .board-card .board-card-due {
    margin: 0; color: var(--wx-muted); font-size: 12px; line-height: 1.4; }
  .board-card .board-card-next { color: var(--wx-text); }
  .board-card .board-card-due { font-size: 11px; }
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
