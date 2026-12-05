import { useCallback, useEffect, useState } from 'react';
import { EmptyBlock, ErrorBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import {
  encodeTextBase64,
  listFileHistory,
  readFile,
  revokeShare,
  writeFile,
  type FileEntryView,
  type FileHistoryResult,
  type FileReadResult,
  type FileVersionView,
} from '../lib/library-api.ts';
import {
  authorLabel,
  describeLibraryError,
  downloadTextFile,
  formatBytes,
  formatExpiry,
  formatLibraryTime,
  isMarkdownFile,
} from './library-rules.ts';
import { FileEditor } from './FileEditor.tsx';
import { MarkdownPreview } from './MarkdownPreview.tsx';
import { MoveDialog } from './MoveDialog.tsx';
import { ShareDialog } from './ShareDialog.tsx';

type ReadState =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'error';
      readonly status: number;
      readonly code: string;
      readonly title: string;
      readonly message: string;
    }
  | { readonly kind: 'ready'; readonly file: FileReadResult };

type HistoryState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly result: FileHistoryResult;
      readonly versions: readonly FileVersionView[];
    };

export function FilePanel({
  projectId,
  fileId,
  versionId,
  canWrite,
  onClose,
  onChanged,
  onOpenVersion,
}: {
  readonly projectId: string;
  readonly fileId: string;
  readonly versionId: string | null;
  readonly canWrite: boolean;
  readonly onClose: () => void;
  readonly onChanged: () => void;
  readonly onOpenVersion: (fileId: string, versionId: string | null) => void;
}) {
  const [state, setState] = useState<ReadState>({ kind: 'loading' });
  const [refresh, setRefresh] = useState(0);
  const [tab, setTab] = useState<'content' | 'history'>('content');
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');
  const [editing, setEditing] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [history, setHistory] = useState<HistoryState | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ticketRevoked, setTicketRevoked] = useState(false);
  const [ticketBusy, setTicketBusy] = useState(false);

  useEffect(() => {
    setEditing(false);
    setMoveOpen(false);
    setShareOpen(false);
    setNotice(null);
    setActionError(null);
  }, [fileId]);

  useEffect(() => {
    setEditing(false);
    setHistory(null);
    setTab('content');
  }, [versionId]);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    setTicketRevoked(false);
    readFile(projectId, fileId, versionId ?? undefined)
      .then((file) => {
        if (cancelled) return;
        setState({ kind: 'ready', file });
        setViewMode(isMarkdownFile(file.name, file.mediaType) ? 'preview' : 'source');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const described = describeLibraryError(error);
        setState({
          kind: 'error',
          status: described.status,
          code: described.code,
          title: described.title,
          message: described.message,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, fileId, versionId, refresh]);

  const loadHistory = useCallback(
    async (cursor?: string) => {
      if (cursor === undefined) setHistory({ kind: 'loading' });
      try {
        const result = await listFileHistory(projectId, fileId, {
          ...(cursor === undefined ? {} : { cursor }),
          limit: 50,
        });
        setHistory((previous) => {
          const versions =
            cursor !== undefined && previous?.kind === 'ready'
              ? [...previous.versions, ...result.versions]
              : result.versions;
          return { kind: 'ready', result, versions };
        });
      } catch (error) {
        const described = describeLibraryError(error);
        setHistory({ kind: 'error', message: `${described.title}：${described.message}` });
      }
    },
    [projectId, fileId],
  );

  useEffect(() => {
    if (tab === 'history' && history === null) void loadHistory();
  }, [tab, history, loadHistory]);

  const reload = () => {
    setRefresh((value) => value + 1);
    setHistory(null);
    onChanged();
  };

  const restoreVersion = async (version: FileVersionView) => {
    setRestoringId(version.versionId);
    setActionError(null);
    setNotice(null);
    try {
      const pinned = await readFile(projectId, fileId, version.versionId);
      if (pinned.contentText === null) {
        throw new Error('该版本过大或为二进制，无法恢复为可编辑文本新版本');
      }
      const head = await readFile(projectId, fileId);
      const result = await writeFile(projectId, {
        requestId: crypto.randomUUID(),
        fileId,
        baseVersion: head.versionId,
        dataBase64: encodeTextBase64(pinned.contentText),
      });
      setNotice(
        `已将 v${String(version.versionSeq)} 恢复为新的 v${String(result.entry.versionSeq)}。历史版本仍然保留。`,
      );
      setTab('content');
      setRefresh((value) => value + 1);
      setHistory(null);
      onChanged();
      onOpenVersion(fileId, null);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code: unknown }).code === 'STALE_REVISION'
      ) {
        setActionError('文件在恢复期间被其他人更新；已重新读取最新版本，请确认后重试。');
        setRefresh((value) => value + 1);
        setHistory(null);
      } else if (error instanceof Error && !('status' in error)) {
        setActionError(error.message);
      } else {
        const described = describeLibraryError(error);
        setActionError(`${described.title}：${described.message}`);
      }
    } finally {
      setRestoringId(null);
    }
  };

  const revokeTicket = async () => {
    if (state.kind !== 'ready' || state.file.download === null) return;
    setTicketBusy(true);
    setActionError(null);
    try {
      await revokeShare(state.file.download.shareId);
      setTicketRevoked(true);
    } catch (error) {
      const described = describeLibraryError(error);
      setActionError(`${described.title}：${described.message}`);
    } finally {
      setTicketBusy(false);
    }
  };

  if (state.kind === 'loading') {
    return (
      <section className="library-panel" aria-label="文件">
        <button className="ghost library-back" type="button" onClick={onClose}>
          ← 返回文件列表
        </button>
        <LoadingBlock label="正在读取文件…" />
      </section>
    );
  }

  if (state.kind === 'error') {
    return (
      <section className="library-panel" aria-label="文件">
        <button className="ghost library-back" type="button" onClick={onClose}>
          ← 返回文件列表
        </button>
        <ErrorBlock
          title={state.title}
          message={state.message}
          onRetry={() => setRefresh((value) => value + 1)}
        >
          {versionId === null ? null : (
            <button className="secondary" type="button" onClick={() => onOpenVersion(fileId, null)}>
              查看最新版本
            </button>
          )}
        </ErrorBlock>
      </section>
    );
  }

  const file = state.file;
  const pinned = versionId !== null;
  const markdown = isMarkdownFile(file.name, file.mediaType);
  const utf8 = file.encoding === 'utf8' && file.contentText !== null;
  const entry: FileEntryView = {
    id: file.fileId,
    kind: 'file',
    name: file.name,
    path: file.path,
    revision: file.revision,
    createdAt: file.createdAt,
    fileId: file.fileId,
    versionId: file.versionId,
    versionSeq: file.versionSeq,
    hash: file.hash,
    sizeBytes: file.sizeBytes,
    mediaType: file.mediaType,
    authorUserId: file.authorUserId,
    authorActorId: file.authorActorId,
    authorName: file.authorName,
    expiresAt: null,
  };

  return (
    <section className="library-panel" aria-labelledby="library-file-title">
      <div className="library-panel-topline">
        <button className="ghost library-back" type="button" onClick={onClose}>
          ← 返回文件列表
        </button>
        <div className="library-panel-actions">
          {canWrite && utf8 && !pinned && !editing ? (
            <button className="secondary" type="button" onClick={() => setEditing(true)}>
              编辑
            </button>
          ) : null}
          {canWrite ? (
            <>
              <button className="ghost" type="button" onClick={() => setMoveOpen(true)}>
                移动/重命名
              </button>
              <button className="ghost" type="button" onClick={() => setShareOpen(true)}>
                分享
              </button>
            </>
          ) : null}
          {utf8 ? (
            <button
              className="ghost"
              type="button"
              onClick={() =>
                downloadTextFile(file.name, file.contentText ?? '', file.mediaType)
              }
            >
              下载原文
            </button>
          ) : null}
        </div>
      </div>

      <header className="library-file-head">
        <div className="library-file-title-row">
          <h2 id="library-file-title">{file.name}</h2>
          {pinned ? (
            <span className="library-pinned">固定版本 v{String(file.versionSeq)}</span>
          ) : (
            <span className="library-version-badge">当前 v{String(file.versionSeq)}</span>
          )}
        </div>
        <p className="library-file-path">{file.path}</p>
        <p className="library-file-meta">
          <span>{authorLabel(file)}</span>
          <span>{formatBytes(file.sizeBytes)}</span>
          <span>{file.mediaType === '' ? '未知类型' : file.mediaType}</span>
          <span>{formatLibraryTime(file.createdAt)}</span>
        </p>
        {pinned ? (
          <div className="library-pinned-actions">
            <button
              className="secondary"
              type="button"
              onClick={() => onOpenVersion(fileId, null)}
            >
              回到最新版本
            </button>
            <span className="field-hint">固定版本即使源文件继续更新也保持可读。</span>
          </div>
        ) : null}
      </header>

      {notice === null ? null : (
        <InlineNotice tone="info" role="status">
          {notice}
        </InlineNotice>
      )}
      {actionError === null ? null : (
        <InlineNotice tone="error" role="alert">
          {actionError}
        </InlineNotice>
      )}
      {!canWrite ? (
        <InlineNotice tone="info">
          只读：viewer 角色可以查看、搜索和下载，不能新建、编辑、移动或分享文件。
        </InlineNotice>
      ) : null}

      {editing && utf8 ? (
        <FileEditor
          key={file.versionId}
          projectId={projectId}
          file={file}
          onCancel={() => setEditing(false)}
          onSaved={(result) => {
            setEditing(false);
            setNotice(`已保存为 v${String(result.entry.versionSeq)}。`);
            setRefresh((value) => value + 1);
            setHistory(null);
            onChanged();
          }}
        />
      ) : (
        <>
          <div className="library-tabs" role="tablist" aria-label="文件视图">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'content'}
              onClick={() => setTab('content')}
            >
              文件
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'history'}
              onClick={() => setTab('history')}
            >
              历史版本
            </button>
          </div>

          {tab === 'content' ? (
            <div className="library-content">
              {utf8 ? (
                <>
                  <div className="library-view-toggle" role="group" aria-label="内容显示方式">
                    {markdown ? (
                      <button
                        type="button"
                        aria-pressed={viewMode === 'preview'}
                        onClick={() => setViewMode('preview')}
                      >
                        预览
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-pressed={viewMode === 'source'}
                      onClick={() => setViewMode('source')}
                    >
                      原文
                    </button>
                  </div>
                  {markdown && viewMode === 'preview' ? (
                    <MarkdownPreview source={file.contentText ?? ''} />
                  ) : (
                    <pre className="library-source">{file.contentText ?? ''}</pre>
                  )}
                </>
              ) : (
                <div className="library-download-panel">
                  <EmptyBlock
                    icon="↓"
                    title="此文件不在页面内预览"
                    description="文件较大或为二进制格式，避免把不完整内容伪装成预览。请通过短时下载链接获取原始文件。"
                  >
                    {file.download === null || ticketRevoked ? (
                      <p className="field-hint">
                        下载链接已撤销或不可用。重新读取文件可生成新的 5 分钟链接。
                      </p>
                    ) : (
                      <>
                        <a
                          className="primary button-link"
                          href={file.download.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          下载文件
                        </a>
                        <p className="field-hint">
                          临时链接到期：{formatExpiry(file.download.expiresAt)}。不是长期交付链接。
                        </p>
                        <button
                          className="danger-link"
                          type="button"
                          disabled={ticketBusy}
                          onClick={() => void revokeTicket()}
                        >
                          {ticketBusy ? '正在撤销…' : '撤销本次下载链接'}
                        </button>
                      </>
                    )}
                  </EmptyBlock>
                </div>
              )}

              <details className="library-meta-details">
                <summary>文件信息</summary>
                <dl>
                  <div>
                    <dt>版本</dt>
                    <dd>v{String(file.versionSeq)}</dd>
                  </div>
                  <div>
                    <dt>Revision</dt>
                    <dd>{String(file.revision)}</dd>
                  </div>
                  <div>
                    <dt>大小</dt>
                    <dd>{formatBytes(file.sizeBytes)}</dd>
                  </div>
                  <div>
                    <dt>SHA-256</dt>
                    <dd className="library-hash">{file.hash}</dd>
                  </div>
                  <div>
                    <dt>作者</dt>
                    <dd>{authorLabel(file)}</dd>
                  </div>
                  <div>
                    <dt>更新时间</dt>
                    <dd>{formatLibraryTime(file.createdAt)}</dd>
                  </div>
                </dl>
                {Object.keys(file.metadata).length === 0 ? null : (
                  <pre className="library-metadata">
                    {JSON.stringify(file.metadata, null, 2)}
                  </pre>
                )}
              </details>
            </div>
          ) : (
            <HistoryList
              state={history}
              canWrite={canWrite}
              restoringId={restoringId}
              onRetry={() => void loadHistory()}
              onMore={(cursor) => void loadHistory(cursor)}
              onOpen={(version) => {
                setTab('content');
                onOpenVersion(fileId, version.versionId);
              }}
              onRestore={(version) => void restoreVersion(version)}
            />
          )}
        </>
      )}

      {moveOpen ? (
        <MoveDialog
          projectId={projectId}
          entry={entry}
          onClose={() => setMoveOpen(false)}
          onMoved={(moved) => {
            setMoveOpen(false);
            setNotice(`文件已移动到 ${moved.path}。`);
            setRefresh((value) => value + 1);
            setHistory(null);
            onChanged();
          }}
        />
      ) : null}
      {shareOpen ? (
        <ShareDialog
          projectId={projectId}
          fileId={file.fileId}
          versionId={file.versionId}
          versionSeq={file.versionSeq}
          name={file.name}
          onClose={() => setShareOpen(false)}
        />
      ) : null}
    </section>
  );
}

function HistoryList({
  state,
  canWrite,
  restoringId,
  onRetry,
  onMore,
  onOpen,
  onRestore,
}: {
  readonly state: HistoryState | null;
  readonly canWrite: boolean;
  readonly restoringId: string | null;
  readonly onRetry: () => void;
  readonly onMore: (cursor: string) => void;
  readonly onOpen: (version: FileVersionView) => void;
  readonly onRestore: (version: FileVersionView) => void;
}) {
  if (state === null || state.kind === 'loading') {
    return <LoadingBlock label="正在读取版本历史…" compact />;
  }
  if (state.kind === 'error') {
    return <ErrorBlock title="版本历史加载失败" message={state.message} onRetry={onRetry} />;
  }
  if (state.versions.length === 0) {
    return (
      <EmptyBlock
        icon="◷"
        title="没有历史版本"
        description="这个文件还没有可读取的版本记录。"
      />
    );
  }
  return (
    <div className="library-history">
      <ul className="library-history-list">
        {state.versions.map((version) => (
          <li key={version.versionId} className="library-history-row">
            <div className="library-history-version">
              <strong>v{String(version.versionSeq)}</strong>
              <span>{formatLibraryTime(version.createdAt)}</span>
            </div>
            <div className="library-history-meta">
              <span>{authorLabel(version)}</span>
              <span>{formatBytes(version.sizeBytes)}</span>
            </div>
            <div className="library-history-actions">
              <button className="ghost" type="button" onClick={() => onOpen(version)}>
                查看固定版本
              </button>
              {canWrite ? (
                <button
                  className="ghost"
                  type="button"
                  disabled={restoringId !== null}
                  onClick={() => onRestore(version)}
                >
                  {restoringId === version.versionId ? '正在恢复…' : '恢复为新版本'}
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {state.result.nextCursor === null ? null : (
        <button
          className="secondary library-load-more"
          type="button"
          onClick={() => onMore(state.result.nextCursor ?? '')}
        >
          加载更多版本
        </button>
      )}
    </div>
  );
}
