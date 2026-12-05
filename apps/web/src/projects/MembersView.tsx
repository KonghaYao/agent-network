import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { InlineNotice } from '../components/Feedback.tsx';
import { MemberPicker } from '../components/MemberPicker.tsx';
import type { MeResponse } from '../lib/api.ts';
import { canManageMembers, formatDateTime, roleLabel } from '../lib/board-rules.ts';
import { loadKnownPeople, type KnownPerson } from '../lib/people.ts';
import {
  changeProjectMemberRole,
  describeApiError,
  inviteProjectMember,
  listProjectInvitations,
  removeProjectMember,
  type ProjectDetail,
  type ProjectInvitation,
  type ProjectMember,
  type ProjectRole,
} from '../lib/project-api.ts';

const ROLE_OPTIONS: readonly ProjectRole[] = ['owner', 'admin', 'member', 'viewer'];

export function MembersView({
  project,
  me,
  onChanged,
}: {
  readonly project: ProjectDetail;
  readonly me: MeResponse;
  readonly onChanged: () => void;
}) {
  const [members, setMembers] = useState<readonly ProjectMember[]>(project.members);
  const [invitations, setInvitations] = useState<readonly ProjectInvitation[]>([]);
  const [invitationsError, setInvitationsError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [people, setPeople] = useState<readonly KnownPerson[]>([]);
  const [peopleLoading, setPeopleLoading] = useState(true);
  const [invitees, setInvitees] = useState<readonly string[]>([]);
  const [inviteRole, setInviteRole] = useState<ProjectRole>('member');
  const [inviting, setInviting] = useState(false);
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const canManage = canManageMembers(project.project.role);
  const iAmOwner = project.project.role === 'owner';

  useEffect(() => {
    setMembers(project.members);
  }, [project.members]);

  const loadInvitations = useCallback(async () => {
    if (!canManage) return;
    try {
      const rows = await listProjectInvitations(project.project.id);
      setInvitations(rows);
      setInvitationsError(null);
    } catch (error) {
      setInvitationsError(describeApiError(error));
    }
  }, [canManage, project.project.id]);

  useEffect(() => {
    void loadInvitations();
  }, [loadInvitations]);

  useEffect(() => {
    let active = true;
    void loadKnownPeople().then((rows) => {
      if (!active) return;
      setPeople(rows);
      setPeopleLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const onInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (inviting || invitees.length === 0) return;
    setInviting(true);
    setNotice(null);
    const created: string[] = [];
    const failed: string[] = [];
    for (const inviteeUserId of invitees) {
      try {
        await inviteProjectMember(project.project.id, { inviteeUserId, role: inviteRole });
        created.push(
          people.find((person) => person.userId === inviteeUserId)?.displayName ??
            inviteeUserId.slice(0, 8),
        );
      } catch (error) {
        const who =
          people.find((person) => person.userId === inviteeUserId)?.displayName ??
          inviteeUserId.slice(0, 8);
        failed.push(`${who}：${describeApiError(error)}`);
      }
    }
    setInvitees([]);
    setInviting(false);
    setNotice(
      [
        created.length === 0 ? null : `已创建 ${String(created.length)} 个邀请：${created.join('、')}。`,
        ...failed,
      ]
        .filter((line): line is string => line !== null)
        .join(' '),
    );
    await loadInvitations();
    onChanged();
  };

  const onChangeRole = async (member: ProjectMember, role: ProjectRole) => {
    if (role === member.role) return;
    setBusyMemberId(member.userId);
    setNotice(null);
    try {
      const updated = await changeProjectMemberRole(
        project.project.id,
        member.userId,
        role,
      );
      setMembers((current) =>
        current.map((row) => (row.userId === updated.userId ? updated : row)),
      );
      onChanged();
    } catch (error) {
      setNotice(describeApiError(error));
    } finally {
      setBusyMemberId(null);
    }
  };

  const onRemove = async (member: ProjectMember) => {
    setBusyMemberId(member.userId);
    setNotice(null);
    try {
      await removeProjectMember(project.project.id, member.userId);
      setMembers((current) => current.filter((row) => row.userId !== member.userId));
      setRemoving(null);
      onChanged();
    } catch (error) {
      setNotice(describeApiError(error));
    } finally {
      setBusyMemberId(null);
    }
  };

  return (
    <section className="project-section" aria-labelledby="members-title">
      <div className="board-head">
        <div className="section-heading">
          <h2 id="members-title">Members</h2>
          <span className="count">{members.length}</span>
        </div>
        <span className="readonly-note">你的项目角色：{roleLabel(project.project.role)}</span>
      </div>

      {notice === null ? null : (
        <InlineNotice tone="info" role="status">
          {notice}
        </InlineNotice>
      )}

      <div className="member-table-wrap">
        <table className="member-table">
          <caption className="sr-only">项目成员与角色</caption>
          <thead>
            <tr>
              <th scope="col">成员</th>
              <th scope="col">类型</th>
              <th scope="col">角色</th>
              <th scope="col">加入时间</th>
              {canManage ? <th scope="col">操作</th> : null}
            </tr>
          </thead>
          <tbody>
            {members.map((member) => {
              const roleLocked =
                !canManage ||
                (project.project.role === 'admin' &&
                  (member.role === 'owner' || member.role === 'admin'));
              return (
                <tr key={member.userId}>
                  <td>
                    <span className="member-name">
                      {member.displayName}
                      {member.userId === me.user.id ? '（你）' : ''}
                    </span>
                    <span className="member-id">{member.userId.slice(0, 8)}</span>
                  </td>
                  <td>
                    <span className="kind-chip kind-muted">
                      {member.kind === 'agent' ? 'Agent' : '人类'}
                    </span>
                  </td>
                  <td>
                    {roleLocked ? (
                      <span className={`role role-${member.role}`}>
                        {roleLabel(member.role)}
                      </span>
                    ) : (
                      <select
                        className="role-select"
                        value={member.role}
                        disabled={busyMemberId === member.userId}
                        aria-label={`${member.displayName} 的角色`}
                        onChange={(event) =>
                          void onChangeRole(member, event.target.value as ProjectRole)
                        }
                      >
                        {(iAmOwner
                          ? ROLE_OPTIONS
                          : (['member', 'viewer'] as const)
                        ).map((role) => (
                          <option key={role} value={role}>
                            {roleLabel(role)}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="member-joined">{formatDateTime(member.joinedAt)}</td>
                  {canManage ? (
                    <td>
                      {member.role === 'owner' && !iAmOwner ? (
                        <span className="field-hint">仅所有者可管理</span>
                      ) : removing === member.userId ? (
                        <span className="inline-confirm">
                          <button
                            type="button"
                            className="danger-link"
                            disabled={busyMemberId === member.userId}
                            onClick={() => void onRemove(member)}
                          >
                            确认移除
                          </button>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => setRemoving(null)}
                          >
                            取消
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="link-button"
                          disabled={busyMemberId !== null}
                          onClick={() => setRemoving(member.userId)}
                        >
                          移除
                        </button>
                      )}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {canManage ? (
        <form className="invite-form" onSubmit={(event) => void onInvite(event)}>
          <h3>邀请成员</h3>
          <MemberPicker
            key={`invite-picker-${String(invitations.length)}`}
            label="受邀成员"
            people={people.filter((person) => person.userId !== me.user.id)}
            value={invitees}
            excludeUserIds={[me.user.id, ...members.map((member) => member.userId)]}
            allowManualId
            loading={peopleLoading}
            hint="邀请创建后处于待接受状态；受邀者需要打开下方接受链接。"
            onChange={setInvitees}
          />
          <div className="invite-actions">
            <label className="inline-select">
              <span>角色</span>
              <select
                value={inviteRole}
                onChange={(event) => setInviteRole(event.target.value as ProjectRole)}
              >
                <option value="member">成员</option>
                <option value="viewer">只读</option>
                {iAmOwner ? <option value="admin">管理员</option> : null}
                {iAmOwner ? <option value="owner">所有者</option> : null}
              </select>
            </label>
            <button
              type="submit"
              className="primary"
              disabled={inviting || invitees.length === 0}
            >
              {inviting ? '正在邀请…' : `发送邀请（${String(invitees.length)}）`}
            </button>
          </div>
        </form>
      ) : (
        <p className="section-note">只有项目所有者或管理员可以邀请、改角色或移除成员。</p>
      )}

      {canManage ? (
        <section className="invitation-list" aria-labelledby="invitations-title">
          <h3 id="invitations-title">邀请记录</h3>
          {invitationsError === null ? null : (
            <InlineNotice tone="error" role="alert">
              {invitationsError}
            </InlineNotice>
          )}
          {invitations.length === 0 ? (
            <p className="section-note">还没有邀请记录。</p>
          ) : (
            <ul>
              {invitations.slice(0, 20).map((invitation) => (
                <li key={invitation.id} className="invitation-row">
                  <span className="invitation-person">
                    {invitation.inviteeDisplayName}
                    <span className="member-id">{invitation.inviteeUserId.slice(0, 8)}</span>
                  </span>
                  <span className={`role role-${invitation.role}`}>
                    {roleLabel(invitation.role)}
                  </span>
                  <span className="invitation-status">
                    {invitationStatusLabel(invitation.status)}
                  </span>
                  {invitation.status === 'pending' ? (
                    <a
                      className="link-button"
                      href={`/projects/${project.project.id}?invitation=${invitation.id}`}
                    >
                      接受链接
                    </a>
                  ) : null}
                  <span className="member-joined">
                    {invitation.expiresAt === null
                      ? '长期有效'
                      : `到期 ${formatDateTime(invitation.expiresAt)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="section-note">
            受邀者必须用被邀请的账号打开接受链接；链接本身不授予权限，接受后才会成为项目成员。
          </p>
        </section>
      ) : null}
    </section>
  );
}

function invitationStatusLabel(status: ProjectInvitation['status']): string {
  const labels: Readonly<Record<ProjectInvitation['status'], string>> = {
    pending: '待接受',
    accepted: '已接受',
    declined: '已拒绝',
    cancelled: '已取消',
    expired: '已过期',
  };
  return labels[status];
}
