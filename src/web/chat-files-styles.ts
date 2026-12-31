/**
 * 房间文件模块样式：桌面右栏、平板抽屉、移动端全屏页与预览弹窗。
 *
 * 断点与聊天页保持一致：>=1200 三栏、760–1199 抽屉、<760 全屏。
 * 面板显隐由 `hidden` 属性控制，布局只负责尺寸与定位。
 */
export const FILES_STYLE = `
  .files-toggle { position: relative; flex: 0 0 auto; }
  .files-toggle:not([data-lenso-slot]) { height: 32px; padding: 0 10px; border: 0;
    background: transparent; color: var(--wx-link); font-size: 13px; }
  .files-toggle:hover, .files-toggle.active { background: var(--wx-hover); }
  .files-toggle::after { content: ""; position: absolute; left: 0; right: 0;
    top: 50%; height: 44px; transform: translateY(-50%); }

  .files-pane { flex: 0 0 var(--app-pane-width-inline); width: var(--app-pane-width-inline);
    min-width: 0; max-width: var(--app-pane-width-inline);
    min-height: 0; display: flex; flex-direction: column;
    background: var(--wx-sidebar); border-left: 1px solid var(--wx-line); }
  .files-pane[hidden] { display: none; }
  .files-resizer { display: none; }
  .files-list-view { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
  .files-list-view[hidden] { display: none; }
  .file-item[data-selected="true"] { background: var(--wx-hover); box-shadow: inset 3px 0 var(--wx-green); }
  button.file-row {
    width: 100%; height: auto !important; min-height: 0; padding: 0 !important;
    justify-content: flex-start; align-items: flex-start; border: 0; color: inherit;
    text-align: left; white-space: normal; cursor: pointer;
  }
  .file-preview-inline { flex: 1 1 auto; min-height: 0; width: 100%; max-height: none;
    border-radius: 0; box-shadow: none; }
  .file-preview-inline .file-preview-head { flex-wrap: wrap; padding: 8px; gap: 6px; }
  .file-preview-inline .file-preview-id { flex-basis: 100%; order: -1; }
  .file-preview-inline .file-preview-body { min-width: 0; overflow-x: hidden; }
  .file-preview-inline .file-preview-md-viewer { padding: 4px 10px 14px; overflow-wrap: anywhere; }
  .file-preview-inline .file-preview-md-viewer pre { max-width: 100%; overflow-x: auto; }
  body.page-home .files-pane { display: none; }
  .files-head { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between;
    gap: 8px; min-height: 56px; padding: 0 12px; border-bottom: 1px solid var(--wx-line); }
  .files-head h2 { margin: 0; font-size: 15px; font-weight: 600; }
  .files-head-actions { display: flex; align-items: center; gap: 6px; }
  .files-head-actions button { padding: 5px 9px; font-size: 12px; }
  .files-close { border: 0; background: transparent; color: var(--wx-link); }
  .files-close:hover { background: var(--wx-hover); }

  /* 文件筛选：文件名搜索 + 类型分段控件；窄栏内允许换行，不挤占列表。 */
  .files-search { flex: 0 0 auto; display: flex; flex-direction: column; gap: 8px;
    padding: 10px 12px 2px; min-width: 0; }
  .files-search > * { min-width: 0; max-width: 100%; }
  .files-search [data-lenso-slot='segmented-control-label'] { color: var(--wx-text); }

  .files-drop { flex: 0 0 auto; margin: 10px 12px 4px; padding: 12px 10px;
    border: 1px dashed var(--wx-line); border-radius: 8px; text-align: center;
    color: var(--wx-muted); font-size: 12px; line-height: 1.6; cursor: pointer; }
  .files-drop:hover, .files-drop.dragover { border-color: var(--wx-green); background: var(--wx-hover); }
  .files-drop-icon { display: block; font-size: 20px; line-height: 1; margin-bottom: 4px;
    color: var(--wx-green); }

  .files-progress { flex: 0 0 auto; margin: 6px 12px 0; }
  .files-progress[hidden] { display: none; }
  .files-progress-text { margin: 0 0 4px; font-size: 11px; color: var(--wx-muted);
    overflow-wrap: anywhere; }
  .files-progress-bar { width: 100%; }
  .files-progress progress { width: 100%; height: 5px; accent-color: var(--wx-green); }
  .files-status { margin: 6px 12px 0; font-size: 12px; color: var(--wx-muted);
    line-height: 1.5; overflow-wrap: anywhere; }
  .files-status:empty { display: none; }
  .files-status.error { color: var(--wx-unread); }
  .files-pane .files-bind-retry { display: block; margin: 6px 12px 0; font-size: 12px; }
  .files-bind-retry[hidden] { display: none; }
  .files-error { margin: 8px 12px 0; padding: 8px 10px; border-radius: 6px;
    background: var(--wx-bg); border: 1px solid var(--wx-line); }
  .files-error[hidden] { display: none; }
  .files-error p { margin: 0 0 8px; font-size: 12px; color: var(--wx-unread);
    overflow-wrap: anywhere; }
  .files-error button { font-size: 12px; }

  .files-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; list-style: none;
    margin: 0; padding: 4px 8px 12px; }
  .file-item { padding: 9px 8px; border-radius: 6px; }
  .file-item + .file-item { border-top: 1px solid var(--wx-line); }
  .file-item:hover { background: var(--wx-hover); }
  .file-row { display: flex; align-items: flex-start; gap: 9px; min-width: 0; }
  .file-thumb { flex: 0 0 auto; width: 40px; height: 40px; border-radius: 6px;
    display: grid; place-items: center; overflow: hidden; background: var(--wx-search);
    color: var(--wx-muted); font-size: 11px; font-weight: 600; }
  .file-thumb img { width: 100%; height: 100%; object-fit: cover; }
  .file-main { flex: 1 1 auto; min-width: 0; }
  .file-name { display: block; font-size: 13px; color: var(--wx-text);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .file-meta { display: block; margin-top: 3px; font-size: 11px; color: var(--wx-muted);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .file-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; margin: 4px 0 0 49px; }
  .file-action, .file-actions > a { border: 0; background: none; padding: 2px 4px; margin: 0;
    color: var(--wx-link); font-size: 12px; text-decoration: none; }
  .file-action:hover, .file-actions > a:hover { background: var(--wx-hover); }
  .file-action.danger { color: var(--wx-unread); }
  .file-skeleton { display: flex; align-items: center; gap: 9px; padding: 9px 8px; }
  .file-skeleton .skeleton-avatar { width: 40px; height: 40px; border-radius: 6px; }
  .file-skeleton-lines { flex: 1 1 auto; display: flex; flex-direction: column; gap: 7px; }
  .file-skeleton-lines span { display: block; height: 9px; border-radius: 4px;
    background: var(--wx-line); animation: skeleton-pulse 1.3s ease-in-out infinite; }
  .file-skeleton-lines span:first-child { width: 62%; }
  .file-skeleton-lines span:last-child { width: 42%; }
  .files-more { flex: 0 0 auto; align-self: center; margin: 0 0 12px; padding: 4px 10px;
    border: 0; background: transparent; color: var(--wx-link); font-size: 12px; }
  .files-more[hidden] { display: none; }

  .files-backdrop { position: fixed; inset: 0; z-index: var(--app-z-pane-scrim);
    background: var(--lenso-scrim); }
  .files-backdrop[hidden] { display: none; }

  .file-preview { position: fixed; inset: 0; z-index: var(--app-z-dialog-overlay); display: grid;
    place-items: center; width: auto; height: auto; max-width: none; max-height: none;
    margin: 0; border: 0; padding: 16px; background: var(--lenso-scrim); color: inherit; }
  .file-preview:not([open]) { display: none; }
  .file-preview::backdrop { background: transparent; }
  .file-preview-card { width: min(900px, 100%); max-height: min(90dvh, 900px);
    display: flex; flex-direction: column; overflow: hidden;
    background: var(--wx-panel); color: var(--wx-text); border-radius: 10px;
    box-shadow: var(--wx-shadow); }
  .file-preview-head { flex: 0 0 auto; display: flex; align-items: center; gap: 10px;
    padding: 10px 14px; border-bottom: 1px solid var(--wx-line); }
  .file-preview-id { flex: 1 1 auto; min-width: 0; }
  .file-preview-head h2 { margin: 0; font-size: 14px; font-weight: 600;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .file-preview-meta { margin: 2px 0 0; font-size: 11px; color: var(--wx-muted);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 正文区是唯一滚动容器；子项不收缩，短内容用 min-height 撑满，
     长内容正常超出并交给 overflow-y 滚动。 */
  .file-preview-body { flex: 1 1 auto; min-height: 0; overflow-y: auto;
    overscroll-behavior: contain; display: flex; flex-direction: column;
    background: var(--wx-bg); padding: 8px; }
  .file-preview-body > * { flex: 0 0 auto; }
  .file-preview-body img { display: block; margin: auto; max-width: 100%; max-height: 72dvh; }
  .file-preview-body iframe { width: 100%; height: 70dvh; margin: auto 0;
    border: 0; background: #fff; }
  .file-preview-body > pre,
  .file-preview-body .file-preview-md-source,
  .file-preview-body .file-preview-csv-source { box-sizing: border-box; width: 100%;
    margin: 0; padding: 10px; background: var(--wx-panel); color: var(--wx-text);
    font: 12px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
    white-space: pre-wrap; overflow-wrap: anywhere; }
  .file-preview-body > pre { min-height: 100%; }
  .file-preview-body audio, .file-preview-body video { width: min(100%, 720px); margin: auto; }
  .file-preview-markdown { box-sizing: border-box; width: 100%; max-width: 760px;
    min-height: 100%; min-width: 0; margin: 0 auto; background: var(--wx-panel);
    border: 1px solid var(--wx-line); border-radius: 8px; }
  .file-preview-md-toolbar { display: flex; justify-content: flex-end; padding: 4px 10px 0; }
  .file-preview-md-toolbar[hidden] { display: none; }
  .file-preview-md-toggle, .file-preview-csv-toggle { border: 0; background: none; padding: 4px 6px; border-radius: 4px;
    color: var(--wx-link); font-size: 12px; line-height: 1.6; cursor: pointer; }
  .file-preview-md-toggle:hover, .file-preview-csv-toggle:hover { background: var(--wx-hover); }
  .file-preview-md-viewer { padding: 4px 18px 18px; min-width: 0; }
  .file-preview-md-viewer[hidden] { display: none; }
  .file-preview-md-viewer .msg-markdown { font-size: 14px; line-height: 1.75; }
  .file-preview-md-source[hidden] { display: none; }
  .file-preview-md-note { padding: 10px 16px; text-align: left;
    border-bottom: 1px solid var(--wx-line); }
  .file-preview-md-note[hidden] { display: none; }
  .file-preview-note { margin: auto 0; padding: 24px 16px; text-align: center;
    color: var(--wx-muted); font-size: 13px; line-height: 1.7; }

  /* CSV 预览：外层纵向排布，表格在自身容器内横向与纵向滚动，表头 sticky。 */
  .file-preview-csv-wrap { box-sizing: border-box; display: flex; flex-direction: column;
    gap: 8px; width: 100%; min-width: 0; }
  .file-preview-csv-note { margin: 0; padding: 8px 10px; text-align: left;
    border: 1px solid var(--wx-line); border-radius: 8px; background: var(--wx-panel);
    font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
  .file-preview-csv { box-sizing: border-box; width: 100%; max-width: 100%; min-width: 0;
    max-height: min(60dvh, 560px); overflow: auto; overscroll-behavior: contain;
    border: 1px solid var(--wx-line); border-radius: 8px; background: var(--wx-panel); }
  .file-preview-csv:focus-visible { outline: 2px solid var(--wx-green); outline-offset: -2px; }
  .file-preview-csv table { border-collapse: separate; border-spacing: 0;
    width: max-content; min-width: 100%; color: var(--wx-text);
    font-size: 12px; line-height: 1.55; }
  .file-preview-csv th, .file-preview-csv td { box-sizing: border-box; min-width: 64px;
    max-width: 280px; padding: 6px 10px; border-right: 1px solid var(--wx-line);
    border-bottom: 1px solid var(--wx-line); text-align: left; vertical-align: top;
    white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
  .file-preview-csv th { position: sticky; top: 0; z-index: 1;
    background: var(--wx-search); font-weight: 600; }
  .file-preview-csv th:last-child, .file-preview-csv td:last-child { border-right: 0; }
  .file-preview-csv tbody tr:last-child td { border-bottom: 0; }
  .file-preview-foot { flex: 0 0 auto; display: flex; justify-content: flex-end;
    padding: 8px 14px; border-top: 1px solid var(--wx-line); }
  .file-preview-foot a { color: var(--wx-link); font-size: 13px; }
  .file-preview-foot a[hidden] { display: none; }
  .file-preview-pdf { display: flex; flex-direction: column; align-items: center;
    gap: 12px; padding: 32px 16px; text-align: center; }
  .file-preview-pdf .file-preview-note { padding: 0; margin: 0; }
  .file-preview-open-pdf, .archive-entry-open-pdf {
    display: inline-flex; align-items: center; justify-content: center;
    min-height: 44px; padding: 0 16px; border: 1px solid var(--wx-green);
    border-radius: 6px; background: var(--wx-panel); color: var(--wx-link);
    font-size: 13px; text-decoration: none; }
  .file-preview-open-pdf:hover, .archive-entry-open-pdf:hover { background: var(--wx-hover); }

  /* 压缩包预览：列表独立滚动，条目名允许任意断行，手机上不横向溢出。 */
  .archive-preview, .archive-entry-view { display: flex; flex-direction: column;
    gap: 10px; box-sizing: border-box; width: 100%; min-width: 0; }
  .archive-summary { margin: 0; padding: 2px 4px; color: var(--wx-muted);
    font-size: 12px; }
  .archive-entry-list { box-sizing: border-box; width: 100%; min-width: 0;
    max-height: min(55dvh, 520px); overflow-y: auto; overscroll-behavior: contain;
    list-style: none; margin: 0; padding: 0; border: 1px solid var(--wx-line);
    border-radius: 8px; background: var(--wx-panel); }
  .archive-entry { display: flex; align-items: stretch; min-width: 0;
    border-bottom: 1px solid var(--wx-line); }
  .archive-entry:last-child { border-bottom: 0; }
  .archive-entry-open { flex: 1 1 auto; min-width: 0; min-height: 44px;
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 8px 10px; border: 0; background: none; color: inherit;
    font: inherit; text-align: left; cursor: pointer; }
  .archive-entry-open:hover { background: var(--wx-hover); }
  .archive-entry-name { min-width: 0; overflow-wrap: anywhere; word-break: break-word;
    font-size: 13px; line-height: 1.45; }
  .archive-entry-size { flex: 0 0 auto; color: var(--wx-muted); font-size: 11px;
    white-space: nowrap; }
  .archive-entry-download { flex: 0 0 auto; min-width: 52px; min-height: 44px;
    padding: 0 8px; border: 0; background: none; color: var(--wx-link);
    font-size: 12px; cursor: pointer; }
  .archive-entry-download:hover { background: var(--wx-hover); }
  .archive-note { margin: 0; padding: 2px 4px; color: var(--wx-muted);
    font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
  .archive-entry-head { display: flex; flex-wrap: wrap; align-items: center;
    gap: 8px; min-width: 0; }
  .archive-entry-title { flex: 1 1 160px; min-width: 0; }
  .archive-entry-title h3 { margin: 0; font-size: 14px; font-weight: 600;
    overflow-wrap: anywhere; }
  .archive-entry-meta { margin: 2px 0 0; color: var(--wx-muted); font-size: 11px; }
  .archive-entry-download-link { flex: 0 0 auto; min-height: 44px;
    display: inline-flex; align-items: center; color: var(--wx-link);
    font-size: 13px; text-decoration: none; }
  .archive-entry-image { display: block; max-width: 100%; max-height: 60dvh;
    margin: 0 auto; }
  .archive-entry-view audio, .archive-entry-view video { width: min(100%, 720px);
    margin: 0 auto; }
  .archive-entry-pdf { display: flex; flex-direction: column; align-items: center;
    gap: 12px; padding: 24px 12px; text-align: center; }
  .archive-entry-pdf .file-preview-note { padding: 0; margin: 0; }
  .archive-entry-text { box-sizing: border-box; width: 100%; min-width: 0;
    margin: 0; padding: 10px; border-radius: 6px; background: var(--wx-panel);
    color: var(--wx-text); font: 12px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
    white-space: pre-wrap; overflow-wrap: anywhere; }
  .archive-entry-markdown { box-sizing: border-box; width: 100%; min-width: 0;
    padding: 2px 4px 10px; overflow-wrap: anywhere; }
  .archive-entry-markdown pre { max-width: 100%; overflow-x: auto; }
  /* 全屏按钮是页面内覆盖的入口；只在三栏桌面出现。 */
  .file-preview-fullscreen { display: none; }
  body.file-preview-fullscreen-open { overflow: hidden; }

  .files-list::-webkit-scrollbar, .file-preview-body::-webkit-scrollbar { width: 6px; }
  .files-list::-webkit-scrollbar-thumb, .file-preview-body::-webkit-scrollbar-thumb {
    background: rgb(0 0 0 / 14%); border-radius: 3px; }
  @media (prefers-color-scheme: dark) {
    .files-list::-webkit-scrollbar-thumb, .file-preview-body::-webkit-scrollbar-thumb {
      background: rgb(255 255 255 / 16%); }
  }

  @media (min-width: 760px) and (max-width: 1199px) {
    .files-pane { position: fixed; top: 0; right: 0; bottom: 0; z-index: var(--app-z-pane);
      width: 320px; min-width: 320px; max-width: 320px; height: 100dvh;
      box-shadow: -8px 0 28px var(--lenso-scrim); }
  }

  @media (min-width: 1200px) {
    .files-pane { position: relative; }
    .file-preview-fullscreen { display: inline-flex; align-items: center; }
    /* 右栏超过普通上限后进入扩展模式：聊天区整体收起，侧栏保留，
       右栏继续加宽到手柄拖拽的扩展上限。 */
    body.page-room #root > .lenso-root > main:has(> .files-pane[data-pane-wide="true"]) > .chat-pane {
      display: none; }
    /* 聊天收起后右栏仍贴住视口右侧，剩余空隙留在侧栏与面板之间。 */
    body.page-room #root > .lenso-root > main:has(> .files-pane[data-pane-wide="true"]:not(.files-pane-fullscreen)) > .files-pane {
      margin-left: auto; }
    body.page-room #root > .lenso-root > main:has(> .files-pane.files-pane-fullscreen) > .sidebar,
    body.page-room #root > .lenso-root > main:has(> .files-pane.files-pane-fullscreen) > .chat-pane {
      display: none; }
    /* 页面内全屏覆盖：铺满视口，盖住侧栏与聊天，不调用浏览器 Fullscreen API。 */
    body.page-room #root > .lenso-root > main > .files-pane.files-pane-fullscreen {
      position: fixed; inset: 0; z-index: var(--app-z-legacy-modal);
      flex: 0 0 auto; width: 100%; min-width: 0; max-width: none; height: 100dvh;
      box-sizing: border-box; border-left: 0; box-shadow: none;
      padding-top: env(safe-area-inset-top);
      padding-bottom: env(safe-area-inset-bottom); }
    .files-pane.files-pane-fullscreen .files-head,
    .files-pane.files-pane-fullscreen .files-resizer,
    .files-pane.files-pane-fullscreen .files-list-view,
    .files-pane.files-pane-fullscreen #file-preview-back { display: none; }
    .files-pane.files-pane-fullscreen .file-preview-inline {
      width: 100%; max-height: none; border-radius: 0; box-shadow: none; }
    /* 命中区收在面板自身左缘以内：聊天侧 6px 滚动条（右边界与面板左边界重合）
       不被覆盖；内侧 8px 与列表、预览头的 8px padding 对齐，不压任何控件。 */
    .files-resizer { display: block; position: absolute; left: -1px; top: 0; bottom: 0;
      width: 8px; z-index: var(--app-z-drop); cursor: col-resize; touch-action: none; }
    .files-resizer::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0;
      width: 1px; background: var(--wx-line); }
    .files-resizer:hover::before, .files-resizer:focus-visible::before {
      background: var(--wx-green); }
    .files-resizer:focus-visible { outline: 2px solid var(--wx-green); outline-offset: -2px; }
    .files-backdrop { display: none !important; }
    /* 聊天区与右侧文件栏默认 50/50，可拖动分隔条调整；宽度变量由 React 岛写入。 */
    .chat-pane { flex: 1 1 auto; min-width: var(--app-chat-min); }
    /* 文件栏拉宽时允许聊天区降到最小可读宽度，宽度上限由 React 岛按窗口计算。 */
    body.page-room #root > .lenso-root > main:has(> .files-pane:not([hidden])) > .chat-pane {
      min-width: var(--app-chat-readable-min); }
    /* 右栏打开时为聊天头留出完整联系人标题与常用操作的空间。比例偏大时
       允许文件/群看板栏收窄，并让聊天头换行；不要把标题压成几字宽。 */
    body.page-room:has(.files-pane:not([hidden])) .chat-head,
    body.page-room:has(#board-pane:not([hidden])) .chat-head {
      flex-wrap: wrap; row-gap: 4px; padding-top: 8px; padding-bottom: 8px; }
    body.page-room:has(.files-pane:not([hidden])) .chat-id,
    body.page-room:has(#board-pane:not([hidden])) .chat-id {
      flex: 1 1 220px; min-width: 220px; }
    body.page-room:has(.files-pane:not([hidden])) .title-row,
    body.page-room:has(#board-pane:not([hidden])) .title-row {
      flex-wrap: wrap; row-gap: 2px; }
    body.page-room:has(.files-pane:not([hidden])) .title-row h2,
    body.page-room:has(#board-pane:not([hidden])) .title-row h2 {
      flex: 1 1 120px; min-width: 120px; }
    /* 先减去会话栏、分隔条和聊天工作区，再按比例分配；
       分隔条仍可拖动，但文件/群看板栏不会挤掉标题与聊天操作。 */
    .files-pane { flex: 0 0 calc((100% - var(--app-sidebar-width) - var(--pane-resizer-width)) * var(--right-pane-ratio, 0.5));
      width: calc((100% - var(--app-sidebar-width) - var(--pane-resizer-width)) * var(--right-pane-ratio, 0.5));
      min-width: var(--app-pane-min);
      max-width: calc(100% - var(--app-sidebar-width) - var(--pane-resizer-width) - var(--app-chat-min));
      box-sizing: border-box; }
    body.page-room:has(#board-pane:not([hidden])) .board-pane {
      max-width: calc(100% - var(--app-sidebar-width) - var(--pane-resizer-width) - var(--app-chat-min)); }
  }

  @media (max-width: 759px) {
    .files-pane { position: fixed; inset: 0; z-index: var(--app-z-legacy-modal); width: 100%;
      min-width: 0; max-width: none; height: 100dvh; border-left: 0;
      padding-top: env(safe-area-inset-top);
      padding-bottom: env(safe-area-inset-bottom); }
    .files-pane[hidden] { display: none; }
    .files-backdrop { display: none !important; }
    body.files-page-open .chat-pane,
    body.files-page-open .sidebar { display: none; }
    .files-head { min-height: 56px; }
    .files-drop { padding: 16px 10px; }
    .file-preview { padding: 0; }
    .file-preview-card { box-sizing: border-box; width: 100%; height: 100dvh;
      max-height: 100dvh; min-height: 100dvh; border-radius: 0;
      padding-top: env(safe-area-inset-top);
      padding-bottom: env(safe-area-inset-bottom); }
    .file-preview-head { min-height: 56px; padding: 6px 10px; }
    #file-preview-close { min-width: 44px; min-height: 44px; }
    .file-preview-foot a { min-height: 44px; display: inline-flex; align-items: center; }
    .file-preview-body { padding: 0; }
    .file-preview-body iframe { height: 76dvh; }
    .file-preview-markdown { max-width: none; border-left: 0; border-right: 0; border-radius: 0; }
    .file-preview-md-viewer { padding: 4px 12px 16px; }
    .file-preview-csv-wrap { padding: 8px; }
    .file-preview-csv { max-height: 55dvh; }
    .archive-entry-list { max-height: 60dvh; border-radius: 0; }
    .archive-entry-open { padding: 8px; gap: 6px; }
    .archive-entry-size { font-size: 10px; }
    .archive-entry-download { min-width: 44px; padding: 0 4px; }
    .archive-entry-text { border-radius: 0; }
  }
`;
