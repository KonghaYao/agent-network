import { useMemo, useState } from 'react';
import { Bot, Pencil, ShieldOff, UserMinus, UserRound } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import {
  AnnotationDialog,
  type AnnotationTarget,
} from '@/features/contacts/components/annotation-dialog';
import { AnnotatedName, ContactTagChips } from '@/features/contacts/components/annotated-person';
import { useContactAnnotations } from '@/features/contacts/hooks/use-annotations';
import { countTagUsage, primaryDisplayName } from '@/features/contacts/lib/annotations';
import { getInitials } from '@/lib/utils/initials';
import type { RoomDetail, RoomMember } from '../api/types';
import { roomRoleLabel } from '../lib/inbox-format';

interface GovernanceMembersTabProps {
  readonly room: RoomDetail;
  readonly currentUserId: string;
  readonly busy: string | null;
  readonly onSetRole: (member: RoomMember, role: 'admin' | 'member') => void;
  readonly onRemove: (member: RoomMember) => void;
  readonly onTransfer: (member: RoomMember) => void;
  readonly onLeave: () => void;
  readonly onDissolve: () => void;
}

export function GovernanceMembersTab({
  room,
  currentUserId,
  busy,
  onSetRole,
  onRemove,
  onTransfer,
  onLeave,
  onDissolve,
}: GovernanceMembersTabProps) {
  const [editingTarget, setEditingTarget] = useState<AnnotationTarget | null>(null);
  const memberIds = useMemo(() => room.members.map((member) => member.userId), [room.members]);
  const annotations = useContactAnnotations(memberIds);
  const tagUsageById = useMemo(() => countTagUsage(annotations.byUserId), [annotations.byUserId]);
  const me = room.members.find((member) => member.userId === currentUserId);
  const myRole = me?.role ?? 'member';
  const isGroup = room.kind === 'group';
  const isOwner = isGroup && myRole === 'owner';
  const isManager = isGroup && (isOwner || myRole === 'admin');
  const transferTargets = room.members.filter(
    (member) => member.userId !== currentUserId && member.role !== 'owner',
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-semibold">成员</h3>
          <p className="text-[11px] text-muted-foreground">
            {String(room.members.length)} 人 · 我的角色：{roomRoleLabel(myRole)}
          </p>
        </div>
        <Badge variant="muted" className="h-5 px-1.5 text-[10px] font-normal">
          备注与标签仅自己可见
        </Badge>
      </div>

      <ul className="space-y-1" aria-label="群成员列表">
        {room.members.map((member) => {
          const annotation = annotations.byUserId.get(member.userId);
          const isCurrent = member.userId === currentUserId;
          const displayName = primaryDisplayName(member.displayName, annotation?.remark ?? null);
          const canEditRole = isOwner && !isCurrent && member.role !== 'owner' && busy === null;
          const canRemove = isManager && !isCurrent && member.role !== 'owner' && busy === null;
          const canTransfer = isOwner && !isCurrent && member.role !== 'owner' && busy === null;
          return (
            <li
              key={member.userId}
              className="rounded-lg border bg-card px-2.5 py-2"
              data-testid={`governance-member-${member.userId}`}
            >
              <div className="flex items-center gap-2.5">
                <Avatar className="size-8">
                  <AvatarFallback className="text-[11px]">
                    {getInitials(displayName)}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1">
                    <AnnotatedName
                      displayName={member.displayName}
                      remark={annotation?.remark ?? null}
                      className="min-w-0"
                      nameClassName="text-[13px]"
                    />
                    <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[10px] font-normal">
                      {member.kind === 'agent' ? (
                        <Bot className="size-3" aria-hidden="true" />
                      ) : (
                        <UserRound className="size-3" aria-hidden="true" />
                      )}
                      {member.kind === 'agent' ? 'Agent' : '人类'}
                    </Badge>
                    <Badge variant="secondary" className="h-5 px-1.5 text-[10px] font-normal">
                      {roomRoleLabel(member.role)}
                    </Badge>
                    {isCurrent ? (
                      <Badge variant="muted" className="h-5 px-1.5 text-[10px] font-normal">
                        你
                      </Badge>
                    ) : null}
                  </div>
                  <ContactTagChips tags={annotation?.tags ?? []} emptyText="未打标签" />
                </div>
                {isCurrent ? null : (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`编辑备注与标签：${member.displayName}`}
                    title="编辑备注与标签"
                    onClick={() => {
                      setEditingTarget({
                        userId: member.userId,
                        displayName: member.displayName,
                        kind: member.kind,
                      });
                    }}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                )}
              </div>

              {canEditRole || canRemove || canTransfer ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t pt-1.5">
                  {canEditRole ? (
                    <Select
                      aria-label={`设置 ${member.displayName} 的角色`}
                      className="h-7 w-24 text-[11px]"
                      value={member.role}
                      disabled={busy !== null}
                      onChange={(event) => {
                        onSetRole(member, event.target.value === 'admin' ? 'admin' : 'member');
                      }}
                    >
                      <option value="member">成员</option>
                      <option value="admin">管理员</option>
                    </Select>
                  ) : null}
                  {canTransfer ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      disabled={busy !== null}
                      onClick={() => {
                        onTransfer(member);
                      }}
                      data-testid={`governance-transfer-${member.userId}`}
                    >
                      转让群主
                    </Button>
                  ) : null}
                  {canRemove ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px] text-destructive hover:text-destructive"
                      disabled={busy !== null}
                      onClick={() => {
                        onRemove(member);
                      }}
                      data-testid={`governance-remove-${member.userId}`}
                    >
                      <UserMinus />
                      移除
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
        <div>
          <h3 className="text-[13px] font-semibold">离开与解散</h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {isOwner
              ? '群主离开时会自动转让给管理员或最早加入的成员；群里没有其他成员时需先解散。'
              : '离开后需要重新受邀才能回到这个群聊。'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-8"
            disabled={busy !== null}
            onClick={onLeave}
            data-testid="governance-leave"
          >
            离开群聊
          </Button>
          {isOwner ? (
            <Button
              variant="destructive"
              size="sm"
              className="h-8"
              disabled={busy !== null}
              onClick={onDissolve}
              data-testid="governance-dissolve"
            >
              <ShieldOff />
              解散群聊
            </Button>
          ) : null}
        </div>
        {isOwner && transferTargets.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            群里没有其他成员；离开前请先解散群聊。
          </p>
        ) : null}
      </div>

      <AnnotationDialog
        open={editingTarget !== null}
        target={editingTarget}
        annotation={
          editingTarget === null ? undefined : annotations.byUserId.get(editingTarget.userId)
        }
        annotationPending={annotations.isPending}
        tagUsageById={tagUsageById}
        onOpenChange={(next) => {
          if (!next) setEditingTarget(null);
        }}
      />
    </div>
  );
}
