import { useRef, useState, type FormEvent } from 'react';
import { InlineNotice } from '../components/Feedback.tsx';
import { Modal } from '../components/Modal.tsx';
import {
  encodeTextBase64,
  writeFile,
  type FileEntryView,
} from '../lib/library-api.ts';
import {
  describeLibraryError,
  joinLibraryPath,
  makeFileName,
  validateLibraryPath,
} from './library-rules.ts';

interface RequestMemory {
  readonly signature: string;
  readonly requestId: string;
}

export function NewFileDialog({
  projectId,
  directory,
  onClose,
  onCreated,
}: {
  readonly projectId: string;
  readonly directory: string;
  readonly onClose: () => void;
  readonly onCreated: (entry: FileEntryView) => void;
}) {
  const [name, setName] = useState('');
  const [format, setFormat] = useState<'markdown' | 'text'>('markdown');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestMemory = useRef<RequestMemory | null>(null);

  const fileName = makeFileName(name, format);
  const targetPath = fileName === '' ? joinLibraryPath(directory, '…') : joinLibraryPath(directory, fileName);
  const pathError = fileName === '' ? null : validateLibraryPath(targetPath);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (trimmed === '') {
      setError('请输入文件名');
      return;
    }
    if (/[\\/]/.test(trimmed)) {
      setError('文件名不能包含 / 或 \\；目录由当前打开的位置决定');
      return;
    }
    if (fileName === '..' || fileName === '.') {
      setError('文件名无效');
      return;
    }
    if (pathError !== null) {
      setError(pathError);
      return;
    }
    setBusy(true);
    setError(null);
    const dataBase64 = encodeTextBase64(content);
    const signature = JSON.stringify({ targetPath, dataBase64 });
    if (requestMemory.current?.signature !== signature) {
      requestMemory.current = { signature, requestId: crypto.randomUUID() };
    }
    try {
      const result = await writeFile(projectId, {
        requestId: requestMemory.current.requestId,
        path: targetPath,
        dataBase64,
      });
      onCreated(result.entry);
    } catch (caught) {
      const described = describeLibraryError(caught);
      setError(`${described.title}：${described.message}`);
      setBusy(false);
    }
  };

  return (
    <Modal title="新建文本文件" eyebrow="Library" onClose={onClose} wide>
      <form className="stack-form" onSubmit={(event) => void onSubmit(event)}>
        <div className="field-row">
          <label className="field">
            <span>文件名</span>
            <input
              type="text"
              value={name}
              maxLength={160}
              required
              autoFocus
              autoComplete="off"
              placeholder="例如 调研笔记"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="field">
            <span>格式</span>
            <select
              value={format}
              onChange={(event) => setFormat(event.target.value === 'text' ? 'text' : 'markdown')}
            >
              <option value="markdown">Markdown（.md）</option>
              <option value="text">纯文本（.txt）</option>
            </select>
          </label>
        </div>
        <p className="field-hint">
          保存到 <code className="library-path-code">{targetPath}</code>
          {fileName === '' ? '（输入名称后生成完整路径）' : '（没有扩展名时会自动补全）'}
        </p>
        <label className="field">
          <span>初始内容</span>
          <textarea
            className="library-compose-area"
            value={content}
            rows={8}
            placeholder={format === 'markdown' ? '# 标题\n\n开始记录…' : '开始记录…'}
            onChange={(event) => setContent(event.target.value)}
          />
        </label>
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
            {busy ? '正在创建…' : '创建文件'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
