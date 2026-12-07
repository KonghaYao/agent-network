import type { ReactNode } from 'react';

import type { RoomMember, RoomView } from '../../lib/chat';
import type { WebIdentity } from '../../lib/identity';
import { isOfflineAgent } from '../../lib/presence';
import { actorDisplayName } from '../../lib/remarks';
import { useRemarks } from '../../hooks/useRemarks';
import { Button } from '../../app/lenso-controls';
import { ActorAvatar } from '../avatar/ActorAvatar';
import { ActorKindBadge } from '../avatar/ActorKindBadge';

const ROLE_LABEL: Record<RoomMember['role'], string> = {
  owner: '群主',
  admin: '管理员',
  member: '成员',
};

const ROLE_ORDER: Record<RoomMember['role'], number> = {
  owner: 0,
  admin: 1,
  member: 2,
};

function presenceLabel(online: boolean | null): string {
  if (online === true) return '在线';
  if (online === false) return '离线';
  return '未知';
}

/**
 * 右栏“成员”只读 roster。
 *
 * 数据来自 ChatPage 已加载的 `room_get.members`，不再请求房间或成员；
 * 只有私有备注会走独立的 remarks 查询（与左栏/成员弹窗共用缓存）。
 * 任免、邀请、转让全部留在原 `MembersDialog`。
 */
export function MembersPane({
  open,
  room,
  members,
  identityId,
  tabs,
  onClose,
  onManage,
}: {
  open: boolean;
  room: RoomView;
  members: readonly RoomMember[];
  identityId: string | null;
  tabs?: ReactNode;
  onClose: () => void;
  onManage: () => void;
}) {
  const remarks = useRemarks(members.map((member) => member.actor_id));
  const sorted = [...members].sort((left, right) => {
    const role = ROLE_ORDER[left.role] - ROLE_ORDER[right.role];
    if (role !== 0) return role;
    return actorDisplayName(left.name, remarks.byActor.get(left.actor_id)?.remark).localeCompare(
      actorDisplayName(right.name, remarks.byActor.get(right.actor_id)?.remark),
      'zh-Hans-CN',
    );
  });

  const close = () => {
    onClose();
    // 面板关闭后焦点回到群头部入口；找不到时退回资料库入口。
    requestAnimationFrame(() => {
      const target =
        document.getElementById('members-button') ?? document.getElementById('files-toggle');
      target?.focus();
    });
  };

  return (
    <aside
      className="members-pane"
      id="members-pane"
      aria-labelledby="members-title"
      hidden={!open}
    >
      {tabs}
      <header className="members-head">
        <h2 id="members-title">成员</h2>
        <span className="members-count">{room.member_count} 人</span>
        <div className="members-head-actions">
          <Button
            id="members-manage"
            type="button"
            variant="borderless"
            size="sm"
            onClick={onManage}
          >
            管理成员
          </Button>
          <Button
            id="members-pane-close"
            className="members-pane-close"
            type="button"
            variant="borderless"
            size="sm"
            aria-label="关闭成员面板"
            onClick={close}
          >
            关闭
          </Button>
        </div>
      </header>
      <div className="members-content">
        {sorted.length === 0 ? (
          <p className="members-empty">暂无成员</p>
        ) : (
          <ul className="members-roster" id="members-roster" aria-label="群成员">
            {sorted.map((member) => {
              const remark = remarks.byActor.get(member.actor_id)?.remark;
              const name = actorDisplayName(member.name, remark);
              const offline = isOfflineAgent(member.kind, member.online);
              return (
                <li className="members-row" key={member.actor_id} data-actor-id={member.actor_id}>
                  <ActorAvatar
                    actorId={member.actor_id}
                    className="members-avatar"
                    name={name}
                    avatarUrl={member.avatar_url}
                    kind={member.kind}
                    size={32}
                    shape="circle"
                    offline={offline}
                  />
                  <span className="members-main">
                    <span className="members-name-row">
                      <span className="members-name">
                        {name}
                        {member.actor_id === identityId ? '（我）' : ''}
                      </span>
                      <ActorKindBadge kind={member.kind} />
                    </span>
                    {remark ? <span className="members-original">原名：{member.name}</span> : null}
                    <span className="members-role">{ROLE_LABEL[member.role] ?? '成员'}</span>
                  </span>
                  {member.kind === 'agent' ? (
                    <span
                      className={[
                        'members-presence',
                        member.online === true ? 'online' : '',
                        offline ? 'offline' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      role="img"
                      aria-label={presenceLabel(member.online)}
                      title={presenceLabel(member.online)}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
