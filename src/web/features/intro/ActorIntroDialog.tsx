import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { LIMITS } from '../../../contracts/limits';
import { Button, Input, Label } from '../../app/lenso-controls';
import { useWebSession } from '../../hooks/useWebSession';
import { formatDisplayTime } from '../../lib/display-format';
import { callTool, type McpError } from '../../lib/mcp-client';
import { queryKeys } from '../../lib/query-keys';
import { newRequestId } from '../../lib/request-id';
import { ActorAvatar } from '../avatar/ActorAvatar';
import { ActorKindBadge } from '../avatar/ActorKindBadge';
import { Modal } from '../overlays/Modal';
import { switchActorIntro, type ActorIntroTarget } from './intro-store';
import './actor-intro.css';

export interface ActorIntroOwner {
  actor_id: string;
  name: string;
}

export interface ActorIntroOwnedAgent {
  actor_id: string;
  name: string;
  avatar_url: string | null;
}

export interface ActorIntroProfile {
  actor_id: string;
  kind: 'human' | 'agent';
  name: string;
  avatar_url: string | null;
  department: string;
  agent_function: string;
  owner: ActorIntroOwner | null;
  owned_agent_count: number;
  owned_agents: ActorIntroOwnedAgent[];
  owned_agents_truncated: boolean;
  can_edit: boolean;
  updated_at: string | null;
}

function editableField(profile: ActorIntroProfile): 'department' | 'agent_function' {
  return profile.kind === 'human' ? 'department' : 'agent_function';
}

function fieldLabel(profile: ActorIntroProfile): string {
  return profile.kind === 'human' ? '部门' : '功能';
}

function fieldValue(profile: ActorIntroProfile): string {
  return profile.kind === 'human' ? profile.department : profile.agent_function;
}

/**
 * 自我介绍资料卡。
 *
 * 只通过 `network_intro_get/update` 读写；名字、头像与 metadata 不在这里
 * 修改。只读与编辑状态都由服务端 `can_edit` 决定，前端不猜测权限。
 */
export function ActorIntroDialog({
  target,
  onClose,
}: {
  target: ActorIntroTarget;
  onClose: () => void;
}) {
  const session = useWebSession();
  const token = session.session?.token ?? null;
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const intro = useQuery({
    queryKey: queryKeys.intro(target.actor_id),
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      callTool<ActorIntroProfile>(
        'network_intro_get',
        { actor_id: target.actor_id },
        { token: token ?? undefined, signal },
      ),
    retry: false,
    staleTime: 0,
    // 资料没有实时事件；每次打开重新读取，不把上一位目标的数据留在缓存。
    gcTime: 0,
  });
  const profile = intro.data;

  useEffect(() => {
    setEditing(false);
    setDraft('');
    setSubmitError('');
  }, [target.actor_id]);

  const beginEdit = () => {
    if (!profile) return;
    setDraft(fieldValue(profile));
    setSubmitError('');
    setEditing(true);
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!profile || !token || submitting) return;
    setSubmitting(true);
    setSubmitError('');
    const field = editableField(profile);
    try {
      const updated = await callTool<ActorIntroProfile>(
        'network_intro_update',
        {
          request_id: newRequestId('web_intro'),
          actor_id: profile.actor_id,
          [field]: draft,
        },
        { token },
      );
      queryClient.setQueryData(queryKeys.intro(profile.actor_id), updated);
      setEditing(false);
      setDraft(fieldValue(updated));
    } catch (error) {
      const failure = error as McpError;
      setSubmitError(failure.message || '保存自我介绍失败');
      if (failure.code === 'PERMISSION_DENIED') {
        // 权限可能已在其他端变化；回到服务端结果，不在前端假装成功。
        setEditing(false);
        await intro.refetch();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const reading = session.status === 'loading' || intro.isLoading;
  const failure = intro.error as McpError | null;
  const updated = profile?.updated_at
    ? formatDisplayTime(profile.updated_at, { mode: 'detail' }).display
    : '';

  return (
    <Modal
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="资料"
      titleId="actor-intro-title"
      contentId="actor-intro-dialog"
      className="actor-intro-card"
    >
      <div className="actor-intro-body">
        {reading ? (
          <p className="actor-intro-status" role="status">
            正在读取资料…
          </p>
        ) : !token ? (
          <p className="actor-intro-status" role="alert">
            浏览器身份尚未就绪，请刷新后重试。
          </p>
        ) : failure ? (
          <div className="actor-intro-status" role="alert">
            <p>{failure.code === 'PERMISSION_DENIED' ? '没有权限查看该资料。' : failure.message}</p>
            <Button type="button" onClick={() => void intro.refetch()}>
              重试
            </Button>
          </div>
        ) : profile ? (
          <>
            <header className="actor-intro-head">
              <ActorAvatar
                actorId={profile.actor_id}
                name={profile.name}
                avatarUrl={profile.avatar_url}
                kind={profile.kind}
                brandFallback
                size={52}
                shape="circle"
              />
              <div className="actor-intro-identity">
                <h3>
                  <span id="actor-intro-name">{profile.name}</span>
                  <ActorKindBadge kind={profile.kind} />
                </h3>
                <p className="actor-intro-kind">
                  {profile.kind === 'agent' ? 'Agent' : '人'}
                  {updated ? ` · 更新于 ${updated}` : ''}
                </p>
              </div>
              {profile.can_edit && !editing ? (
                <Button
                  id="actor-intro-edit"
                  type="button"
                  className="actor-intro-edit"
                  onClick={beginEdit}
                >
                  编辑
                </Button>
              ) : null}
            </header>

            <dl className="actor-intro-fields">
              <dt>{fieldLabel(profile)}</dt>
              <dd id="actor-intro-field">
                {fieldValue(profile) || <span className="muted">未填写</span>}
              </dd>
              {profile.kind === 'agent' ? (
                <>
                  <dt>所属人</dt>
                  <dd id="actor-intro-owner">
                    {profile.owner ? (
                      profile.owner.name
                    ) : (
                      <span className="muted">未认领</span>
                    )}
                  </dd>
                </>
              ) : null}
            </dl>

            {editing ? (
              <form id="actor-intro-form" className="actor-intro-form" onSubmit={(event) => void save(event)}>
                <div className="field">
                  <Label htmlFor="actor-intro-input">{fieldLabel(profile)}</Label>
                  <Input
                    id="actor-intro-input"
                    type="text"
                    autoFocus
                    maxLength={
                      profile.kind === 'human'
                        ? LIMITS.introDepartmentMax
                        : LIMITS.introFunctionMax
                    }
                    autoComplete="off"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    aria-describedby={submitError ? 'actor-intro-error' : undefined}
                  />
                  <span className="actor-intro-hint">
                    单行文本，留空保存即清除。姓名仍通过原有改名入口修改。
                  </span>
                </div>
                {submitError ? (
                  <p id="actor-intro-error" className="field-error" role="alert">
                    {submitError}
                  </p>
                ) : null}
                <div className="actor-intro-form-actions">
                  <Button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setEditing(false);
                      setSubmitError('');
                    }}
                  >
                    取消
                  </Button>
                  <Button type="submit" className="primary" disabled={submitting}>
                    {submitting ? '正在保存…' : '保存'}
                  </Button>
                </div>
              </form>
            ) : submitError ? (
              <p id="actor-intro-error" className="field-error" role="alert">
                {submitError}
              </p>
            ) : null}

            {profile.kind === 'human' ? (
              <section className="actor-intro-owned" aria-labelledby="actor-intro-owned-title">
                <h4 id="actor-intro-owned-title">
                  拥有的 Agent
                  <span className="actor-intro-count">{profile.owned_agent_count}</span>
                </h4>
                {profile.owned_agents.length === 0 ? (
                  <p className="actor-intro-empty">
                    {profile.owned_agent_count > 0 ? '暂无可查看的 Agent' : '暂无'}
                  </p>
                ) : (
                  <ul>
                    {profile.owned_agents.map((agent) => (
                      <li key={agent.actor_id} className="actor-intro-owned-item">
                        <ActorAvatar
                          actorId={agent.actor_id}
                          name={agent.name}
                          avatarUrl={agent.avatar_url}
                          kind="agent"
                          brandFallback
                          size={28}
                          shape="circle"
                        />
                        <span className="actor-intro-owned-name">{agent.name}</span>
                        {profile.can_edit ? (
                          <Button
                            type="button"
                            className="actor-intro-owned-edit"
                            aria-label={`编辑 ${agent.name} 的介绍`}
                            onClick={() =>
                              switchActorIntro({ actor_id: agent.actor_id, name: agent.name })
                            }
                          >
                            编辑介绍
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
                {profile.owned_agents_truncated ? (
                  <p className="actor-intro-empty">
                    仅展示前 {profile.owned_agents.length} 个，共 {profile.owned_agent_count} 个未归档 Agent。
                  </p>
                ) : null}
              </section>
            ) : null}

            <p className="actor-intro-note" role="note">
              自我介绍仅用于展示，不改变权限、排序或消息投递。
            </p>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
