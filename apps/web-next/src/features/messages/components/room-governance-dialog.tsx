import { useMemo, useState } from 'react';
import { LoaderCircle, ShieldCheck, UserPlus, UsersRound } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  approveJoinRequest,
  cancelRoomInvitation,
  dissolveRoom,
  inviteRoomMember,
  rejectJoinRequest,
  removeRoomMember,
  setRoomAnnouncement,
  setRoomMemberRole,
  setRoomPolicies,
  transferRoomOwnership,
  type RoomPolicyPatch,
} from '../api/governance';
import { leaveRoom } from '../api/rooms';
import type {
  RoomDetail,
  RoomInvitation,
  RoomJoinRequest,
  RoomMember,
  RoomPolicies,
} from '../api/types';
import { describeGovernanceError } from '../lib/governance-errors';
import { roomRoleLabel } from '../lib/inbox-format';
import { useGovernanceActions, useJoinRequests, useRoomInvitations } from '../hooks/use-governance';
import { GovernanceAnnouncementTab } from './governance-announcement-tab';
import { GovernanceInvitesTab } from './governance-invites-tab';
import { GovernanceMembersTab } from './governance-members-tab';
import { GovernancePolicyTab } from './governance-policy-tab';
import { GovernanceRequestsTab } from './governance-requests-tab';
import { GovernanceConfirmDialog } from './governance-confirm-dialog';

type GovernanceTab = 'members' | 'invitations' | 'join-requests' | 'policy' | 'announcement';
type ConfirmState =
  | { readonly kind: 'remove'; readonly member: RoomMember }
  | { readonly kind: 'leave' }
  | { readonly kind: 'dissolve' }
  | { readonly kind: 'transfer'; readonly member: RoomMember };

interface RoomGovernanceDialogProps {
  readonly room: RoomDetail;
  readonly currentUserId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onExited?: () => void;
}

export function RoomGovernanceDialog({
  room,
  currentUserId,
  open,
  onOpenChange,
  onExited,
}: RoomGovernanceDialogProps) {
  const [tab, setTab] = useState<GovernanceTab>('members');
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const { busy, run, refresh } = useGovernanceActions(room.id);

  const me = room.members.find((member) => member.userId === currentUserId);
  const myRole = me?.role ?? 'member';
  const isGroup = room.kind === 'group';
  const isOwner = myRole === 'owner';
  const isManager = isGroup && (isOwner || myRole === 'admin');

  const invitations = useRoomInvitations(room.id, open && isManager);
  const joinRequests = useJoinRequests(room.id, open && isManager);

  const tabs = useMemo(
    () =>
      isManager
        ? ([
            { id: 'members', label: '成员' },
            { id: 'invitations', label: `邀请（${String(invitations.data?.length ?? 0)}）` },
            { id: 'join-requests', label: `申请（${String(joinRequests.data?.length ?? 0)}）` },
            { id: 'announcement', label: '公告' },
            ...(isOwner ? ([{ id: 'policy', label: '策略' }] as const) : []),
          ] as const)
        : ([{ id: 'members', label: '成员' }] as const),
    [invitations.data?.length, isManager, isOwner, joinRequests.data?.length],
  );

  const handleSetRole = (member: RoomMember, role: 'admin' | 'member') => {
    if (member.role === role) return;
    void run(
      `role:${member.userId}`,
      () => setRoomMemberRole(room.id, member.userId, role, member.roleRevision),
      `已将 ${member.displayName} 设为${roomRoleLabel(role)}`,
    );
  };

  const handleSavePolicy = async (next: RoomPolicies): Promise<boolean> => {
    const patch: RoomPolicyPatch = { expectedPolicyRevision: room.policyRevision };
    const changed: RoomPolicyPatch = { ...patch };
    if (next.memberMessage !== room.policies.memberMessage) {
      Object.assign(changed, { memberMessage: next.memberMessage });
    }
    if (next.memberInvite !== room.policies.memberInvite) {
      Object.assign(changed, { memberInvite: next.memberInvite });
    }
    if (next.memberHistory !== room.policies.memberHistory) {
      Object.assign(changed, { memberHistory: next.memberHistory });
    }
    if (next.memberJoin !== room.policies.memberJoin) {
      Object.assign(changed, { memberJoin: next.memberJoin });
    }
    if (next.memberProfile !== room.policies.memberProfile) {
      Object.assign(changed, { memberProfile: next.memberProfile });
    }
    if (next.memberMentionAll !== room.policies.memberMentionAll) {
      Object.assign(changed, { memberMentionAll: next.memberMentionAll });
    }
    return run('policy:save', () => setRoomPolicies(room.id, changed), '群策略已更新');
  };

  const handleSaveAnnouncement = async (body: string): Promise<boolean> =>
    run(
      'announcement:save',
      () => setRoomAnnouncement(room.id, body, room.announcement.revision),
      body.length === 0 ? '群公告已清除' : '群公告已更新',
    );

  const handleInvite = async (
    inviteeIds: readonly string[],
    role: 'admin' | 'member',
  ): Promise<{ succeeded: number; failed: number }> => {
    if (inviteeIds.length === 0) return { succeeded: 0, failed: 0 };
    setInviteBusy(true);
    try {
      const results = await Promise.allSettled(
        inviteeIds.map((inviteeUserId) => inviteRoomMember(room.id, inviteeUserId, role)),
      );
      let succeeded = 0;
      let failed = 0;
      results.forEach((result) => {
        if (result.status === 'fulfilled') {
          succeeded += 1;
        } else {
          failed += 1;
          toast.error(describeGovernanceError(result.reason, '邀请失败，请重试。'));
        }
      });
      if (succeeded > 0) {
        toast.success(succeeded === 1 ? '邀请已发送' : `${String(succeeded)} 个邀请已发送`);
      }
      await refresh();
      return { succeeded, failed };
    } finally {
      setInviteBusy(false);
    }
  };

  const handleCancelInvitation = async (invitation: RoomInvitation) => {
    await run(
      `cancel:${invitation.id}`,
      () => cancelRoomInvitation(invitation.id),
      `已取消对 ${invitation.inviteeDisplayName} 的邀请`,
    );
  };

  const handleApprove = async (request: RoomJoinRequest) => {
    await run(
      `approve:${request.id}`,
      () => approveJoinRequest(room.id, request.id),
      `已批准 ${request.displayName} 的加入申请`,
    );
  };

  const handleReject = async (request: RoomJoinRequest) => {
    await run(
      `reject:${request.id}`,
      () => rejectJoinRequest(room.id, request.id),
      `已拒绝 ${request.displayName} 的加入申请`,
    );
  };

  const confirmTitle =
    confirm?.kind === 'remove'
      ? `移除 ${confirm.member.displayName}`
      : confirm?.kind === 'leave'
        ? '离开群聊'
        : confirm?.kind === 'dissolve'
          ? '解散群聊'
          : confirm?.kind === 'transfer'
            ? `转让群主给 ${confirm.member.displayName}`
            : '';

  const confirmDescription =
    confirm?.kind === 'remove' ? (
      <p>移除后对方立即失去群消息与置顶访问权，之后可以重新受邀加入。</p>
    ) : confirm?.kind === 'leave' ? (
      <p>
        离开后你将失去该群的历史与消息访问权。
        {isOwner ? '若群里还有其他成员，群主会自动转让给管理员或最早加入的成员。' : ''}
      </p>
    ) : confirm?.kind === 'dissolve' ? (
      <p>
        解散后所有成员立即失去访问权，未完成的处理请求会被取消，群聊不可恢复。
        历史消息会保留在服务端，但无法再从界面打开。
      </p>
    ) : confirm?.kind === 'transfer' ? (
      <p>转让后你会变成管理员，对方获得群主权限。只有群主可以解散群聊或再次转让。</p>
    ) : null;

  const runConfirm = async () => {
    if (confirm === null) return;
    const key = `confirm:${confirm.kind}`;
    if (confirm.kind === 'remove') {
      const ok = await run(
        key,
        () => removeRoomMember(room.id, confirm.member.userId),
        `已移除 ${confirm.member.displayName}`,
      );
      if (ok) setConfirm(null);
      return;
    }
    if (confirm.kind === 'transfer') {
      const ok = await run(
        key,
        () => transferRoomOwnership(room.id, confirm.member.userId),
        `已把群主转让给 ${confirm.member.displayName}`,
      );
      if (ok) setConfirm(null);
      return;
    }
    if (confirm.kind === 'leave') {
      const ok = await run(key, () => leaveRoom(room.id), '已离开群聊');
      if (ok) {
        setConfirm(null);
        onOpenChange(false);
        onExited?.();
      }
      return;
    }
    const ok = await run(key, () => dissolveRoom(room.id), '群聊已解散');
    if (ok) {
      setConfirm(null);
      onOpenChange(false);
      onExited?.();
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-none flex-col gap-3 p-4 sm:max-w-2xl sm:p-5">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UsersRound className="size-4" aria-hidden="true" />
              群成员
            </DialogTitle>
            <DialogDescription>
              {room.title?.trim() || '群聊'} · {String(room.memberCount)} 位成员 · 我的角色：
              {roomRoleLabel(myRole)}
            </DialogDescription>
          </DialogHeader>

          <Tabs
            value={tab}
            onValueChange={(value) => {
              setTab(value as GovernanceTab);
            }}
            className="min-h-0 flex-1"
          >
            <TabsList
              className="scrollbar-subtle h-9 w-full justify-start overflow-x-auto"
              aria-label="群管理分区"
            >
              {tabs.map((item) => (
                <TabsTrigger
                  key={item.id}
                  value={item.id}
                  className="h-7 flex-none px-2.5 text-[11px]"
                >
                  {item.id === 'invitations' ? (
                    <UserPlus aria-hidden="true" />
                  ) : item.id === 'join-requests' ? (
                    <ShieldCheck aria-hidden="true" />
                  ) : null}
                  {item.label}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="members" className="min-h-0 flex-1 overflow-y-auto pr-1">
              <GovernanceMembersTab
                room={room}
                currentUserId={currentUserId}
                busy={busy}
                onSetRole={handleSetRole}
                onRemove={(member) => {
                  setConfirm({ kind: 'remove', member });
                }}
                onTransfer={(member) => {
                  setConfirm({ kind: 'transfer', member });
                }}
                onLeave={() => {
                  setConfirm({ kind: 'leave' });
                }}
                onDissolve={() => {
                  setConfirm({ kind: 'dissolve' });
                }}
              />
            </TabsContent>

            {isManager ? (
              <TabsContent value="invitations" className="min-h-0 flex-1 overflow-y-auto pr-1">
                {tab === 'invitations' ? (
                  <GovernanceInvitesTab
                    roomId={room.id}
                    currentUserId={currentUserId}
                    memberIds={room.members.map((member) => member.userId)}
                    enabled={open && tab === 'invitations'}
                    inviteBusy={inviteBusy}
                    onInvite={handleInvite}
                    onCancelInvitation={handleCancelInvitation}
                  />
                ) : null}
              </TabsContent>
            ) : null}

            {isManager ? (
              <TabsContent value="join-requests" className="min-h-0 flex-1 overflow-y-auto pr-1">
                {tab === 'join-requests' ? (
                  <GovernanceRequestsTab
                    roomId={room.id}
                    enabled={open && tab === 'join-requests'}
                    busyKey={busy}
                    onApprove={handleApprove}
                    onReject={handleReject}
                  />
                ) : null}
              </TabsContent>
            ) : null}

            {isManager ? (
              <TabsContent value="announcement" className="min-h-0 flex-1 overflow-y-auto pr-1">
                <GovernanceAnnouncementTab
                  room={room}
                  busy={busy}
                  onSave={handleSaveAnnouncement}
                />
              </TabsContent>
            ) : null}

            {isOwner ? (
              <TabsContent value="policy" className="min-h-0 flex-1 overflow-y-auto pr-1">
                <GovernancePolicyTab room={room} busy={busy} onSave={handleSavePolicy} />
              </TabsContent>
            ) : null}
          </Tabs>

          <p className="flex items-center gap-1.5 border-t pt-2 text-[10px] text-muted-foreground">
            <Badge variant="muted" className="h-4 px-1.5 text-[9px] font-normal">
              {roomRoleLabel(myRole)}
            </Badge>
            成员变化会刷新历史可见边界；管理操作受服务端角色校验。
            {busy === null ? null : (
              <>
                <LoaderCircle className="ml-auto size-3 animate-spin" aria-hidden="true" />
                正在提交…
              </>
            )}
          </p>
        </DialogContent>
      </Dialog>

      <GovernanceConfirmDialog
        open={confirm !== null}
        title={confirmTitle}
        description={confirmDescription}
        confirmLabel={
          confirm?.kind === 'dissolve'
            ? '确认解散'
            : confirm?.kind === 'leave'
              ? '确认离开'
              : confirm?.kind === 'transfer'
                ? '确认转让'
                : '确认移除'
        }
        destructive={confirm?.kind === 'dissolve'}
        pending={busy !== null && busy.startsWith('confirm:')}
        onConfirm={() => void runConfirm()}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </>
  );
}
