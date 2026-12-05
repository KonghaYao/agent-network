import { useMemo, useState } from 'react';
import type { KnownPerson } from '../lib/people.ts';
import { shortId } from '../lib/board-rules.ts';

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

interface MemberPickerProps {
  readonly label: string;
  readonly people: readonly KnownPerson[];
  readonly value: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  readonly excludeUserIds?: readonly string[];
  readonly allowManualId?: boolean;
  readonly hint?: string;
  readonly loading?: boolean;
}

export function MemberPicker({
  label,
  people,
  value,
  onChange,
  excludeUserIds = [],
  allowManualId = false,
  hint,
  loading = false,
}: MemberPickerProps) {
  const [search, setSearch] = useState('');
  const [manualId, setManualId] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);

  const selected = useMemo(() => new Set(value), [value]);
  const excluded = useMemo(() => new Set(excludeUserIds), [excludeUserIds]);
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return people.filter(
      (person) =>
        !excluded.has(person.userId) &&
        (term === '' || person.displayName.toLowerCase().includes(term)),
    );
  }, [people, search, excluded]);

  const toggle = (userId: string) => {
    onChange(
      selected.has(userId)
        ? value.filter((id) => id !== userId)
        : [...value, userId],
    );
  };

  const addManual = () => {
    const trimmed = manualId.trim();
    if (!UUID.test(trimmed)) {
      setManualError('请输入完整的 User ID（UUID 格式）');
      return;
    }
    if (selected.has(trimmed)) {
      setManualError('这个成员已在列表中');
      return;
    }
    setManualError(null);
    setManualId('');
    onChange([...value, trimmed]);
  };

  return (
    <fieldset className="member-picker">
      <legend className="field-label">{label}</legend>
      {hint === undefined ? null : <p className="field-hint">{hint}</p>}

      {value.length === 0 ? (
        <p className="field-hint">未选择成员</p>
      ) : (
        <ul className="picked-list" aria-label={`已选${label}`}>
          {value.map((userId) => {
            const person = people.find((row) => row.userId === userId);
            return (
              <li key={userId} className="picked-chip">
                <span>{person?.displayName ?? `User ${shortId(userId)}`}</span>
                <button
                  type="button"
                  aria-label={`移除 ${person?.displayName ?? shortId(userId)}`}
                  onClick={() => toggle(userId)}
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {loading && people.length === 0 ? (
        <p className="field-hint">正在读取会话联系人…</p>
      ) : people.length === 0 ? (
        <p className="field-hint">没有可选的会话联系人，可直接输入 User ID。</p>
      ) : (
        <>
          <input
            className="text-input"
            type="search"
            value={search}
            placeholder="按名称搜索会话联系人"
            aria-label="搜索会话联系人"
            onChange={(event) => setSearch(event.target.value)}
          />
          {visible.length === 0 ? (
            <p className="field-hint">没有匹配的联系人。</p>
          ) : (
            <ul className="candidate-list">
              {visible.map((person) => (
                <li key={person.userId}>
                  <label className="candidate-row">
                    <input
                      type="checkbox"
                      checked={selected.has(person.userId)}
                      onChange={() => toggle(person.userId)}
                    />
                    <span className="candidate-name">{person.displayName}</span>
                    <span className="kind-chip kind-muted">
                      {person.kind === 'agent' ? 'Agent' : '人类'}
                    </span>
                    <span className="candidate-id">{shortId(person.userId)}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {allowManualId ? (
        <div className="manual-id-row">
          <input
            className="text-input"
            type="text"
            value={manualId}
            placeholder="组织成员 User ID"
            aria-label="手动输入 User ID"
            onChange={(event) => {
              setManualId(event.target.value);
              setManualError(null);
            }}
          />
          <button type="button" className="secondary" onClick={addManual}>
            添加
          </button>
        </div>
      ) : null}
      {manualError === null ? null : (
        <p className="field-error" role="alert">
          {manualError}
        </p>
      )}
    </fieldset>
  );
}
