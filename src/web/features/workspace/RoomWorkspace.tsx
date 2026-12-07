import { Suspense, lazy, type ReactNode } from 'react';

import type { RoomBoardPerson } from '../../../contracts/room-board';
import type { useWorkspacePane } from '../../hooks/useWorkspacePane';
import { useRoomBoard } from '../../hooks/useRoomBoard';
import { useRoomFiles } from '../../hooks/useRoomFiles';
import type { RoomMember, RoomView } from '../../lib/chat';
import type { RoomFileItem } from '../../lib/files-ui';
import type { WebIdentity } from '../../lib/identity';
import { FilesPaneFallback } from '../panels/FilesPaneFallback';
import { MembersPane } from './MembersPane';
import { WorkspaceTabs } from './WorkspaceTabs';

const FilesPane = lazy(() =>
  import('../panels/FilesPane').then((module) => ({ default: module.FilesPane })),
);
const RoomBoardPane = lazy(() =>
  import('../panels/RoomBoardPane').then((module) => ({ default: module.RoomBoardPane })),
);

/** 群看板 chunk 到达前的同宽占位；保留 Tab 条，避免右栏闪空。 */
function BoardPaneFallback({ tabs }: { tabs?: ReactNode }) {
  return (
    <aside id="board-pane" className="board-pane" aria-label="群看板" aria-busy="true">
      {tabs}
      <header className="board-toolbar">
        <h2 id="board-title">群看板</h2>
      </header>
      <div className="board-content">
        <p role="status">正在读取群看板…</p>
      </div>
    </aside>
  );
}

interface RoomWorkspaceProps {
  roomId: string;
  token: string;
  ready: boolean;
  failed: boolean;
  room: RoomView | null;
  identity: WebIdentity | null;
  members: readonly RoomMember[];
  desktop: boolean;
  tablet: boolean;
  pane: ReturnType<typeof useWorkspacePane>;
  onOpenFile: (item: RoomFileItem) => void;
  onQuotePerson: (person: RoomBoardPerson) => void;
  onManageMembers: () => void;
}

/**
 * 右侧逻辑第三窗格：群看板 / 资料库 / 成员三选一。
 *
 * 不包 wrapper，三个 `aside` 仍是 `main` 的直接子元素，保留既有
 * `:has(> .files-pane)` / `:has(#board-pane)` 选择器与全部测试 id。
 * 只由当前激活面板渲染 Tab 条；首次打开后面板保持挂载，切换只改
 * `hidden`，上传、内联预览与滚动不丢。
 */
export function RoomWorkspace({
  roomId,
  token,
  ready,
  failed,
  room,
  identity,
  members,
  desktop,
  tablet,
  pane,
  onOpenFile,
  onQuotePerson,
  onManageMembers,
}: RoomWorkspaceProps) {
  const files = useRoomFiles(roomId, token, pane.filesVisible, pane.filesFilter);
  const board = useRoomBoard(
    roomId,
    token,
    pane.boardVisible,
    room?.head_seq,
    identity?.actor_id ?? undefined,
  );

  if (!pane.requested || failed) return null;

  const active = pane.activeTab;
  const tabs = (
    <WorkspaceTabs available={pane.available} active={active} onSelect={pane.openTab} />
  );
  const activeTabs = (tab: typeof active) => (active === tab ? tabs : undefined);
  const canBoard = pane.available.includes('board');
  const canMembers = pane.available.includes('members');
  const filesMounted = pane.mountedTabs.files || active === 'files';
  const boardMounted = canBoard && (pane.mountedTabs.board || active === 'board');
  const membersMounted = canMembers && (pane.mountedTabs.members || active === 'members');

  return (
    <>
      {filesMounted ? (
        ready ? (
          <Suspense fallback={<FilesPaneFallback tabs={activeTabs('files')} />}>
            <FilesPane
              roomId={roomId}
              token={token}
              readOnly={room?.read_only === true}
              open={pane.filesVisible}
              onClose={() => {
                pane.close();
                // 文件栏没有独立的关闭还焦 effect；关闭后回到头部入口。
                requestAnimationFrame(() => document.getElementById('files-toggle')?.focus());
              }}
              preview={desktop ? pane.panePreviewFile : null}
              onOpenPreview={onOpenFile}
              onBack={pane.clearPanePreview}
              files={files}
              filter={pane.filesFilter}
              onFilterChange={pane.setFilesFilter}
              tabs={activeTabs('files')}
            />
          </Suspense>
        ) : (
          <FilesPaneFallback tabs={activeTabs('files')} />
        )
      ) : (
        <aside id="files-pane" className="files-pane" aria-label="房间文件" hidden />
      )}

      {canBoard ? (
        boardMounted && ready ? (
          <Suspense fallback={<BoardPaneFallback tabs={activeTabs('board')} />}>
            <RoomBoardPane
              open={pane.boardVisible}
              onClose={pane.close}
              board={board}
              onQuotePerson={onQuotePerson}
              tabs={activeTabs('board')}
            />
          </Suspense>
        ) : (
          <aside id="board-pane" className="board-pane" aria-label="群看板" hidden />
        )
      ) : null}

      {canMembers ? (
        membersMounted && ready && room ? (
          <MembersPane
            open={pane.membersVisible}
            room={room}
            members={members}
            identityId={identity?.actor_id ?? null}
            tabs={activeTabs('members')}
            onClose={pane.close}
            onManage={onManageMembers}
          />
        ) : (
          <aside id="members-pane" className="members-pane" aria-label="群成员" hidden />
        )
      ) : null}

      <div
        className="files-backdrop"
        id="files-backdrop"
        hidden={!tablet || !pane.filesVisible}
        onClick={pane.closeOverlay}
      />
      <div
        className="board-backdrop"
        id="board-backdrop"
        hidden={!tablet || !pane.boardVisible}
        onClick={pane.closeOverlay}
      />
      <div
        className="members-backdrop"
        id="members-backdrop"
        hidden={!tablet || !pane.membersVisible}
        onClick={pane.closeOverlay}
      />
    </>
  );
}
