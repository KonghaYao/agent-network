import { GROUP_STYLE } from './chat-group-styles';
import { MODERATION_STYLE } from './chat-moderation-styles';
import { GROUP_COLORS } from './lib/group-colors';

/** 调色板首色，仅作为 `--group-color` 缺失时的 CSS 回退。 */
const GROUP_COLOR_FALLBACK = GROUP_COLORS[0]!.hex;

/**
 * 应用页（会话列表 + 聊天区）的全部内联样式。
 *
 * 保留既有会话布局；颜色从 Lenso 语义变量读取，暗色模式跟随主题。
 */
export const APP_STYLE = `
  :root {
    --wx-green: var(--lenso-tint);
    --wx-green-strong: var(--lenso-control-tint-hover-fill);
    --wx-bg: var(--lenso-background-primary);
    --wx-sidebar: var(--lenso-background-secondary);
    --wx-panel: var(--lenso-background-secondary);
    --wx-line: var(--lenso-separator);
    --wx-text: var(--lenso-label-primary);
    --wx-muted: var(--app-muted);
    --wx-hover: var(--lenso-fill-tertiary);
    --wx-active: var(--lenso-fill-secondary);
    --wx-bubble: var(--lenso-background-secondary);
    --wx-mine: var(--lenso-control-tint-subtle-fill);
    --wx-mine-text: var(--lenso-label-primary);
    /* 危险色降饱和：Lenso 默认红 #ff383c 在聊天界面过于抢眼。 */
    --wx-unread: #c94a4f;
    --wx-unread-muted: var(--lenso-label-tertiary);
    --wx-pref-label: var(--lenso-label-secondary);
    --wx-danger: #c94a4f;
    --wx-danger-strong: color-mix(in srgb, #c94a4f 86%, #000);
    --wx-danger-text: #a83236;
    --wx-danger-tint: color-mix(in srgb, #c94a4f 8%, var(--lenso-background-primary));
    --wx-danger-tint-strong: color-mix(in srgb, #c94a4f 12%, var(--lenso-background-primary));
    --wx-link: var(--lenso-tint-text);
    --wx-search: var(--lenso-control-field-fill);
    --wx-shadow: var(--lenso-surface-shadow);
    /* 右侧面板与聊天区之间分隔条的宽度；拖拽岛只改比例，不改这里。 */
    --pane-resizer-width: 6px;
    /* 桌面端右栏占比，默认一半一半；拖拽岛按 localStorage 覆盖。 */
    --right-pane-ratio: 0.5;
  }
  /* 暗色下保持柔和红，只提亮文字与未读点以满足可读性。 */
  @media (prefers-color-scheme: dark) {
    :root {
      --wx-unread: #e07f83;
      --wx-danger-text: #e07f83;
    }
  }
  body.wide { background: var(--wx-bg); color: var(--wx-text);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue",
      "Microsoft YaHei", sans-serif; font-size: 14px; line-height: 1.45;
    -webkit-font-smoothing: antialiased; }
  main { display: flex; min-height: 0; }

  button:where(:not([data-lenso-slot])) { border-radius: 4px; border: 1px solid var(--wx-line); background: var(--wx-panel);
    color: var(--wx-text); padding: 7px 14px; font-size: 13px; cursor: pointer; }
  /* 页面内原生控件采用共享的紧凑 role，避免影响独立区域。 */
  :is(.sidebar, .chat-head, .composer) button:where(:not([data-lenso-slot])) {
    box-sizing: border-box; height: var(--app-control-normal) !important;
    min-height: var(--app-control-normal) !important; padding: 0 12px;
    border-radius: var(--app-shape-control); }
  :is(.sidebar, .chat-head) button[data-lenso-slot="button"],
  .composer button[data-lenso-slot="button"]:not(.composer-file-thumb, .composer-file-remove, .attach-btn, .send-btn) {
    box-sizing: border-box; height: var(--app-control-normal) !important;
    min-height: var(--app-control-normal) !important; border-radius: var(--app-shape-control) !important;
  }
  .sidebar button.icon-btn.icon-btn[data-lenso-slot="button"] {
    width: var(--app-control-icon) !important; height: var(--app-control-icon) !important;
    min-width: var(--app-control-icon) !important; min-height: var(--app-control-icon) !important;
    padding: 0 !important; border-radius: var(--app-shape-control) !important; position: relative;
  }
  .sidebar button.icon-btn.icon-btn[data-lenso-slot="button"]::after {
    content: ""; position: absolute; left: 50%; top: 50%; width: 44px; height: 44px;
    transform: translate(-50%, -50%);
  }
  button:where(:not([data-lenso-slot])):hover { background: var(--wx-hover); }
  button:where(:not([data-lenso-slot])).primary { background: var(--app-prominent-fill); border-color: var(--app-prominent-fill); color: var(--lenso-label-on-tint); }
  button:where(:not([data-lenso-slot])).primary:hover { background: var(--wx-green-strong); border-color: var(--wx-green-strong); }
  button:where(:not([data-lenso-slot])):disabled { opacity: .55; cursor: not-allowed; }
  button:focus-visible, a:focus-visible, input:focus-visible, textarea:focus-visible,
  summary:focus-visible { outline: 2px solid var(--wx-green); outline-offset: 2px; }

  .sidebar { position: relative; flex: 0 0 var(--app-sidebar-width); width: var(--app-sidebar-width);
    min-width: var(--app-sidebar-min); max-width: var(--app-sidebar-max);
    display: flex; flex-direction: column; min-height: 0;
    background: var(--wx-sidebar); border-right: 1px solid var(--wx-line); }
  /* 会话栏手柄收在侧栏内部右缘 8px 空白里：命中区不覆盖列表滚动条，
     也不进入聊天区；<760 由 React 不渲染节点，单栏没有手柄。 */
  .sidebar-resizer { position: absolute; top: 0; right: 0; bottom: 0; width: 8px;
    z-index: var(--app-z-drop); cursor: col-resize; touch-action: none; }
  .sidebar-resizer::before { content: ""; position: absolute; top: 0; right: 0; bottom: 0;
    width: 1px; background: transparent; transition: background-color .12s, width .12s; }
  .sidebar-resizer:hover::before, .sidebar-resizer:focus-visible::before,
  .sidebar-resizer:active::before {
    width: 2px; background: var(--wx-green); }
  .sidebar-resizer:focus-visible { outline: 2px solid var(--wx-green);
    outline-offset: -2px; }
  /* 内容右边界与手柄避让：滚动条停在 8px 空白左侧，拖拽和滚轮互不抢占。 */
  @media (min-width: 760px) {
    .sidebar { padding-right: 8px; }
  }
  .sidebar-head { flex: 0 0 auto; padding: 16px 12px 10px; }
  .brand-row { display: flex; align-items: center; justify-content: space-between;
    gap: 8px; padding: 0 4px 12px; }
  .brand-row h1 { margin: 0; font-size: 17px; font-weight: 600; letter-spacing: .2px; }
  .icon-btn { flex: 0 0 auto; width: 28px; height: 28px; padding: 0; border: 0;
    background: transparent; color: var(--wx-text); font-size: 22px; line-height: 1;
    display: grid; place-items: center; }
  .icon-btn:hover { background: var(--wx-hover); }
  .icon-btn[hidden] { display: none; }
  .icon-btn svg { width: 18px; height: 18px; display: block; fill: none;
    stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  /* 搜索：视觉 32px，外层 min-height 44px 提供命中区。 */
  .search-box { display: flex; align-items: center; min-height: 44px; }
  .search-box [data-lenso-slot="search-field"] { width: 100%; max-width: none; gap: 0; }
  /* StyleX 的 :not(#\#) 提权要求这里显式 important，才能保持 32px 微信密度。 */
  .search-box [data-lenso-slot="search-field-group"] { height: 32px !important; gap: 5px !important;
    padding: 0 8px 0 9px !important; border-radius: var(--app-shape-control) !important; background: var(--wx-search) !important;
    box-shadow: none !important; color: var(--wx-text) !important; }
  .search-box [data-lenso-slot="search-field-group"]:focus-within {
    outline: 2px solid var(--wx-green); outline-offset: 1px; }
  .search-box [data-lenso-slot="search-field-search-icon"] { width: 15px !important;
    height: 15px !important; color: var(--wx-muted) !important; }
  .search-box [data-lenso-slot="search-field-group"] input { font-size: 13px !important; }
  #room-search { width: 100%; height: 32px; padding: 0 8px; border: 0;
    border-radius: 6px; background: var(--wx-search); color: var(--wx-text);
    font: inherit; font-size: 13px; }
  .search-box [data-lenso-slot="search-field-group"] #room-search { height: 100%;
    padding: 0; border-radius: 0; background: transparent; }
  #room-search::placeholder { color: var(--wx-muted); }
  #room-search::-webkit-search-cancel-button { -webkit-appearance: none; }

  .room-filter { margin-top: 8px; }
  .room-filter > [role="radiogroup"] { display: flex; width: 100%; }
  .room-filter [role="radio"] { flex: 1 1 0; min-width: 0; }
  /* Lenso 未选中段使用 label-secondary，在控件底上仅 3.1:1；加深未选中文字。 */
  .room-filter [role="radio"][aria-checked="false"] [data-room-filter] {
    color: var(--app-muted) !important;
  }
  .room-filter [data-room-filter] { display: inline-flex; align-items: center; justify-content: center; gap: 3px; }
  /* 分类未读徽标只计会话数；title 提供数量说明，读屏由 aria-live 汇总播报。 */
  .room-filter-unread { display: inline-flex; align-items: center; justify-content: center;
    flex: 0 0 auto; min-width: 15px; height: 15px; padding: 0 3px; box-sizing: border-box;
    border-radius: 8px; background: var(--wx-unread); color: var(--lenso-status-error-on-fill); font-size: 10px;
    font-weight: 400; line-height: 1; }

  .sidebar-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
  .room-list { list-style: none; margin: 0; padding: 2px 8px 12px; }
  .room-list li { margin: 0; }
  .room-item { position: relative; display: flex; align-items: center; gap: 10px;
    height: 64px; padding: 0 8px; border: 0; border-radius: var(--app-shape-control); color: inherit; text-decoration: none;
    touch-action: pan-y; -webkit-touch-callout: none; }
  .room-item:hover { background: var(--wx-hover); }
  .room-item.active { background: var(--wx-active); }
  .room-main { flex: 1 1 auto; min-width: 0; }
  .room-top { display: flex; align-items: center; gap: 6px; }
  .room-name { flex: 1 1 auto; min-width: 0; font-size: 14px; color: var(--wx-text);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 偏好标签放在名称外，避免参与名称省略号；暗色使用独立变量保证可读。 */
  .room-pref-label { flex: 0 0 auto; color: var(--wx-pref-label); font-size: 10px;
    font-weight: 400; white-space: nowrap; }
  .room-time { flex: 0 0 auto; margin-left: auto; font-size: 11px; color: var(--wx-muted); }
  .room-preview { margin-top: 3px; font-size: 12px; color: var(--wx-muted);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 会话右键/长按菜单：固定定位，靠近指针并限制在视口内。 */
  /* 固定宽度：短提示与操作项保持紧凑，避免菜单撑满整屏挡住聊天区。 */
  .room-menu { position: fixed; z-index: var(--app-z-menu); width: 260px;
    max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); overflow-y: auto;
    box-sizing: border-box; padding: 6px;
    border-radius: 8px; background: var(--wx-panel); border: 1px solid var(--wx-line);
    box-shadow: var(--wx-shadow); }
  .room-menu[hidden] { display: none; }
  /* 重置后的新提示词：只读文本区 + 独立复制按钮；复制失败可直接手动全选。 */
  .room-menu-reissue { margin: 4px 6px 2px; padding-top: 6px;
    border-top: 1px solid var(--wx-line); }
  .room-menu-reissue[hidden] { display: none; }
  .room-menu-reissue-hint { margin: 0 0 6px; font-size: 12px; line-height: 1.45;
    color: var(--wx-muted); }
  .room-menu-reissue-text { width: 100%;
    font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
  .room-menu-reissue-text textarea { min-height: 150px !important; max-height: 180px !important;
    font: inherit !important; overflow-wrap: anywhere; }
  .room-menu-reissue-copy { margin-top: 4px; }
  /* 管理动作与安全动作之间用分隔线分组；危险项保持在末尾。 */
  .room-menu-sep { height: 1px; margin: 4px 6px; background: var(--wx-line); }
  .room-menu-sep[hidden] { display: none; }
  .room-menu-item { display: block; width: 100%; box-sizing: border-box;
    min-height: 44px; padding: 8px 10px; border: 0; border-radius: var(--app-shape-control); background: transparent;
    color: var(--wx-text); font: inherit; font-size: 13px; text-align: left;
    white-space: nowrap; }
  .room-menu-item:hover, .room-menu-item:focus-visible { background: var(--wx-hover); }
  /* 危险动作：红字透明底；hover/active 只叠加淡红底，不恢复实心红。
     focus 用危险色焦点环；disabled 转为灰色并保留禁止光标。 */
  .room-menu-item.danger { background: transparent; color: var(--wx-danger-text); }
  .room-menu-item.danger:hover, .room-menu-item.danger:focus-visible {
    background: var(--wx-danger-tint); }
  .room-menu-item.danger:active { background: var(--wx-danger-tint-strong); }
  .room-menu-item.danger:focus-visible {
    outline: 2px solid var(--wx-danger-text); outline-offset: 2px; }
  .room-menu-item.danger:disabled { opacity: 1; background: transparent;
    color: var(--wx-muted); cursor: not-allowed; }
  .room-menu-item[hidden] { display: none; }
  /* 账号菜单已换成 Lenso Menu：去掉 legacy 菜单壳，只保留条目标记。
     Lenso surface 自带边框、阴影与 --lenso-z-index-overlay 定位。 */
  #account-menu[data-lenso-slot='menu-popup'] { width: 260px;
    max-width: calc(100vw - 16px); max-height: none; overflow: visible;
    padding: 0; border: 0; background: transparent; box-shadow: none;
    z-index: var(--app-z-portal-local-menu); }
  /* Lenso MenuItem 不接受 className；条目类名由适配层 render 落到 DOM 上。
     StyleX 用 :not(#\#) 抬特异性，这里用 !important 保持 44px 命中区。 */
  #account-menu [data-lenso-slot='menu-item'] { min-height: 44px !important;
    font-size: 13px !important; }
  #account-menu .room-menu-item { min-height: 44px; }
  #account-menu [data-lenso-slot='menu-item'].danger { color: var(--wx-danger-text) !important; }
  .room-menu-status { margin: 4px 0 0; padding: 0 10px 2px; font-size: 12px;
    color: var(--wx-green); }
  .room-menu-status[hidden] { display: none; }
  .room-menu-status.error { color: var(--wx-unread); }
  /* 停用后待处理投递：只显示 pending/claimed 数量与空态。 */
  .room-menu-stopped { margin: 4px 0 0; padding: 6px 10px 4px;
    border-top: 1px solid var(--wx-line); font-size: 12px; line-height: 1.5;
    color: var(--wx-text); }
  .room-menu-stopped[hidden] { display: none; }
  .room-menu-stopped-summary { margin: 0; overflow-wrap: anywhere; }
  .room-menu-stopped-empty { margin: 4px 0 0; color: var(--wx-muted); }
  .room-menu-stopped-empty[hidden] { display: none; }
  /* 已归档 Agents：账号区图标上方的轻量浮层，不是全屏弹窗。 */
  .archive-popover { position: fixed; z-index: var(--app-z-legacy-modal); box-sizing: border-box;
    width: min(320px, calc(100vw - 16px)); max-height: min(60vh, calc(100vh - 16px));
    display: flex; flex-direction: column; padding: 10px; border-radius: 8px;
    background: var(--wx-panel); border: 1px solid var(--wx-line);
    box-shadow: var(--wx-shadow); }
  .archive-popover[hidden] { display: none; }
  .archive-popover-head { flex: 0 0 auto; display: flex; align-items: center;
    justify-content: space-between; gap: 8px; padding: 2px 2px 8px; }
  .archive-popover-head h2 { margin: 0; font-size: 14px; font-weight: 600; }
  .archive-popover-close { flex: 0 0 auto; width: 26px; height: 26px; padding: 0;
    border: 0; background: transparent; color: var(--wx-muted); font-size: 18px;
    line-height: 1; }
  .archive-popover-close:hover { background: var(--wx-hover); color: var(--wx-text); }
  .archive-popover-status { flex: 0 0 auto; margin: 0 2px 6px; font-size: 12px;
    line-height: 1.5; color: var(--wx-muted); overflow-wrap: anywhere; }
  .archive-popover-status[hidden] { display: none; }
  .archive-popover-status.error { color: var(--wx-unread); }
  .archive-popover-list { flex: 1 1 auto; min-height: 0; overflow-y: auto;
    list-style: none; margin: 0; padding: 0; }
  .archive-item { display: flex; align-items: center; gap: 8px; padding: 6px 2px; }
  .archive-avatar { width: 32px; height: 32px; border-radius: 6px; font-size: 13px; }
  .archive-name { flex: 1 1 auto; min-width: 0; font-size: 13px; color: var(--wx-text);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .archive-restore { flex: 0 0 auto; padding: 4px 10px; font-size: 12px; }
  .archive-popover-empty { flex: 0 0 auto; margin: 0; padding: 18px 8px;
    color: var(--wx-muted); font-size: 13px; text-align: center; }
  .archive-popover-empty[hidden] { display: none; }
  /* 归档/恢复反馈：轻量、不可点击，不遮挡输入区操作。 */
  .toast { position: fixed; z-index: var(--app-z-toast); left: 50%; bottom: calc(24px + env(safe-area-inset-bottom));
    transform: translateX(-50%); max-width: calc(100vw - 32px); box-sizing: border-box;
    padding: 8px 14px; border-radius: 6px; background: rgb(0 0 0 / 78%);
    color: #fff; font-size: 13px; line-height: 1.5; text-align: center;
    overflow-wrap: anywhere; pointer-events: none; }
  .toast[hidden] { display: none; }
  .avatar-wrap { --avatar-size: 40px; --avatar-offset: calc((44px - var(--avatar-size)) / 2 - 1px);
    position: relative; flex: 0 0 auto; display: grid; place-items: center;
    width: 44px; height: 44px; }
  /* 群聊瓦片占满 44px 槽；直聊仍是 40px 圆形并居中，行高与间距不变。 */
  .room-item[data-room-kind="group"] .avatar-wrap { --avatar-size: 44px; }
  .unread { position: absolute; top: var(--avatar-offset); right: var(--avatar-offset); width: 9px; height: 9px;
    border-radius: 50%; background: var(--wx-unread); box-sizing: content-box;
    border: 2px solid var(--wx-sidebar); }
  /* 免打扰的未读仍保留灰点，提示“有消息但不打扰”。 */
  .unread.muted { background: var(--wx-unread-muted); }
  /* 侧栏只标离线：灰色圆点位于右下，在线/未知不渲染，与右上未读点分离。 */
  .presence-dot { position: absolute; right: var(--avatar-offset); bottom: var(--avatar-offset); width: 9px; height: 9px;
    border-radius: 50%; box-sizing: content-box; background: var(--wx-muted);
    border: 2px solid var(--wx-sidebar); }
  .presence-dot.offline { background: var(--wx-muted); }
  .room-item:hover .unread, .room-item:hover .presence-dot { border-color: var(--wx-hover); }
  .room-item.active .unread, .room-item.active .presence-dot { border-color: var(--wx-active); }
  .list-hint { margin: 0; padding: 32px 20px; color: var(--wx-muted); font-size: 13px;
    line-height: 1.7; text-align: center; overflow-wrap: anywhere; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  .list-hint[hidden] { display: none; }
  .list-retry { display: block; margin: 0 auto 16px; font-size: 12px; }
  .list-retry[hidden] { display: none; }
  .list-retry:disabled { opacity: 0.6; cursor: default; }
  .logged-out-error { margin: 0 16px 16px; padding: 0; color: var(--wx-unread);
    font-size: 12px; line-height: 1.6; text-align: center; overflow-wrap: anywhere; }

  /* 首屏会话骨架：只占位，不阻塞交互；数据到达后 renderRooms 覆盖。 */
  .room-skeleton { display: flex; align-items: center; gap: 10px; height: 64px; padding: 0 8px; }
  .skeleton-avatar { flex: 0 0 auto; width: 44px; height: 44px; border-radius: 50%;
    background: var(--wx-line); animation: skeleton-pulse 1.3s ease-in-out infinite; }
  .skeleton-lines { flex: 1 1 auto; display: flex; flex-direction: column; gap: 7px; }
  .skeleton-lines > * { display: block; height: 10px; border-radius: 4px;
    background: var(--wx-line); animation: skeleton-pulse 1.3s ease-in-out infinite; }
  .skeleton-lines > *:first-child { width: 46%; }
  .skeleton-lines > *:last-child { width: 78%; }
  @keyframes skeleton-pulse { 0%, 100% { opacity: .45; } 50% { opacity: 1; } }

  .avatar { flex: 0 0 auto; width: 40px; height: 40px; border-radius: 50%;
    display: grid; place-items: center; overflow: hidden; color: #fff;
    font-size: 16px; font-weight: 500; }
  /*
   * Agent 明确离线时只降饱和头像元素本身（首字或品牌图），未读点、状态点
   * 与 avatar-wrap 保持原色；人类与未知状态不会带上该属性。
   */
  [data-presence="offline"] { filter: grayscale(1); opacity: .55; }
  /*
   * 群聊单块瓦片：44px、13px 圆角，背景是同一群色的柔和明暗渐变，
   * 白色标签最多 2 字。--group-color 同时供头部色标使用；变量缺失时
   * 回退到调色板首色，保证瓦片始终有底色。
   */
  .avatar-tile { width: 44px; height: 44px; box-sizing: border-box; border-radius: 13px;
    padding: 0 4px; color: #fff; font-size: 16px; font-weight: 600; line-height: 1;
    letter-spacing: .02em; text-align: center;
    background-color: var(--group-color, ${GROUP_COLOR_FALLBACK});
    background-image: linear-gradient(150deg,
      var(--group-color, ${GROUP_COLOR_FALLBACK}) 0%,
      var(--group-color-dark, var(--group-color, ${GROUP_COLOR_FALLBACK})) 100%);
    box-shadow: inset 0 1px 0 rgb(255 255 255 / 14%); }
  /* 单字放大，双字缩小；拉丁字母略放宽字距，避免两字粘连。 */
  .avatar-tile[data-label-length="1"] { font-size: 21px; }
  .avatar-tile[data-script="latin"] { font-size: 17px; letter-spacing: .04em; }
  .avatar-tile[data-script="latin"][data-label-length="1"] { font-size: 21px; }
  /*
   * 群聊头部色标：与列表头像同色。颜色只作辅助提示，群名与“群聊 · N 人”
   * 已表达身份；色标 aria-hidden。描边在浅色/暗色下都帮助色块脱离背景。
   */
  .group-color-dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%;
    background: var(--group-color); box-shadow: 0 0 0 1px rgb(0 0 0 / 12%); }
  @media (prefers-color-scheme: dark) {
    .group-color-dot { box-shadow: 0 0 0 1px rgb(255 255 255 / 24%); }
  }
  /*
   * 品牌图标：容器保持透明并保留首字，图片满铺裁剪后遮住首字；
   * 加载失败时组件移除 avatar-icon，回退到名称色首字。
   */
  .avatar-icon { position: relative; background: transparent; }
  .avatar-icon .avatar-img { position: absolute; inset: 0; display: block;
    width: 100%; height: 100%; border-radius: inherit; object-fit: cover;
    background: transparent; }

  .sidebar-foot { position: relative; flex: 0 0 auto; padding: 8px 12px calc(10px + env(safe-area-inset-bottom));
    border-top: 1px solid transparent; background: var(--wx-sidebar); }
  .sidebar-foot-rule { border: 0; }

  .chat-pane { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex;
    flex-direction: column; background: var(--wx-bg); }
  /* 可拖拽分隔条：默认隐藏，仅桌面端且右侧面板打开时由下方媒体查询显示。 */
  .pane-resizer { display: none; flex: 0 0 var(--pane-resizer-width);
    width: var(--pane-resizer-width); align-self: stretch; position: relative;
    z-index: var(--app-z-drop); touch-action: none; }
  .pane-resizer-handle { display: flex; align-items: center; justify-content: center;
    width: 100%; height: 100%; cursor: col-resize; touch-action: none; outline: none; }
  .pane-resizer-handle::before { content: ""; width: 1px; height: 100%;
    background: var(--wx-line); transition: background-color .12s, width .12s; }
  .pane-resizer-handle:hover::before,
  .pane-resizer-handle:focus-visible::before,
  .pane-resizer-handle.dragging::before {
    width: 2px; background: var(--wx-green); }
  .pane-resizer-handle:focus-visible { outline: 2px solid var(--wx-green);
    outline-offset: -2px; }
  /* 壳同时包含空状态与聊天面板，由 body class 决定桌面端显示哪一个。 */
  body.page-home .chat-pane:not(.empty-pane) { display: none; }
  body.page-room .empty-pane { display: none; }
  .chat-head { flex: 0 0 auto; display: flex; align-items: center; gap: 8px;
    min-height: 56px; padding: 0 16px; background: var(--wx-sidebar);
    border-bottom: 1px solid var(--wx-line); position: relative; }
  .back { display: none; flex: 0 0 auto; align-items: center; justify-content: center;
    width: 36px; height: 36px; margin-left: -8px; border-radius: 6px;
    color: inherit; text-decoration: none; }
  .back:hover { background: var(--wx-hover); }
  .back svg { width: 22px; height: 22px; fill: none; stroke: var(--wx-text); stroke-width: 2; }
  .chat-id { flex: 1 1 auto; min-width: 0; }
  .chat-head-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; }
  .title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .title-row h2 { flex: 0 1 auto; min-width: 0; margin: 0; font-size: 16px; font-weight: 600; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  /* direct 会话标题打开资料卡；保留 h2 的字号与省略，不继承工具按钮盒。 */
  .chat-title-link:not([data-lenso-slot]) { display: block; max-width: 100%; margin: 0; padding: 0 !important;
    border: 0 !important; background: none !important; color: inherit !important; font: inherit;
    height: auto !important; min-height: 0 !important; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; text-align: start; cursor: pointer; }
  .chat-title-link:not([data-lenso-slot]):hover { text-decoration: underline; }
  .chat-id .muted { margin: 1px 0 0; font-size: 11px; color: var(--wx-muted);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chat-id .muted[hidden] { display: none; }
  .link-btn { position: relative; flex: 0 0 auto; }
  .link-btn:not([data-lenso-slot]) { border: 0; background: none; padding: 2px 4px;
    color: var(--wx-link); font-size: 12px; }
  .link-btn:not([data-lenso-slot]):hover { background: var(--wx-hover); }
  .link-btn[hidden] { display: none; }
  .link-btn::after { content: ""; position: absolute; left: 0; right: 0; top: 50%;
    height: 44px; transform: translateY(-50%); }
  .copy-group-info { flex: 0 0 auto; display: inline-flex; align-items: center;
    justify-content: center; width: 32px; height: 32px; padding: 0; border: 0;
    border-radius: 6px; background: none; color: var(--wx-text); }
  .copy-group-info:hover { background: var(--wx-hover); }
  .copy-group-info:disabled { opacity: 0.55; }
  .copy-group-info[hidden] { display: none; }
  .copy-group-info svg { width: 17px; height: 17px; fill: none;
    stroke: currentColor; stroke-width: 1.8; }
  .rename-form { flex: 0 0 auto; display: flex; align-items: center; gap: 6px;
    padding: 8px 12px; background: var(--wx-sidebar); border-bottom: 1px solid var(--wx-line); }
  .rename-form[hidden] { display: none; }
  .rename-form input { flex: 1 1 auto; min-width: 0; height: 32px; padding: 0 10px;
    border: 1px solid var(--wx-line); border-radius: 4px; background: var(--wx-panel);
    color: var(--wx-text); font: inherit; font-size: 13px; }

  .field select, .field textarea:not([data-lenso-slot]) { display: block; box-sizing: border-box;
    width: 100%; margin-top: 6px; padding: 6px 10px; border: 1px solid var(--wx-line);
    border-radius: 4px; background: var(--wx-bg); color: var(--wx-text);
    font: inherit; font-size: 13px; }
  .field textarea:not([data-lenso-slot]) { resize: vertical; line-height: 1.6; }

  .chat-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column;
    position: relative; background: var(--wx-bg); }
  /* 细加载条：只提示“正在取新房间”，不覆盖内容、不阻塞操作。 */
  .chat-loading { position: absolute; top: 0; left: 0; right: 0; height: 2px;
    overflow: hidden; z-index: var(--app-z-dock); }
  .chat-loading[hidden] { display: none; }
  .chat-loading::after { content: ""; display: block; width: 42%; height: 100%;
    background: var(--wx-green); animation: chat-loading-slide 1.1s ease-in-out infinite; }
  @keyframes chat-loading-slide { 0% { transform: translateX(-110%); }
    100% { transform: translateX(260%); } }
  /* 首载骨架占满消息区，与 #messages 同盒尺寸；历史到达后只替换内容，不改变布局。 */
  .chat-skeleton { flex: 1 1 auto; min-height: 0; overflow: hidden; padding: 12px 20px 18px; }
  .chat-skeleton[hidden] { display: none; }
  .skeleton-row { display: flex; align-items: flex-end; gap: 10px; margin-bottom: 20px; }
  .skeleton-row.mine { flex-direction: row-reverse; }
  .skeleton-row .skeleton-avatar { width: 36px; height: 36px; border-radius: 6px; }
  .skeleton-bubble { width: min(46%, 260px); height: 42px; border-radius: 4px;
    background: var(--wx-line); animation: skeleton-pulse 1.3s ease-in-out infinite; }
  /* 头部骨架：占位尺寸对齐搜索/网页/文件/账号/菜单，移动端换行行高与最终一致。 */
  .chat-id--loading { position: relative; }
  .chat-id--loading #title { visibility: hidden; }
  .chat-skeleton-line { position: absolute; left: 0; display: block; border-radius: 4px;
    background: var(--wx-line); animation: skeleton-pulse 1.3s ease-in-out infinite; }
  .chat-skeleton-line--title { top: 3px; width: 72px; height: 15px; }
  .chat-skeleton-line--subtitle { top: 23px; width: 96px; height: 8px; }
  /* 与头部真实按钮同高，否则加载完成后操作行会从 32px 长到 36px。 */
  .head-skeleton { flex: 0 0 auto; display: block; height: var(--app-control-normal);
    border-radius: 4px; background: var(--wx-line);
    animation: skeleton-pulse 1.3s ease-in-out infinite; }
  .head-skeleton--search { width: 40px; }
  .head-skeleton--board { width: 42px; }
  .head-skeleton--files { width: 46px; }
  .head-skeleton--account { width: 36px; border-radius: 50%; }
  .head-skeleton--menu { width: 28px; }
  .chat-error, #chat-error { margin: 0; padding: 26px 20px; text-align: center; color: var(--wx-muted); }
  .chat-error[hidden], #chat-error[hidden] { display: none; }
  #chat-error [data-lenso-slot="alert-content"] { width: 100%; }
  #chat-error [data-lenso-slot="alert-description"] { color: var(--wx-muted); }
  .chat-error p, #chat-error p { margin: 0 0 12px; color: var(--wx-unread); font-size: 13px;
    overflow-wrap: anywhere; }
  .chat-error-actions { display: flex; align-items: center; justify-content: center; gap: 14px; }
  .chat-error-actions a { color: var(--wx-link); font-size: 12px; }
  /* 实时连接持续失败时只在侧栏显示一个点；详细状态在 title/aria-label。 */
  .stream-dot { display: block; width: 6px; height: 6px; margin: 0 4px 6px auto;
    border-radius: 50%; background: #d69e2e; }
  .stream-dot[data-state="stopped"] { background: var(--wx-danger); }
  .stream-dot[hidden] { display: none; }
  /* 内联在消息流顶部，随消息一起滚动；加载态、失败与到底提示共用同一行。 */
  .history-pager { display: flex; flex-wrap: wrap; align-items: center;
    justify-content: center; gap: 4px 8px; max-width: 100%; min-width: 0;
    margin: 0 0 8px; padding: 0; list-style: none; }
  .history-pager[hidden] { display: none; }
  #older { max-width: 100%; margin: 0; padding: 4px 12px;
    border: 1px solid var(--wx-line); border-radius: 999px;
    background: var(--wx-panel); color: var(--wx-link); font-size: 11px;
    box-shadow: var(--wx-shadow); white-space: nowrap; }
  #older[hidden] { display: none; }
  #older[aria-busy="true"]::before { content: ""; display: inline-block;
    width: 10px; height: 10px; margin-right: 6px; vertical-align: -1px;
    border: 1.5px solid currentColor; border-right-color: transparent;
    border-radius: 50%; animation: history-spin 0.8s linear infinite; }
  @keyframes history-spin { to { transform: rotate(360deg); } }
  .history-status { max-width: 100%; padding: 5px 8px; color: var(--wx-muted);
    font-size: 11px; line-height: 16px; text-align: center;
    overflow-wrap: anywhere; }
  .history-status[hidden] { display: none; }
  .messages { flex: 1 1 auto; min-height: 0; overflow-y: auto; list-style: none;
    margin: 0; padding: 12px 20px 18px;
    overflow-anchor: none; overscroll-behavior: contain; scrollbar-gutter: stable; }
  /*
   * 虚拟时间线由 Virtuoso 绝对定位 item；滚动容器自身不能带内边距，否则
   * 测量起点与视觉起点错位。左右留白移到每条 item，上下留白交给
   * Header/Footer。虚拟路径关闭 content-visibility，测量职责归 Virtuoso。
   */
  .messages--virtual { padding: 0; }
  .messages--virtual .vt-item { padding: 0 var(--messages-pad-x, 20px); }
  .messages--virtual .vt-header { padding: 12px var(--messages-pad-x, 20px) 0; }
  .messages--virtual .vt-footer { padding: 0 var(--messages-pad-x, 20px) 18px; }
  /* 消息末尾的 1px 观察点：只参与 IntersectionObserver，不占视觉空间。 */
  .messages-end { height: 1px; margin: 0; padding: 0; list-style: none; }
  #jump-latest { position: absolute; left: 50%; z-index: var(--app-z-float);
    bottom: calc(70px + env(safe-area-inset-bottom)); transform: translateX(-50%);
    display: inline-flex; align-items: center; gap: 4px; max-width: calc(100% - 32px);
    padding: 7px 14px; border: 1px solid var(--wx-line); border-radius: 999px;
    background: var(--wx-panel); color: var(--wx-link); font-size: 12px;
    line-height: 1.2; white-space: nowrap; box-shadow: var(--wx-shadow); }
  #jump-latest[hidden] { display: none; }
  #jump-latest:hover { background: var(--wx-hover); }
  .msg-time { margin: 10px 0; text-align: center; font-size: 11px; color: var(--wx-muted); }
  .msg-time span { padding: 2px 7px; border-radius: 3px; background: rgb(0 0 0 / 4%); }
  /* 系统行：上下线时间线与投递回执共用，居中、无头像/气泡。 */
  .msg-system { display: flex; justify-content: center; margin: 10px 0; list-style: none; }
  .msg-system span { max-width: 88%; padding: 2px 8px; border-radius: 3px;
    background: rgb(0 0 0 / 4%); color: var(--wx-muted); font-size: 11px;
    text-align: center; overflow-wrap: anywhere; }
  .msg { display: flex; align-items: flex-start; gap: 10px; margin: 0 0 18px; min-width: 0; }
  /* 长会话只隔离固定形态的消息行；Markdown 高度差异大（实测中位数 215px、
     长预览 324px），88px 估算会在滚动时反复改写滚动高度并留下空白，
     因此正文含 Markdown 的行不做 content-visibility。纯文本截断预览受
     512B 上限约束，180px 初始估算比 88px 更接近实际高度。 */
  .messages--long .msg:not(:has(.msg-markdown)) {
    content-visibility: auto; contain-intrinsic-size: auto 180px; }
  .messages--long .msg-time,
  .messages--long .msg-system { content-visibility: auto; contain-intrinsic-size: auto 32px; }
  /* 虚拟化自己负责测量与回收；content-visibility 会与之重复估算高度。 */
  .messages.messages--virtual .msg,
  .messages.messages--virtual .msg-time,
  .messages.messages--virtual .msg-system {
    content-visibility: visible; contain-intrinsic-size: none; }
  .msg.mine { flex-direction: row-reverse; --bubble-tail-width: 6px; }
  .msg-avatar { flex: 0 0 auto; width: 36px; height: 36px; border-radius: 6px;
    display: grid; place-items: center; overflow: hidden; color: #fff;
    font-size: 14px; font-weight: 500; }
  /* 气泡列保留右侧留白，约占消息区 82%；短消息仍由内容决定宽度，不强制拉满。 */
  .msg-content { display: flex; flex-direction: column; align-items: flex-start;
    min-width: 0; max-width: min(82%, calc(100% - 72px)); }
  /* 右侧尖角计入列宽，负外边距抵消留位，维持气泡与头像间距。 */
  .msg.mine .msg-content { align-items: flex-end; box-sizing: content-box;
    padding-right: var(--bubble-tail-width); margin-right: calc(-1 * var(--bubble-tail-width)); }
  .msg-sender { max-width: 100%; margin: 0 0 4px 2px; font-size: 11px; color: var(--wx-muted);
    display: flex; align-items: center; gap: 4px; min-width: 0; }
  .msg-sender-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .msg.mine .msg-sender { align-self: flex-end; justify-content: flex-end; margin: 0 2px 4px 0; text-align: right; }
  .bubble { position: relative; max-width: 100%; padding: 8px 12px; border: 0; border-radius: var(--app-shape-control);
    background: var(--wx-bubble); color: var(--wx-text); font-size: 15px; line-height: 22px;
    white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
  .bubble::before { content: ""; position: absolute; top: 12px; width: 0; height: 0;
    border-top: 5px solid transparent; border-bottom: 5px solid transparent; }
  .msg:not(.mine) .bubble::before { left: -6px; border-right: 6px solid var(--wx-bubble); }
  .msg.mine .bubble { background: var(--wx-mine); color: var(--wx-mine-text); }
  .msg.mine .bubble::before { right: calc(-1 * var(--bubble-tail-width)); border-left: var(--bubble-tail-width) solid var(--wx-mine); }
  .mention { color: var(--wx-link); }
  .msg.mine .mention { color: var(--lenso-tint-text); }
  /* 截断预览只显示纯文本：保留换行，避免半截 Markdown 结构。 */
  .msg-plain-preview { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
  .msg .expand, .msg .collapse { margin-top: 4px; border: 0; background: none; padding: 0;
    color: var(--wx-link); font-size: 12px; }
  .msg .expand[hidden], .msg .collapse[hidden] { display: none; }
  /* 超长消息默认折叠约 8 行并渐隐；按钮在气泡外，短消息不产生任何折叠节点。 */
  .bubble.is-collapsed { max-height: 12em; overflow: hidden; }
  /* overflow 会裁掉气泡尖角；折叠态直接隐藏，避免半截三角形。 */
  .bubble.is-collapsed::before { display: none; }
  .bubble.is-collapsed::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0;
    height: 2.5em; pointer-events: none;
    background: linear-gradient(to bottom, transparent, var(--wx-bubble)); }
  .msg.mine .bubble.is-collapsed::after {
    background: linear-gradient(to bottom, transparent, var(--wx-mine));
  }
  /* 回执紧贴消息下方，外观与上下线系统行一致。 */
  .msg.has-receipt { margin-bottom: 6px; }
  .msg-receipt { margin-top: 0; }
  .msg-receipt.stale span { color: var(--lenso-status-warning-text); }
  /* 本地发送意图：只展示状态，不进入时间线排序与未读；失败时提供重试。 */
  .msg-outbox { gap: 6px; align-items: center; flex-wrap: wrap; }
  .msg-outbox span { color: var(--wx-muted); }
  .msg-outbox button { border: 0; padding: 2px 5px; border-radius: 3px;
    background: transparent; color: var(--wx-link); font-size: 11px; cursor: pointer; }
  .msg-outbox button:hover { background: var(--wx-hover); }
  .msg-outbox .outbox-dismiss { color: var(--wx-muted); }

  .mention-picker { position: absolute; left: 16px; bottom: 74px; z-index: var(--app-z-float);
    min-width: 190px; max-width: min(320px, calc(100% - 32px)); max-height: 220px;
    overflow-y: auto; padding: 6px; background: var(--wx-panel);
    border: 1px solid var(--wx-line); border-radius: 8px; box-shadow: var(--wx-shadow); }
  .mention-picker[hidden] { display: none; }
  .mention-picker .list-hint { padding: 8px; }
  .mention-item { display: flex; width: 100%; align-items: center; gap: 8px;
    padding: 7px 8px; border: 0; background: none; border-radius: 4px;
    text-align: left; font-size: 13px; color: inherit; }
  /* 名字占满整行并省略，窄屏不撑破浮层；常 @ 分区不再附带次数与类型。 */
  .mention-item > span:first-child { flex: 1 1 auto; min-width: 0; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  /* Ariakit 用 data-active-item 标记键盘活动项，焦点始终留在 textarea。 */
  .mention-item:hover, .mention-item:focus,
  .mention-item[data-active-item] { background: var(--wx-hover); }
  .mention-kind { flex: 0 0 auto; margin-left: 6px; font-size: 11px; color: var(--wx-muted); }
  /* 非成员 Agent 明确标注自动拉入；名字已占满剩余空间，提示不换行。 */
  .mention-hint { flex: 0 0 auto; margin-left: 6px; font-size: 11px;
    color: var(--wx-muted); white-space: nowrap; }
  /* 分区标题只做视觉分组，键盘导航仍按 DOM 顺序覆盖两个分区。 */
  .mention-group + .mention-group { margin-top: 2px; padding-top: 2px; border-top: 1px solid var(--wx-line); }
  .mention-group-title { position: sticky; top: -6px; z-index: 1; margin: 0;
    padding: 5px 8px 3px; background: var(--wx-panel); font-size: 11px; color: var(--wx-muted); }

  /* 输入区定位锚点：只包住输入区，不参与消息流高度。 */
  .composer-area { position: relative; flex: 0 0 auto; }
  .composer { flex: 0 0 auto; display: flex; align-items: flex-end; gap: 8px;
    padding: 8px 16px calc(8px + env(safe-area-inset-bottom));
    background: var(--lenso-background-primary); border-top: 1px solid var(--lenso-separator); }
  .composer-main { flex: 1 1 auto; min-width: 0; display: flex;
    flex-direction: column; gap: 6px; }
  .composer-main textarea { width: 100%; flex: 1 1 auto; min-width: 0; min-height: 38px; max-height: 96px;
    padding: 8px 10px;
    border: var(--lenso-field-stroke-width) solid var(--lenso-control-field-border);
    border-radius: var(--app-shape-control);
    background: var(--lenso-control-field-fill); color: var(--lenso-label-primary); font: inherit;
    font-size: 14px; line-height: 22px; resize: none; overflow-y: auto;
    box-shadow: var(--lenso-field-shadow); }
  .composer-main textarea:focus-visible {
    outline: var(--lenso-focus-ring-width) solid var(--lenso-focus-ring);
    outline-offset: var(--lenso-focus-ring-offset); }
  .composer .composer-file-remove { width: 22px !important; height: 22px !important;
    min-width: 22px !important; min-height: 22px !important; padding: 0 !important; position: relative; }
  .composer .composer-file-remove::after { content: ""; position: absolute; left: 50%; top: 50%;
    width: 44px; height: 44px; transform: translate(-50%, -50%); }
  .composer .attach-btn, .composer .send-btn { height: 38px !important; min-height: 38px !important; }
  .composer .send-btn { position: relative; flex: 0 0 auto;
    min-width: 64px; padding: 0 14px; border: 0;
    border-radius: var(--lenso-shape-field); font-size: 13px; }
  .composer .send-btn::after { content: ""; position: absolute; left: 50%; top: 50%;
    width: 44px; height: 44px; transform: translate(-50%, -50%); }
  .composer--loading .composer-main textarea { height: 38px; }
  .composer--loading textarea { color: var(--wx-muted); cursor: progress; }
  .composer--loading .attach-btn,
  .composer--loading .send-btn { opacity: .55; cursor: progress; }
  #status { min-height: 0; margin: 0; font-size: 12px; color: var(--wx-unread); }
  #status:empty { display: none; }
  #status:not(:empty) { padding: 6px 16px 0; }
  /* 拖拽覆盖层只做提示；pointer-events:none 保证不阻塞聊天区操作。 */
  .composer-drop { position: absolute; inset: 8px; z-index: var(--app-z-drop); display: grid;
    place-content: center; gap: 4px; box-sizing: border-box; padding: 16px;
    border: 2px dashed var(--lenso-control-tint, var(--lenso-tint));
    border-radius: var(--lenso-shape-content-3xl);
    background: var(--lenso-control-tint-subtle-fill); text-align: center; pointer-events: none; }
  .composer-drop[hidden] { display: none; }
  .composer-drop-title { font-size: 15px; font-weight: 600;
    color: var(--lenso-control-tint, var(--lenso-tint)); }
  .composer-drop-hint { font-size: 12px; color: var(--lenso-label-secondary); }

  .empty-pane { align-items: center; justify-content: center; }
  .empty { padding: 24px; text-align: center; }
  .empty-art { position: relative; width: 92px; height: 64px; margin: 0 auto 18px; }
  .empty-bubble { position: absolute; width: 52px; height: 38px; border-radius: 10px;
    background: var(--wx-panel); box-shadow: 0 2px 8px rgb(0 0 0 / 6%); }
  .empty-bubble.left { left: 0; top: 6px; }
  .empty-bubble.right { right: 0; top: 22px; background: var(--wx-mine); }
  .empty-title { margin: 0 0 6px; font-size: 15px; color: var(--wx-text); }
  .empty-hint { margin: 0; font-size: 12px; color: var(--wx-muted); }

  .modal { position: fixed; inset: 0; z-index: var(--app-z-legacy-modal); display: grid; place-items: center;
    width: auto; height: auto; max-width: none; max-height: none; margin: 0; border: 0;
    padding: 16px; background: rgb(0 0 0 / 42%); color: inherit; }
  /* 原生的 dialog 未打开时默认 display:none；上面的 display:grid 必须让位。 */
  .modal:not([open]) { display: none; }
  .modal::backdrop { background: transparent; }
  .modal-card { width: min(420px, 100%); max-height: min(82dvh, 680px); overflow-y: auto;
    background: var(--wx-panel); color: var(--wx-text); border-radius: 10px;
    padding: 20px; box-shadow: var(--wx-shadow); }
  .modal-card h2 { margin: 0 0 14px; font-size: 17px; font-weight: 600; }
  .confirm-card { width: min(380px, 100%); box-sizing: border-box; }
  .confirm-message { margin: 0 0 16px; line-height: 1.65;
    white-space: pre-wrap; overflow-wrap: anywhere; }
  .confirm-card button.danger:not([data-lenso-slot]) { background: var(--wx-danger); border-color: var(--wx-danger);
    color: var(--lenso-label-on-destructive); }
  .confirm-card button.danger:not([data-lenso-slot]):hover { background: var(--wx-danger-strong);
    border-color: var(--wx-danger-strong); }
  .confirm-card button.danger:focus-visible { outline: 2px solid var(--wx-text);
    outline-offset: 2px; }
  .confirm-card button.danger:not([data-lenso-slot]):disabled { opacity: 1; background: var(--wx-danger-tint);
    border-color: var(--wx-danger-tint); color: var(--wx-danger-text); cursor: not-allowed; }
  .field { display: block; font-size: 12px; color: var(--wx-muted); }
  .field input:not([data-lenso-slot]) { display: block; width: 100%; height: 36px; margin-top: 6px; padding: 0 10px;
    border: 1px solid var(--wx-line); border-radius: 4px; background: var(--wx-bg);
    color: var(--wx-text); font: inherit; font-size: 14px; }
  .picker-label { margin: 14px 0 6px; font-size: 12px; color: var(--wx-muted); }
  .contact-list { display: flex; flex-direction: column; gap: 2px; max-height: 240px;
    overflow-y: auto; margin: 0 0 8px; }
${GROUP_STYLE}
${MODERATION_STYLE}
  .room-announcement, #room-announcement { margin: 8px 16px 0; padding: 8px 12px;
    border-radius: 6px; border: 1px solid var(--wx-line); background: var(--wx-panel);
    color: var(--wx-text); font-size: 12px; line-height: 1.6; white-space: pre-wrap;
    overflow-wrap: anywhere; }
  .room-announcement[hidden], #room-announcement[hidden] { display: none; }
  #room-announcement [data-lenso-slot="alert-content"] { width: 100%; }
  #room-announcement [data-lenso-slot="alert-description"] { font-size: 12px !important; line-height: 1.6 !important;
    color: var(--wx-text) !important; white-space: pre-wrap; overflow-wrap: anywhere; }
  .room-archive-banner, #room-archive-banner { margin: 8px 16px 0; padding: 8px 12px;
    border-radius: 6px;
    border: 1px solid var(--lenso-status-warning-border); background: var(--lenso-control-status-warning-soft-fill); color: var(--lenso-status-warning-text) !important;
    font-size: 12px; line-height: 1.6; }
  .room-archive-banner[hidden], #room-archive-banner[hidden] { display: none; }
  #room-archive-banner [data-lenso-slot="alert-content"] { width: 100%; }
  #room-archive-banner [data-lenso-slot="alert-description"] { font-size: 12px !important; line-height: 1.6 !important;
    color: var(--lenso-status-warning-text) !important; }
  .composer[hidden] { display: none; }
  .announcement-card { width: min(520px, 100%); box-sizing: border-box; }
  .announcement-input { display: block; box-sizing: border-box; width: 100%;
    min-height: 140px; padding: 8px 10px; border: 1px solid var(--wx-line);
    border-radius: 4px; background: var(--wx-bg); color: var(--wx-text);
    font: inherit; font-size: 13px; line-height: 1.6; resize: vertical; }
  .announcement-input[readonly] { color: var(--wx-muted); }
  .form-error { min-height: 1.2em; margin: 0 0 8px; color: var(--wx-unread);
    font-size: 12px; overflow-wrap: anywhere; }
  .modal-actions { justify-content: flex-end; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }

  .transfer-card { width: min(520px, 100%); box-sizing: border-box; max-height: 82vh;
    overflow: auto; }
  .transfer-section { margin: 14px 0 0; padding-top: 10px; border-top: 1px solid var(--wx-line); }
  .transfer-section h3 { margin: 0 0 8px; font-size: 14px; }
  .transfer-search { width: 100%; box-sizing: border-box; margin-bottom: 6px; }
  .transfer-list { list-style: none; margin: 6px 0 0; padding: 0; max-height: 180px;
    overflow: auto; }
  .transfer-list li { margin: 4px 0; font-size: 13px; line-height: 1.5; word-break: break-word; }
  .transfer-successor { display: flex; gap: 8px; align-items: center; cursor: pointer; }
  .transfer-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  .transfer-actions button[hidden] { display: none; }
  .transfer-token { width: 100%; box-sizing: border-box; font-family: monospace; }
  .new-agent-card { width: min(440px, 100%); box-sizing: border-box; }
  .new-agent-card .field input { box-sizing: border-box; }
  .new-agent-warning { margin: 12px 0; padding: 8px 10px; border-radius: 4px;
    background: var(--lenso-control-status-warning-soft-fill); color: var(--lenso-status-warning-text); font-size: 12px; line-height: 1.6;
    text-align: left; overflow-wrap: anywhere; }
  .new-agent-result { margin: 4px 0 12px; padding: 10px; border-radius: 6px;
    background: var(--wx-bg); border: 1px solid var(--wx-line); }
  .new-agent-result[hidden] { display: none; }
  #new-agent-url {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .new-agent-copy { margin: 6px 0 12px; }
  .new-agent-prompt { margin-top: 2px; padding-top: 12px; border-top: 1px solid var(--wx-line); }
  .new-agent-prompt-text { font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px; }
  .new-agent-prompt-text textarea { min-height: 168px !important; max-height: 320px !important;
    font-family: inherit !important; font-size: inherit !important; line-height: 1.5;
    white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-all; }
  .messages::-webkit-scrollbar, .sidebar-list::-webkit-scrollbar,
  .mention-picker::-webkit-scrollbar, .contact-list::-webkit-scrollbar,
  .member-roster::-webkit-scrollbar { width: 6px; }
  .messages::-webkit-scrollbar-thumb, .sidebar-list::-webkit-scrollbar-thumb,
  .mention-picker::-webkit-scrollbar-thumb, .contact-list::-webkit-scrollbar-thumb,
  .member-roster::-webkit-scrollbar-thumb {
    background: rgb(0 0 0 / 14%); border-radius: 3px; }
  @media (prefers-color-scheme: dark) {
    .messages::-webkit-scrollbar-thumb, .sidebar-list::-webkit-scrollbar-thumb,
    .mention-picker::-webkit-scrollbar-thumb, .contact-list::-webkit-scrollbar-thumb,
    .member-roster::-webkit-scrollbar-thumb {
      background: rgb(255 255 255 / 16%); }
    .msg-time span { background: rgb(255 255 255 / 7%); }
    .msg-system span { background: rgb(255 255 255 / 7%); }
    .msg-receipt.stale span { color: var(--lenso-status-warning-text); }
  }

  @media (min-width: 1200px) {
    /* 文件/群看板面板打开时显示分隔条；没有右栏、平板抽屉与移动端都不显示。 */
    body.page-room:has(#files-pane:not([hidden]), #board-pane:not([hidden])) .pane-resizer {
      display: block;
    }
  }

  @media (max-width: 759px) {
    .sidebar { flex: 0 0 100%; width: 100%; max-width: none; min-width: 0;
      border-right: 0; }
    .chat-pane { width: 100%; }
    body.page-home .chat-pane { display: none; }
    body.page-room .sidebar { display: none; }
    body.page-room .back { display: inline-flex; }
    .sidebar-head { padding: calc(10px + env(safe-area-inset-top)) 12px 8px; }
    /* 窄屏头部允许换行：标题行保留可点击宽度，操作按钮落到第二行，
       避免标题内的按钮溢出后被右侧图标按钮覆盖。 */
    .chat-head { flex-wrap: wrap; row-gap: 4px;
      min-height: calc(56px + env(safe-area-inset-top));
      padding-top: calc(6px + env(safe-area-inset-top));
      padding-bottom: 6px; }
    /* 预留标题 + 副标题两行：头部换行后，加载骨架与 group/Agent 真实头部同高；
       单行布局仍由 56px min-height 决定，不产生额外空白。 */
    .chat-id { flex: 1 1 160px; min-width: 160px; min-height: 40px; }
    /* 操作按钮自身也允许折行：搜索与群成员保持相邻，极窄宽度下按钮
       换到下一行而不是把文档撑出横向滚动。 */
    .chat-head-actions { flex-wrap: wrap; justify-content: flex-end;
      max-width: 100%; row-gap: 4px; }
    .messages { padding: 10px 12px 14px; --messages-pad-x: 12px; }
    .messages--virtual { padding: 0; }
    .messages--virtual .vt-header { padding-top: 10px; }
    .messages--virtual .vt-footer { padding-bottom: 14px; }
    .chat-skeleton { padding: 10px 12px 14px; }
    #jump-latest { bottom: calc(64px + env(safe-area-inset-bottom)); }
    .composer { padding: 8px 10px calc(8px + env(safe-area-inset-bottom)); }
    .composer textarea { font-size: 16px; }
    .composer-drop { inset: 6px; }
    .mention-picker { left: 10px; bottom: 64px; }
    /* 双栏添加成员在窄屏压缩间距与头像，仍保持左右可读且不横向溢出。 */
    .members-card { padding: 14px; }
    .members-columns { gap: 8px; }
    .members-column-head { padding: 6px 8px; }
    .members-column-head h3 { font-size: 12px; }
    .members-card .contact-list, .members-card .member-roster {
      max-height: min(50dvh, 320px); }
    .members-card .contact-avatar, .members-card .member-avatar {
      width: 22px; height: 22px; }
    .members-card .contact-choice, .members-card .member-roster-item {
      gap: 6px; padding: 6px; }
    .members-card .contact-kind { display: none; }
    .members-card .contact-note { max-width: 34%; font-size: 10px; }
    .members-card .member-picker-search { font-size: 12px; }
    .members-card .member-roster-role { font-size: 10px; }
    .members-actions { gap: 8px; }
    .members-selection { flex: 1 1 100%; margin-right: 0; }
  }

  /* 好友申请入口与弹窗；单侧收藏不在群成员候选里，这里只处理双向关系。 */
  #contact-requests { position: relative; }
  .request-badge { position: absolute; top: -5px; right: -5px; min-width: 16px;
    height: 16px; padding: 0 4px; border-radius: 8px; background: var(--wx-unread);
    color: var(--lenso-status-error-on-fill); font-size: 10px; line-height: 16px; text-align: center;
    pointer-events: none; }
  /* 顶部分段控件：同一时间只展示一个面板，切换保留各面板的 DOM 状态。 */
  .contact-modal-card { width: min(760px, 96vw); max-height: min(88dvh, 860px);
    box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden; }
  .contact-modal-card h2 { margin-bottom: 12px; }
  .contact-segments { display: flex; margin: 0 0 14px; flex: 0 0 auto; }
  .contact-segments [data-contact-tab] { flex: 1 1 0; min-width: 0;
    color: var(--wx-text) !important;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .contact-tab-count { display: inline-block; margin-left: 5px; vertical-align: 1px; }
  .contact-tab-count[hidden] { display: none; }
  .contact-panels { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
  .contact-panel { min-width: 0; }
  .contact-panel[hidden] { display: none; }
  .contact-more-panel { display: flex; flex-direction: column; gap: 14px; }
  .contact-section-head { display: flex; align-items: center; justify-content: space-between;
    gap: 8px; margin: 0 0 8px; }
  .contact-section-head h3 { margin: 0; font-size: 14px; font-weight: 600; }
  .contact-count { flex: 0 0 auto; min-width: 18px; padding: 0 6px; border-radius: 9px;
    background: var(--wx-search); color: var(--wx-muted); font-size: 11px;
    line-height: 18px; text-align: center; }
  .contact-search-panel, .contact-requests-panel, .contact-link-panel, .contact-policy {
    min-width: 0; }
  .contact-policy { padding-top: 14px;
    border-top: 1px solid var(--wx-line); }

  /* 用户名搜索是添加好友的主路径；完整 actor_id 始终可见以区分同名用户。 */
  .contact-search-hint { margin: 0 0 10px; color: var(--wx-muted); font-size: 12px;
    line-height: 1.5; }
  .contact-search-form { display: grid; gap: 5px; margin: 0; }
  .contact-search-form > label, .contact-search-confirm > label { color: var(--wx-muted);
    font-size: 11px; }
  .contact-search-controls { display: flex; gap: 8px; min-width: 0; }
  .contact-search-field { flex: 1 1 auto; min-width: 0; }
  .contact-search-controls input:not([data-lenso-slot]) { flex: 1 1 auto; min-width: 0; height: 34px;
    padding: 0 10px; border: 1px solid var(--wx-line); border-radius: 6px;
    background: var(--wx-panel); color: var(--wx-text); font: inherit; }
  .contact-search-controls button { flex: 0 0 auto; padding: 6px 14px; }
  .contact-search-status { min-height: 1.2em; margin: 7px 0 5px; color: var(--wx-muted);
    font-size: 12px; overflow-wrap: anywhere; }
  .contact-search-status[data-error="1"] { color: var(--wx-unread); font-weight: 600; }
  .contact-search-status[data-success="1"] { color: var(--wx-green); font-weight: 600; }
  .contact-search-results { list-style: none; margin: 0; padding: 0; display: flex;
    flex-direction: column; gap: 6px; max-height: min(32vh, 280px); overflow: auto; }
  .contact-search-item { display: flex; align-items: center; justify-content: space-between;
    gap: 10px; padding: 8px 10px; border: 1px solid var(--wx-line); border-radius: 8px; }
  .contact-search-main { display: grid; gap: 3px; min-width: 0; }
  .contact-search-heading { display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    min-width: 0; }
  .contact-search-name { min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
  .contact-search-kind { flex: 0 0 auto; padding: 1px 6px; border-radius: 999px;
    background: var(--wx-search); color: var(--wx-muted); font-size: 10px;
    font-weight: 600; }
  .contact-search-id { min-width: 0; padding: 0; background: transparent; color: var(--wx-muted);
    font-size: 10px; white-space: normal; overflow-wrap: anywhere; word-break: break-all; }
  .contact-search-item > button { flex: 0 0 auto; padding: 5px 10px; font-size: 12px; }
  .contact-search-state { flex: 0 0 auto; color: var(--wx-muted); font-size: 11px;
    font-weight: 600; }
  .contact-search-confirm { display: grid; gap: 7px; margin-top: 10px; padding: 10px;
    border: 1px solid var(--wx-green); border-radius: 8px; background: var(--wx-sidebar); }
  .contact-search-confirm[hidden] { display: none; }
  .contact-search-confirm-hint { margin: 0; color: var(--wx-muted); font-size: 12px; }
  .contact-search-confirm strong { font-size: 13px; overflow-wrap: anywhere; }
  .contact-search-confirm code { padding: 6px 8px; border-radius: 5px; background: var(--wx-search);
    color: var(--wx-text); font-size: 11px; white-space: normal; overflow-wrap: anywhere;
    word-break: break-all; }
  .contact-search-confirm textarea:not([data-lenso-slot]) { box-sizing: border-box; width: 100%; min-width: 0;
    resize: vertical; padding: 7px 9px; border: 1px solid var(--wx-line); border-radius: 6px;
    background: var(--wx-panel); color: var(--wx-text); font: inherit; font-size: 12px; }
  .contact-search-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .contact-search-confirm-actions button { padding: 5px 10px; font-size: 12px; }

  .contact-panels + .modal-actions { margin-top: 14px; flex: 0 0 auto; }
  .contact-request-list { list-style: none; margin: 0; padding: 0;
    display: flex; flex-direction: column; gap: 6px; max-height: min(42vh, 360px); overflow: auto; }
  .contact-request-item { display: flex; justify-content: space-between; gap: 10px;
    padding: 8px 10px; border: 1px solid var(--wx-line); border-radius: 8px; }
  .contact-request-main { min-width: 0; }
  .contact-request-title { margin: 0; font-size: 13px; font-weight: 600;
    overflow-wrap: anywhere; }
  .contact-request-message { margin: 3px 0 0; color: var(--wx-muted); font-size: 12px;
    word-break: break-word; }
  .contact-request-meta { margin: 3px 0 0; font-size: 11px; color: var(--wx-muted); }
  .contact-request-actions { display: flex; flex: 0 0 auto; gap: 6px; align-items: center; }
  .contact-request-actions button { padding: 5px 10px; font-size: 12px; }
  .contact-request-empty { padding: 2px 0; color: var(--wx-muted); font-size: 12px; }

  /* 好友邀请链接：明文只在内存中，列表只展示状态；失败状态用错误色。 */
  .contact-link-banner, #contact-link-banner { margin: 0 0 8px; padding: 8px 10px;
    border: 1px solid var(--wx-line); border-radius: 8px; background: var(--wx-sidebar);
    color: var(--wx-text) !important; font-size: 13px; word-break: break-word; }
  .contact-link-banner[data-error="1"], #contact-link-banner[data-error="1"] {
    border-color: var(--wx-unread); color: var(--wx-unread) !important; }
  #contact-link-banner [data-lenso-slot="alert-content"] { min-width: 0; }
  #contact-link-banner [data-lenso-slot="alert-description"] { font-size: 13px !important;
    line-height: 1.5 !important; color: inherit !important; overflow-wrap: anywhere; }
  .contact-link-hint { margin: 0 0 10px; color: var(--wx-muted); font-size: 12px;
    line-height: 1.5; }
  .contact-link-actions { display: flex; gap: 8px; margin: 0 0 8px; }
  .contact-link-actions button { padding: 6px 12px; font-size: 12px; }
  .contact-link-status { min-height: 1.2em; margin: 0 0 6px; color: var(--wx-muted);
    font-size: 12px; overflow-wrap: anywhere; }
  #contact-link-status[data-error="1"], #contact-link-status[data-success="1"] { font-weight: 600; }
  .contact-link-list { list-style: none; margin: 0; padding: 0;
    display: flex; flex-direction: column; gap: 6px; max-height: 26vh; overflow: auto; }
  .contact-link-item { display: flex; justify-content: space-between; align-items: center;
    gap: 8px; padding: 7px 9px; border: 1px solid var(--wx-line); border-radius: 6px;
    font-size: 12px; }
  .contact-link-main { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .contact-link-state { flex: 0 0 auto; color: var(--wx-muted); font-size: 11px;
    font-weight: 600; }
  .contact-link-state::before { content: ""; display: inline-block; width: 6px; height: 6px;
    margin-right: 4px; border-radius: 50%; background: currentColor; vertical-align: 1px; }
  .contact-link-state[data-status="pending"] { color: var(--wx-green); }
  .contact-link-item .contact-link-meta { min-width: 0; color: var(--wx-muted);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .contact-link-item button { flex: 0 0 auto; padding: 4px 8px; font-size: 12px; }

  /* 接收策略下沉为右栏底部的设置行，不再占据首屏主视觉。 */
  .contact-policy-field { display: flex; align-items: center; justify-content: space-between;
    gap: 10px; margin: 0; font-size: 12px; color: var(--wx-text); }
  .contact-policy-field select { flex: 0 1 160px; min-width: 0; height: 30px; padding: 0 8px;
    border: 1px solid var(--wx-line); border-radius: 4px; background: var(--wx-panel);
    color: var(--wx-text); font: inherit; font-size: 12px; }
  .contact-policy-field [data-lenso-slot="select-trigger"] { flex: 0 1 160px; min-width: 0;
    width: auto !important; height: 30px !important; min-height: 30px !important;
    padding: 0 8px !important; border: 1px solid var(--wx-line) !important;
    border-radius: 4px !important; background: var(--wx-panel) !important;
    color: var(--wx-text) !important; font-family: inherit !important; font-size: 12px !important;
    font-weight: 400 !important; line-height: normal !important; letter-spacing: normal !important; }
  .contact-policy-field [data-lenso-slot="select-trigger"]:disabled {
    color: var(--wx-muted) !important; }
  .contact-policy-status { min-height: 1.2em; margin: 6px 0 0; color: var(--wx-muted);
    font-size: 11px; }

  /* 好友弹窗窄屏：分段保留在顶部，内容区单独滚动。 */
  @media (max-width: 759px) {
    #contact-modal { padding: 0; place-items: stretch; }
    .contact-modal-card { width: 100%; height: 100dvh; max-height: 100dvh;
      border-radius: 0; padding: 16px; }
    .contact-segments { margin-bottom: 12px; }
    .contact-panels { min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; }
    .contact-search-results, .contact-request-list, .contact-link-list {
      max-height: none; overflow: visible; }
    .contact-request-more { margin-top: 10px; }
  }

  @media (prefers-reduced-motion: reduce) {
    .skeleton-avatar, .skeleton-lines span, .skeleton-bubble,
    .chat-skeleton-line, .head-skeleton { animation: none; }
    .chat-loading::after { animation: none; width: 100%; }
    #older[aria-busy="true"]::before { animation: none; }
  }
`;
