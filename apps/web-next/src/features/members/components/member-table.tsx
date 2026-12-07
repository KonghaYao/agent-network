import { Pencil, UserMinus, UserRound, Bot } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  canManageMemberRow,
  canRemoveMember,
  isLastOwner,
  roleLabel,
} from '@/features/members/lib/member-rules';
import { MemberRoleMenu } from '@/features/members/components/member-role-menu';
import { AnnotatedName, ContactTagChips } from '@/features/contacts/components/annotated-person';
import { primaryDisplayName } from '@/features/contacts/lib/annotations';
import type { ContactAnnotationView, ProjectMemberView, ProjectRole } from '@/lib/api/types';
import { formatDate } from '@/lib/utils/format';
import { getInitials } from '@/lib/utils/initials';
import { cn } from '@/lib/utils/cn';

interface MemberTableProps {
  readonly members: readonly ProjectMemberView[];
  readonly actorRole: ProjectRole;
  readonly currentUserId: string | null;
  readonly ownerCount: number;
  readonly canManage: boolean;
  readonly busyUserId: string | null;
  readonly annotations: ReadonlyMap<string, ContactAnnotationView>;
  readonly onRoleChange: (member: ProjectMemberView, role: ProjectRole) => void;
  readonly onRemove: (member: ProjectMemberView) => void;
  readonly onEditAnnotation: (member: ProjectMemberView) => void;
}

function removalReason(
  member: ProjectMemberView,
  actorRole: ProjectRole,
  ownerCount: number,
  currentUserId: string | null,
): string {
  if (member.userId === currentUserId) return '不能移除自己。';
  if (isLastOwner(member, ownerCount)) return '项目必须保留至少一位所有者。';
  if (!canManageMemberRow(actorRole, member.role)) {
    return '只有项目所有者可以移除所有者或管理员。';
  }
  return '移除成员';
}

function MemberIdentity({
  member,
  isCurrent,
  annotation,
  onEdit,
}: {
  readonly member: ProjectMemberView;
  readonly isCurrent: boolean;
  readonly annotation: ContactAnnotationView | undefined;
  readonly onEdit: (() => void) | null;
}) {
  const remark = annotation?.remark ?? null;
  return (
    <span className="flex min-w-0 items-start gap-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground">
        {getInitials(primaryDisplayName(member.displayName, remark))}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <AnnotatedName
            displayName={member.displayName}
            remark={remark}
            className="min-w-0 flex-1"
          />
          {isCurrent ? (
            <Badge variant="secondary" className="h-4 px-1 text-[10px] font-normal">
              你
            </Badge>
          ) : null}
        </span>
        <ContactTagChips tags={annotation?.tags ?? []} />
        <span className="block truncate font-mono text-[10px] text-muted-foreground">
          {member.userId}
        </span>
      </span>
      {onEdit === null ? null : (
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0 text-muted-foreground"
          aria-label={`编辑备注与标签：${member.displayName}`}
          title="编辑备注与标签"
          onClick={onEdit}
        >
          <Pencil className="size-3.5" aria-hidden="true" />
        </Button>
      )}
    </span>
  );
}

function KindBadge({ kind }: { readonly kind: ProjectMemberView['kind'] }) {
  return (
    <Badge variant="outline" className="gap-1 font-normal">
      {kind === 'agent' ? (
        <Bot className="size-3" aria-hidden="true" />
      ) : (
        <UserRound className="size-3" aria-hidden="true" />
      )}
      {kind === 'agent' ? 'Agent' : '人类'}
    </Badge>
  );
}

export function MemberTable({
  members,
  actorRole,
  currentUserId,
  ownerCount,
  canManage,
  busyUserId,
  annotations,
  onRoleChange,
  onRemove,
  onEditAnnotation,
}: MemberTableProps) {
  const renderRemoveButton = (member: ProjectMemberView) => {
    if (!canManage) return null;
    const allowed = canRemoveMember(
      actorRole,
      member.role,
      ownerCount,
      member.userId === currentUserId,
    );
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={!allowed || busyUserId === member.userId}
        title={removalReason(member, actorRole, ownerCount, currentUserId)}
        aria-label={`移除 ${member.displayName}`}
        className="text-muted-foreground hover:text-destructive disabled:opacity-40"
        onClick={() => {
          if (allowed) onRemove(member);
        }}
      >
        <UserMinus aria-hidden="true" />
      </Button>
    );
  };

  return (
    <>
      <div className="@container hidden overflow-x-auto rounded-xl border bg-card shadow-xs md:block">
        <table className="w-full text-sm">
          <caption className="sr-only">项目成员、类型、角色与加入时间</caption>
          <thead>
            <tr className="border-b bg-muted/40 text-left text-[11px] text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-medium">
                成员
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                类型
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                角色
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium @max-[640px]:hidden">
                加入时间
              </th>
              {canManage ? (
                <th scope="col" className="px-4 py-2.5 text-right font-medium">
                  操作
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {members.map((member) => {
              const isCurrent = member.userId === currentUserId;
              return (
                <tr
                  key={member.userId}
                  className={cn('border-b last:border-b-0', isCurrent && 'bg-muted/25')}
                >
                  <td className="max-w-[320px] px-4 py-3">
                    <MemberIdentity
                      member={member}
                      isCurrent={isCurrent}
                      annotation={isCurrent ? undefined : annotations.get(member.userId)}
                      onEdit={
                        isCurrent
                          ? null
                          : () => {
                              onEditAnnotation(member);
                            }
                      }
                    />
                  </td>
                  <td className="px-4 py-3">
                    <KindBadge kind={member.kind} />
                  </td>
                  <td className="px-4 py-3">
                    {canManage ? (
                      <MemberRoleMenu
                        member={member}
                        actorRole={actorRole}
                        lastOwner={isLastOwner(member, ownerCount)}
                        canManage={canManage}
                        busy={busyUserId === member.userId}
                        onChange={onRoleChange}
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {roleLabel(member.role)}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground @max-[640px]:hidden">
                    <time dateTime={member.joinedAt}>{formatDate(member.joinedAt)}</time>
                  </td>
                  {canManage ? (
                    <td className="px-4 py-3">
                      <div className="flex justify-end">{renderRemoveButton(member)}</div>
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-2 md:hidden">
        {members.map((member) => {
          const isCurrent = member.userId === currentUserId;
          return (
            <li
              key={member.userId}
              className={cn('rounded-xl border bg-card p-3 shadow-xs', isCurrent && 'bg-muted/25')}
            >
              <div className="flex items-start justify-between gap-3">
                <MemberIdentity
                  member={member}
                  isCurrent={isCurrent}
                  annotation={isCurrent ? undefined : annotations.get(member.userId)}
                  onEdit={
                    isCurrent
                      ? null
                      : () => {
                          onEditAnnotation(member);
                        }
                  }
                />
                <KindBadge kind={member.kind} />
              </div>
              <div className="mt-3 flex items-center justify-between gap-2 border-t pt-2.5 text-xs text-muted-foreground">
                <span className="flex items-center gap-2">
                  {canManage ? (
                    <MemberRoleMenu
                      member={member}
                      actorRole={actorRole}
                      lastOwner={isLastOwner(member, ownerCount)}
                      canManage={canManage}
                      busy={busyUserId === member.userId}
                      onChange={onRoleChange}
                    />
                  ) : (
                    roleLabel(member.role)
                  )}
                  <span aria-hidden="true">·</span>
                  <time dateTime={member.joinedAt}>{formatDate(member.joinedAt)}</time>
                </span>
                {canManage ? renderRemoveButton(member) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
