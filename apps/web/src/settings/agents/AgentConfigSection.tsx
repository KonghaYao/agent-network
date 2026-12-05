import { useEffect, useState } from 'react';
import { InlineNotice } from '../../components/Feedback.tsx';
import { configureAgent, type AgentView } from '../../lib/agent-api.ts';
import { canConfigure, describeAgentError, isArchived } from '../../lib/agent-rules.ts';

export function AgentConfigSection({
  agent,
  onUpdated,
}: {
  readonly agent: AgentView;
  readonly onUpdated: (agent: AgentView) => void;
}) {
  const editable = canConfigure(agent);
  const [name, setName] = useState(agent.displayName);
  const [description, setDescription] = useState(agent.description ?? '');
  const [avatarUrl, setAvatarUrl] = useState(agent.avatarUrl ?? '');
  const [runtimeKind, setRuntimeKind] = useState(agent.profile.runtimeKind);
  const [runtimeRef, setRuntimeRef] = useState(agent.profile.runtimeRef ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setName(agent.displayName);
    setDescription(agent.description ?? '');
    setAvatarUrl(agent.avatarUrl ?? '');
    setRuntimeKind(agent.profile.runtimeKind);
    setRuntimeRef(agent.profile.runtimeRef ?? '');
  }, [agent]);

  const submit = async () => {
    if (name.trim() === '') {
      setError('名称不能为空。');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await configureAgent(agent.id, {
        name: name.trim(),
        description: description.trim() === '' ? null : description.trim(),
        avatarUrl: avatarUrl.trim() === '' ? null : avatarUrl.trim(),
        runtimeKind: runtimeKind.trim() === '' ? undefined : runtimeKind.trim(),
        runtimeRef: runtimeRef.trim() === '' ? null : runtimeRef.trim(),
      });
      onUpdated(updated);
      setNotice('配置已保存。');
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel" aria-labelledby="config-title" data-testid="agent-config">
      <div className="panel-head">
        <div>
          <h2 id="config-title">配置</h2>
          <p className="muted">名称、头像、描述与运行字段。不会展示或修改任何 token。</p>
        </div>
        {isArchived(agent) ? <span className="role role-viewer">只读</span> : null}
      </div>

      {!editable && !isArchived(agent) ? (
        <InlineNotice tone="warning">只有 Owner 或 Manager 可以修改配置。</InlineNotice>
      ) : null}

      <form
        className="stack-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="field-row">
          <label className="field">
            <span className="field-label">名称</span>
            <input
              value={name}
              maxLength={200}
              disabled={!editable || busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">头像 URL</span>
            <input
              value={avatarUrl}
              maxLength={2000}
              disabled={!editable || busy}
              placeholder="https://…（可留空）"
              onChange={(event) => setAvatarUrl(event.target.value)}
            />
          </label>
        </div>
        <label className="field">
          <span className="field-label">描述</span>
          <textarea
            value={description}
            rows={3}
            maxLength={2000}
            disabled={!editable || busy}
            placeholder="Agent 的职责与边界"
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <div className="field-row">
          <label className="field">
            <span className="field-label">Runtime kind</span>
            <input
              value={runtimeKind}
              maxLength={64}
              disabled={!editable || busy}
              placeholder="logto_m2m"
              onChange={(event) => setRuntimeKind(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Runtime ref</span>
            <input
              value={runtimeRef}
              maxLength={200}
              disabled={!editable || busy}
              placeholder="可选"
              onChange={(event) => setRuntimeRef(event.target.value)}
            />
          </label>
        </div>
        {error === null ? null : (
          <InlineNotice tone="error" role="alert">
            {error}
          </InlineNotice>
        )}
        {notice === null ? null : (
          <InlineNotice tone="info" role="status">
            {notice}
          </InlineNotice>
        )}
        {editable ? (
          <div className="form-actions">
            <button className="primary" type="submit" disabled={busy}>
              {busy ? '保存中…' : '保存配置'}
            </button>
          </div>
        ) : null}
      </form>
    </section>
  );
}
