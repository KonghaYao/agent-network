import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { RoomFileItem } from '../lib/files-ui';
import type { RoomFilesFilter } from './useRoomFiles';

export type WorkspaceTab = 'board' | 'files' | 'members';

export const WORKSPACE_PANE_KEY = 'agent-network-workspace-pane-v1';
export const LEGACY_FILES_OPEN_KEY = 'agent-network-files-open';
export const LEGACY_BOARD_OPEN_KEY = 'agent-network-board-open';

const EMPTY_FILTER: RoomFilesFilter = { query: '', kind: 'all' };

interface PanePreference {
  open: boolean;
  tab: WorkspaceTab;
}

function isWorkspaceTab(value: unknown): value is WorkspaceTab {
  return value === 'board' || value === 'files' || value === 'members';
}

/**
 * 读取右栏偏好：新键优先，旧键只用于迁移。
 *
 * 旧版默认 `files-open !== '0'` 即打开文件栏；保持这一默认，首次进入
 * 桌面会话仍是资料库打开，而不是凭空出现的空右栏。
 */
export function readWorkspacePanePreference(): PanePreference {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(WORKSPACE_PANE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { open?: unknown; tab?: unknown } | null;
        if (parsed && typeof parsed === 'object' && isWorkspaceTab(parsed.tab)) {
          return { open: parsed.open === false ? false : true, tab: parsed.tab };
        }
      }
      if (localStorage.getItem(LEGACY_BOARD_OPEN_KEY) === '1') {
        return { open: true, tab: 'board' };
      }
      if (localStorage.getItem(LEGACY_FILES_OPEN_KEY) !== '0') {
        return { open: true, tab: 'files' };
      }
    } catch {
      // 损坏的新键按旧键/默认值继续。
    }
  }
  return { open: false, tab: 'files' };
}

/**
 * 写入新键并双写旧键，保证回滚到上一版后文件/看板的打开状态不丢。
 *
 * members 激活时两个旧键都写 0：旧版没有成员栏，显示“无右栏”比显示
 * 一个与用户预期不符的文件栏安全。
 */
export function writeWorkspacePanePreference({ open, tab }: PanePreference): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(WORKSPACE_PANE_KEY, JSON.stringify({ open, tab }));
  } catch {
    // 隐私模式只影响偏好记忆。
  }
  const files = open && tab === 'files' ? '1' : '0';
  const board = open && tab === 'board' ? '1' : '0';
  try {
    localStorage.setItem(LEGACY_FILES_OPEN_KEY, files);
    localStorage.setItem(LEGACY_BOARD_OPEN_KEY, board);
  } catch {
    // 旧键只用于回滚兼容。
  }
}

/** 可用 Tab 集合：direct 只有资料库；group 三栏；房间未知时为空。 */
export function availableWorkspaceTabs(kind: 'direct' | 'group' | null): WorkspaceTab[] {
  if (kind === 'group') return ['board', 'files', 'members'];
  if (kind === 'direct') return ['files'];
  return [];
}

/**
 * 右栏的桌面打开状态与窄屏 overlay 分开保存。
 *
 * 桌面 `open/tab` 跨会话保留；平板/手机使用 `overlayTab`，默认 null，
 * 避免一进聊天就弹出全屏文件页。断点变化或切房时清空 overlay。
 */
export function useWorkspacePane({
  roomId,
  roomKind,
  ready,
  desktop,
}: {
  roomId: string;
  roomKind: 'direct' | 'group' | null;
  ready: boolean;
  desktop: boolean;
}) {
  const [preference, setPreference] = useState<PanePreference>(() =>
    readWorkspacePanePreference(),
  );
  const preferenceRef = useRef(preference);
  preferenceRef.current = preference;
  const [overlayTab, setOverlayTab] = useState<WorkspaceTab | null>(null);
  const [panePreviewFile, setPanePreviewFile] = useState<RoomFileItem | null>(null);
  const [filesFilter, setFilesFilter] = useState<RoomFilesFilter>(EMPTY_FILTER);
  const [mountedTabs, setMountedTabs] = useState<Record<WorkspaceTab, boolean>>({
    board: false,
    files: false,
    members: false,
  });

  const available = useMemo(() => availableWorkspaceTabs(roomKind), [roomKind]);
  // 房间尚未加载时保留用户上次的 Tab，避免“看板偏好”首帧闪成资料库骨架。
  const preferenceTab: WorkspaceTab =
    available.length === 0 || available.includes(preference.tab) ? preference.tab : 'files';
  const requested = desktop ? preference.open : overlayTab !== null;
  const activeTab: WorkspaceTab = desktop
    ? preferenceTab
    : overlayTab && available.includes(overlayTab)
      ? overlayTab
      : 'files';
  const visible = ready && requested && available.length > 0;

  const commit = useCallback((next: PanePreference) => {
    preferenceRef.current = next;
    setPreference(next);
    writeWorkspacePanePreference(next);
  }, []);

  // 切房重置 overlay 与内联预览；桌面打开状态是应用级偏好，跨房保留。
  useEffect(() => {
    setOverlayTab(null);
    setPanePreviewFile(null);
    setFilesFilter(EMPTY_FILTER);
  }, [roomId]);

  // 断点升到桌面后不再沿用窄屏 overlay；桌面自有打开状态。
  useEffect(() => {
    if (desktop) setOverlayTab(null);
  }, [desktop]);

  // 首次激活后保持挂载：切 Tab 不卸载上传、内联预览与滚动位置。
  useEffect(() => {
    if (!requested) return;
    setMountedTabs((current) =>
      current[activeTab] ? current : { ...current, [activeTab]: true },
    );
  }, [activeTab, requested]);

  const openTab = useCallback(
    (tab: WorkspaceTab) => {
      if (!available.includes(tab)) return;
      if (desktop) commit({ open: true, tab });
      else setOverlayTab(tab);
    },
    [available, commit, desktop],
  );

  const toggleTab = useCallback(
    (tab: WorkspaceTab) => {
      if (!available.includes(tab)) return;
      if (desktop) {
        const current = preferenceRef.current;
        const currentTab = available.includes(current.tab) ? current.tab : 'files';
        commit(
          current.open && currentTab === tab
            ? { open: false, tab: currentTab }
            : { open: true, tab },
        );
        return;
      }
      setOverlayTab((current) => (current === tab ? null : tab));
    },
    [available, commit, desktop],
  );

  const close = useCallback(() => {
    if (desktop) {
      const current = preferenceRef.current;
      const currentTab = available.includes(current.tab) ? current.tab : 'files';
      commit({ open: false, tab: currentTab });
    } else {
      setOverlayTab(null);
    }
  }, [available, commit, desktop]);

  const closeOverlay = useCallback(() => setOverlayTab(null), []);

  const reset = useCallback(() => {
    setOverlayTab(null);
    setPanePreviewFile(null);
    setFilesFilter(EMPTY_FILTER);
  }, []);

  const clearPanePreview = useCallback(() => setPanePreviewFile(null), []);

  return {
    available,
    activeTab,
    requested,
    visible,
    overlayTab,
    mountedTabs,
    filesVisible: visible && activeTab === 'files',
    boardVisible: visible && activeTab === 'board',
    membersVisible: visible && activeTab === 'members',
    // 用户是否仍希望文件栏打开；断点只改变呈现方式，不改变这个意图。
    filesIntentOpen:
      activeTab === 'files' &&
      (desktop
        ? preference.open
        : overlayTab === 'files' || (overlayTab === null && preference.open)),
    panePreviewFile,
    setPanePreviewFile,
    clearPanePreview,
    filesFilter,
    setFilesFilter,
    openTab,
    toggleTab,
    close,
    closeOverlay,
    reset,
  };
}
