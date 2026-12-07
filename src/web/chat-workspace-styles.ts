/**
 * 三段式布局阶段 1：中间会话 Tab 与右侧工作区 Tab / 成员面板。
 *
 * 与 `chat-styles.ts` 分开维护；所有选择器都带 `body.page-room` 前缀，
 * 避免影响分享/邀请/配对卡片页。不改 `main` 的 flex 关系，三个右栏
 * `aside` 仍是 `main` 的直接子元素。
 */
export const WORKSPACE_STYLE = `
  /* 中间会话 Tab：仅 ≥1200 挂载；高度与右栏 Tab 一致。 */
  body.page-room .room-tabs {
    display: none;
    flex: 0 0 var(--app-tabs-height);
    height: var(--app-tabs-height);
    min-height: var(--app-tabs-height);
    align-items: stretch;
    padding: 0 6px;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    background: var(--wx-sidebar);
    border-bottom: 1px solid var(--wx-line);
  }
  body.page-room .room-tabs::-webkit-scrollbar { display: none; }
  @media (min-width: 1200px) {
    body.page-room .room-tabs { display: flex; }
  }

  body.page-room .room-tab {
    position: relative;
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    min-width: 0;
    max-width: 200px;
    border-right: 1px solid var(--wx-line);
  }
  body.page-room .room-tab.active { background: var(--wx-bg); }
  body.page-room .room-tab.active::after {
    content: "";
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 0;
    height: 2px;
    background: var(--wx-green);
  }
  body.page-room .room-tab-link {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: 100%;
    padding: 0 2px 0 12px;
    color: var(--wx-text);
    font-size: 13px;
    line-height: 1;
    text-decoration: none;
  }
  body.page-room .room-tab-link:focus-visible {
    outline: 2px solid var(--wx-green);
    outline-offset: -2px;
  }
  body.page-room .room-tab-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  body.page-room .room-tab-color {
    flex: 0 0 6px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--group-color, var(--wx-green));
  }
  body.page-room .room-tab-unread {
    flex: 0 0 8px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--wx-unread);
  }
  body.page-room .room-tab-unread.muted { background: var(--wx-unread-muted); }
  body.page-room .room-tab-close {
    display: inline-flex;
    flex: 0 0 20px;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    margin: 0 6px 0 2px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--wx-muted);
    font: inherit;
    font-size: 15px;
    line-height: 1;
    cursor: pointer;
  }
  body.page-room .room-tab-close:hover { background: var(--wx-hover); color: var(--wx-text); }
  body.page-room .room-tab-close:focus-visible {
    outline: 2px solid var(--wx-green);
    outline-offset: -2px;
  }
  body.page-room .room-tabs--skeleton {
    display: none;
    background: var(--wx-sidebar);
    border-bottom: 1px solid var(--wx-line);
  }
  @media (min-width: 1200px) {
    body.page-room .room-tabs--skeleton { display: block; }
  }

  /* 右侧工作区 Tab：与聊天头同一 56px 基线，其上固定 38px。 */
  body.page-room .workspace-tabs {
    display: flex;
    flex: 0 0 var(--app-tabs-height);
    height: var(--app-tabs-height);
    min-height: var(--app-tabs-height);
    align-items: stretch;
    gap: 4px;
    padding: 0 8px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    background: var(--wx-sidebar);
    border-bottom: 1px solid var(--wx-line);
  }
  body.page-room .workspace-tabs::-webkit-scrollbar { display: none; }
  body.page-room .workspace-tab {
    position: relative;
    flex: 0 0 auto;
    min-width: 0;
    padding: 0 8px;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--wx-muted);
    font: inherit;
    font-size: 13px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
  }
  body.page-room .workspace-tab:hover { color: var(--wx-text); }
  body.page-room .workspace-tab[aria-selected="true"] { color: var(--wx-text); font-weight: 600; }
  body.page-room .workspace-tab[aria-selected="true"]::after {
    content: "";
    position: absolute;
    left: 6px;
    right: 6px;
    bottom: 0;
    height: 2px;
    background: var(--wx-green);
  }
  body.page-room .workspace-tab:focus-visible {
    outline: 2px solid var(--wx-green);
    outline-offset: -2px;
  }

  /* 群看板工具栏与聊天头/文件头/成员头同 56px 基线（Tab 另计 38）。 */
  body.page-room .board-toolbar { min-height: 56px; box-sizing: border-box; }

  /* 成员面板：沿用文件栏的桌面宽度与抽屉/全屏规则。 */
  body.page-room .members-pane {
    display: flex;
    flex: 0 0 var(--app-pane-width-inline);
    flex-direction: column;
    width: var(--app-pane-width-inline);
    min-width: 0;
    max-width: var(--app-pane-width-inline);
    min-height: 0;
    background: var(--wx-sidebar);
    border-left: 1px solid var(--wx-line);
  }
  body.page-room .members-pane[hidden] { display: none; }
  body.page-room .members-head {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 8px;
    min-height: 56px;
    padding: 0 12px;
    border-bottom: 1px solid var(--wx-line);
  }
  body.page-room .members-head h2 { margin: 0; font-size: 15px; font-weight: 600; }
  body.page-room .members-count { color: var(--wx-muted); font-size: 12px; }
  body.page-room .members-head-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
  }
  body.page-room .members-content {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 0 12px;
  }
  body.page-room .members-roster { list-style: none; margin: 0; padding: 0; }
  body.page-room .members-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 8px 12px;
    box-sizing: border-box;
  }
  body.page-room .members-row:hover { background: var(--wx-hover); }
  body.page-room .members-avatar { flex: 0 0 auto; }
  body.page-room .members-main {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  body.page-room .members-name-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  body.page-room .members-name {
    min-width: 0;
    color: var(--wx-text);
    font-size: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  body.page-room .members-original {
    color: var(--wx-muted);
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  body.page-room .members-role { color: var(--wx-muted); font-size: 12px; }
  body.page-room .members-presence {
    flex: 0 0 8px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--wx-unread-muted);
  }
  body.page-room .members-presence.online { background: var(--wx-green); }
  body.page-room .members-presence.offline { background: var(--wx-unread-muted); }
  body.page-room .members-empty {
    margin: 0;
    padding: 24px 12px;
    color: var(--wx-muted);
    font-size: 13px;
    text-align: center;
  }
  body.page-room .members-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--app-z-pane-scrim);
    background: var(--lenso-scrim);
  }
  body.page-room .members-backdrop[hidden] { display: none; }

  /* 文件全屏预览只显示文档，不叠加工作区 Tab。 */
  body.page-room .files-pane-fullscreen .workspace-tabs { display: none; }

  @media (min-width: 1200px) {
    body.page-room #root > .lenso-root > main > .members-pane {
      position: relative;
      flex: 0 0 var(--app-pane-width);
      width: var(--app-pane-width);
      min-width: var(--app-pane-min);
      max-width: var(--app-pane-max);
    }
    body.page-room #root > .lenso-root > main:has(> .members-pane:not([hidden])) > .chat-pane {
      min-width: var(--app-chat-min);
    }
    body.page-room .members-backdrop { display: none !important; }
  }

  @media (min-width: 760px) and (max-width: 1199px) {
    body.page-room .members-pane {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      z-index: var(--app-z-pane);
      width: 320px;
      min-width: 320px;
      max-width: 320px;
      height: 100dvh;
      box-shadow: -8px 0 28px var(--lenso-scrim);
    }
  }

  @media (max-width: 759px) {
    body.page-room .workspace-tabs { display: none; }
    body.page-room .members-pane {
      position: fixed;
      inset: 0;
      z-index: var(--app-z-legacy-modal);
      width: 100%;
      min-width: 0;
      max-width: none;
      height: 100dvh;
      border-left: 0;
      padding-top: env(safe-area-inset-top);
      padding-bottom: env(safe-area-inset-bottom);
    }
    body.page-room .members-pane[hidden] { display: none; }
    body.page-room .members-backdrop { display: none !important; }
    body.members-page-open .chat-pane,
    body.members-page-open .sidebar { display: none; }
    body.page-room .members-pane-close { min-width: 44px; min-height: 44px; }
  }

  @media (prefers-reduced-motion: reduce) {
    body.page-room .room-tab,
    body.page-room .workspace-tab { transition: none; }
  }
`;
