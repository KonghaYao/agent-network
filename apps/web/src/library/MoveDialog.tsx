import { useState, type FormEvent } from 'react';
import { InlineNotice } from '../components/Feedback.tsx';
import { Modal } from '../components/Modal.tsx';
import { moveFile, type FileEntryView } from '../lib/library-api.ts';
import {
  describeLibraryError,
  normalizeLibraryPath,
  validateLibraryPath,
} from './library-rules.ts';

export function MoveDialog({
  projectId,
  entry,
  onClose,
  onMoved,
}: {
  readonly projectId: string;
  readonly entry: FileEntryView;
  readonly onClose: () => void;
  readonly onMoved: (entry: FileEntryView) => void;
}) {
  const [path, setPath] = useState(entry.path);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalized = normalizeLibraryPath(path);
  const pathError = validateLibraryPath(normalized);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (pathError !== null) {
      setError(pathError);
      return;
    }
    if (normalized === entry.path) {
      setError('新路径与当前路径相同');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await moveFile(projectId, entry.fileId ?? entry.id, {
        path: normalized,
        expectedRevision: entry.revision,
      });
      onMoved(result.entry);
    } catch (caught) {
      const described = describeLibraryError(caught);
      setError(
        described.code === 'STALE_REVISION'
          ? '文件刚刚被其他人移动或更新；列表已刷新，请确认新路径后重试。'
          : `${described.title}：${described.message}`,
      );
      setBusy(false);
    }
  };

  return (
    <Modal title="移动或重命名" eyebrow="Library" onClose={onClose}>
      <form className="stack-form" onSubmit={(event) => void onSubmit(event)}>
        <p className="muted">
          输入同一 Library 空间内的完整路径。只能位于 Research、Decisions 或 Deliverables
          模板目录下；目标路径已存在时服务端会拒绝。
        </p>
        <label className="field">
          <span>新路径</span>
          <input
            type="text"
            value={path}
            required
            autoFocus
            autoComplete="off"
            onChange={(event) => setPath(event.target.value)}
          />
        </label>
        {pathError === null ? null : <p className="field-error">{pathError}</p>}
        <p className="field-hint">
          当前版本 revision：<code>{String(entry.revision)}</code>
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
          <button className="primary" type="submit" disabled={busy || pathError !== null}>
            {busy ? '正在移动…' : '移动文件'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
