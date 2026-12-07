import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Download, LoaderCircle, Move, Pencil, Share2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { FileEntryView, FileReadResult, FileWriteResult } from '@/lib/api/types';
import { fileQueryOptions } from '../api';
import {
  authorLabel,
  downloadTextFile,
  formatBytes,
  formatExpiry,
  formatLibraryTime,
  isMarkdownFile,
} from '../lib/file-kind';
import { describeLibraryError } from '../lib/library-errors';
import { FileEditor } from './file-editor';
import { MarkdownPreview } from './markdown-preview';
import { VersionHistory } from './version-history';

interface FileViewerProps {
  readonly projectId: string;
  readonly fileId: string;
  readonly versionId: string | null;
  readonly canWrite: boolean;
  readonly onBack: () => void;
  readonly onOpenVersion: (versionId: string | null) => void;
  readonly onMove: (entry: FileEntryView) => void;
  readonly onShare: (entry: FileEntryView) => void;
  readonly onSaved: (result: FileWriteResult) => void;
  readonly onRestored: (result: FileWriteResult) => void;
}

function entryFromRead(file: FileReadResult): FileEntryView {
  return {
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
}

export function FileViewer({
  projectId,
  fileId,
  versionId,
  canWrite,
  onBack,
  onOpenVersion,
  onMove,
  onShare,
  onSaved,
  onRestored,
}: FileViewerProps) {
  const query = useQuery(fileQueryOptions(projectId, fileId, versionId));
  const [tab, setTab] = useState<'content' | 'history'>('content');
  const [editing, setEditing] = useState(false);
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');

  if (query.isPending) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border bg-card py-16 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        正在读取文件…
      </div>
    );
  }

  if (query.isError) {
    const described = describeLibraryError(query.error);
    return (
      <div className="rounded-xl border border-destructive/25 bg-destructive/5 p-4">
        <p className="text-sm font-medium text-destructive">{described.title}</p>
        <p className="mt-1 text-xs text-muted-foreground">{described.message}</p>
        <div className="mt-3 flex gap-2">
          <Button variant="outline" size="sm" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
            返回列表
          </Button>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            重试
          </Button>
          {versionId === null ? null : (
            <Button variant="ghost" size="sm" onClick={() => onOpenVersion(null)}>
              查看最新版本
            </Button>
          )}
        </div>
      </div>
    );
  }

  const file = query.data;
  const pinned = versionId !== null;
  const markdown = isMarkdownFile(file.name, file.mediaType);
  const utf8 = file.encoding === 'utf8' && file.contentText !== null;
  const entry = entryFromRead(file);
  const download = file.download;

  return (
    <section aria-labelledby="library-file-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
          返回列表
        </Button>
        <div className="flex flex-wrap items-center gap-1.5">
          {canWrite ? (
            <>
              {utf8 && !pinned && !editing ? (
                <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                  <Pencil aria-hidden="true" />
                  编辑
                </Button>
              ) : null}
              <Button variant="outline" size="sm" onClick={() => onMove(entry)}>
                <Move aria-hidden="true" />
                移动
              </Button>
              <Button variant="outline" size="sm" onClick={() => onShare(entry)}>
                <Share2 aria-hidden="true" />
                分享
              </Button>
            </>
          ) : null}
          {utf8 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => downloadTextFile(file.name, file.contentText ?? '', file.mediaType)}
            >
              <Download aria-hidden="true" />
              下载原文
            </Button>
          ) : download === null ? null : (
            <Button asChild variant="outline" size="sm">
              <a href={download.url} target="_blank" rel="noreferrer">
                <Download aria-hidden="true" />
                下载文件
              </a>
            </Button>
          )}
        </div>
      </div>

      <header className="rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="library-file-title" className="min-w-0 truncate text-lg font-semibold">
            {file.name}
          </h2>
          <Badge variant={pinned ? 'outline' : 'muted'} className="font-normal">
            {pinned ? `固定版本 v${file.versionSeq}` : `当前 v${file.versionSeq}`}
          </Badge>
        </div>
        <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{file.path}</p>
        <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>{authorLabel(file)}</span>
          <span>{formatBytes(file.sizeBytes)}</span>
          <span>{file.mediaType.length === 0 ? '未知类型' : file.mediaType}</span>
          <span>{formatLibraryTime(file.createdAt)}</span>
        </p>
        {pinned ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            固定版本即使源文件继续更新也保持可读。
            <Button
              variant="link"
              size="sm"
              className="h-6 px-0"
              onClick={() => onOpenVersion(null)}
            >
              回到最新版本
            </Button>
          </div>
        ) : null}
        {!canWrite ? (
          <p className="mt-3 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            只读：viewer 可以查看、搜索和下载，不能新建、编辑、移动或分享文件。
          </p>
        ) : null}
      </header>

      {editing && utf8 ? (
        <div className="rounded-xl border bg-card p-4">
          <FileEditor
            projectId={projectId}
            file={file}
            onCancel={() => setEditing(false)}
            onSaved={(result) => {
              setEditing(false);
              onSaved(result);
            }}
          />
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1 border-b" role="tablist" aria-label="文件视图">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              role="tab"
              aria-selected={tab === 'content'}
              className={
                tab === 'content'
                  ? 'rounded-none border-b-2 border-foreground font-medium'
                  : 'rounded-none border-b-2 border-transparent text-muted-foreground'
              }
              onClick={() => setTab('content')}
            >
              文件
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              role="tab"
              aria-selected={tab === 'history'}
              className={
                tab === 'history'
                  ? 'rounded-none border-b-2 border-foreground font-medium'
                  : 'rounded-none border-b-2 border-transparent text-muted-foreground'
              }
              onClick={() => setTab('history')}
            >
              历史版本
            </Button>
          </div>

          {tab === 'content' ? (
            <div className="flex flex-col gap-3">
              {utf8 ? (
                <>
                  <div
                    className="flex flex-wrap items-center gap-1"
                    role="group"
                    aria-label="内容显示方式"
                  >
                    {markdown ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={viewMode === 'preview' ? 'secondary' : 'ghost'}
                        aria-pressed={viewMode === 'preview'}
                        onClick={() => setViewMode('preview')}
                      >
                        预览
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant={viewMode === 'source' ? 'secondary' : 'ghost'}
                      aria-pressed={viewMode === 'source'}
                      onClick={() => setViewMode('source')}
                    >
                      原文
                    </Button>
                  </div>
                  <div className="max-h-[70vh] overflow-auto rounded-xl border bg-card p-4">
                    {markdown && viewMode === 'preview' ? (
                      <MarkdownPreview source={file.contentText ?? ''} />
                    ) : (
                      <pre className="font-mono text-xs leading-6 whitespace-pre-wrap">
                        {file.contentText ?? ''}
                      </pre>
                    )}
                  </div>
                </>
              ) : (
                <div className="rounded-xl border bg-card p-6 text-center">
                  <p className="text-sm font-medium">此文件不在页面内预览</p>
                  <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
                    文件较大或为二进制格式，避免把不完整内容伪装成预览。请通过短时下载链接获取原始文件。
                  </p>
                  {download === null ? (
                    <p className="mt-3 text-xs text-muted-foreground">
                      下载链接不可用，请重新读取文件。
                    </p>
                  ) : (
                    <>
                      <Button asChild size="sm" className="mt-3">
                        <a href={download.url} target="_blank" rel="noreferrer">
                          <Download aria-hidden="true" />
                          下载文件
                        </a>
                      </Button>
                      <p className="mt-2 text-[11px] text-muted-foreground">
                        临时链接到期：{formatExpiry(download.expiresAt)}。不是长期交付链接。
                      </p>
                    </>
                  )}
                </div>
              )}

              <details className="rounded-xl border bg-card px-4 py-3 text-xs">
                <summary className="cursor-pointer text-muted-foreground">文件信息</summary>
                <dl className="mt-2 grid gap-1.5 sm:grid-cols-2">
                  <div className="flex gap-2">
                    <dt className="text-muted-foreground">版本</dt>
                    <dd>v{file.versionSeq}</dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="text-muted-foreground">Revision</dt>
                    <dd>{file.revision}</dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="text-muted-foreground">大小</dt>
                    <dd>{formatBytes(file.sizeBytes)}</dd>
                  </div>
                  <div className="flex gap-2 sm:col-span-2">
                    <dt className="shrink-0 text-muted-foreground">SHA-256</dt>
                    <dd className="font-mono break-all">{file.hash}</dd>
                  </div>
                </dl>
              </details>
            </div>
          ) : (
            <VersionHistory
              projectId={projectId}
              fileId={file.fileId}
              fileName={file.name}
              selectedVersionId={versionId}
              canWrite={canWrite}
              onOpenVersion={onOpenVersion}
              onRestored={onRestored}
            />
          )}
        </>
      )}
    </section>
  );
}
