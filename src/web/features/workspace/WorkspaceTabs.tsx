import { useEffect, useRef } from 'react';

import type { WorkspaceTab } from '../../hooks/useWorkspacePane';

/**
 * Tab 条随激活面板一起挂载/卸载；切换时旧的焦点按钮已脱离 DOM。
 * 用模块级的一次性意图把焦点交给新面板里的同一个 Tab。
 */
let pendingTabFocus: WorkspaceTab | null = null;

const TAB_META: Record<WorkspaceTab, { label: string; panel: string }> = {
  board: { label: '群看板', panel: 'board-pane' },
  files: { label: '资料库', panel: 'files-pane' },
  members: { label: '成员', panel: 'members-pane' },
};

/**
 * 右栏页内 Tablist。
 *
 * 只由当前激活面板渲染，避免三个隐藏面板产生重复 id/ARIA；未打开过的
 * 面板由 `RoomWorkspace` 放隐藏占位，保证 `aria-controls` 有目标节点。
 */
export function WorkspaceTabs({
  available,
  active,
  onSelect,
}: {
  available: readonly WorkspaceTab[];
  active: WorkspaceTab;
  onSelect: (tab: WorkspaceTab) => void;
}) {
  const refs = useRef<Partial<Record<WorkspaceTab, HTMLButtonElement | null>>>({});

  useEffect(() => {
    if (pendingTabFocus !== active) return;
    pendingTabFocus = null;
    refs.current[active]?.focus({ preventScroll: true });
  }, [active]);

  const selectAt = (index: number) => {
    const tab = available[index];
    if (!tab) return;
    pendingTabFocus = tab;
    onSelect(tab);
    refs.current[tab]?.focus();
  };

  const select = (tab: WorkspaceTab) => {
    if (tab === active) return;
    pendingTabFocus = tab;
    onSelect(tab);
  };

  return (
    <div className="workspace-tabs" role="tablist" aria-label="会话工作区">
      {available.map((tab, index) => {
        const meta = TAB_META[tab];
        const selected = tab === active;
        return (
          <button
            key={tab}
            ref={(node) => {
              refs.current[tab] = node;
            }}
            id={`workspace-tab-${tab}`}
            className="workspace-tab"
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={meta.panel}
            tabIndex={selected ? 0 : -1}
            onClick={() => select(tab)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                selectAt((index + 1) % available.length);
              } else if (event.key === 'ArrowLeft') {
                event.preventDefault();
                selectAt((index - 1 + available.length) % available.length);
              } else if (event.key === 'Home') {
                event.preventDefault();
                selectAt(0);
              } else if (event.key === 'End') {
                event.preventDefault();
                selectAt(available.length - 1);
              }
            }}
          >
            {meta.label}
          </button>
        );
      })}
    </div>
  );
}
