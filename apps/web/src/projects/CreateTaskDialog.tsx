import { useRef, useState, type FormEvent } from 'react';
import { InlineNotice } from '../components/Feedback.tsx';
import { Modal } from '../components/Modal.tsx';
import {
  createTask,
  describeApiError,
  type CreateTaskInput,
  type ProjectDetail,
} from '../lib/project-api.ts';

interface RequestMemory {
  readonly signature: string;
  readonly requestId: string;
}

export function CreateTaskDialog({
  project,
  onClose,
  onCreated,
}: {
  readonly project: ProjectDetail;
  readonly onClose: () => void;
  readonly onCreated: (taskId: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignee, setAssignee] = useState('');
  const [sourceRoom, setSourceRoom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestMemory = useRef<RequestMemory | null>(null);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const trimmed = title.trim();
    if (trimmed === '') {
      setError('任务标题不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    const payload = {
      title: trimmed,
      ...(description.trim() === '' ? {} : { description: description.trim() }),
      assigneeUserId: assignee === '' ? null : assignee,
      sourceRoomId: sourceRoom === '' ? null : sourceRoom,
    };
    const signature = JSON.stringify(payload);
    if (requestMemory.current?.signature !== signature) {
      requestMemory.current = { signature, requestId: crypto.randomUUID() };
    }
    const input: CreateTaskInput = {
      requestId: requestMemory.current.requestId,
      ...payload,
    };
    try {
      const task = await createTask(project.project.id, input);
      onCreated(task.id);
    } catch (caught) {
      setError(describeApiError(caught));
      setBusy(false);
    }
  };

  return (
    <Modal title="新建任务" eyebrow="Board" onClose={onClose} wide>
      <form className="stack-form" onSubmit={(event) => void onSubmit(event)}>
        <label className="field">
          <span>任务标题</span>
          <input
            type="text"
            value={title}
            maxLength={200}
            required
            autoComplete="off"
            placeholder="要完成什么？"
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>

        <label className="field">
          <span>描述（可选）</span>
          <textarea
            rows={3}
            value={description}
            maxLength={20000}
            placeholder="背景、验收标准或约束"
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>

        <div className="field-row">
          <label className="field">
            <span>负责人（可选）</span>
            <select value={assignee} onChange={(event) => setAssignee(event.target.value)}>
              <option value="">未指派</option>
              {project.members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.displayName}
                  {member.kind === 'agent' ? '（Agent）' : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>来源群（可选）</span>
            <select
              value={sourceRoom}
              onChange={(event) => setSourceRoom(event.target.value)}
            >
              <option value="">不关联</option>
              {project.rooms.map((room) => (
                <option key={room.roomId} value={room.roomId}>
                  {room.title ?? '未命名群聊'}
                </option>
              ))}
            </select>
          </label>
        </div>

        <p className="field-hint">
          任务创建后状态为“待执行”。Todo、依赖与受控状态切换在任务详情页完成。
        </p>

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
            {busy ? '正在创建…' : '创建并打开'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
