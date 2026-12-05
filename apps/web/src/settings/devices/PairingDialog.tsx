import { useState } from 'react';
import { Modal } from '../../components/Modal.tsx';
import { InlineNotice } from '../../components/Feedback.tsx';
import { describeAgentError } from '../../lib/agent-rules.ts';
import { createPairingCode, type PairingCodeView } from '../../lib/device-api.ts';

export function PairingDialog({
  onClose,
  onCreated,
}: {
  readonly onClose: () => void;
  readonly onCreated: (pairing: PairingCodeView) => void;
}) {
  const [deviceName, setDeviceName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (deviceName.trim() === '') {
      setError('请输入设备名称，例如「办公室笔记本」。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const pairing = await createPairingCode(deviceName.trim());
      onCreated(pairing);
    } catch (caught) {
      setError(describeAgentError(caught).message);
      setBusy(false);
    }
  };

  return (
    <Modal title="生成配对码" eyebrow="人类设备" onClose={busy ? () => undefined : onClose}>
      <form
        className="stack-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span className="field-label">设备名称 *</span>
          <input
            value={deviceName}
            maxLength={200}
            autoFocus
            placeholder="例如：办公室笔记本"
            onChange={(event) => setDeviceName(event.target.value)}
          />
        </label>
        <p className="field-hint">
          配对码只属于当前人类账号，一次性使用，默认 5 分钟后过期。码只在本页显示一次，
          刷新后无法再取回。请勿把码发给其他账号。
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
            {busy ? '生成中…' : '生成配对码'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
