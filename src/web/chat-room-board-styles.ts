/** 群看板沿用文件第三栏比例；窄屏是抽屉/单栏，不嵌入外部网页。 */
export const ROOM_BOARD_STYLE = `
  .board-toggle { flex: 0 0 auto; }
  .board-pane { display: flex; flex-direction: column; min-height: 0; min-width: 0;
    width: 420px; max-width: 100%; background: var(--wx-sidebar); border-left: 1px solid var(--wx-line);
    /* 未完成沿用现有进度色；100% 改用 Lenso success 语义绿。 */
    --board-progress-active: var(--wx-green);
    --board-progress-complete: var(--lenso-status-success-fill); }
  .board-pane[hidden], .board-backdrop[hidden] { display: none; }
  .board-toolbar { display: flex; gap: 8px; align-items: center; padding: 12px; border-bottom: 1px solid var(--wx-line); }
  .board-toolbar h2 { flex: 1; font-size: 16px; margin: 0; }
  .board-content { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 10px 12px; overflow-wrap: anywhere; }
  .board-content h3 { margin: 12px 0 2px; font-size: 12px; font-weight: 600; color: var(--wx-muted); }
  .board-content section:first-child h3 { margin-top: 2px; }
  .board-list { list-style: none; margin: 0; padding: 0; }
  .board-item { --board-progress-fill: var(--board-progress-active);
    min-width: 0; background: transparent; border-radius: 0; box-shadow: none;
    border-bottom: 1px solid var(--wx-line); }
  .board-item[data-progress-complete='1'] { --board-progress-fill: var(--board-progress-complete); }
  .board-row { display: flex; flex-direction: column; align-items: stretch; gap: 2px;
    width: 100%; min-width: 0; min-height: 44px; box-sizing: border-box; padding: 8px 0;
    color: var(--wx-text); cursor: pointer; }
  .board-row:hover { background: var(--wx-hover); }
  .board-row-toggle { display: block; width: 100%; min-width: 0; margin: 0; padding: 0;
    border: 0; border-radius: 0; background: transparent; color: inherit; font: inherit;
    text-align: left; cursor: pointer; }
  .board-row-toggle:focus-visible { outline: 2px solid var(--wx-green); outline-offset: -2px; }
  .board-person { display: inline; max-width: 100%; margin: 0; padding: 0 1px; border: 0; border-radius: 3px;
    background: transparent; color: var(--wx-link); font: inherit; line-height: inherit;
    overflow-wrap: anywhere; white-space: normal; text-align: left; cursor: pointer; }
  .board-person:hover { text-decoration: underline; }
  .board-person:focus-visible { outline: 2px solid var(--wx-green); outline-offset: 1px; }
  .board-row-head { display: flex; flex-wrap: nowrap; align-items: center; gap: 8px; min-width: 0; }
  .board-row-status { flex: 0 0 auto; width: 14px; color: var(--wx-muted); font-size: 13px;
    line-height: 1.2; text-align: center; }
  .board-row-status[data-column='needs_me'] { color: var(--lenso-status-warning-indicator); }
  .board-row-status[data-column='tracking'] { color: var(--lenso-status-info-indicator); }
  .board-row-status[data-column='done'] { color: var(--lenso-status-success-indicator); }
  .board-row-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; font-size: 14px; font-weight: 600; line-height: 1.35; }
  .board-row-people { min-width: 0; padding-left: 22px; overflow-wrap: anywhere;
    font-size: 12px; line-height: 1.4; color: var(--wx-muted); }
  .board-row-doing { display: flex; align-items: flex-start; min-width: 0; padding-left: 22px;
    font-size: 12px; line-height: 1.4; color: var(--wx-text); }
  .board-row-doing-icon { flex: 0 0 auto; margin-right: 4px; }
  .board-row-doing-list { display: flex; flex: 1 1 auto; flex-direction: column; gap: 2px; min-width: 0; }
  .board-row-doing-item { min-width: 0; overflow-wrap: anywhere; }
  .board-row-progress { display: flex; flex: 0 0 auto; align-items: center; gap: 5px; }
  .board-progress { display: block; flex: 0 0 auto; width: 48px; height: 4px; overflow: hidden;
    border-radius: 999px; background: var(--wx-active); }
  .board-progress-fill { display: block; height: 100%; border-radius: 999px; background: var(--board-progress-fill); }
  .board-row-percent { flex: 0 0 auto; min-width: 3.1em; color: var(--board-progress-fill);
    font-size: 11px; line-height: 1.4; font-variant-numeric: tabular-nums; text-align: right; }
  .board-row-caret { flex: 0 0 auto; width: 12px; color: var(--wx-muted); font-size: 10px;
    line-height: 1; text-align: center; }
  .board-item-body { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 2px 0 12px 22px; }
  .board-item-body[hidden], .board-todos[hidden] { display: none; }
  .board-todos { display: grid; gap: 4px; min-width: 0; margin: 0; padding: 0; list-style: none; }
  .board-todo { display: flex; gap: 6px; min-width: 0; font-size: 12px; line-height: 1.5; }
  .board-todo-state { flex: 0 0 auto; }
  .board-todo-text { min-width: 0; overflow-wrap: anywhere; }
  .board-todo[data-state='done'] { color: var(--wx-muted); }
  .board-done-toggle { display: inline-flex; align-items: center; align-self: flex-start; gap: 2px;
    min-height: 32px; margin: -2px 0 -2px -6px; padding: 0 6px; border: 0; border-radius: 6px;
    background: transparent; color: var(--wx-link); font: inherit; font-size: 11px; font-weight: 600;
    cursor: pointer; }
  .board-done-toggle:hover { background: var(--wx-hover); }
  .board-done-toggle:focus-visible { outline: 2px solid var(--wx-green); outline-offset: 1px; }
  .board-done-caret { font-size: 10px; line-height: 1; }
  @media (pointer: coarse) { .board-done-toggle { min-height: 44px; } }
  .board-item-summary { margin: 0; color: var(--wx-muted); font-size: 12px;
    line-height: 1.4; overflow-wrap: anywhere; }
  .board-item-next, .board-item-meta { margin: 0; color: var(--wx-muted); font-size: 12px;
    line-height: 1.5; overflow-wrap: anywhere; }
  .board-item-meta { font-size: 11px; }
  .board-empty { color: var(--wx-muted); }
  /* 左缘拖拽手柄：8px 命中区贴在分隔线上，<760 全屏页隐藏；含 1px 分隔线。 */
  .board-resizer { display: none; }
  @media (min-width: 760px) {
    .board-resizer { display: block; position: absolute; left: -1px; top: 0; bottom: 0;
      width: 8px; z-index: var(--app-z-drop); cursor: col-resize; touch-action: none; }
    .board-resizer::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0;
      width: 1px; background: var(--wx-line); }
    .board-resizer:hover::before, .board-resizer:focus-visible::before { background: var(--wx-green); }
    .board-resizer:focus-visible { outline: 2px solid var(--wx-green); outline-offset: -2px; }
  }
  .board-backdrop { position: fixed; inset: 0; z-index: var(--app-z-pane-scrim); background: var(--lenso-scrim); }
  @media (min-width: 1200px) {
    .board-pane { position: relative; flex: 0 0 calc((100% - var(--app-sidebar-width) - var(--pane-resizer-width)) * var(--right-pane-ratio, 0.5));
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
