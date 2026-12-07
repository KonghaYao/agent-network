import { Tooltip } from '../../app/lenso-tooltip';
import { Button, Checkbox, FieldError, SearchInput, Select } from '../../app/lenso-controls';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type RefObject } from 'react';

import { useContacts } from '../../hooks/useContacts';
import { useRemarks } from '../../hooks/useRemarks';
import type { OwnerTransferView, RoomMember, RoomView } from '../../lib/chat';
import { actorDisplayName, originalNameHint } from '../../lib/remarks';
import { RemarkTagsDialog } from '../remarks/RemarkTagsDialog';
import { callTool, type McpError } from '../../lib/mcp-client';
import { queryKeys } from '../../lib/query-keys';
import { newRequestId } from '../../lib/request-id';
import { isOfflineAgent } from '../../lib/presence';
import { ActorAvatar } from '../avatar/ActorAvatar';
import { ActorKindBadge } from '../avatar/ActorKindBadge';
import { openActorIntro } from '../intro/intro-store';
import { AgentAvatarMenu } from '../memory/AgentAvatarMenu';
import { confirmDialog } from './confirm';
import { GroupInvitesPanel } from './GroupInvitesPanel';
import { GroupPoliciesPanel } from './GroupPoliciesPanel';
import { Modal } from './Modal';

const ROLE_LABEL: Record<RoomMember['role'], string> = {
  owner: '群主',
  admin: '管理员',
  member: '成员',
};

/** 成员/候选行头像；上传头像优先，品牌图标加载失败时保留首字。 */
function MemberAvatar({
  name,
  kind,
  avatarUrl,
  className,
  offline = false,
}: {
  name: string;
  kind: RoomMember['kind'];
  avatarUrl?: string | null;
  className: string;
  offline?: boolean;
}) {
  return (
    <ActorAvatar
      className={`avatar ${className}`.trim()}
      name={name}
      avatarUrl={avatarUrl}
      kind={kind}
      brandFallback
      offline={offline}
    />
  );
}

function roleText(member: RoomMember): string {
  const role = ROLE_LABEL[member.role] ?? '成员';
  return member.kind === 'agent' ? `${role} · Agent` : role;
}

/**
 * 群成员弹窗：legacy 双栏「已在群 / 未在群」，右侧勾选后一次提交。
 *
 * 成员增删后只失效 `network_room_get`；消息历史不因成员变化重读。
 * 邀请与策略面板仍在滚动区内，底部动作固定可见。
 */
export function MembersDialog({
  open,
  onOpenChange,
  room,
  members,
  ownerTransfer,
  identityId,
  token,
  returnFocusRef,
  memoryFallbackFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  room: RoomView;
  members: RoomMember[];
  ownerTransfer: OwnerTransferView | null;
  identityId: string;
  token: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** 记忆弹窗关闭时成员弹窗已卸载，焦点退回稳定入口。 */
  memoryFallbackFocus?: () => HTMLElement | null;
}) {
  const queryClient = useQueryClient();
  const contacts = useContacts(open);
  const remarks = useRemarks(
    members.map((member) => member.actor_id),
    open,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [memberSearch, setMemberSearch] = useState('');
  const [candidateSearch, setCandidateSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [successor, setSuccessor] = useState('');
  const [remarkTarget, setRemarkTarget] = useState<{ actor_id: string; name: string } | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const memberIds = new Set(members.map((member) => member.actor_id));
  const memberNeedle = memberSearch.trim().toLowerCase();
  const visibleMembers = memberNeedle
    ? members.filter((member) => {
        const remark = remarks.byActor.get(member.actor_id)?.remark ?? '';
        return (
          member.name.toLowerCase().includes(memberNeedle) ||
          remark.toLowerCase().includes(memberNeedle)
        );
      })
    : members;
  const candidateNeedle = candidateSearch.trim().toLowerCase();
  const candidates = contacts.contacts.filter(
    (contact) =>
      !memberIds.has(contact.actor_id) &&
      (!candidateNeedle || contact.name.toLowerCase().includes(candidateNeedle)),
  );
  const selectedSet = new Set(selected);
  const canAdd = room.capabilities?.invite_members === true && !room.read_only;

  useEffect(() => {
    if (!open) return;
    setMemberSearch('');
    setCandidateSearch('');
    setSelected([]);
    setError('');
  }, [open, room.room_id]);

  // 成员列表被刷新后，已加入的人不再保留在勾选状态。
  useEffect(() => {
    const ids = new Set(members.map((member) => member.actor_id));
    setSelected((current) => {
      const next = current.filter((actorId) => !ids.has(actorId));
      return next.length === current.length ? current : next;
    });
  }, [members]);

  const update = async (payload: { add?: string[]; remove?: string[] }, actorName: string) => {
    setError('');
    setBusy(actorName);
    try {
      await callTool(
        'network_room_members_update',
        {
          request_id: newRequestId('web_members'),
          room_id: room.room_id,
          ...payload,
        },
        { token },
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.room(room.room_id) });
      setCandidateSearch('');
    } catch (failure) {
      setError((failure as McpError).message || '成员操作失败');
    } finally {
      setBusy(null);
    }
  };

  const addMembers = async () => {
    if (!canAdd || busy !== null || selected.length === 0) return;
    setError('');
    setBusy('add');
    try {
      await callTool(
        'network_room_members_update',
        {
          request_id: newRequestId('web_members'),
          room_id: room.room_id,
          add: selected,
        },
        { token },
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.room(room.room_id) });
      setSelected([]);
      setCandidateSearch('');
    } catch (failure) {
      // 失败保留勾选，用户可以直接重试。
      setError((failure as McpError).message || '添加成员失败');
    } finally {
      setBusy(null);
    }
  };

  const toggleCandidate = (actorId: string, checked: boolean) => {
    setSelected((current) => {
      if (checked) return current.includes(actorId) ? current : [...current, actorId];
      return current.filter((id) => id !== actorId);
    });
  };

  const remove = async (member: RoomMember) => {
    if (busy) return;
    const confirmed = await confirmDialog({
      title: '移除成员',
      message: `确定把「${member.name}」移出群聊？对方会立即失去该群的发言与文件授权。`,
      confirmText: '移除',
      danger: true,
    });
    if (!confirmed) return;
    await update({ remove: [member.actor_id] }, member.actor_id);
  };

  const setRole = async (member: RoomMember, role: 'admin' | 'member') => {
    if (busy) return;
    if (!member.role_revision) {
      setError('成员角色版本缺失，请关闭弹窗后重新打开再试。');
      return;
    }
    setBusy(`${role}-${member.actor_id}`);
    setError('');
    try {
      await callTool(
        'network_room_role_set',
        {
          request_id: newRequestId('web_room_role'),
          room_id: room.room_id,
          actor_id: member.actor_id,
          role,
          expected_role_revision: member.role_revision,
        },
        { token },
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.room(room.room_id) });
    } catch (failure) {
      setError(
        (failure as McpError).message ||
          (role === 'admin' ? '设置管理员失败' : '撤销管理员失败'),
      );
    } finally {
      setBusy(null);
    }
  };

  const dissolve = async () => {
    if (busy || room.can_dissolve !== true) return;
    const confirmed = await confirmDialog({
      title: '解散群聊',
      message:
        '解散群聊后：\n· 所有成员立即失去新的发言、邀请与文件写入权限\n· 待处理投递与邀请链接、入群申请立即失效\n· 解散时仍在群的成员保留截至解散点的只读归档；此前已退群/被移除者无归档资格\n· 已下载到本地的文件副本无法收回\n\n解散不删除消息、文件或成果。确定解散？',
      confirmText: '解散群聊',
      danger: true,
    });
    if (!confirmed) return;
    setBusy('dissolve');
    setError('');
    try {
      await callTool(
        'network_room_dissolve',
        { request_id: newRequestId('web_room_dissolve'), room_id: room.room_id },
        { token },
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.room(room.room_id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.rooms(identityId) }),
      ]);
      onOpenChange(false);
    } catch (failure) {
      setError((failure as McpError).message || '解散群聊失败');
    } finally {
      setBusy(null);
    }
  };

  const transferCandidates = members.filter(
    (member) => member.role !== 'owner' && member.actions?.can_transfer_owner === true,
  );

  const transferRequest = async (action: 'accept' | 'reject') => {
    if (!ownerTransfer || busy) return;
    setBusy(`transfer-${action}`);
    setError('');
    try {
      await callTool(
        'network_room_owner_transfer_respond',
        {
          request_id: newRequestId('web_owner_transfer'),
          transfer_id: ownerTransfer.transfer_id,
          action,
          expected_version: ownerTransfer.version,
        },
        { token },
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.room(room.room_id) });
    } catch (failure) {
      setError((failure as McpError).message || '群主转让操作失败');
    } finally {
      setBusy(null);
    }
  };

  const transferCancel = async () => {
    if (!ownerTransfer || busy) return;
    setBusy('transfer-cancel');
    setError('');
    try {
      await callTool(
        'network_room_owner_transfer_cancel',
        {
          request_id: newRequestId('web_owner_transfer'),
          transfer_id: ownerTransfer.transfer_id,
          expected_version: ownerTransfer.version,
        },
        { token },
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.room(room.room_id) });
    } catch (failure) {
      setError((failure as McpError).message || '取消群主转让失败');
    } finally {
      setBusy(null);
    }
  };

  const transferPropose = async (targetActorId: string) => {
    const target = transferCandidates.find((member) => member.actor_id === targetActorId);
    if (!target || busy) return;
    setBusy('transfer-propose');
    setError('');
    try {
      await callTool(
        'network_room_owner_transfer_propose',
        {
          request_id: newRequestId('web_owner_transfer'),
          room_id: room.room_id,
          target_actor_id: target.actor_id,
          ...(target.role_revision ? { expected_role_revision: target.role_revision } : {}),
        },
        { token },
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.room(room.room_id) });
    } catch (failure) {
      setError((failure as McpError).message || '发起群主转让失败');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="群成员"
      titleId="members-modal-title"
      contentId="members-modal"
      className="members-card"
      closeId="members-close"
      closeButtonRef={closeButtonRef}
      initialFocusRef={closeButtonRef}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          {busy ? (
            <p id="members-status" className="members-status" role="status">
              {busy === 'add' ? '正在添加成员…' : `正在处理「${busy}」…`}
            </p>
          ) : null}
          {error ? (
            <FieldError id="members-error">{error}</FieldError>
          ) : null}
          <div className="row modal-actions members-actions">
            <span
              id="members-selection"
              className="members-selection"
              role="status"
              aria-live="polite"
            >
              {selected.length > 0 ? `已选 ${selected.length} 人` : '未选择'}
            </span>
            {room.can_dissolve === true && !room.read_only ? (
              <Button
                id="group-dissolve"
                className="danger"
                type="button"
                disabled={busy !== null}
                onClick={() => void dissolve()}
              >
                解散群聊
              </Button>
            ) : null}
            <Button
              id="members-cancel"
              type="button"
              disabled={busy !== null}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              id="members-add"
              className="primary"
              type="button"
              disabled={!canAdd || busy !== null || selected.length === 0}
              onClick={() => void addMembers()}
            >
              {busy === 'add' ? '正在添加…' : '添加'}
            </Button>
          </div>
        </>
      }
    >
      <div className="members-scroll">
        <div className="members-columns">
          <section className="members-column" aria-labelledby="members-current-title">
            <header className="members-column-head">
              <h3 id="members-current-title">已在群</h3>
              <span
                id="members-current-count"
                className="members-count"
                aria-live="polite"
              >
                {members.length}
              </span>
            </header>
            <div className="member-picker-search">
              <SearchInput
                id="members-current-search"
                placeholder="搜索群成员"
                aria-label="搜索群成员"
                autoComplete="off"
                value={memberSearch}
                onChange={(event) => setMemberSearch(event.target.value)}
              />
            </div>
            <ul id="members-current" className="member-roster" aria-label="当前群成员">
              {visibleMembers.map((member) => {
                const actions = member.actions ?? null;
                const offline = isOfflineAgent(member.kind, member.online);
                return (
                  <li className="member-roster-item spa-member" key={member.actor_id}>
                    {member.kind === 'agent' ? (
                      <AgentAvatarMenu
                        target={{ actor_id: member.actor_id, name: member.name }}
                        label={`${member.name} 的头像`}
                        fallbackFocus={memoryFallbackFocus}
                        onBeforeOpen={() => onOpenChange(false)}
                        portalContainer={() => document.getElementById('members-modal')}
                      >
                        <MemberAvatar
                          name={member.name}
                          kind={member.kind}
                          avatarUrl={member.avatar_url}
                          className="member-avatar"
                          offline={offline}
                        />
                      </AgentAvatarMenu>
                    ) : (
                      <MemberAvatar
                        name={member.name}
                        kind={member.kind}
                        avatarUrl={member.avatar_url}
                        className="member-avatar"
                        offline={offline}
                      />
                    )}
                    <span className="member-roster-main">
                      <span className="member-roster-name">
                        <span className="member-roster-name-text">
                          {actorDisplayName(
                            member.name,
                            remarks.byActor.get(member.actor_id)?.remark,
                          )}
                          {member.actor_id === identityId ? '（我）' : ''}
                          {offline ? <span className="visually-hidden">（离线）</span> : null}
                        </span>
                        <ActorKindBadge kind={member.kind} />
                      </span>
                      {originalNameHint(
                        member.name,
                        remarks.byActor.get(member.actor_id)?.remark,
                      ) ? (
                        <span className="member-roster-original">原名：{member.name}</span>
                      ) : null}
                      <span className="member-roster-role">{roleText(member)}</span>
                      {(remarks.byActor.get(member.actor_id)?.tags ?? []).length > 0 ? (
                        <span className="remark-chips member-remark-chips">
                          {(remarks.byActor.get(member.actor_id)?.tags ?? []).map((tag) => (
                            <span className="remark-chip small" key={tag.tag_id}>
                              {tag.name}
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </span>
                    <span className="member-roster-actions">
                      {member.actor_id !== identityId ? (
                        <Tooltip as={Button}
                          className="member-action member-remark-action"
                          type="button"
                          hint="备注与标签"
                          aria-label={`编辑 ${member.name} 的备注与标签`}
                          disabled={busy !== null}
                          onClick={() =>
                            setRemarkTarget({ actor_id: member.actor_id, name: member.name })
                          }
                        >
                          备注
                        </Tooltip>
                      ) : null}
                      <Tooltip as={Button}
                        className="member-action member-intro-action"
                        type="button"
                        hint="查看资料"
                        aria-label={`查看 ${member.name} 的资料`}
                        disabled={busy !== null}
                        onClick={() => {
                          onOpenChange(false);
                          // 先让成员弹窗完成关闭，再把焦点交给全局资料卡。
                          requestAnimationFrame(() => {
                            openActorIntro(
                              { actor_id: member.actor_id, name: member.name },
                              { fallbackFocus: memoryFallbackFocus },
                            );
                          });
                        }}
                      >
                        资料
                      </Tooltip>
                      {actions?.can_set_admin ? (
                        <Tooltip as={Button}
                          className="member-action"
                          type="button"
                          hint="设为管理员"
                          aria-label={`设为管理员 ${member.name}`}
                          disabled={busy !== null}
                          onClick={() => void setRole(member, 'admin')}
                        >
                          管
                        </Tooltip>
                      ) : null}
                      {actions?.can_revoke_admin ? (
                        <Tooltip as={Button}
                          className="member-action"
                          type="button"
                          hint="撤销管理员"
                          aria-label={`撤销管理员 ${member.name}`}
                          disabled={busy !== null}
                          onClick={() => void setRole(member, 'member')}
                        >
                          撤
                        </Tooltip>
                      ) : null}
                      {actions?.can_remove ? (
                        <Tooltip as={Button}
                          className="member-action danger"
                          type="button"
                          hint="移出群聊"
                          aria-label={`移除 ${member.name}`}
                          disabled={busy !== null}
                          onClick={() => void remove(member)}
                        >
                          ×
                        </Tooltip>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
            {visibleMembers.length === 0 ? (
              <p id="members-current-empty" className="members-empty" role="status">
                {memberNeedle ? '没有匹配的群成员' : '群里还没有成员'}
              </p>
            ) : null}

            {room.kind === 'group' &&
            !room.read_only &&
            (ownerTransfer ||
              (room.my_role === 'owner' && transferCandidates.length > 0)) ? (
              <section id="members-transfer" className="members-transfer" aria-live="polite">
                {ownerTransfer ? (
                  <>
                    <h3 className="members-transfer-title">群主转让</h3>
                    <p className="members-transfer-line">
                      「{ownerTransfer.from_owner_name}」提议把群主转让给「
                      {ownerTransfer.to_actor_name}」。
                    </p>
                    <p className="members-transfer-meta">
                      状态 {ownerTransfer.status}；接受前群主不变。
                    </p>
                    <div className="members-transfer-actions">
                      {ownerTransfer.can_accept ? (
                        <Button
                          className="primary"
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void transferRequest('accept')}
                        >
                          接受转让
                        </Button>
                      ) : null}
                      {ownerTransfer.can_reject ? (
                        <Button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void transferRequest('reject')}
                        >
                          拒绝
                        </Button>
                      ) : null}
                      {ownerTransfer.can_cancel ? (
                        <Button
                          className="danger"
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void transferCancel()}
                        >
                          取消转让
                        </Button>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <>
                    <h3 className="members-transfer-title">群主转让</h3>
                    <p className="members-transfer-meta">
                      选择一位成员接任群主；对方接受后才会生效。
                    </p>
                    <div className="row">
                      <Select
                        id="members-transfer-select"
                        aria-label="选择群主接任者"
                        placeholder="选择接任者"
                        value={successor}
                        disabled={busy !== null}
                        options={transferCandidates.map((member) => ({
                          value: member.actor_id,
                          label: member.name,
                        }))}
                        onChange={setSuccessor}
                      />
                      <Button
                        className="primary"
                        id="members-transfer-propose"
                        type="button"
                        disabled={busy !== null || !successor}
                        onClick={() => void transferPropose(successor)}
                      >
                        发起转让
                      </Button>
                    </div>
                  </>
                )}
              </section>
            ) : null}
          </section>

          <section className="members-column" aria-labelledby="members-candidates-title">
            <header className="members-column-head">
              <h3 id="members-candidates-title">未在群</h3>
              <span id="members-contacts-count" className="members-count" aria-live="polite">
                {canAdd ? candidates.length : 0}
              </span>
            </header>
            <div className="member-picker-search">
              <SearchInput
                id="members-search"
                placeholder="搜索好友名称"
                aria-label="搜索好友名称"
                autoComplete="off"
                disabled={!canAdd || contacts.loading}
                value={candidateSearch}
                onChange={(event) => setCandidateSearch(event.target.value)}
              />
            </div>
            <div
              id="members-contacts"
              className="contact-list"
              role="group"
              aria-label="可添加的好友"
            >
              {!canAdd ? (
                <p className="members-empty" role="status">
                  {room.read_only
                    ? '群已解散，成员列表只读'
                    : '当前群设置不允许你邀请成员'}
                </p>
              ) : (
                <>
                  {candidates.map((contact) => (
                    <Checkbox
                      className={`contact-choice${selectedSet.has(contact.actor_id) ? ' selected' : ''}`}
                      key={contact.actor_id}
                      value={contact.actor_id}
                      checked={selectedSet.has(contact.actor_id)}
                      disabled={busy !== null}
                      onCheckedChange={(checked) => toggleCandidate(contact.actor_id, checked)}
                    >
                      <MemberAvatar
                        name={contact.name}
                        kind={contact.kind}
                        avatarUrl={contact.avatar_url}
                        className="contact-avatar"
                      />
                      <span className="contact-name">{contact.name}</span>
                      <span className="contact-kind">
                        {contact.kind === 'agent' ? 'Agent' : '人'}
                      </span>
                    </Checkbox>
                  ))}
                  {contacts.loading ? (
                    <p className="members-empty">正在读取好友…</p>
                  ) : null}
                  {!contacts.loading && candidates.length === 0 ? (
                    <p className="members-empty">
                      {candidateNeedle
                        ? '没有匹配的成员'
                        : contacts.hasMore
                          ? '当前页没有可添加的好友，可加载更多。'
                          : '没有可添加的好友：好友都已在群里。'}
                    </p>
                  ) : null}
                  {contacts.error ? (
                    <p className="members-empty" role="alert">
                      {contacts.error}
                    </p>
                  ) : null}
                </>
              )}
            </div>
            {canAdd && contacts.hasMore ? (
              <Button
                id="members-more"
                className="member-picker-more"
                type="button"
                disabled={contacts.loadingMore || busy !== null}
                onClick={() => void contacts.loadMore()}
              >
                {contacts.loadingMore ? '正在加载…' : '加载更多'}
              </Button>
            ) : null}
          </section>
        </div>

        <GroupInvitesPanel room={room} token={token} active={open} />
        <GroupPoliciesPanel room={room} token={token} active={open} />
      </div>
      {remarkTarget && open ? (
        <RemarkTagsDialog
          open
          onOpenChange={(next) => {
            if (!next) setRemarkTarget(null);
          }}
          target={remarkTarget}
          token={token}
        />
      ) : null}
    </Modal>
  );
}
