import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LoaderCircle, RotateCcw, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { MemberPicker } from '@/features/members/components/member-picker';
import { directoryCandidatesQueryOptions } from '@/features/members/api/directory';
import { formatAbsoluteTime } from '@/lib/utils/format';
import type { RoomInvitation } from '../api/types';
import { invitationRoleLabel } from '../lib/inbox-format';
import { useRoomInvitations } from '../hooks/use-governance';

interface GovernanceInvitesTabProps {
  readonly roomId: string;
  readonly currentUserId: string;
  readonly memberIds: readonly string[];
  readonly enabled: boolean;
  readonly inviteBusy: boolean;
  readonly onInvite: (
    inviteeIds: readonly string[],
    role: 'admin' | 'member',
  ) => Promise<{ succeeded: number; failed: number }>;
  readonly onCancelInvitation: (invitation: RoomInvitation) => Promise<void>;
}

export function GovernanceInvitesTab({
  roomId,
  currentUserId,
  memberIds,
  enabled,
  inviteBusy,
  onInvite,
  onCancelInvitation,
}: GovernanceInvitesTabProps) {
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [role, setRole] = useState<'admin' | 'member'>('member');
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const directory = useQuery({ ...directoryCandidatesQueryOptions, enabled });
  const invitations = useRoomInvitations(roomId, enabled);
  const candidates = directory.data?.candidates ?? [];
  const excludeIds = [currentUserId, ...memberIds];

  const submit = async () => {
    if (selectedIds.length === 0 || inviteBusy) return;
    const result = await onInvite(selectedIds, role);
    if (result.failed === 0) setSelectedIds([]);
  };

  return (
    <div className="space-y-4">
      <section aria-labelledby="governance-invite-title" className="space-y-2">
        <div>
          <h3 id="governance-invite-title" className="text-[13px] font-semibold">
            邀请成员
          </h3>
          <p className="text-[11px] text-muted-foreground">
            对方接受后才会加入；项目群只能邀请项目成员。
            {directory.data?.fallback === true ? ' 目录不可用，已回退到联系人。' : ''}
          </p>
        </div>

        <MemberPicker
          idPrefix="room-invite"
          label="选择联系人"
          candidates={candidates}
          selectedIds={selectedIds}
          onChange={setSelectedIds}
          excludeIds={excludeIds}
          disabled={inviteBusy}
          emptyText={
            directory.isPending ? '正在读取联系人与目录…' : '没有可邀请的联系人，可粘贴用户 ID'
          }
        />

        <div className="flex flex-wrap items-end gap-2">
          <label
            htmlFor="room-invite-role"
            className="flex flex-col gap-1 text-[11px] text-muted-foreground"
          >
            邀请角色
            <Select
              id="room-invite-role"
              value={role}
              className="h-8 w-32 text-[11px]"
              disabled={inviteBusy}
              onChange={(event) => {
                setRole(event.target.value === 'admin' ? 'admin' : 'member');
              }}
            >
              <option value="member">成员</option>
              <option value="admin">管理员</option>
            </Select>
          </label>
          <Button
            size="sm"
            className="h-8"
            disabled={selectedIds.length === 0 || inviteBusy}
            onClick={() => void submit()}
            data-testid="governance-invite-submit"
          >
            {inviteBusy ? <LoaderCircle className="animate-spin" /> : <UserPlus />}
            {inviteBusy ? '正在邀请…' : `发送邀请（${String(selectedIds.length)}）`}
          </Button>
        </div>
      </section>

      <section aria-labelledby="governance-pending-title" className="space-y-2 border-t pt-3">
        <div className="flex items-center justify-between">
          <h3 id="governance-pending-title" className="text-[13px] font-semibold">
            待处理邀请
          </h3>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-[11px]"
            onClick={() => void invitations.refetch()}
            disabled={invitations.isFetching}
          >
            <RotateCcw className={invitations.isFetching ? 'animate-spin' : ''} />
            刷新
          </Button>
        </div>

        {invitations.isPending ? (
          <div className="space-y-1.5" aria-busy="true">
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
          </div>
        ) : invitations.isError ? (
          <p className="py-4 text-center text-xs text-destructive" role="alert">
            邀请列表加载失败，请重试。
          </p>
        ) : (invitations.data ?? []).length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-center text-[11px] text-muted-foreground">
            没有待处理的群邀请。
          </p>
        ) : (
          <ul className="space-y-1.5" aria-label="待处理群邀请">
            {(invitations.data ?? []).map((invitation) => {
              const cancelling = cancellingId === invitation.id;
              return (
                <li
                  key={invitation.id}
                  className="flex items-center gap-2 rounded-lg border bg-card px-2.5 py-2"
                  data-testid={`governance-invitation-${invitation.id}`}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12px] font-medium">
                      {invitation.inviteeDisplayName}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      {invitationRoleLabel(invitation.role)} · 邀请于{' '}
                      {formatAbsoluteTime(invitation.createdAt)}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-[11px]"
                    disabled={cancelling}
                    onClick={() => {
                      setCancellingId(invitation.id);
                      void onCancelInvitation(invitation).finally(() => {
                        setCancellingId(null);
                      });
                    }}
                    data-testid={`cancel-invitation-${invitation.id}`}
                  >
                    {cancelling ? <LoaderCircle className="animate-spin" /> : null}
                    取消邀请
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
