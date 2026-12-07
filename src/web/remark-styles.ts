/**
 * 私有备注/标签与通讯录样式。
 *
 * 单独文件避免继续膨胀 `chat-styles.ts`（STD-SIZE-001）；颜色沿用应用页
 * 的 `--wx-*` 变量，自动跟随亮/暗主题。
 */
export const REMARK_STYLE = `
  .remark-dialog { max-width: min(520px, calc(100vw - 32px)); }
  .remark-dialog-body { display: flex; flex-direction: column; gap: 14px; }
  .remark-dialog-target { margin: 0; font-weight: 600; color: var(--wx-text); }
  .remark-original { font-weight: 400; color: var(--wx-muted); }
  .remark-dialog-hint { margin: 0; font-size: 12px; color: var(--wx-muted); }
  .remark-field-label { display: block; font-size: 12px; color: var(--wx-muted); margin-bottom: 6px; }
  .field-hint { margin: 4px 0 0; font-size: 12px; color: var(--wx-muted); }
  .remark-tag-options { display: flex; flex-wrap: wrap; gap: 8px 14px; }
  .remark-tag-option { display: inline-flex; align-items: center; gap: 6px;
    min-height: 32px; padding: 0 8px; border-radius: 6px;
    background: var(--wx-search); color: var(--wx-text); font-size: 13px; }
  .remark-empty-hint { margin: 0 0 8px; font-size: 12px; color: var(--wx-muted); }
  .remark-new-tag-row { display: flex; gap: 8px; margin-top: 10px; align-items: center; }
  .remark-new-tag-row input { flex: 1 1 auto; min-width: 0; }
  .remark-chips { display: inline-flex; flex-wrap: wrap; gap: 4px 6px; margin-top: 4px; }
  .remark-chip { display: inline-flex; align-items: center; gap: 4px;
    padding: 2px 8px; border-radius: 999px; font-size: 12px;
    color: var(--wx-text); background: var(--wx-active); }
  .remark-chip.small { padding: 1px 7px; font-size: 11px; }
  .remark-chip-remove { border: 0 !important; background: transparent !important;
    padding: 0 2px !important; height: auto !important; min-height: 0 !important;
    line-height: 1; color: var(--wx-muted); }
  .member-roster-original { display: block; font-size: 11px; color: var(--wx-muted); }
  .member-remark-chips { margin-top: 2px; }
  .member-remark-action { white-space: nowrap; }
  .members-card .member-roster-item .member-action.member-remark-action {
    width: 44px !important; min-width: 44px !important; }
  .contacts-directory-card { width: min(620px, calc(100vw - 24px)); }
  .contacts-directory-body { display: flex; flex-direction: column; gap: 12px; min-height: 240px; }
  .contacts-directory-toolbar { display: flex; flex-direction: column; gap: 10px; }
  .contacts-directory-tags { display: flex; flex-wrap: wrap; gap: 6px; }
  .contacts-directory-tag-wrap { display: inline-flex; align-items: center;
    border-radius: 999px; background: var(--wx-search); }
  .contacts-directory-tag { display: inline-flex; align-items: center; gap: 4px;
    border-radius: 999px !important; padding: 4px 4px 4px 10px !important;
    font-size: 12px !important; background: transparent !important;
    color: var(--wx-text) !important; }
  .contacts-directory-tag.active { background: var(--wx-green) !important;
    color: var(--lenso-label-on-tint) !important; border-color: transparent !important; }
  .contacts-directory-tag-delete { display: inline-flex; align-items: center;
    justify-content: center; width: 22px !important; height: 22px !important;
    min-width: 22px !important; min-height: 22px !important; padding: 0 !important;
    margin-right: 2px; border: 0 !important; border-radius: 999px !important;
    background: transparent !important; color: var(--wx-muted) !important;
    font-size: 14px !important; line-height: 1; }
  .contacts-directory-tag-delete:hover:not(:disabled) {
    background: var(--wx-hover) !important; color: var(--wx-danger-text) !important; }
  .contacts-directory-count { font-size: 10px; opacity: .7; }
  .contacts-directory-list { list-style: none; margin: 0; padding: 0;
    display: flex; flex-direction: column; gap: 2px; max-height: min(56dvh, 460px);
    overflow-y: auto; }
  .contacts-directory-item { display: flex; align-items: center; gap: 10px;
    min-height: 56px; padding: 6px 8px; border-radius: 6px; }
  .contacts-directory-item:hover { background: var(--wx-hover); }
  .contacts-directory-avatar { width: 40px; height: 40px; flex: 0 0 40px; }
  .contacts-directory-main { display: flex; flex-direction: column; min-width: 0;
    flex: 1 1 auto; gap: 1px; }
  .contacts-directory-name { font-size: 14px; color: var(--wx-text);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .contacts-directory-original { font-size: 11px; color: var(--wx-muted);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .contacts-directory-edit { flex: 0 0 auto; min-height: 32px !important;
    height: 32px !important; padding: 0 12px !important; font-size: 12px !important; }
  .contacts-directory-empty { margin: 8px 0; font-size: 13px; color: var(--wx-muted); }
  @media (max-width: 759px) {
    .remark-dialog { max-width: calc(100vw - 16px); }
    .contacts-directory-card { width: calc(100vw - 16px); }
    .contacts-directory-item { min-height: 64px; }
    .contacts-directory-edit { min-height: 44px !important; height: 44px !important; }
    .contacts-directory-tag { padding: 6px 4px 6px 12px !important; }
    .contacts-directory-tag-delete { width: 30px !important; height: 30px !important;
      min-width: 30px !important; min-height: 30px !important; }
    .remark-tag-option { min-height: 44px; }
    .remark-chip-remove { min-width: 28px; min-height: 28px !important; }
  }
  @media (prefers-color-scheme: dark) {
    .remark-tag-option { background: var(--wx-active) !important; }
    .contacts-directory-tag-wrap { background: var(--wx-active); }
    .contacts-directory-item:hover { background: var(--wx-hover); }
  }
`;
