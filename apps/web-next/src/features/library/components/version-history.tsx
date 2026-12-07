import { useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { History, LoaderCircle, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { FileWriteResult, FileVersionView } from '@/lib/api/types';
import { fileHistoryQueryOptions, readProjectFile, writeProjectText } from '../api';
import { authorLabel, formatBytes, formatLibraryTime, isTextualFile } from '../lib/file-kind';
import { describeLibraryError, isStaleRevision } from '../lib/library-errors';

interface VersionHistoryProps {
  readonly projectId: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly selectedVersionId: string | null;
  readonly canWrite: boolean;
  readonly onOpenVersion: (versionId: string) => void;
  readonly onRestored: (result: FileWriteResult) => void;
}

export function VersionHistory({
  projectId,
  fileId,
  fileName,
  selectedVersionId,
  canWrite,
  onOpenVersion,
  onRestored,
}: VersionHistoryProps) {
  const history = useInfiniteQuery(fileHistoryQueryOptions(projectId, fileId));
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestIds = useRef(new Map<string, string>());
  const versions = history.data?.pages.flatMap((page) => page.versions) ?? [];
  const latestId = versions[0]?.versionId ?? null;

  const restore = async (version: FileVersionView) => {
    setRestoringId(version.versionId);
    setError(null);
    try {
      const pinned = await readProjectFile(projectId, fileId, version.versionId);
      if (pinned.contentText === null) {
        setError('该版本过大或为二进制，无法恢复为文本新版本。');
        return;
      }
      const head = await readProjectFile(projectId, fileId);
      const requestKey = `${version.versionId}:${head.versionId}`;
      const requestId = requestIds.current.get(requestKey) ?? crypto.randomUUID();
      requestIds.current.set(requestKey, requestId);
      const result = await writeProjectText(projectId, {
        requestId,
        fileId,
        baseVersion: head.versionId,
        text: pinned.contentText,
      });
      onRestored(result);
    } catch (caught) {
      if (isStaleRevision(caught)) {
        setError('文件在恢复期间被其他人更新；已重新加载历史，请确认最新版本后重试。');
        await history.refetch();
      } else {
        setError(describeLibraryError(caught).message);
      }
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <section aria-labelledby="library-history-title" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <History className="size-4 text-muted-foreground" aria-hidden="true" />
        <h3 id="library-history-title" className="text-sm font-medium">
          历史版本
        </h3>
        <span className="text-xs text-muted-foreground">已加载 {versions.length} 个版本</span>
      </div>

      {history.isPending ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          正在读取历史…
        </div>
      ) : null}
      {history.isError ? (
        <div className="rounded-lg border border-destructive/25 bg-destructive/5 p-3">
          <p className="text-xs text-destructive" role="alert">
            {describeLibraryError(history.error).message}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => void history.refetch()}
          >
            重试
          </Button>
        </div>
      ) : null}
      {history.isSuccess && versions.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">还没有历史版本。</p>
      ) : null}

      {versions.length > 0 ? (
        <ul className="divide-y rounded-lg border">
          {versions.map((version) => {
            const selected = selectedVersionId === version.versionId;
            return (
              <li
                key={version.versionId}
                className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-xs"
              >
                <span className="font-medium">v{version.versionSeq}</span>
                {version.versionId === latestId ? (
                  <Badge variant="muted" className="font-normal">
                    最新
                  </Badge>
                ) : null}
                {selected ? (
                  <Badge variant="outline" className="font-normal">
                    正在查看
                  </Badge>
                ) : null}
                <span className="text-muted-foreground">{authorLabel(version)}</span>
                <span className="text-muted-foreground">{formatBytes(version.sizeBytes)}</span>
                <span
                  className="text-muted-foreground"
                  title={formatLibraryTime(version.createdAt)}
                >
                  {formatLibraryTime(version.createdAt)}
                </span>
                <span className="ml-auto flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => onOpenVersion(version.versionId)}
                  >
                    查看
                  </Button>
                  {canWrite && isTextualFile(fileName, version.mediaType) ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      disabled={restoringId !== null}
                      onClick={() => void restore(version)}
                    >
                      {restoringId === version.versionId ? (
                        <LoaderCircle className="animate-spin" aria-hidden="true" />
                      ) : (
                        <RotateCcw aria-hidden="true" />
                      )}
                      恢复为新版本
                    </Button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}

      {history.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-center"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {history.isFetchingNextPage ? '正在加载…' : '加载更多历史版本'}
        </Button>
      ) : null}

      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
