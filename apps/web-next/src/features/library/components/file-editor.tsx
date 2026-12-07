import { useRef, useState, type FormEvent } from 'react';
import { LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { FileReadResult, FileWriteResult } from '@/lib/api/types';
import { readProjectFile, writeProjectText } from '../api';
import { authorLabel, formatLibraryTime, isMarkdownFile } from '../lib/file-kind';
import { describeLibraryError, isStaleRevision } from '../lib/library-errors';
import { MarkdownPreview } from './markdown-preview';

interface RequestMemory {
  readonly signature: string;
  readonly requestId: string;
}

interface FileEditorProps {
  readonly projectId: string;
  readonly file: FileReadResult;
  readonly onCancel: () => void;
  readonly onSaved: (result: FileWriteResult) => void;
}

export function FileEditor({ projectId, file, onCancel, onSaved }: FileEditorProps) {
  const initialText = file.contentText ?? '';
  const [content, setContent] = useState(initialText);
  const [baselineText, setBaselineText] = useState(initialText);
  const [baseVersion, setBaseVersion] = useState(file.versionId);
  const [baseSeq, setBaseSeq] = useState(file.versionSeq);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<FileReadResult | null>(null);
  const [reloading, setReloading] = useState(false);
  const [mode, setMode] = useState<'split' | 'write' | 'preview'>('split');
  const requestMemory = useRef<RequestMemory | null>(null);
  const markdown = isMarkdownFile(file.name, file.mediaType);

  const dirty = content !== baselineText;
  const canSave = !saving && dirty && conflict === null;

  const loadLatest = async (): Promise<FileReadResult | null> => {
    setReloading(true);
    try {
      return await readProjectFile(projectId, file.fileId);
    } catch (caught) {
      setError(`读取最新版本失败：${describeLibraryError(caught).message}`);
      return null;
    } finally {
      setReloading(false);
    }
  };

  const save = async (nextBase: string, nextText: string) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const signature = JSON.stringify([file.fileId, nextBase, nextText]);
    if (requestMemory.current?.signature !== signature) {
      requestMemory.current = { signature, requestId: crypto.randomUUID() };
    }
    try {
      const result = await writeProjectText(projectId, {
        requestId: requestMemory.current.requestId,
        fileId: file.fileId,
        baseVersion: nextBase,
        text: nextText,
      });
      onSaved(result);
    } catch (caught) {
      if (isStaleRevision(caught)) {
        const latest = await loadLatest();
        if (latest !== null) {
          setConflict(latest);
          setError(null);
        }
      } else {
        setError(describeLibraryError(caught).message);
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
    if (conflict === null || conflict.contentText === null) return;
    setContent(conflict.contentText);
    setBaselineText(conflict.contentText);
    setBaseVersion(conflict.versionId);
    setBaseSeq(conflict.versionSeq);
    setConflict(null);
    setError(null);
  };

  const continueOnLatest = () => {
    if (conflict === null) return;
    setBaseVersion(conflict.versionId);
    setBaseSeq(conflict.versionSeq);
    setConflict(null);
    setError(null);
  };

  const saveOnLatest = () => {
    if (conflict === null || conflict.contentText === null) return;
    void save(conflict.versionId, content);
  };

  const cancel = () => {
    if (dirty && !window.confirm('放弃未保存的修改？')) return;
    onCancel();
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={onSubmit}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium">编辑 {file.name}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            基于 v{baseSeq} 保存新版本；历史版本不会被覆盖。
            {dirty ? <span className="ml-1 text-foreground">· 有未保存修改</span> : null}
          </p>
        </div>
        <div className="flex items-center gap-1" role="tablist" aria-label="编辑视图">
          <Button
            type="button"
            size="sm"
            variant={mode === 'write' ? 'secondary' : 'ghost'}
            role="tab"
            aria-selected={mode === 'write'}
            onClick={() => setMode('write')}
          >
            编辑
          </Button>
          {markdown ? (
            <Button
              type="button"
              size="sm"
              variant={mode === 'split' ? 'secondary' : 'ghost'}
              role="tab"
              aria-selected={mode === 'split'}
              onClick={() => setMode('split')}
            >
              分栏
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant={mode === 'preview' ? 'secondary' : 'ghost'}
            role="tab"
            aria-selected={mode === 'preview'}
            onClick={() => setMode('preview')}
          >
            预览
          </Button>
        </div>
      </div>

      {conflict === null ? null : (
        <section
          aria-labelledby="library-conflict-title"
          className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-[10px] font-medium tracking-wide text-amber-700 uppercase dark:text-amber-400">
                版本冲突
              </p>
              <h3 id="library-conflict-title" className="mt-1 text-sm font-medium">
                远端已有 v{conflict.versionSeq}，你的本地输入仍然保留
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {authorLabel(conflict)} 于 {formatLibraryTime(conflict.createdAt)}{' '}
                保存。请选择如何合并， 直接保存会继续使用旧基础版本并再次冲突。
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={reloading}
              onClick={() => {
                void loadLatest().then((latest) => {
                  if (latest !== null) setConflict(latest);
                });
              }}
            >
              {reloading ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
              重读最新
            </Button>
          </div>
          {conflict.contentText === null ? (
            <p className="mt-3 text-xs text-muted-foreground">
              最新版本不是可内联编辑的文本，无法在编辑器中合并。
              {conflict.download === null ? null : (
                <a
                  className="ml-1 underline underline-offset-2"
                  href={conflict.download.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  下载最新版本
                </a>
              )}
            </p>
          ) : (
            <pre
              aria-label="远端最新内容"
              className="mt-3 max-h-48 overflow-auto rounded-lg border bg-background p-2 font-mono text-xs whitespace-pre-wrap"
            >
              {conflict.contentText}
            </pre>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={conflict.contentText === null}
              onClick={adoptRemote}
            >
              采用远端最新
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={continueOnLatest}>
              保留本地，基于最新继续编辑
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || conflict.contentText === null}
              onClick={saveOnLatest}
            >
              {saving ? '正在保存…' : '用本地内容基于最新保存'}
            </Button>
          </div>
        </section>
      )}

      <div
        className={
          mode === 'split' && markdown
            ? 'grid min-h-[360px] gap-3 lg:grid-cols-2'
            : 'grid min-h-[360px]'
        }
      >
        {mode === 'preview' ? null : (
          <div className="flex min-h-[360px] flex-col">
            <span className="sr-only">文件内容</span>
            <Textarea
              aria-label="文件内容"
              value={content}
              spellCheck={false}
              onChange={(event) => setContent(event.target.value)}
              className="h-full min-h-[360px] flex-1 resize-y font-mono text-xs leading-6"
            />
          </div>
        )}
        {mode === 'write' ? null : (
          <div
            aria-label="内容预览"
            className="max-h-[65vh] overflow-auto rounded-lg border bg-background p-4"
          >
            {markdown ? (
              <MarkdownPreview source={content} />
            ) : (
              <pre className="font-mono text-xs leading-6 whitespace-pre-wrap">{content}</pre>
            )}
          </div>
        )}
      </div>

      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={cancel}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={!canSave}>
          {saving ? '正在保存…' : '保存新版本'}
        </Button>
      </div>
    </form>
  );
}
