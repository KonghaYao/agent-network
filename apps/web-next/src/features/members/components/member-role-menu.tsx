import { Check, ChevronDown, LockKeyhole } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  assignableRoles,
  PROJECT_ROLE_LABELS,
  roleLabel,
} from '@/features/members/lib/member-rules';
import type { ProjectMemberView, ProjectRole } from '@/lib/api/types';

interface MemberRoleMenuProps {
  readonly member: ProjectMemberView;
  readonly actorRole: ProjectRole;
  readonly lastOwner: boolean;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onChange: (member: ProjectMemberView, role: ProjectRole) => void;
}

export function MemberRoleMenu({
  member,
  actorRole,
  lastOwner,
  canManage,
  busy,
  onChange,
}: MemberRoleMenuProps) {
  const options = canManage ? assignableRoles(actorRole, member.role, lastOwner) : [];
  const lockReason = lastOwner
    ? '项目必须保留至少一位所有者，最后一位所有者不能降级。'
    : canManage
      ? '只有项目所有者可以修改所有者或管理员角色。'
      : undefined;

  if (options.length === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        {roleLabel(member.role)}
        {lockReason === undefined ? null : (
          <LockKeyhole className="size-3" aria-label={lockReason} />
        )}
      </span>
    );
  }

  if (options.length === 1) {
    return (
      <Button
        variant="ghost"
        size="sm"
        disabled
        title={lockReason}
        className="h-7 px-2 font-normal text-muted-foreground"
      >
        {roleLabel(member.role)}
        <LockKeyhole className="size-3" aria-hidden="true" />
      </Button>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          aria-label={`修改 ${member.displayName} 的角色`}
          className="h-7 gap-1 px-2 font-normal"
        >
          {roleLabel(member.role)}
          <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>修改角色</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {options.map((role) => (
          <DropdownMenuItem
            key={role}
            disabled={role === member.role}
            onSelect={() => {
              if (role !== member.role) onChange(member, role);
            }}
          >
            {role === member.role ? (
              <Check aria-hidden="true" />
            ) : (
              <span className="size-4" aria-hidden="true" />
            )}
            {PROJECT_ROLE_LABELS[role]}
          </DropdownMenuItem>
        ))}
        {lastOwner ? (
          <>
            <DropdownMenuSeparator />
            <p className="px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
              项目必须保留至少一位所有者。
            </p>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
