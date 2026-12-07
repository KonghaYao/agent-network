import {
  ChevronRight,
  FolderTree,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { breadcrumbSegments } from '../lib/paths';

interface LibraryToolbarProps {
  readonly path: string;
  readonly canWrite: boolean;
  readonly searchDraft: string;
  readonly scopeCurrent: boolean;
  readonly searchActive: boolean;
  readonly searchError: string | null;
  readonly refreshing: boolean;
  readonly onSearchDraftChange: (value: string) => void;
  readonly onScopeCurrentChange: (value: boolean) => void;
  readonly onSearch: () => void;
  readonly onClearSearch: () => void;
  readonly onNavigate: (path: string) => void;
  readonly onNewFile: () => void;
  readonly onUpload: () => void;
  readonly onRefresh: () => void;
  readonly onOpenTree: () => void;
}

export function LibraryToolbar({
  path,
  canWrite,
  searchDraft,
  scopeCurrent,
  searchActive,
  searchError,
  refreshing,
  onSearchDraftChange,
  onScopeCurrentChange,
  onSearch,
  onClearSearch,
  onNavigate,
  onNewFile,
  onUpload,
  onRefresh,
  onOpenTree,
}: LibraryToolbarProps) {
  const segments = breadcrumbSegments(path);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          className="@min-[760px]:hidden"
          onClick={onOpenTree}
          aria-label="打开目录树"
        >
          <FolderTree aria-hidden="true" />
          目录
        </Button>
        <nav aria-label="资料库路径" className="min-w-0 flex-1">
          <ol className="flex flex-wrap items-center gap-0.5 text-sm">
            <li>
              <button
                type="button"
                className="rounded px-1 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => onNavigate('/')}
                aria-current={path === '/' ? 'page' : undefined}
              >
                资料库
              </button>
            </li>
            {segments.map((segment, index) => (
              <li key={segment.path} className="flex items-center gap-0.5">
                <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <button
                  type="button"
                  className="max-w-[220px] truncate rounded px-1 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={() => onNavigate(segment.path)}
                  aria-current={index === segments.length - 1 ? 'page' : undefined}
                >
                  {segment.name}
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <div className="flex w-full flex-wrap items-center gap-1.5 @min-[760px]:ml-auto @min-[760px]:w-auto">
          {canWrite ? (
            <>
              <Button variant="outline" size="sm" onClick={onNewFile}>
                <Plus aria-hidden="true" />
                新建文本
              </Button>
              <Button variant="outline" size="sm" onClick={onUpload}>
                <Upload aria-hidden="true" />
                上传
              </Button>
            </>
          ) : (
            <Badge variant="muted" className="font-normal">
              只读
            </Badge>
          )}
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label="刷新资料库"
          >
            {refreshing ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
          </Button>
        </div>
      </div>

      <form
        className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Input
          aria-label="搜索资料库"
          placeholder="搜索文件名或路径"
          value={searchDraft}
          onChange={(event) => onSearchDraftChange(event.target.value)}
          className="h-8 min-w-[160px] flex-1 border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input
            type="checkbox"
            className="size-3.5 accent-foreground"
            checked={scopeCurrent}
            onChange={(event) => onScopeCurrentChange(event.target.checked)}
          />
          只在当前目录
        </label>
        {searchActive ? (
          <Button type="button" variant="ghost" size="sm" onClick={onClearSearch}>
            <X aria-hidden="true" />
            清除
          </Button>
        ) : (
          <Button type="submit" variant="outline" size="sm">
            搜索
          </Button>
        )}
        {searchError === null ? null : (
          <p className="w-full pl-6 text-xs text-destructive" role="alert">
            {searchError}
          </p>
        )}
      </form>
    </div>
  );
}
