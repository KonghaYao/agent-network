import { FileSearch, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { FileSearchHitView } from '@/lib/api/types';
import { LIBRARY_PAGE_LIMIT, LIBRARY_PAGE_MAX } from '../api';
import { authorLabel, formatBytes, formatLibraryTime } from '../lib/file-kind';

interface LibrarySearchResultsProps {
  readonly hits: readonly FileSearchHitView[];
  readonly loading: boolean;
  readonly errorMessage: string | null;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => void;
  readonly onRetry: () => void;
  readonly onOpenHit: (hit: FileSearchHitView) => void;
}

export function LibrarySearchResults({
  hits,
  loading,
  errorMessage,
  hasMore,
  loadingMore,
  onLoadMore,
  onRetry,
  onOpenHit,
}: LibrarySearchResultsProps) {
  return (
    <section aria-labelledby="library-search-title" className="rounded-xl border bg-card">
      <div className="flex items-center gap-2 border-b px-3 py-2.5">
        <FileSearch className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="library-search-title" className="text-sm font-medium">
          搜索结果
        </h2>
        <span className="text-xs text-muted-foreground">
          已加载 {hits.length} 条 · 每页 {LIBRARY_PAGE_LIMIT} 条，最多 {LIBRARY_PAGE_MAX} 条
        </span>
      </div>
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          正在搜索…
        </div>
      ) : null}
      {errorMessage !== null ? (
        <div className="px-4 py-8 text-center">
          <p className="text-sm text-destructive" role="alert">
            {errorMessage}
          </p>
          <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}>
            重试
          </Button>
        </div>
      ) : null}
      {!loading && errorMessage === null && hits.length === 0 ? (
        <div className="px-4 py-12 text-center">
          <p className="text-sm font-medium">没有匹配的文件</p>
          <p className="mt-1 text-xs text-muted-foreground">换个关键词，或取消“只在当前目录”。</p>
        </div>
      ) : null}
      {hits.length > 0 ? (
        <ul className="divide-y">
          {hits.map((hit) => (
            <li key={`${hit.fileId}:${hit.versionId}`}>
              <button
                type="button"
                className="flex w-full flex-col gap-1 px-3 py-2.5 text-left hover:bg-muted/40"
                onClick={() => onOpenHit(hit)}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">{hit.name}</span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    v{hit.versionSeq}
                  </span>
                </span>
                <span className="truncate text-xs text-muted-foreground">{hit.path}</span>
                <span className="flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                  <span>{formatBytes(hit.sizeBytes)}</span>
                  <span>{authorLabel(hit)}</span>
                  <span title={formatLibraryTime(hit.createdAt)}>
                    {formatLibraryTime(hit.createdAt)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {hasMore ? (
        <div className="border-t p-3 text-center">
          <Button variant="outline" size="sm" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? '正在加载…' : '加载更多搜索结果'}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
