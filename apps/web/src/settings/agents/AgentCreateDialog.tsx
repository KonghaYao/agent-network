import { useState } from 'react';
import { Modal } from '../../components/Modal.tsx';
import { InlineNotice } from '../../components/Feedback.tsx';
import { createAgent } from '../../lib/agent-api.ts';
import { describeAgentError } from '../../lib/agent-rules.ts';

export function AgentCreateDialog({
  onClose,
  onCreated,
}: {
  readonly onClose: () => void;
  readonly onCreated: (agentId: string) => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [runtimeKind, setRuntimeKind] = useState('logto_m2m');
  const [runtimeRef, setRuntimeRef] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (name.trim() === '') {
      setError('请输入 Agent 名称。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const agent = await createAgent({
        name: name.trim(),
        description: description.trim() === '' ? null : description.trim(),
        runtimeKind: runtimeKind.trim() === '' ? undefined : runtimeKind.trim(),
        runtimeRef: runtimeRef.trim() === '' ? null : runtimeRef.trim(),
        avatarUrl: avatarUrl.trim() === '' ? null : avatarUrl.trim(),
      });
      onCreated(agent.id);
    } catch (caught) {
      setError(describeAgentError(caught).message);
      setBusy(false);
    }
  };

  return (
    <Modal title="新建 Agent" eyebrow="Agent" onClose={busy ? () => undefined : onClose}>
      <form
        className="stack-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span className="field-label">名称 *</span>
          <input
            value={name}
            maxLength={200}
            autoFocus
            placeholder="例如 Worker A"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">描述</span>
          <textarea
            value={description}
            maxLength={2000}
            rows={3}
            placeholder="这个 Agent 负责什么"
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <div className="field-row">
          <label className="field">
            <span className="field-label">Runtime kind</span>
            <input
              value={runtimeKind}
              maxLength={64}
              placeholder="logto_m2m"
              onChange={(event) => setRuntimeKind(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Runtime ref</span>
            <input
              value={runtimeRef}
              maxLength={200}
              placeholder="可选，运行侧引用"
              onChange={(event) => setRuntimeRef(event.target.value)}
            />
          </label>
        </div>
        <label className="field">
          <span className="field-label">头像 URL</span>
          <input
            value={avatarUrl}
            maxLength={2000}
            placeholder="https://…（可选）"
            onChange={(event) => setAvatarUrl(event.target.value)}
          />
        </label>
        <p className="field-hint">
          创建后当前人类账号成为 Owner。Agent 需要生成一次性认领码并用自己的 Logto
          M2M 身份认领后才有设备。创建操作不会返回或保存任何 Agent token。
        </p>
        {error === null ? null : (
          <InlineNotice tone="error" role="alert">
            {error}
          </InlineNotice>
        )}
        <div className="dialog-actions">
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? '创建中…' : '创建 Agent'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
