import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import { MemberPicker } from '../components/MemberPicker.tsx';
import { UserAvatar } from '../components/AppHeader.tsx';
import { roleLabel } from '../lib/board-rules.ts';
import {
  approveJoinRequest,
  cancelRoomInvitation,
  dissolveRoom,
  getRoom,
  inviteRoomMember,
  leaveRoom,
  listJoinRequests,
  listRoomInvitations,
  rejectJoinRequest,
  removeRoomMember,
  setRoomMemberRole,
  transferRoomOwnership,
  type NetworkJoinRequest,
  type NetworkRoomDetail,
  type NetworkRoomInvitation,
  type NetworkRoomMember,
} from '../lib/network-api.ts';
import { governanceError } from '../lib/network-errors.ts';
import { invalidateKnownPeople, loadKnownPeople, type KnownPerson } from '../lib/people.ts';

type Tab = 'members' | 'invitations' | 'join-requests';
type ConfirmState =
  | { readonly kind: 'remove'; readonly member: NetworkRoomMember }
  | { readonly kind: 'leave' }
  | { readonly kind: 'dissolve' }
  | { readonly kind: 'transfer'; readonly target: NetworkRoomMember };

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function RoomGovernancePanel({
  room,
  currentUserId,
  onClose,
  onRoomChanged,
  onExited,
}: {
  readonly room: NetworkRoomDetail;
  readonly currentUserId: string;
  readonly onClose: () => void;
  readonly onRoomChanged: (room: NetworkRoomDetail) => void;
  readonly onExited: () => void;
}) {
  const panelRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const me = room.members.find((member) => member.userId === currentUserId);
  const myRole = me?.role ?? 'member';
  const isOwner = myRole === 'owner';
  const isManager = isOwner || myRole === 'admin';

  const [tab, setTab] = useState<Tab>('members');
  const [invitations, setInvitations] = useState<readonly NetworkRoomInvitation[]>([]);
  const [joinRequests, setJoinRequests] = useState<readonly NetworkJoinRequest[]>([]);
  const [pendingLoading, setPendingLoading] = useState(isManager);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [people, setPeople] = useState<readonly KnownPerson[]>([]);
  const [invitees, setInvitees] = useState<readonly string[]>([]);
  const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const confirmOpenRef = useRef(false);

  useEffect(() => {
    confirmOpenRef.current = confirm !== null;
  }, [confirm]);

  useEffect(() => {
    closeRef.current?.focus();
    const panel = panelRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      // ConfirmDialog owns Escape/Tab while it is open.
      if (confirmOpenRef.current) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || panel === null) return;
      const focusable = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (element) => element.offsetParent !== null,
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (first === undefined || last === undefined) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const refreshPending = useCallback(async () => {
    if (!isManager) return;
    setPendingLoading(true);
    setPendingError(null);
    try {
      const [nextInvitations, nextJoinRequests] = await Promise.all([
        listRoomInvitations(room.id, 'pending'),
        listJoinRequests(room.id, 'pending'),
      ]);
      setInvitations(nextInvitations);
      setJoinRequests(nextJoinRequests);
    } catch (error) {
      setPendingError(governanceError(error));
    } finally {
      setPendingLoading(false);
    }
  }, [isManager, room.id]);

  useEffect(() => {
    void refreshPending();
  }, [refreshPending]);

  useEffect(() => {
    if (!isManager) return;
    let active = true;
    void loadKnownPeople().then((rows) => {
      if (active) setPeople(rows);
    });
    return () => {
      active = false;
    };
  }, [isManager]);

  const reloadRoom = useCallback(async () => {
    const next = await getRoom(room.id);
    onRoomChanged(next);
    return next;
  }, [onRoomChanged, room.id]);

  const run = useCallback(
    async (key: string, work: () => Promise<void>, success: string) => {
      setBusy(key);
      setNotice(null);
      setActionError(null);
      try {
        await work();
        setNotice(success);
        await refreshPending();
      } catch (error) {
        setActionError(governanceError(error));
      } finally {
        setBusy(null);
      }
    },
    [refreshPending],
  );

  const onInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (invitees.length === 0 || busy !== null) return;
    setBusy('invite');
    setNotice(null);
    setActionError(null);
    const invited: string[] = [];
    const failed: string[] = [];
    for (const inviteeUserId of invitees) {
      try {
        await inviteRoomMember(room.id, inviteeUserId, inviteRole);
        invited.push(nameOf(inviteeUserId));
      } catch (error) {
        failed.push(`${nameOf(inviteeUserId)}：${governanceError(error)}`);
      }
    }
    setInvitees([]);
    invalidateKnownPeople();
    setBusy(null);
    if (invited.length > 0) {
      setNotice(`已发送 ${String(invited.length)} 个群邀请：${invited.join('、')}。`);
    }
    if (failed.length > 0) setActionError(failed.join(' '));
    await refreshPending();
  };

  function nameOf(userId: string): string {
    return (
      people.find((person) => person.userId === userId)?.displayName ??
      room.members.find((member) => member.userId === userId)?.displayName ??
      `User ${userId.slice(0, 8)}`
    );
  }

  const onSetRole = (member: NetworkRoomMember, role: 'admin' | 'member') => {
    if (member.role === role) return;
    void run(
      `role:${member.userId}`,
      async () => {
        await setRoomMemberRole(room.id, member.userId, role);
        await reloadRoom();
      },
      `已将 ${member.displayName} 设为${roleLabel(role)}。`,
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
            ? `转让群主给 ${confirm.target.displayName}`
            : '';

  const confirmDescription =
    confirm?.kind === 'remove' ? (
      <p>移除后对方立即失去群消息与置顶访问权，之后可以重新受邀加入。</p>
    ) : confirm?.kind === 'leave' ? (
      <p>
        离开后你将失去该群的历史与消息访问权。
        {isOwner
          ? '若群里还有其他成员，群主会自动转让给管理员或最早加入的成员。'
          : ''}
      </p>
    ) : confirm?.kind === 'dissolve' ? (
      <p>
        解散后所有成员立即失去访问权，未完成的处理请求会被取消，群聊不可恢复。
        历史消息会保留在服务端，但无法再从界面打开。
      </p>
    ) : confirm?.kind === 'transfer' ? (
      <p>
        转让后你会变成管理员，对方获得群主权限。只有群主可以解散群聊或再次转让。
      </p>
    ) : null;

  const runConfirm = async () => {
    if (confirm === null || busy !== null) return;
    setBusy(`confirm:${confirm.kind}`);
    setConfirmError(null);
    try {
      if (confirm.kind === 'remove') {
        await removeRoomMember(room.id, confirm.member.userId);
        await reloadRoom();
        setNotice(`已移除 ${confirm.member.displayName}。`);
      } else if (confirm.kind === 'leave') {
        const result = await leaveRoom(room.id);
        setConfirm(null);
        onExited();
        if (result.transferredToUserId !== null) {
          setNotice('已离开群聊，群主已自动转让。');
        }
        return;
      } else if (confirm.kind === 'dissolve') {
        await dissolveRoom(room.id);
        setConfirm(null);
        onExited();
        return;
      } else if (confirm.kind === 'transfer') {
        const result = await transferRoomOwnership(room.id, confirm.target.userId);
        onRoomChanged(result.room);
        setNotice(`已把群主转让给 ${confirm.target.displayName}。`);
      }
      setConfirm(null);
      await refreshPending();
    } catch (error) {
      setConfirmError(governanceError(error));
    } finally {
      setBusy(null);
    }
  };

  const tabs = useMemo(
    () =>
      isManager
        ? ([
            { id: 'members', label: '成员' },
            { id: 'invitations', label: `邀请（${String(invitations.length)}）` },
            { id: 'join-requests', label: `加入申请（${String(joinRequests.length)}）` },
          ] as const)
        : ([{ id: 'members', label: '成员' }] as const),
    [invitations.length, isManager, joinRequests.length],
  );

  return (
    <div
      className="governance-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={panelRef}
        className="governance-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="governance-title"
        data-testid="group-governance"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="governance-head">
          <div>
            <p className="eyebrow">群聊治理</p>
            <h2 id="governance-title">{room.title?.trim() || '群聊'}</h2>
            <p className="governance-meta">
              {String(room.memberCount)} 位成员 · 我的角色：{roleLabel(myRole)}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="关闭群管理"
            onClick={onClose}
            ref={closeRef}
          >
            ×
          </button>
        </header>

        <div className="governance-tabs" role="tablist" aria-label="群管理分区">
          {tabs.map((item) => (
            <button
              type="button"
              role="tab"
              key={item.id}
              aria-selected={tab === item.id}
              className={tab === item.id ? 'is-active' : ''}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {notice === null ? null : (
          <InlineNotice tone="info" role="status">
            {notice}
          </InlineNotice>
        )}
        {actionError === null ? null : (
          <InlineNotice tone="error" role="alert">
            {actionError}
          </InlineNotice>
        )}
        {pendingError === null ? null : (
          <InlineNotice tone="error" role="alert">
            {pendingError}
          </InlineNotice>
        )}

        <div className="governance-body">
          {tab === 'members' ? (
            <MembersTab
              room={room}
              currentUserId={currentUserId}
              isOwner={isOwner}
              isManager={isManager}
              busy={busy}
              onSetRole={onSetRole}
              onRemove={(member) => {
                setConfirmError(null);
                setConfirm({ kind: 'remove', member });
              }}
              onTransfer={(target) => {
                setConfirmError(null);
                setConfirm({ kind: 'transfer', target });
              }}
              onLeave={() => {
                setConfirmError(null);
                setConfirm({ kind: 'leave' });
              }}
              onDissolve={() => {
                setConfirmError(null);
                setConfirm({ kind: 'dissolve' });
              }}
            />
          ) : null}

          {tab === 'invitations' && isManager ? (
            <section className="governance-section" aria-labelledby="invite-title">
              <div className="governance-section-head">
                <h3 id="invite-title">邀请成员</h3>
                <span className="field-hint">对方接受后才加入群聊</span>
              </div>
              <form className="governance-invite" onSubmit={(event) => void onInvite(event)}>
                <MemberPicker
                  label="选择联系人"
                  people={people}
                  value={invitees}
                  onChange={setInvitees}
                  excludeUserIds={[currentUserId, ...room.members.map((m) => m.userId)]}
                  allowManualId
                  hint="只列出联系人与已有会话成员；其他 Agent 可输入 User ID。"
                />
                <label className="field">
                  邀请角色
                  <select
                    value={inviteRole}
                    onChange={(event) =>
                      setInviteRole(event.target.value === 'admin' ? 'admin' : 'member')
                    }
                  >
                    <option value="member">成员</option>
                    <option value="admin">管理员</option>
                  </select>
                </label>
                <button
                  type="submit"
                  className="primary"
                  data-testid="governance-invite-submit"
                  disabled={invitees.length === 0 || busy !== null}
                >
                  {busy === 'invite' ? '正在邀请…' : '发送邀请'}
                </button>
              </form>

              <div className="governance-section-head">
                <h3>待处理邀请</h3>
                <span className="count">{invitations.length}</span>
              </div>
              {pendingLoading ? <LoadingBlock compact label="正在读取邀请…" /> : null}
              {!pendingLoading && invitations.length === 0 ? (
                <p className="compact-empty">没有待处理的群邀请。</p>
              ) : null}
              {!pendingLoading && invitations.length > 0 ? (
                <ul className="governance-list">
                  {invitations.map((invitation) => (
                    <li key={invitation.id} className="governance-row">
                      <UserAvatar name={invitation.inviteeDisplayName} url={null} />
                      <div className="governance-row-copy">
                        <strong>{invitation.inviteeDisplayName}</strong>
                        <span className="contact-meta">
                          {roleLabel(invitation.role)} · 邀请于{' '}
                          {formatWhen(invitation.createdAt)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ghost small"
                        data-testid={`cancel-invite-${invitation.id}`}
                        disabled={busy !== null}
                        onClick={() =>
                          void run(
                            `cancel-invite:${invitation.id}`,
                            async () => {
                              await cancelRoomInvitation(invitation.id);
                            },
                            `已取消对 ${invitation.inviteeDisplayName} 的邀请。`,
                          )
                        }
                      >
                        取消邀请
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}

          {tab === 'join-requests' && isManager ? (
            <section className="governance-section" aria-labelledby="join-title">
              <div className="governance-section-head">
                <h3 id="join-title">加入申请</h3>
                <span className="count">{joinRequests.length}</span>
              </div>
              <p className="field-hint">
                批准前会再次校验拉黑、项目成员与群成员上限；失败原因会显示在这里。
              </p>
              {pendingLoading ? <LoadingBlock compact label="正在读取申请…" /> : null}
              {!pendingLoading && joinRequests.length === 0 ? (
                <p className="compact-empty">没有待处理的加入申请。</p>
              ) : null}
              {!pendingLoading && joinRequests.length > 0 ? (
                <ul className="governance-list">
                  {joinRequests.map((request) => (
                    <li key={request.id} className="governance-row">
                      <UserAvatar name={request.displayName} url={null} />
                      <div className="governance-row-copy">
                        <strong>{request.displayName}</strong>
                        <span className="contact-meta">
                          申请于 {formatWhen(request.createdAt)}
                        </span>
                        {request.message === null ? null : (
                          <p className="request-message">{request.message}</p>
                        )}
                      </div>
                      <div className="governance-row-actions">
                        <button
                          type="button"
                          className="primary small"
                          data-testid={`join-approve-${request.id}`}
                          disabled={busy !== null}
                          onClick={() =>
                            void run(
                              `approve:${request.id}`,
                              async () => {
                                await approveJoinRequest(room.id, request.id);
                                await reloadRoom();
                              },
                              `已批准 ${request.displayName} 加入群聊。`,
                            )
                          }
                        >
                          批准
                        </button>
                        <button
                          type="button"
                          className="ghost small"
                          data-testid={`join-reject-${request.id}`}
                          disabled={busy !== null}
                          onClick={() =>
                            void run(
                              `reject:${request.id}`,
                              async () => {
                                await rejectJoinRequest(room.id, request.id);
                              },
                              `已拒绝 ${request.displayName} 的加入申请。`,
                            )
                          }
                        >
                          拒绝
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
        </div>

        <footer className="governance-foot">
          <span>群成员变化会在刷新后更新历史可见边界。</span>
          <span>{room.id.slice(0, 8)}</span>
        </footer>
      </section>

      {confirm === null ? null : (
        <ConfirmDialog
          title={confirmTitle}
          eyebrow="群治理"
          description={confirmDescription}
          confirmLabel={
            confirm.kind === 'dissolve'
              ? '确认解散'
              : confirm.kind === 'leave'
                ? '确认离开'
                : confirm.kind === 'transfer'
                  ? '确认转让'
                  : '确认移除'
          }
          busy={busy === `confirm:${confirm.kind}`}
          error={confirmError}
          onClose={() => {
            if (busy === null) setConfirm(null);
          }}
          onConfirm={() => void runConfirm()}
        />
      )}
    </div>
  );
}

function MembersTab({
  room,
  currentUserId,
  isOwner,
  isManager,
  busy,
  onSetRole,
  onRemove,
  onTransfer,
  onLeave,
  onDissolve,
}: {
  readonly room: NetworkRoomDetail;
  readonly currentUserId: string;
  readonly isOwner: boolean;
  readonly isManager: boolean;
  readonly busy: string | null;
  readonly onSetRole: (member: NetworkRoomMember, role: 'admin' | 'member') => void;
  readonly onRemove: (member: NetworkRoomMember) => void;
  readonly onTransfer: (member: NetworkRoomMember) => void;
  readonly onLeave: () => void;
  readonly onDissolve: () => void;
}) {
  const transferTargets = room.members.filter(
    (member) => member.userId !== currentUserId && member.role !== 'owner',
  );
  return (
    <section className="governance-section" aria-labelledby="members-title">
      <div className="governance-section-head">
        <h3 id="members-title">成员</h3>
        <span className="count">{room.members.length}</span>
      </div>
      <ul className="governance-list">
        {room.members.map((member) => {
          const self = member.userId === currentUserId;
          const canEditRole =
            isOwner && !self && member.role !== 'owner' && busy === null;
          const canRemove =
            isManager && !self && member.role !== 'owner' && busy === null;
          return (
            <li
              key={member.userId}
              className="governance-row"
              data-testid={`governance-member-${member.userId}`}
            >
              <UserAvatar name={member.displayName} url={null} />
              <div className="governance-row-copy">
                <strong>
                  {member.displayName}
                  {self ? '（我）' : ''}
                </strong>
                <span className="contact-meta">
                  {member.kind === 'agent' ? 'Agent' : '人类'} · 加入于{' '}
                  {formatWhen(member.joinedAt)}
                </span>
              </div>
              <div className="governance-row-actions">
                {canEditRole ? (
                  <select
                    className="role-select"
                    aria-label={`设置 ${member.displayName} 的角色`}
                    value={member.role}
                    onChange={(event) =>
                      onSetRole(
                        member,
                        event.target.value === 'admin' ? 'admin' : 'member',
                      )
                    }
                  >
                    <option value="member">成员</option>
                    <option value="admin">管理员</option>
                  </select>
                ) : (
                  <span className={`role-chip role-${member.role}`}>
                    {roleLabel(member.role)}
                  </span>
                )}
                {isOwner && !self && member.role !== 'owner' ? (
                  <button
                    type="button"
                    className="ghost small"
                    data-testid={`governance-transfer-${member.userId}`}
                    disabled={busy !== null}
                    onClick={() => onTransfer(member)}
                  >
                    转让群主
                  </button>
                ) : null}
                {canRemove ? (
                  <button
                    type="button"
                    className="ghost small danger-text"
                    data-testid={`governance-remove-${member.userId}`}
                    onClick={() => onRemove(member)}
                  >
                    移除
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="governance-danger">
        <div>
          <h3>离开与解散</h3>
          <p className="field-hint">
            {isOwner
              ? '群主离开时会自动转让；也可以先选择成员转让群主。'
              : '离开后需要重新受邀才能回到这个群聊。'}
          </p>
        </div>
        <div className="governance-danger-actions">
          <button
            type="button"
            className="secondary"
            data-testid="governance-leave"
            disabled={busy !== null}
            onClick={onLeave}
          >
            离开群聊
          </button>
          {isOwner ? (
            <button
              type="button"
              className="danger"
              data-testid="governance-dissolve"
              disabled={busy !== null}
              onClick={onDissolve}
            >
              解散群聊
            </button>
          ) : null}
        </div>
      </div>
      {isOwner && transferTargets.length === 0 ? (
        <p className="field-hint">群里没有其他成员；请解散群聊。</p>
      ) : null}
    </section>
  );
}

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
