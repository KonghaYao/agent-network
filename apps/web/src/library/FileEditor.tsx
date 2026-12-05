import { useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../lib/api.ts';
import {
  encodeTextBase64,
  readFile,
  writeFile,
  type FileReadResult,
  type FileWriteResult,
} from '../lib/library-api.ts';
import {
  authorLabel,
  describeLibraryError,
  formatLibraryTime,
  isMarkdownFile,
} from './library-rules.ts';
import { MarkdownPreview } from './MarkdownPreview.tsx';

interface RequestMemory {
  readonly signature: string;
  readonly requestId: string;
}

interface ConflictState {
  readonly latest: FileReadResult;
}

export function FileEditor({
  projectId,
  file,
  onSaved,
  onCancel,
}: {
  readonly projectId: string;
  readonly file: FileReadResult;
  readonly onSaved: (result: FileWriteResult) => void;
  readonly onCancel: () => void;
}) {
  const initialText = file.contentText ?? '';
  const [content, setContent] = useState(initialText);
  const [baseVersion, setBaseVersion] = useState(file.versionId);
  const [baseSeq, setBaseSeq] = useState(file.versionSeq);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [reloading, setReloading] = useState(false);
  const [mode, setMode] = useState<'split' | 'write' | 'preview'>('split');
  const requestMemory = useRef<RequestMemory | null>(null);
  const markdown = isMarkdownFile(file.name, file.mediaType);

  const dirty = content !== initialText || baseVersion !== file.versionId;
  const canSave = !saving && dirty && conflict === null;

  const loadLatest = async (): Promise<FileReadResult | null> => {
    setReloading(true);
    try {
      return await readFile(projectId, file.fileId);
    } catch (caught) {
      const described = describeLibraryError(caught);
      setError(`读取最新版本失败：${described.message}`);
      return null;
    } finally {
      setReloading(false);
    }
  };

  const save = async (nextBase: string, nextText: string) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const dataBase64 = encodeTextBase64(nextText);
    const signature = JSON.stringify({ fileId: file.fileId, nextBase, dataBase64 });
    if (requestMemory.current?.signature !== signature) {
      requestMemory.current = { signature, requestId: crypto.randomUUID() };
    }
    try {
      const result = await writeFile(projectId, {
        requestId: requestMemory.current.requestId,
        fileId: file.fileId,
        baseVersion: nextBase,
        dataBase64,
      });
      onSaved(result);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'STALE_REVISION') {
        const latest = await loadLatest();
        if (latest !== null) {
          setConflict({ latest });
          setError(null);
        }
      } else {
        const described = describeLibraryError(caught);
        setError(`${described.title}：${described.message}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    void save(baseVersion, content);
  };

  const adoptRemote = () => {
    if (conflict === null) return;
    const latest = conflict.latest;
    if (latest.contentText === null) return;
    setContent(latest.contentText);
    setBaseVersion(latest.versionId);
    setBaseSeq(latest.versionSeq);
    setConflict(null);
    setError(null);
  };

  const continueOnLatest = () => {
    if (conflict === null) return;
    setBaseVersion(conflict.latest.versionId);
    setBaseSeq(conflict.latest.versionSeq);
    setConflict(null);
    setError(null);
  };

  const saveOnLatest = () => {
    if (conflict === null) return;
    void save(conflict.latest.versionId, content);
  };

  const refreshConflict = async () => {
    const latest = await loadLatest();
    if (latest !== null) setConflict({ latest });
  };

  const cancel = () => {
    if (dirty && !window.confirm('放弃未保存的修改？')) return;
    onCancel();
  };

  return (
    <form className="library-editor" onSubmit={onSubmit}>
      <div className="library-editor-head">
        <div>
          <h3>编辑 {file.name}</h3>
          <p className="field-hint">
            基于 v{String(baseSeq)} 保存新版本；保存不会覆盖历史版本。
            {dirty ? <span className="library-dirty"> · 有未保存修改</span> : null}
          </p>
        </div>
        <div className="library-editor-modes" role="tablist" aria-label="编辑视图">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'write'}
            onClick={() => setMode('write')}
          >
            编辑
          </button>
          {markdown ? (
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'split'}
              onClick={() => setMode('split')}
            >
              分栏
            </button>
          ) : null}
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'preview'}
            onClick={() => setMode('preview')}
          >
            预览
          </button>
        </div>
      </div>

      {conflict === null ? null : (
        <section className="library-conflict" aria-labelledby="library-conflict-title">
          <div className="library-conflict-head">
            <div>
              <p className="eyebrow">版本冲突</p>
              <h4 id="library-conflict-title">
                远端已有 v{String(conflict.latest.versionSeq)}，你的本地输入仍然保留
              </h4>
              <p className="field-hint">
                {authorLabel(conflict.latest)} 于 {formatLibraryTime(conflict.latest.createdAt)}{' '}
                保存。请选择如何合并；直接保存会用旧基础版本再次冲突。
              </p>
            </div>
            <button
              className="secondary"
              type="button"
              disabled={reloading}
              onClick={() => void refreshConflict()}
            >
              {reloading ? '重读中…' : '重读最新版本'}
            </button>
          </div>
          {conflict.latest.contentText === null ? (
            <div className="library-conflict-binary">
              <p className="muted">最新版本不是可内联编辑的文本，无法在编辑器中合并。</p>
              {conflict.latest.download === null ? null : (
                <a
                  className="ghost button-link"
                  href={conflict.latest.download.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  下载最新版本
                </a>
              )}
            </div>
          ) : (
            <pre className="library-conflict-remote" aria-label="远端最新内容">
              {conflict.latest.contentText}
            </pre>
          )}
          <div className="library-conflict-actions">
            <button
              className="secondary"
              type="button"
              disabled={conflict.latest.contentText === null}
              onClick={adoptRemote}
            >
              采用远端最新
            </button>
            <button className="ghost" type="button" onClick={continueOnLatest}>
              保留本地，基于最新继续编辑
            </button>
            <button
              className="primary"
              type="button"
              disabled={saving || conflict.latest.contentText === null}
              onClick={saveOnLatest}
            >
              {saving ? '正在保存…' : '用本地内容基于最新保存'}
            </button>
          </div>
        </section>
      )}

      <div className={`library-editor-grid mode-${mode}`}>
        {mode === 'preview' ? null : (
          <label className="library-editor-write">
            <span className="sr-only">文件内容</span>
            <textarea
              className="library-editor-area"
              value={content}
              spellCheck={false}
              autoFocus
              onChange={(event) => setContent(event.target.value)}
            />
          </label>
        )}
        {mode === 'write' ? null : (
          <div className="library-editor-preview" aria-label="内容预览">
            {markdown ? (
              <MarkdownPreview source={content} />
            ) : (
              <pre className="library-source">{content}</pre>
            )}
          </div>
        )}
      </div>

      {error === null ? null : (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      <div className="library-editor-actions">
        <button className="ghost" type="button" disabled={saving} onClick={cancel}>
          取消
        </button>
        <button className="primary" type="submit" disabled={!canSave}>
          {saving ? '正在保存…' : '保存新版本'}
        </button>
      </div>
    </form>
  );
}
