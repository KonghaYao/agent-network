import { useMemo, useState } from 'react';
import { ArrowLeft, Pencil, RotateCw, Search, UsersRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  AnnotationDialog,
  type AnnotationTarget,
} from '@/features/contacts/components/annotation-dialog';
import { ContactTagChips } from '@/features/contacts/components/annotated-person';
import { useContactAnnotations } from '@/features/contacts/hooks/use-annotations';
import { countTagUsage, primaryDisplayName } from '@/features/contacts/lib/annotations';
import { getInitials } from '@/lib/utils/initials';
import type { RoomDetail } from '../api/types';
import { getRoomTitle } from '../api/rooms';
import { InboxButton } from './inbox-button';
import { RoomGovernanceDialog } from './room-governance-dialog';
import { MeetingsButton } from '@/features/meetings/components/meetings-panel';
import type { MeetingDetailView } from '@/features/meetings/api/types';
import { MeetingHeaderActions } from '@/features/meetings/components/meeting-header-actions';

interface ChatHeaderProps {
  readonly room: RoomDetail;
  readonly currentUserId: string;
  readonly onSync: () => void;
  readonly searchOpen: boolean;
  readonly onToggleSearch: () => void;
  readonly onOpenInbox: () => void;
  readonly onExitedRoom?: () => void;
  readonly meeting?: MeetingDetailView;
}

export function ChatHeader({
  room,
  currentUserId,
  onSync,
  searchOpen,
  onToggleSearch,
  onOpenInbox,
  onExitedRoom,
  meeting,
}: ChatHeaderProps) {
  const peer = room.directPeer;
  const peerIds = useMemo(() => (peer === null ? [] : [peer.userId]), [peer]);
  const annotations = useContactAnnotations(peerIds);
  const annotation = peer === null ? undefined : annotations.byUserId.get(peer.userId);
  const [editOpen, setEditOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);

  const fallbackTitle = getRoomTitle(room);
  const title =
    meeting?.title ??
    (peer === null
      ? fallbackTitle
      : primaryDisplayName(peer.displayName, annotation?.remark ?? null));
  const peerTags = annotation?.tags ?? [];
  const tagUsageById = useMemo(() => countTagUsage(annotations.byUserId), [annotations.byUserId]);
  const editTarget: AnnotationTarget | null =
    peer === null ? null : { userId: peer.userId, displayName: peer.displayName, kind: peer.kind };

  return (
    <>
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b bg-background/95 px-2 py-1.5 backdrop-blur-sm sm:px-3">
        {meeting ? null : (
          <Button asChild variant="ghost" size="icon-sm" className="min-[900px]:hidden">
            <Link to="/messages" aria-label="返回会话列表">
              <ArrowLeft />
            </Link>
          </Button>
        )}

        {room.kind === 'group' ? (
          <span className="grid size-9 shrink-0 place-items-center rounded-full border bg-muted text-muted-foreground">
            <UsersRound className="size-4" aria-hidden="true" />
          </span>
        ) : (
          <Avatar className="size-9">
            <AvatarFallback>{getInitials(title)}</AvatarFallback>
          </Avatar>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <h1 className="truncate text-sm leading-5 font-semibold">{title}</h1>
            {meeting ? (
              <Badge variant="muted">{meeting.status === 'active' ? '进行中' : '已归档'}</Badge>
            ) : null}
            {room.kind === 'direct' && peer?.kind === 'agent' ? (
              <Badge variant="muted" className="h-4 px-1.5 text-[9px]">
                Agent
              </Badge>
            ) : null}
            {room.kind === 'direct' ? (
              <ContactTagChips tags={peerTags} limit={2} className="shrink-0" />
            ) : null}
          </div>
          <p className="truncate text-[11px] text-muted-foreground">
            {meeting
              ? `${meeting.participantCount} 位参与者 · ${meeting.createdByName} 发起`
              : room.kind === 'group'
                ? `${String(room.memberCount)} 位成员${room.projectId === null ? '' : ' · 项目群'}`
                : annotation?.remark === null || annotation?.remark === undefined
                  ? '直接消息'
                  : `原名：${peer?.displayName ?? fallbackTitle} · 直接消息`}
          </p>
        </div>

        {meeting ? (
          <>
            <Button asChild variant="ghost" size="sm">
              <Link to={`/messages/${meeting.parentRoomId}`}>
                <ArrowLeft />
                主群
              </Link>
            </Button>
            <MeetingHeaderActions meeting={meeting} />
          </>
        ) : room.kind === 'group' ? (
          <>
            <MeetingsButton parentRoomId={room.id} parentRoomTitle={fallbackTitle} />
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-[11px]"
              onClick={() => {
                setMembersOpen(true);
              }}
              aria-label="群成员与治理"
              title="群成员与治理"
            >
              <UsersRound aria-hidden="true" />
              成员
            </Button>
          </>
        ) : (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => {
              setEditOpen(true);
            }}
            aria-label="编辑备注与标签"
            title="编辑备注与标签"
          >
            <Pencil />
          </Button>
        )}

        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onToggleSearch}
          aria-label="搜索消息"
          aria-pressed={searchOpen}
          title="搜索消息"
          data-testid="open-message-search"
        >
          <Search />
        </Button>

        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onSync}
          aria-label="立即同步消息"
          title="立即同步消息"
        >
          <RotateCw />
        </Button>

        <InboxButton onClick={onOpenInbox} />
      </header>

      <AnnotationDialog
        open={editOpen}
        target={editTarget}
        annotation={annotation}
        annotationPending={annotations.isPending}
        tagUsageById={tagUsageById}
        onOpenChange={setEditOpen}
      />

      {membersOpen ? (
        <RoomGovernanceDialog
          room={room}
          currentUserId={currentUserId}
          open
          onOpenChange={setMembersOpen}
          {...(onExitedRoom === undefined ? {} : { onExited: onExitedRoom })}
        />
      ) : null}
    </>
  );
}
