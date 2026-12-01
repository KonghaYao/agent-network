/**
 * 账号区块、配对/设备交接弹窗、退出与改名弹窗的共享样式。
 *
 * 这些选择器由 React 组件继续使用（`DeviceHandoffDialog`、`AccountMenu`、
 * `LogoutDialog`、`MeRenameDialog`），因此从旧壳中独立出来保留。
 */

/** 追加到应用页样式表；二维码保持白底，暗色模式下仍可扫描。 */
export const DEVICE_HANDOFF_STYLE = `
  .account { display: flex; align-items: center; gap: 10px; padding: 2px 4px 4px; }
  .account-avatar { flex: 0 0 auto; width: 32px; height: 32px; border-radius: 50%;
    background: var(--lenso-tint); color: var(--lenso-label-on-tint); display: grid; place-items: center;
    font-size: 15px; font-weight: 500; }
  .account-main { flex: 1 1 auto; min-width: 0; }
  .account-name-row { display: flex; align-items: center; gap: 2px; min-width: 0; }
  .account-name { display: block; flex: 0 1 auto; min-width: 0; font-size: 13px;
    font-weight: 500; color: var(--wx-text, #333);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* Lenso Button 自带 34px 高度与内边距，并用提升特异性的原子类输出；
     账号区保留 legacy 的 20/22px 尺寸，因此这里显式覆盖。min-height 也必须
     一起压回 20px，否则 Lenso 的 36px 会把名称行撑高，制造行间空白。 */
  #account .account-name-row .account-edit { flex: 0 0 auto; width: 20px !important;
    height: 20px !important; min-height: 20px !important; line-height: 20px !important;
    padding: 0 !important; border: 0; border-radius: 4px; background: none;
    color: var(--lenso-label-secondary) !important;
    display: grid; place-items: center; cursor: pointer; }
  .account-edit:hover { background: var(--wx-hover, #ececec); color: var(--wx-text, #333); }
  .account-edit[hidden] { display: none; }
  .account-edit svg { width: 14px; height: 14px; fill: none; stroke: currentColor;
    stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  /* 操作行按内容收窄，不铺满整条侧栏；空间不足时换行，不裁切。 */
  .account-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px;
    width: fit-content; max-width: 100%; margin-top: 0; }
  .account-actions[hidden] { display: none; }
  /* legacy 基础样式对 button 应用 font: inherit；SPA 壳没有该重置，
     账号文字入口需显式继承，否则浏览器表单控件会回退到 Arial 并改变宽度。 */
  .account-scan { padding: 0; border: 0; background: none; font: inherit;
    color: var(--lenso-tint-text); font-size: 12px; cursor: pointer;
    white-space: nowrap; }
  /* 32px 是桌面端的最小可点击高度；Lenso Button 用 :not(#) 提升特异性输出
     36px min-height，因此这里用 #account 前缀加 important 覆盖。 */
  #account .account-actions .account-scan { height: 32px !important; min-height: 32px !important;
    line-height: 32px !important; padding: 0 !important; border: 0; background: none;
    font: inherit; font-size: 12px !important; color: var(--lenso-tint-text) !important; }
  .account-scan:hover { text-decoration: underline; }
  .account-icon { flex: 0 0 auto; width: 24px; height: 32px; min-height: 32px; padding: 0; border: 0;
    border-radius: 4px; background: none; color: var(--wx-muted, #999);
    display: grid; place-items: center; cursor: pointer; }
  #account .account-actions .account-icon { width: 24px !important; height: 32px !important;
    min-height: 32px !important; padding: 0 !important; color: var(--wx-muted, #999) !important; }
  .account-actions .account-scan:focus-visible,
  .account-actions .account-icon:focus-visible {
    outline: 2px solid var(--lenso-tint-text);
    outline-offset: 1px;
  }
  /* 触控端保留 44px 命中区；宽度也同步放大，避免图标按钮过窄。 */
  @media (pointer: coarse) {
    .account-avatar { width: 44px; height: 44px; }
    .account-actions { gap: 2px 8px; }
    #account .account-actions .account-scan { height: 44px !important; min-height: 44px !important;
      line-height: 44px !important; }
    #account .account-actions .account-icon { width: 44px !important; height: 44px !important;
      min-height: 44px !important; }
  }
  .account-icon:hover { background: var(--wx-hover, #ececec); color: var(--wx-text, #333); }
  .account-icon[hidden] { display: none; }
  .account-icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor;
    stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .logout-card { width: min(400px, 100%); box-sizing: border-box; }
  .me-rename-card { width: min(400px, 100%); box-sizing: border-box; }
  .me-rename-hint { margin: 0 0 12px; font-size: 12px; color: var(--wx-muted, #666);
    line-height: 1.6; }
  .logout-warning { margin: 0 0 10px; padding: 10px; border-radius: 4px;
    background: var(--lenso-control-status-warning-soft-fill); color: var(--lenso-status-warning-text); font-size: 13px; line-height: 1.6;
    overflow-wrap: anywhere; }
  .logout-hint { margin: 0 0 16px; font-size: 12px; color: var(--wx-muted, #666);
    line-height: 1.6; }
  .logout-actions { justify-content: flex-end; }
  /* 只作用于退出确认弹窗；避免全局 .danger 泄漏到会话菜单/文件操作。 */
  .logout-card button.danger:not([data-lenso-slot]) { background: var(--lenso-action-destructive);
    border-color: var(--lenso-action-destructive); color: var(--lenso-label-on-destructive); }
  .logout-card button.danger:not([data-lenso-slot]):hover { background: var(--lenso-control-status-error-hover-fill);
    border-color: var(--lenso-control-status-error-hover-fill); }
  .logout-card button.danger:focus-visible { outline: 2px solid var(--wx-text, #1a1a1a);
    outline-offset: 2px; }
  .logout-card button.danger:disabled { opacity: 1; background: #f6d5d5;
    border-color: #f6d5d5; color: #7f1d1d; cursor: not-allowed; }
  @media (prefers-color-scheme: dark) {
    .logout-warning { background: #3a2a1a; color: #fdba74; }
  }
  .handoff-card { box-sizing: border-box; width: min(720px, 100%);
    max-height: calc(100dvh - 32px); display: flex; flex-direction: column;
    overflow: hidden; text-align: left; }
  .handoff-card h2 { margin: 0 0 4px; }
  .handoff-hint { margin: 0 0 14px; font-size: 12px; color: var(--wx-muted, #555);
    line-height: 1.6; }
  /* 桌面两栏：左栏二维码/短码，右栏状态与待确认设备；<760px 单栏堆叠。 */
  .handoff-columns { display: grid; grid-template-columns: minmax(0, 260px) minmax(0, 1fr);
    gap: 18px; align-items: start; min-height: 0; overflow-y: auto; }
  .handoff-col { min-width: 0; }
  .handoff-col-code { display: flex; flex-direction: column; gap: 10px; }
  .handoff-qr-wrap { display: grid; place-items: center; gap: 6px; margin: 0; padding: 10px;
    border: 1px solid var(--wx-line, #e5e5e5); border-radius: 8px; background: #fff; }
  .handoff-qr-wrap[hidden] { display: none; }
  #handoff-qr { display: block; width: min(224px, 100%); height: auto; background: #fff;
    image-rendering: pixelated; }
  #handoff-qr[hidden] { display: none; }
  .pairing-code { margin: 2px 0 0; font: 600 19px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
    letter-spacing: 1px; color: var(--wx-text, #1a1a1a); text-align: center;
    overflow-wrap: anywhere; }
  .handoff-expiry { margin: 0; font-size: 11px; line-height: 1.5; color: var(--wx-muted, #666);
    text-align: center; }
  .handoff-code-actions { display: flex; gap: 8px; }
  .handoff-code-actions button { flex: 1 1 0; min-width: 0; height: 38px; padding: 0 8px; }
  .handoff-retry { width: 100%; height: 38px; }
  .handoff-retry[hidden] { display: none; }
  .pairing-section { margin: 0; padding-top: 0; border-top: 0; }
  .pairing-section-head { display: flex; align-items: center; justify-content: space-between;
    gap: 10px; margin-bottom: 8px; }
  .pairing-section h3 { margin: 0; font-size: 13px; font-weight: 600; }
  .pairing-refresh { flex: 0 0 auto; height: 28px; padding: 0 10px; font-size: 12px; }
  .pairing-empty { margin: 0 0 6px; font-size: 12px; color: var(--wx-muted, #666); }
  .pairing-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .pairing-item { border: 1px solid var(--wx-line, #e5e5e5); border-radius: 6px;
    padding: 8px 10px; background: var(--wx-sidebar, #f7f7f7); }
  .pairing-item-main { font-size: 13px; overflow-wrap: anywhere; }
  .pairing-item-meta { font-size: 12px; color: var(--wx-muted, #666); margin-top: 2px;
    overflow-wrap: anywhere; }
  .pairing-item-code { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--wx-text, #333); }
  .pairing-item-actions { display: flex; gap: 8px; margin-top: 8px; }
  .pairing-item-actions button { flex: 1 1 auto; height: 32px; padding: 4px 8px; font-size: 12px; }
  .pairing-item-actions button.danger:not([data-lenso-slot]) { background: var(--lenso-action-destructive);
    border-color: var(--lenso-action-destructive); color: var(--lenso-label-on-destructive); }
  .pairing-status { min-height: 1.6em; margin: 0 0 10px; font-size: 12px;
    color: var(--lenso-status-info-text); overflow-wrap: anywhere; }
  .pairing-status[data-error] { color: var(--lenso-status-error-text); }
  .pairing-status[data-success] { color: var(--lenso-status-success-text); }
  .local-identities { display: grid; gap: 6px; margin-top: 8px; }
  .local-identities-title { margin: 0; font-size: 12px; color: var(--wx-muted, #666); }
  .local-identities .local-identity { width: 100%; }
  .handoff-warning { margin: 12px 0 0; padding: 8px 10px; border-radius: 4px;
    background: var(--lenso-control-status-warning-soft-fill); color: var(--lenso-status-warning-text); font-size: 12px; line-height: 1.6;
    overflow-wrap: anywhere; }
  .handoff-actions { display: flex; gap: 8px; }
  .handoff-footer { flex: 0 0 auto; justify-content: flex-end; margin-top: 14px; }
  .handoff-footer button { flex: 0 0 auto; min-width: 96px; height: 38px; }
  #handoff-copy[disabled] { opacity: 0.5; cursor: not-allowed; }
  @media (max-width: 759px) {
    #handoff-modal { padding: 0; place-items: stretch; }
    .handoff-card { box-sizing: border-box; width: 100%; height: 100dvh;
      max-height: 100dvh; border-radius: 0; display: flex; flex-direction: column;
      overflow: hidden; padding: calc(16px + env(safe-area-inset-top)) 16px
        calc(16px + env(safe-area-inset-bottom)); }
    .handoff-card h2, .handoff-hint { flex: 0 0 auto; }
    .handoff-columns { flex: 1 1 auto; min-height: 0; overflow-y: auto;
      grid-template-columns: minmax(0, 1fr); align-content: start; gap: 12px; }
    .handoff-footer { flex: 0 0 auto; margin-top: 12px; }
    .handoff-code-actions button, .handoff-retry, .pairing-refresh,
    .pairing-item-actions button, .handoff-footer button { min-height: 44px; }
    .handoff-col-status { min-width: 0; }
    .pairing-item-actions button { min-width: 0; }
  }
  @media (prefers-color-scheme: dark) {
    .handoff-warning { background: #3a2a1a; color: #fdba74; }
  }
`;
