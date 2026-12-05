import { useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { InlineNotice } from '../../components/Feedback.tsx';
import {
  archiveAgent,
  disableAgent,
  pauseAgent,
  resumeAgent,
  restoreAgent,
  type AgentRevocationSummary,
  type AgentStateResult,
  type AgentView,
} from '../../lib/agent-api.ts';
import {
  canOwnerAct,
  describeAgentError,
  isArchived,
} from '../../lib/agent-rules.ts';

type DialogKind = 'pause' | 'disable' | 'archive' | null;

function revokedSummary(revoked: AgentRevocationSummary): string {
  return [
    `身份绑定 ${revoked.identityBindings}`,
    `设备 ${revoked.devices}`,
    `设备绑定 ${revoked.deviceBindings}`,
    `连接 ${revoked.connections}`,
    `认领码 ${revoked.claimCodes}`,
  ].join(' · ');
}

export function LifecycleSection({
  agent,
  onChanged,
}: {
  readonly agent: AgentView;
  readonly onChanged: () => void;
}) {
  const owner = canOwnerAct(agent);
  const manager = agent.myRole === 'owner' || agent.myRole === 'manager';
  const archived = isArchived(agent);
  const paused = agent.suspendedAt !== null;
  const disabled = agent.status === 'disabled';
  const active = agent.status === 'active';
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<AgentStateResult | null>(null);

  const run = async () => {
    if (dialog === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (dialog === 'pause') {
        const result = await pauseAgent(agent.id, reason);
        setLastResult(null);
        setNotice(result.changed ? 'Agent 已暂停。' : 'Agent 已经是暂停状态。');
      } else if (dialog === 'disable') {
        const result = await disableAgent(agent.id, reason);
        setLastResult(result);
        setNotice('Agent 已禁用，旧身份与设备已失效。');
      } else {
        const result = await archiveAgent(agent.id, reason);
        setLastResult(result);
        setNotice('Agent 已归档，当前页面转为只读。');
      }
      setDialog(null);
      setReason('');
      onChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await resumeAgent(agent.id);
      setLastResult(null);
      setNotice(result.changed ? 'Agent 已恢复运行。' : 'Agent 已经是运行状态。');
      onChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await restoreAgent(agent.id);
      setLastResult(null);
      setNotice('Agent 已恢复为运行状态。旧身份与设备不会自动恢复，需要重新认领。');
      onChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel" aria-labelledby="lifecycle-title" data-testid="agent-lifecycle">
      <div className="panel-head">
        <div>
          <h2 id="lifecycle-title">运行状态</h2>
          <p className="muted">
            暂停保留身份与设备但停止投递；禁用撤销身份、设备、连接与认领码；归档后只读。
          </p>
        </div>
      </div>

      {archived ? (
        <InlineNotice tone="warning">
          已归档的 Agent 不能配置、暂停、禁用、移交或生成认领码；历史记录仍可查看。
        </InlineNotice>
      ) : null}

      {!archived ? (
        <div className="lifecycle-actions">
          {active && !paused && manager ? (
            <button
              className="secondary"
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null);
                setReason('');
                setDialog('pause');
              }}
            >
              暂停
            </button>
          ) : null}
          {paused && active ? (
            <button className="secondary" type="button" disabled={busy} onClick={() => void resume()}>
              {busy ? '处理中…' : '恢复运行'}
            </button>
          ) : null}
          {active && manager ? (
            <button
              className="danger"
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null);
                setReason('');
                setDialog('disable');
              }}
            >
              禁用
            </button>
          ) : null}
          {disabled && owner ? (
            <button className="primary" type="button" disabled={busy} onClick={() => void restore()}>
              {busy ? '处理中…' : '恢复 Agent'}
            </button>
          ) : null}
          {owner ? (
            <button
              className="danger"
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null);
                setReason('');
                setDialog('archive');
              }}
            >
              归档
            </button>
          ) : null}
        </div>
      ) : null}

      {!archived && !manager ? (
        <p className="section-note">你的角色没有运行状态管理权限。</p>
      ) : null}
      {disabled && !owner ? (
        <p className="section-note">只有 Owner 可以恢复已禁用的 Agent。</p>
      ) : null}

      {paused ? (
        <div className="state-facts">
          <span className="role">已暂停</span>
          <span>
            {agent.suspendedReason === null || agent.suspendedReason.trim() === ''
              ? '未填写暂停原因'
              : agent.suspendedReason}
          </span>
        </div>
      ) : null}

      {notice === null ? null : (
        <InlineNotice tone="info" role="status">
          {notice}
        </InlineNotice>
      )}
      {lastResult === null ? null : (
        <div className="revocation-result" data-testid="revocation-result">
          <strong>已撤销：{revokedSummary(lastResult.revoked)}</strong>
          <p className="field-hint">
            旧 token 与旧设备会在下一次请求时被拒绝。{lastResult.requiresClaim
              ? '重新启用后必须生成新的认领码并用新的 Logto M2M 身份认领。'
              : ''}
          </p>
        </div>
      )}
      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}

      {dialog === null ? null : (
        <ConfirmDialog
          title={
            dialog === 'pause'
              ? '暂停 Agent？'
              : dialog === 'disable'
                ? '禁用 Agent？'
                : '归档 Agent？'
          }
          eyebrow="运行状态"
          description={
            dialog === 'pause' ? (
              '暂停后 Agent 仍保留身份与设备，但任务与消息投递会返回 AGENT_UNAVAILABLE。'
            ) : dialog === 'disable' ? (
              <>
                禁用会立即撤销：
                <ul className="confirm-list">
                  <li>所有身份绑定，旧 M2M token 立即失去作用。</li>
                  <li>所有 Agent 设备、设备绑定与连接。</li>
                  <li>活动认领码，未完成投递也会受影响。</li>
                </ul>
                恢复后 Agent 不会自动回到旧设备，必须重新认领。
              </>
            ) : (
              <>
                归档是不可逆的只读状态：不再允许配置、暂停、恢复、移交或生成认领码。
                归档会撤销所有身份、设备、连接与活动认领码。
              </>
            )
          }
          confirmLabel={
            dialog === 'pause' ? '确认暂停' : dialog === 'disable' ? '确认禁用' : '确认归档'
          }
          tone={dialog === 'pause' ? 'primary' : 'danger'}
          busy={busy}
          error={error}
          onConfirm={() => void run()}
          onClose={() => {
            if (!busy) setDialog(null);
          }}
        >
          <label className="field">
            <span className="field-label">原因（可选）</span>
            <textarea
              value={reason}
              rows={2}
              maxLength={500}
              placeholder="记录操作原因"
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
        </ConfirmDialog>
      )}
    </section>
  );
}
