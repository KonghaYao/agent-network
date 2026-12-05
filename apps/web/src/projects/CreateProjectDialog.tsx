import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MemberPicker } from '../components/MemberPicker.tsx';
import { Modal } from '../components/Modal.tsx';
import { InlineNotice } from '../components/Feedback.tsx';
import type { KnownPerson } from '../lib/people.ts';
import { loadKnownPeople } from '../lib/people.ts';
import {
  createProject,
  describeApiError,
  type CreateProjectInput,
} from '../lib/project-api.ts';

interface CreateProjectDialogProps {
  readonly userId: string;
  readonly onClose: () => void;
  readonly onCreated: (projectId: string) => void;
}

interface RequestMemory {
  readonly signature: string;
  readonly requestId: string;
}

export function CreateProjectDialog({ userId, onClose, onCreated }: CreateProjectDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [members, setMembers] = useState<readonly string[]>([]);
  const [groupEnabled, setGroupEnabled] = useState(false);
  const [groupTitle, setGroupTitle] = useState('');
  const [people, setPeople] = useState<readonly KnownPerson[]>([]);
  const [peopleLoading, setPeopleLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestMemory = useRef<RequestMemory | null>(null);

  useEffect(() => {
    let active = true;
    void loadKnownPeople().then((rows) => {
      if (!active) return;
      setPeople(rows);
      setPeopleLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const trimmedName = name.trim();
    if (trimmedName === '') {
      setError('项目名称不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    const payload = {
      name: trimmedName,
      ...(description.trim() === '' ? {} : { description: description.trim() }),
      ...(members.length === 0 ? {} : { memberUserIds: members }),
      ...(groupEnabled
        ? { createGroup: groupTitle.trim() === '' ? {} : { title: groupTitle.trim() } }
        : {}),
    };
    const signature = JSON.stringify(payload);
    if (requestMemory.current?.signature !== signature) {
      requestMemory.current = { signature, requestId: crypto.randomUUID() };
    }
    const input: CreateProjectInput = {
      requestId: requestMemory.current.requestId,
      ...payload,
    };
    try {
      const project = await createProject(input);
      onCreated(project.project.id);
    } catch (caught) {
      setError(describeApiError(caught));
      setBusy(false);
    }
  };

  return (
    <Modal title="新建项目" eyebrow="项目" onClose={onClose} wide>
      <form className="stack-form" onSubmit={(event) => void onSubmit(event)}>
        <label className="field">
          <span>项目名称</span>
          <input
            type="text"
            value={name}
            maxLength={200}
            required
            autoComplete="off"
            placeholder="例如：移动端发布"
            onChange={(event) => setName(event.target.value)}
          />
        </label>

        <label className="field">
          <span>项目描述（可选）</span>
          <textarea
            value={description}
            rows={3}
            maxLength={20000}
            placeholder="目标、范围或交付物"
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>

        <MemberPicker
          label="项目成员（可选）"
          people={people}
          value={members}
          excludeUserIds={[userId]}
          allowManualId
          loading={peopleLoading}
          hint="创建者自动成为所有者；这里选择的人会直接加入项目。"
          onChange={setMembers}
        />

        <div className="check-row">
          <label className="inline-check">
            <input
              type="checkbox"
              checked={groupEnabled}
              onChange={(event) => setGroupEnabled(event.target.checked)}
            />
            <span>同时创建项目群聊</span>
          </label>
          {groupEnabled ? (
            <input
              className="text-input"
              type="text"
              value={groupTitle}
              maxLength={120}
              placeholder="群名称（留空使用项目名）"
              aria-label="项目群名称"
              onChange={(event) => setGroupTitle(event.target.value)}
            />
          ) : null}
        </div>

        {error === null ? null : (
          <InlineNotice tone="error" role="alert">
            {error}
          </InlineNotice>
        )}

        <div className="dialog-actions">
          <button className="ghost" type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? '正在创建…' : '创建项目'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
