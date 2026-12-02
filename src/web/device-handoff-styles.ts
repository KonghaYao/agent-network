/**
 * 账号区块、配对/设备交接弹窗、退出与改名弹窗的共享样式。
 *
 * 这些选择器由 React 组件继续使用（`DeviceHandoffDialog`、`AccountMenu`、
 * `LogoutDialog`、`MeRenameDialog`），因此从旧壳中独立出来保留。
 */

/** 追加到应用页样式表；二维码保持白底，暗色模式下仍可扫描。 */
export const DEVICE_HANDOFF_STYLE = `
  /* 账号卡片：身份行、看板行、2×2 入口与底部图标分层排列。
     只消费 --wx-* / Lenso 语义 token，暗色自动跟随。 */
  .account { display: flex; flex-direction: column; gap: 10px;
    box-sizing: border-box; padding: 12px;
    border: 1px solid var(--wx-line); border-radius: 10px;
    background: color-mix(in srgb, var(--wx-text) 3%, var(--wx-panel)); }
  .account-identity { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .account-avatar { flex: 0 0 auto; width: 40px; height: 40px; border-radius: 50%;
    background: var(--lenso-tint); color: var(--lenso-label-on-tint); display: grid; place-items: center;
    font-size: 16px; font-weight: 600; }
  .account-main { flex: 1 1 auto; min-width: 0; }
  .account-name-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .account-name { display: block; flex: 0 1 auto; min-width: 0; font-size: 14px;
    font-weight: 600; line-height: 1.35; color: var(--wx-text);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .account-kind { flex: 0 0 auto; }
  .account-identity-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; }
  /* 手机端「更多」只在 <=760px 出现；桌面仍直接展示完整卡片。 */
  #account .account-more-toggle { flex: 0 0 auto; box-sizing: border-box;
    display: none !important; width: 44px !important; height: 44px !important;
    min-width: 44px !important; min-height: 44px !important;
    padding: 0 !important; border: 0; border-radius: 8px; background: none;
    color: var(--lenso-label-secondary) !important;
    place-items: center; cursor: pointer; }
  .account-more-toggle:hover { background: var(--wx-hover); color: var(--wx-text) !important; }
  .account-more-toggle:active { background: var(--wx-active); }
  .account-more-toggle svg { width: 18px; height: 18px; fill: currentColor; stroke: none; }
  /* 资料行只在手机展开面板内出现；桌面沿用身份行的改名/头像按钮。 */
  .account-profile-actions { display: none; }
  /* Lenso Button 自带 36px 高度与内边距，并用提升特异性的原子类输出；
     账号区 ghost 图标按钮按 #account 压回 32px，触控端再放大到 44px。 */
  #account .account-edit { flex: 0 0 auto; box-sizing: border-box;
    width: 32px !important; height: 32px !important;
    min-width: 32px !important; min-height: 32px !important;
    padding: 0 !important; border: 0; border-radius: 8px; background: none;
    color: var(--lenso-label-secondary) !important;
    display: grid; place-items: center; cursor: pointer; }
  .account-edit:hover { background: var(--wx-hover); color: var(--wx-text) !important; }
  .account-edit:active { background: var(--wx-active); }
  .account-edit[hidden] { display: none; }
  .account-edit svg { width: 16px; height: 16px; fill: none; stroke: currentColor;
    stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  /* 看板独占一行：整行可点，计数徽标贴右，不再与名称争宽度。 */
  #account .focus-entry { display: flex; width: 100%; margin: 0; padding: 0; }
  #account .focus-entry-link { box-sizing: border-box; width: 100%;
    height: auto !important; min-height: 38px !important;
    justify-content: flex-start; gap: 8px; padding: 0 10px !important;
    border: 1px solid var(--wx-line); border-radius: 8px;
    background: var(--wx-panel); color: var(--wx-text);
    font-size: 12px; font-weight: 600; text-align: left; }
  #account .focus-entry-link:hover { background: var(--wx-hover); text-decoration: none; }
  #account .focus-entry-link:active { background: var(--wx-active); }
  #account .focus-entry-link svg { width: 16px; height: 16px; color: var(--wx-muted); }
  #account .focus-entry-link[data-enabled='1'] svg { color: var(--wx-green); }
  #account .focus-entry-count { flex: 0 0 auto; margin-left: auto; min-width: 20px;
    height: 20px; padding: 0 6px; line-height: 20px; border-radius: 999px;
    font-size: 11px; font-weight: 700; }
  /* 四个入口 2×2：图标 + 文字，行高一致；标签最多两行、不裁切。 */
  .account-actions { display: flex; flex-direction: column; gap: 8px;
    width: 100%; min-width: 0; margin-top: 0; }
  .account-actions[hidden] { display: none; }
  .account-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px; min-width: 0; }
  #account .account-actions .account-action {
    box-sizing: border-box; display: flex; align-items: center; gap: 6px;
    justify-content: flex-start !important;
    width: 100% !important; min-width: 0; height: auto !important; min-height: 38px !important;
    padding: 6px 8px !important; border: 1px solid var(--wx-line);
    border-radius: 8px; background: var(--wx-panel);
    color: var(--wx-text) !important; font: inherit; font-size: 12px !important;
    font-weight: 500; line-height: 1.3; text-align: left; white-space: normal;
    cursor: pointer; }
  #account .account-actions .account-action svg { flex: 0 0 auto; width: 16px; height: 16px;
    fill: none; stroke: var(--wx-muted); stroke-width: 1.7;
    stroke-linecap: round; stroke-linejoin: round; }
  #account .account-actions .account-action span { min-width: 0; overflow-wrap: anywhere; }
  #account .account-actions .account-action:hover { background: var(--wx-hover); }
  #account .account-actions .account-action:active { background: var(--wx-active); }
  /* 底部次要操作：分隔线右侧收纳归档与退出。 */
  .account-footer { display: flex; align-items: center; justify-content: flex-end;
    gap: 8px; padding-top: 8px; border-top: 1px solid var(--wx-line); }
  #account .account-actions .account-icon { flex: 0 0 auto; box-sizing: border-box;
    width: 32px !important; height: 32px !important;
    min-width: 32px !important; min-height: 32px !important;
    padding: 0 !important; border: 0; border-radius: 8px; background: none;
    display: grid; place-items: center; cursor: pointer; }
  #account .account-actions .account-icon:hover { background: var(--wx-hover); }
  #account .account-actions .account-icon:active { background: var(--wx-active); }
  #account .account-actions .account-icon-warning { color: var(--lenso-status-warning-text) !important; }
  #account .account-actions .account-icon-warning:hover {
    background: var(--lenso-control-status-warning-soft-fill);
    color: var(--lenso-status-warning-text) !important; }
  #account .account-actions .account-icon-danger { color: var(--wx-danger-text) !important; }
  #account .account-actions .account-icon-danger:hover {
    background: var(--wx-danger-tint); color: var(--wx-danger-strong) !important; }
  .account-icon[hidden] { display: none; }
  .account-icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor;
    stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  /* 配对/未登录态沿用同一套按钮外观，只排两列。 */
  .account-guest-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  #account .account-guest-actions .account-action { justify-content: center !important; }
  .account-guest-actions a.account-action { text-decoration: none; }
  .account-guest-actions a.account-action:hover { text-decoration: none; background: var(--wx-hover); }

  .account :is(.account-edit, .account-more-toggle, .account-action, .account-icon):focus-visible {
    outline: 2px solid var(--wx-green); outline-offset: 2px; }
  /* 触控端保留 44px 命中区；间距沿用 8px，避免误触相邻入口。 */
  @media (pointer: coarse) {
    .account-avatar { width: 44px; height: 44px; font-size: 17px; }
    #account .account-edit { width: 44px !important; height: 44px !important;
      min-width: 44px !important; min-height: 44px !important; }
    #account .focus-entry-link { min-height: 44px !important; }
    #account .account-actions .account-action { min-height: 44px !important; }
    #account .account-actions .account-icon { width: 44px !important; height: 44px !important;
      min-width: 44px !important; min-height: 44px !important; }
  }
  /* 手机端渐进披露：默认只显示身份行与看板行，更多面板按需展开。
     桌面（>760px）不受 data-account-more 影响，始终显示完整卡片。 */
  @media (max-width: 760px) {
    .account { gap: 8px; padding: 10px 12px; }
    .account-avatar { width: 44px; height: 44px; font-size: 17px; }
    #account .account-edit { display: none !important; }
    #account .account-more-toggle { display: grid !important; }
    .account[data-account-more='closed'] .account-actions:not(.account-guest-actions) {
      display: none; }
    .account-profile-actions { display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    #account .focus-entry-link { min-height: 44px !important; }
    #account .account-actions .account-action { min-height: 44px !important; }
    #account .account-actions .account-icon { width: 44px !important; height: 44px !important;
      min-width: 44px !important; min-height: 44px !important; }
  }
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
