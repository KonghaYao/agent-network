import type { RefObject } from 'react';

import { Tooltip } from '../../app/lenso-tooltip';
import { Button, Toolbar } from '../../app/lenso-controls';
import { Link } from '../../app/router';
import { AnnouncementPopover } from '../overlays/AnnouncementPopover';
import { RoomMenu, type RoomOverlay } from '../overlays/RoomMenu';
import { useViewIntro } from '../intro/use-view-intro';
import { ActorKindBadge } from '../avatar/ActorKindBadge';
import { AccountMenu } from '../sidebar/AccountMenu';
import type { RoomMember, RoomView } from '../../lib/chat';
import type { GroupColor } from '../../lib/group-colors';
import { groupColorStyle } from '../../lib/group-colors';
import type { WebIdentity } from '../../lib/identity';
import type { RoomPreference } from '../../lib/room-preferences';

export interface ChatHeaderProps {
  headerRef: RefObject<HTMLElement | null>;
  loading: boolean;
  title: string;
  /** 真实 `actors.name`；标题可能显示私有备注，无障碍名称仍用原名。 */
  originalTitle: string | null;
  subtitle: string;
  groupColor: GroupColor | null;
  room: RoomView | null;
  peer: RoomMember | null;
  identity: WebIdentity | null;
  mobile: boolean;
  filesVisible: boolean;
  boardVisible: boolean;
  membersButtonRef: RefObject<HTMLButtonElement | null>;
  roomMenuToggleRef: RefObject<HTMLButtonElement | null>;
  preference: RoomPreference;
  blocked: boolean;
  agentManagement: {
    disabled: boolean;
    canTransfer: boolean;
    canManage: boolean;
  } | null;
  onRenameAgent: () => void;
  onSearch: () => void;
  onOpenMembers: () => void;
  onToggleRoomBoard: () => void;
  onToggleFiles: () => void;
  onTogglePreference: (field: keyof RoomPreference) => void;
  onArchive: () => void;
  onCopyPrompt: () => void;
  onToggleBlock: () => void;
  onDeleteFriend: () => void;
  onToggleAgentDisabled: () => void;
  onReissueToken: () => void;
  onDissolve: () => void;
  onViewMemory: (() => void) | null;
  onOpenOverlay: (overlay: RoomOverlay) => void;
}

/**
 * 聊天头部：保留 legacy DOM id/class 与操作顺序。
 *
 * 从 ChatPage 拆出只做结构收敛；群头部置顶区在 header 之外单独渲染，
 * 避免置顶变化重排标题与操作按钮。
 */
export function ChatHeader({
  headerRef,
  loading,
  title,
  originalTitle,
  subtitle,
  groupColor,
  room,
  peer,
  identity,
  mobile,
  filesVisible,
  boardVisible,
  membersButtonRef,
  roomMenuToggleRef,
  preference,
  blocked,
  agentManagement,
  onRenameAgent,
  onSearch,
  onOpenMembers,
  onToggleRoomBoard,
  onToggleFiles,
  onTogglePreference,
  onArchive,
  onCopyPrompt,
  onToggleBlock,
  onDeleteFriend,
  onToggleAgentDisabled,
  onReissueToken,
  onDissolve,
  onViewMemory,
  onOpenOverlay,
}: ChatHeaderProps) {
  const viewIntro = useViewIntro(peer, () => roomMenuToggleRef.current);
  return (
    <header
      ref={headerRef}
      className={`chat-head${loading ? ' chat-head--loading' : ''}`}
      aria-busy={loading}
    >
      <Link className="back" id="back" to="/" aria-label="返回会话列表">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M15 6l-6 6 6 6" />
        </svg>
      </Link>
      <div className={`chat-id${loading ? ' chat-id--loading' : ''}`}>
        <div className="title-row">
          {groupColor && !loading ? (
            <span
              className="group-color-dot"
              data-group-color={groupColor.index}
              style={groupColorStyle(groupColor)}
              aria-hidden="true"
            />
          ) : null}
          <h2 id="title">
            {room?.kind === 'direct' && viewIntro ? (
              <button
                type="button"
                className="chat-title-link"
                aria-label={`查看 ${originalTitle ?? title} 的资料`}
                title="查看资料"
                onClick={viewIntro}
              >
                {title}
              </button>
            ) : (
              title
            )}
          </h2>
          {room?.kind === 'direct' && peer ? (
            <ActorKindBadge className="chat-title-badge" kind={peer.kind} />
          ) : null}
        </div>
        <p className="muted" id="subtitle" hidden={loading || !subtitle}>
          {subtitle}
        </p>
        {loading ? (
          <>
            <span className="chat-skeleton-line chat-skeleton-line--title" aria-hidden="true" />
            <span
              className="chat-skeleton-line chat-skeleton-line--subtitle"
              aria-hidden="true"
            />
          </>
        ) : null}
      </div>
      {loading ? (
        <div className="chat-head-actions chat-head-actions--skeleton" aria-hidden="true">
          <Toolbar style={{ display: 'contents' }}>
            {['search', 'board', 'files', 'account', 'menu'].map((part) => (
              <span key={part} className={`head-skeleton head-skeleton--${part}`} />
            ))}
          </Toolbar>
        </div>
      ) : room ? (
        <div className="chat-head-actions">
          <Toolbar aria-label="会话操作" style={{ display: 'contents' }}>
            {peer?.kind === 'agent' ? (
              <Button
                className="link-btn"
                variant="borderless"
                size="sm"
                id="rename"
                type="button"
                onClick={onRenameAgent}
              >
                改名
              </Button>
            ) : null}
            <Tooltip
              as={Button}
              className="link-btn"
              variant="borderless"
              size="sm"
              id="message-search-button"
              type="button"
              aria-label="搜索聊天记录"
              hint="搜索聊天记录"
              onClick={onSearch}
            >
              搜索
            </Tooltip>
            {room.kind === 'group' ? (
              <Button
                ref={membersButtonRef}
                className="link-btn"
                variant="borderless"
                size="sm"
                id="members-button"
                type="button"
                onClick={onOpenMembers}
              >
                群成员
              </Button>
            ) : null}
            {room.kind === 'group' ? <Tooltip
              as={Button}
              className={`board-toggle${boardVisible ? ' active' : ''}`}
              variant="borderless"
              size="sm"
              id="board-toggle"
              type="button"
              aria-controls="board-pane"
              aria-expanded={boardVisible}
              aria-label="打开群看板"
              hint="群看板"
              onClick={onToggleRoomBoard}
            >
              <span>群看板</span>
            </Tooltip> : null}
            <Button
              className={`files-toggle${filesVisible ? ' active' : ''}`}
              variant="borderless"
              size="sm"
              id="files-toggle"
              type="button"
              aria-controls="files-pane"
              aria-expanded={filesVisible}
              onClick={onToggleFiles}
            >
              文件
            </Button>
            {/* 桌面账号区在侧栏；移动端侧栏隐藏，才在聊天头部提供入口。 */}
            {identity && mobile ? <AccountMenu me={identity} /> : null}
            {room.announcement ? (
              <AnnouncementPopover
                roomId={room.room_id}
                announcement={room.announcement}
                canEdit={!room.read_only && room.capabilities?.manage_announcement === true}
                onEdit={() => onOpenOverlay('announcement')}
              />
            ) : null}
            <RoomMenu
              toggleRef={roomMenuToggleRef}
              room={room}
              peerName={peer?.name ?? null}
              peerKind={peer?.kind ?? null}
              preference={preference}
              blocked={blocked}
              agent={
                peer?.kind === 'agent'
                  ? {
                      canManage: agentManagement?.canManage === true,
                      disabled: agentManagement?.disabled === true,
                      canTransfer: agentManagement?.canTransfer === true,
                      canArchive: agentManagement?.canManage === true,
                    }
                  : null
              }
              onOpen={onOpenOverlay}
              onViewMemory={onViewMemory}
              onViewIntro={viewIntro}
              onTogglePreference={onTogglePreference}
              onArchive={onArchive}
              onCopyPrompt={onCopyPrompt}
              onToggleBlock={onToggleBlock}
              onDeleteFriend={onDeleteFriend}
              onToggleAgentDisabled={onToggleAgentDisabled}
              onReissueToken={onReissueToken}
              onDissolve={onDissolve}
            />
          </Toolbar>
        </div>
      ) : null}
    </header>
  );
}
