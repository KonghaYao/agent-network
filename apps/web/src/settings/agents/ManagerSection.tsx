import { useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { InlineNotice } from '../../components/Feedback.tsx';
import {
  delegateManager,
  listOrganizationPeople,
  removeManager,
  type AgentManagerView,
  type AgentView,
  type OrganizationPersonView,
} from '../../lib/agent-api.ts';
import {
  canOwnerAct,
  describeAgentError,
  formatDateTime,
  shortId,
} from '../../lib/agent-rules.ts';

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function ManagerSection({
  agent,
  onChanged,
}: {
  readonly agent: AgentView;
  readonly onChanged: () => void;
}) {
  const owner = canOwnerAct(agent);
  const [people, setPeople] = useState<readonly OrganizationPersonView[]>([]);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [selected, setSelected] = useState('');
  const [manualId, setManualId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AgentManagerView | null>(null);

  useEffect(() => {
    let cancelled = false;
    void listOrganizationPeople()
      .then((rows) => {
        if (!cancelled) {
          setPeople(rows);
          setPeopleError(null);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) setPeopleError(describeAgentError(caught).message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const candidates = useMemo(() => {
    const taken = new Set(agent.managers.map((manager) => manager.userId));
    if (agent.owner !== null) taken.add(agent.owner.userId);
    return people.filter((person) => !taken.has(person.userId));
  }, [people, agent]);

  const addManager = async (managerUserId: string) => {
    if (!UUID.test(managerUserId)) {
      setError('请输入完整的组织成员 User ID（UUID）。');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await delegateManager(agent.id, managerUserId);
      setSelected('');
      setManualId('');
      setNotice('已新增 Manager。');
      onChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = async () => {
    if (removing === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await removeManager(agent.id, removing.userId);
      setRemoving(null);
      setNotice('已移除 Manager。');
      onChanged();
    } catch (caught) {
      setError(describeAgentError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel" aria-labelledby="manager-title" data-testid="agent-managers">
      <div className="panel-head">
        <div>
          <h2 id="manager-title">管理关系</h2>
          <p className="muted">
            Owner 拥有全部生命周期动作且不能在此移除；Manager 可以配置、发认领码、暂停与禁用。
          </p>
        </div>
      </div>

      <ul className="member-list">
        {agent.owner === null ? (
          <li className="member-row">
            <span className="member-name">Owner 未设置</span>
          </li>
        ) : (
          <li className="member-row" data-testid="agent-owner">
            <div>
              <span className="member-name">{agent.owner.displayName}</span>
              <span className="role role-owner">Owner</span>
            </div>
            <span className="section-note">
              自 {formatDateTime(agent.owner.since)} · {shortId(agent.owner.userId)}
            </span>
          </li>
        )}
        {agent.managers.map((manager) => (
          <li className="member-row" key={manager.userId} data-testid="agent-manager">
            <div>
              <span className="member-name">{manager.displayName}</span>
              <span className="role">Manager</span>
            </div>
            <div className="inline-actions">
              <span className="section-note">
                自 {formatDateTime(manager.since)} · {shortId(manager.userId)}
              </span>
              {owner ? (
                <button
                  type="button"
                  className="danger-link"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setRemoving(manager);
                  }}
                >
                  移除
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>

      {owner ? (
        <div className="manager-add">
          <div className="manager-add-row">
            <label className="inline-select">
              <span>组织成员</span>
              <select
                value={selected}
                disabled={busy}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="">选择一位人类成员</option>
                {candidates.map((person) => (
                  <option key={person.userId} value={person.userId}>
                    {person.displayName}（{shortId(person.userId)}）
                  </option>
                ))}
              </select>
            </label>
            <button
              className="secondary"
              type="button"
              disabled={busy || selected === ''}
              onClick={() => void addManager(selected)}
            >
              添加 Manager
            </button>
          </div>
          <div className="manager-add-row">
            <label className="filter-search">
              <span className="sr-only">手动输入组织成员 User ID</span>
              <input
                type="text"
                value={manualId}
                placeholder="或直接输入组织成员 User ID"
                disabled={busy}
                onChange={(event) => setManualId(event.target.value)}
              />
            </label>
            <button
              className="ghost"
              type="button"
              disabled={busy || manualId.trim() === ''}
              onClick={() => void addManager(manualId.trim())}
            >
              按 ID 添加
            </button>
          </div>
          {peopleError === null ? null : (
            <p className="field-hint">成员目录读取失败：{peopleError}。仍可按 User ID 添加。</p>
          )}
        </div>
      ) : (
        <p className="section-note">只有 Owner 可以增删 Manager。</p>
      )}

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

      {removing === null ? null : (
        <ConfirmDialog
          title="移除 Manager？"
          eyebrow="管理关系"
          description={
            <>
              将移除 <strong>{removing.displayName}</strong> 对这个 Agent 的管理权限。
              Owner 关系不受影响。
            </>
          }
          confirmLabel="移除 Manager"
          busy={busy}
          error={error}
          onConfirm={() => void confirmRemove()}
          onClose={() => {
            if (!busy) setRemoving(null);
          }}
        />
      )}
    </section>
  );
}
