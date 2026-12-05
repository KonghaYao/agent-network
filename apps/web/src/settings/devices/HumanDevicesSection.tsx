import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { EmptyBlock, InlineNotice, LoadingBlock } from '../../components/Feedback.tsx';
import { describeAgentError, formatDateTime, formatRelative } from '../../lib/agent-rules.ts';
import {
  cancelPairingCode,
  confirmPairingCode,
  listDevices,
  revokeDevice,
  type DeviceView,
  type PairingCodeView,
} from '../../lib/device-api.ts';
import { DeviceCard } from './DeviceCard.tsx';
import { PairingDialog } from './PairingDialog.tsx';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly devices: readonly DeviceView[] };

export function HumanDevicesSection() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [creating, setCreating] = useState(false);
  const [pairing, setPairing] = useState<PairingCodeView | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [revoking, setRevoking] = useState<DeviceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const devices = await listDevices();
      setState({ kind: 'ready', devices });
    } catch (caught) {
      setState({ kind: 'error', message: describeAgentError(caught).message });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const cancelCode = async () => {
    if (pairing === null) return;
    setPairingBusy(true);
    setError(null);
    try {
      await cancelPairingCode(pairing.id);
      setPairing(null);
      setNotice('配对码已取消，不能再使用。');
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setPairingBusy(false);
    }
  };

  const confirm = async () => {
    if (codeInput.trim() === '') {
      setError('请输入配对码。');
      return;
    }
    setConfirmBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await confirmPairingCode(codeInput.trim());
      setCodeInput('');
      setNotice(`设备「${result.device.name}」已配对。`);
      await load();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const confirmRevoke = async () => {
    if (revoking === null) return;
    setBusy(true);
    setError(null);
    try {
      await revokeDevice(revoking.id);
      setRevoking(null);
      setNotice('设备已撤销，旧连接会失败；需要重新配对才能使用新设备。');
      await load();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const devices = state.kind === 'ready' ? state.devices : [];
  const activeCount = devices.filter((device) => device.status === 'active').length;

  return (
    <section className="panel" aria-labelledby="human-devices-title" data-testid="human-devices">
      <div className="panel-head">
        <div>
          <h2 id="human-devices-title">我的设备</h2>
          <p className="muted">
            当前人类账号下 {activeCount} 台活跃设备 / 共 {devices.length} 台。设备配对码一次性有效。
          </p>
        </div>
        <button className="secondary" type="button" onClick={() => setCreating(true)}>
          生成配对码
        </button>
      </div>

      {notice === null ? null : (
        <InlineNotice tone="info" role="status">
          {notice}
          <button type="button" className="link-button" onClick={() => setNotice(null)}>
            知道了
          </button>
        </InlineNotice>
      )}
      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}

      {pairing === null ? null : (
        <div className="pairing-reveal" data-testid="revealed-pairing-code">
          <div className="claim-reveal-head">
            <strong>配对码（仅本次显示）</strong>
            <span className="role">有效至 {formatDateTime(pairing.expiresAt)}</span>
          </div>
          <code className="claim-code-value">{pairing.code}</code>
          <p className="field-hint">
            在另一个浏览器或设备上输入这个码即可配对为「{pairing.deviceName}」。一次性使用，
            剩余 {formatRelative(pairing.expiresAt)}；刷新或离开页面后无法再次查看。
          </p>
          <div className="inline-actions">
            <button
              className="danger-link"
              type="button"
              disabled={pairingBusy}
              onClick={() => void cancelCode()}
            >
              {pairingBusy ? '取消中…' : '取消这个配对码'}
            </button>
            <button className="ghost" type="button" onClick={() => setPairing(null)}>
              我已保存，关闭
            </button>
          </div>
        </div>
      )}

      <form
        className="pairing-confirm"
        onSubmit={(event) => {
          event.preventDefault();
          void confirm();
        }}
      >
        <label className="filter-search">
          <span className="field-label">已有配对码？</span>
          <input
            type="text"
            value={codeInput}
            placeholder="输入配对码，在当前浏览器完成配对"
            disabled={confirmBusy}
            onChange={(event) => setCodeInput(event.target.value)}
          />
        </label>
        <button className="primary" type="submit" disabled={confirmBusy || codeInput.trim() === ''}>
          {confirmBusy ? '配对中…' : '确认配对'}
        </button>
      </form>
      <p className="field-hint">
        配对码只对生成它的账号有效；一次性使用，过期或已使用时服务端会明确拒绝，不会创建重复设备。
      </p>

      {state.kind === 'loading' ? <LoadingBlock label="正在读取设备…" compact /> : null}
      {state.kind === 'error' ? (
        <InlineNotice tone="error" role="alert">
          {state.message}
          <button type="button" className="link-button" onClick={() => void load()}>
            重试
          </button>
        </InlineNotice>
      ) : null}
      {state.kind === 'ready' && devices.length === 0 ? (
        <EmptyBlock
          icon="⌁"
          title="还没有人类设备"
          description="生成配对码，在另一台浏览器或设备上确认后，这里会出现设备与最近连接。"
        />
      ) : null}
      {devices.length > 0 ? (
        <ul className="device-list">
          {devices.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              showActivity
              testId={`human-device-${device.id}`}
              action={
                device.status === 'active' ? (
                  <button
                    className="danger-link"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setError(null);
                      setRevoking(device);
                    }}
                  >
                    撤销设备
                  </button>
                ) : null
              }
            />
          ))}
        </ul>
      ) : null}

      {creating ? (
        <PairingDialog
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setCreating(false);
            setPairing(created);
            setError(null);
          }}
        />
      ) : null}

      {revoking === null ? null : (
        <ConfirmDialog
          title="撤销设备？"
          eyebrow="人类设备"
          description={
            <>
              撤销 <strong>{revoking.name}</strong> 后，该设备上的连接会关闭，后续请求会被拒绝。
              需要重新配对才能恢复访问；撤销不会影响你的其他设备。
            </>
          }
          confirmLabel="撤销设备"
          busy={busy}
          error={error}
          onConfirm={() => void confirmRevoke()}
          onClose={() => {
            if (!busy) setRevoking(null);
          }}
        />
      )}
    </section>
  );
}
