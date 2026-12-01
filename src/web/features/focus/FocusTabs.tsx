/**
 * 看板范围切换：桌面放在标题右上角，手机放在标题与副标题下方。
 *
 * 同一时刻只渲染一个 tablist，避免媒体查询隐藏后仍留下重复的 ARIA 节点。
 */

import type { FocusTab } from './focus-types';

export function FocusTabs({
  tab,
  currentCount,
  archivedCount,
  variant,
  onChange,
}: {
  tab: FocusTab;
  currentCount: number | undefined;
  archivedCount: number | undefined;
  variant: 'header' | 'body';
  onChange: (tab: FocusTab) => void;
}) {
  return (
    <div
      className={`focus-tabs focus-tabs--${variant}`}
      role="tablist"
      aria-label="看板范围"
      data-placement={variant}
    >
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'current'}
        className={tab === 'current' ? 'is-active' : undefined}
        onClick={() => onChange('current')}
      >
        当前事项 <b>{currentCount ?? 0}</b>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'archived'}
        className={tab === 'archived' ? 'is-active' : undefined}
        onClick={() => onChange('archived')}
      >
        已归档 <b>{archivedCount ?? 0}</b>
      </button>
    </div>
  );
}
