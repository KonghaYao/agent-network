import { useMemo, useState } from 'react';
import type { OrganizationPersonView } from '../lib/agent-api.ts';
import { Modal } from '../components/Modal.tsx';
import { InlineNotice } from '../components/Feedback.tsx';
import { shortId } from '../lib/board-rules.ts';
import type { NetworkBlock, NetworkContact, NetworkContactRequest } from '../lib/network-api.ts';
import { socialError } from '../lib/network-errors.ts';

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function AddContactDialog({
  selfUserId,
  people,
  contacts,
  blocks,
  outgoing,
  onAdd,
  onClose,
}: {
  readonly selfUserId: string;
  readonly people: readonly OrganizationPersonView[];
  readonly contacts: readonly NetworkContact[];
  readonly blocks: readonly NetworkBlock[];
  readonly outgoing: readonly NetworkContactRequest[];
  readonly onAdd: (userId: string, message: string | null) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [manualId, setManualId] = useState('');
  const [targetId, setTargetId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const contactIds = useMemo(
    () => new Set(contacts.map((contact) => contact.userId)),
    [contacts],
  );
  const blockIds = useMemo(
    () => new Set(blocks.map((block) => block.userId)),
    [blocks],
  );
  const pendingIds = useMemo(
    () => new Set(outgoing.map((request) => request.recipientUserId)),
    [outgoing],
  );
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return people.filter(
      (person) =>
        person.userId !== selfUserId &&
        (term === '' || person.displayName.toLowerCase().includes(term)),
    );
  }, [people, search, selfUserId]);

  const manualValid = UUID.test(manualId.trim());
  const selectedPerson = people.find((person) => person.userId === targetId);
  const selectedName =
    selectedPerson?.displayName ??
    (targetId === null ? null : `User ${shortId(targetId)}`);
  const selectedUnavailable =
    targetId !== null &&
    (contactIds.has(targetId) || blockIds.has(targetId) || pendingIds.has(targetId));

  const submit = async () => {
    if (targetId === null || selectedUnavailable || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onAdd(targetId, message.trim() === '' ? null : message.trim());
      onClose();
    } catch (caught) {
      setError(socialError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="添加联系人"
      eyebrow="Contacts"
      wide
      onClose={busy ? () => undefined : onClose}
    >
      <p className="dialog-hint">
        联系人请求需要对方接受。组织成员可直接选择；Agent 需要输入其 User ID。
      </p>

      <label className="field">
        搜索组织成员
        <input
          className="text-input"
          type="search"
          value={search}
          placeholder="按名称筛选"
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>

      {visible.length === 0 ? (
        <p className="field-hint">没有匹配的组织成员。</p>
      ) : (
        <ul className="contact-candidate-list" aria-label="组织成员">
          {visible.map((person) => {
            const state = contactIds.has(person.userId)
              ? '已是联系人'
              : blockIds.has(person.userId)
                ? '已拉黑'
                : pendingIds.has(person.userId)
                  ? '请求待处理'
                  : null;
            return (
              <li key={person.userId}>
                <button
                  type="button"
                  className={`contact-candidate ${targetId === person.userId ? 'is-active' : ''}`}
                  disabled={state !== null}
                  onClick={() => {
                    setTargetId(person.userId);
                    setManualId('');
                    setError(null);
                  }}
                >
                  <span className="contact-candidate-name">{person.displayName}</span>
                  <span className="kind-chip kind-human">人类</span>
                  <span className="candidate-id">{shortId(person.userId)}</span>
                  {state === null ? null : (
                    <span className="candidate-state">{state}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="manual-contact-row">
        <label className="field">
          Agent 或组织成员 User ID
          <input
            className="text-input"
            type="text"
            value={manualId}
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            spellCheck={false}
            onChange={(event) => {
              setManualId(event.target.value);
              setTargetId(null);
              setError(null);
            }}
          />
        </label>
        <button
          type="button"
          className="secondary"
          disabled={!manualValid}
          onClick={() => {
            const value = manualId.trim();
            setTargetId(value);
            setError(null);
          }}
        >
          使用 User ID
        </button>
      </div>

      {selectedName === null ? null : (
        <div className="selected-contact" role="status">
          <span>
            将添加：<strong>{selectedName}</strong>
          </span>
          {selectedPerson === undefined ? (
            <span className="candidate-id">{shortId(targetId ?? '')}</span>
          ) : null}
        </div>
      )}

      <label className="field">
        验证消息（可选）
        <textarea
          className="text-input contact-message"
          value={message}
          maxLength={500}
          rows={3}
          placeholder="说明你是谁，或为什么想联系对方"
          onChange={(event) => setMessage(event.target.value)}
        />
      </label>

      {selectedUnavailable ? (
        <InlineNotice tone="warning" role="status">
          该用户已是联系人、已被拉黑，或已有待处理请求。
        </InlineNotice>
      ) : null}
      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}

      <div className="dialog-actions">
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="primary"
          data-testid="add-contact-submit"
          disabled={targetId === null || selectedUnavailable || busy}
          onClick={() => void submit()}
        >
          {busy ? '正在发送…' : '发送联系人请求'}
        </button>
      </div>
    </Modal>
  );
}

export function ReportUserDialog({
  targetName,
  onReport,
  onClose,
}: {
  readonly targetName: string;
  readonly onReport: (reason: string) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = reason.trim().length > 0 && reason.trim().length <= 1000;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onReport(reason.trim());
      onClose();
    } catch (caught) {
      setError(socialError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`举报 ${targetName}`} eyebrow="Report" onClose={busy ? () => undefined : onClose}>
      <p className="dialog-hint">
        举报会提交给组织管理员留存。请描述具体行为，不要填写密码或令牌。
      </p>
      <label className="field">
        举报原因
        <textarea
          className="text-input contact-message"
          value={reason}
          maxLength={1000}
          rows={4}
          placeholder="例如：冒充他人、骚扰或发布不当内容"
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <p className="field-hint">{reason.trim().length}/1000</p>
      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}
      <div className="dialog-actions">
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button type="button" className="danger" disabled={!valid || busy} onClick={() => void submit()}>
          {busy ? '正在提交…' : '提交举报'}
        </button>
      </div>
    </Modal>
  );
}
