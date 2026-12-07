import { useMemo, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { useSearchParams } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import type { FileEntryView, FileSearchHitView, FileWriteResult } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { useProjectContext } from '@/features/projects/lib/context';
import {
  LIBRARY_PAGE_LIMIT,
  LIBRARY_PAGE_MAX,
  libraryListQueryOptions,
  librarySearchQueryOptions,
} from '../api';
import type { LibrarySearchCriteria } from '../api';
import { FileList } from '../components/file-list';
import { FileViewer } from '../components/file-viewer';
import { LibrarySearchResults } from '../components/library-search-results';
import { LibraryToolbar } from '../components/library-toolbar';
import { LibraryTree } from '../components/library-tree';
import { MoveFileDialog } from '../components/move-file-dialog';
import { NewFileDialog } from '../components/new-file-dialog';
import { ShareFileDialog } from '../components/share-file-dialog';
import { UploadFileDialog } from '../components/upload-file-dialog';
import { useLibraryInvalidation, useRetryLibrary } from '../hooks/use-library-mutations';
import { formatLibraryTime, spaceStatusLabel } from '../lib/file-kind';
import {
  describeLibraryError,
  isLibraryUnavailable,
  libraryErrorMessage,
} from '../lib/library-errors';
import {
  breadcrumbSegments,
  isTemplatePath,
  normalizeLibraryPath,
  parentLibraryPath,
} from '../lib/paths';

const EMPTY_DIRECTORIES: readonly string[] = ['/Research', '/Decisions', '/Deliverables'];

export function LibraryPage() {
  const { detail, projectId } = useProjectContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const invalidateLibrary = useLibraryInvalidation();
  const retryLibrary = useRetryLibrary(projectId);

  const path = normalizeLibraryPath(searchParams.get('path'));
  const fileId = searchParams.get('file');
  const versionId = searchParams.get('version');
  const validPath = isTemplatePath(path);

  const canWrite = detail.project.role !== 'viewer';
  const canManageSpace = detail.project.role === 'owner' || detail.project.role === 'admin';

  const listQuery = useInfiniteQuery({
    ...libraryListQueryOptions(projectId, path),
    enabled: validPath,
  });
  const entries = useMemo(
    () => listQuery.data?.pages.flatMap((page) => page.entries) ?? [],
    [listQuery.data],
  );
  const space = listQuery.data?.pages[0]?.space ?? null;

  const [searchDraft, setSearchDraft] = useState('');
  const [scopeCurrent, setScopeCurrent] = useState(false);
  const [search, setSearch] = useState<LibrarySearchCriteria | null>(null);
  const [searchValidation, setSearchValidation] = useState<string | null>(null);
  const searchQuery = useInfiniteQuery({
    ...librarySearchQueryOptions(projectId, search ?? {}, LIBRARY_PAGE_LIMIT),
    enabled: search !== null && validPath,
  });
  const searchHits = useMemo(
    () => searchQuery.data?.pages.flatMap((page) => page.hits) ?? [],
    [searchQuery.data],
  );

  const [treeOpen, setTreeOpen] = useState(false);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadInitialFile, setUploadInitialFile] = useState<File | null>(null);
  const [moveEntry, setMoveEntry] = useState<FileEntryView | null>(null);
  const [shareEntry, setShareEntry] = useState<FileEntryView | null>(null);

  const directories = useMemo(() => {
    const values = new Set<string>(EMPTY_DIRECTORIES);
    for (const template of space?.template ?? []) {
      if (template !== '/') values.add(template);
    }
    for (const segment of breadcrumbSegments(path)) {
      if (segment.path !== '/') values.add(segment.path);
    }
    for (const entry of entries) {
      if (entry.kind === 'folder') values.add(entry.path);
    }
    return [...values].filter((value) => value !== '/' && isTemplatePath(value)).sort();
  }, [entries, path, space?.template]);

  const navigate = (nextPath: string, nextFile?: string, nextVersion?: string) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('path');
      next.delete('file');
      next.delete('version');
      if (nextPath !== '/') next.set('path', nextPath);
      if (nextFile !== undefined && nextFile !== '') next.set('file', nextFile);
      if (nextVersion !== undefined && nextVersion !== '') next.set('version', nextVersion);
      return next;
    });
    setSearch(null);
    setSearchDraft('');
    setSearchValidation(null);
    setTreeOpen(false);
  };

  const submitSearch = () => {
    const query = searchDraft.trim();
    if (query === '' && !scopeCurrent) {
      setSearchValidation('请输入关键词，或勾选“只在当前目录”。');
      return;
    }
    setSearchValidation(null);
    setSearch({
      ...(query === '' ? {} : { query }),
      ...(scopeCurrent ? { pathPrefix: path } : {}),
    });
  };

  const clearSearch = () => {
    setSearch(null);
    setSearchDraft('');
    setScopeCurrent(false);
    setSearchValidation(null);
  };

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
  };

  const retryProvisioning = async () => {
    try {
      await retryLibrary.mutateAsync();
      toast.success('已提交 Library 初始化重试');
      await refresh();
    } catch (caught) {
      toast.error(libraryErrorMessage(caught));
    }
  };

  const openFile = (entry: FileEntryView) => {
    if (entry.fileId === null) return;
    navigate(path, entry.fileId);
  };

  const openSearchHit = (hit: FileSearchHitView) => {
    navigate(parentLibraryPath(hit.path), hit.fileId);
  };

  const startUpload = (file: File | null) => {
    if (!canWrite) return;
    if (path === '/') {
      toast.error('请先进入 Research、Decisions 或 Deliverables 目录再上传。');
      return;
    }
    setUploadInitialFile(file);
    setUploadOpen(true);
  };

  const handleUploaded = async (result: FileWriteResult) => {
    setUploadOpen(false);
    setUploadInitialFile(null);
    toast.success(`已上传 ${result.entry.name}`);
    await invalidateLibrary();
    const nextPath = parentLibraryPath(result.entry.path);
    navigate(nextPath, result.entry.fileId ?? undefined);
  };

  const handleCreated = async (result: FileWriteResult) => {
    setNewFileOpen(false);
    toast.success(`已创建 ${result.entry.name}`);
    await invalidateLibrary();
    navigate(parentLibraryPath(result.entry.path), result.entry.fileId ?? undefined);
  };

  const handleSaved = async (result: FileWriteResult) => {
    toast.success(`已保存为 v${String(result.entry.versionSeq ?? '')}`);
    await invalidateLibrary();
    navigate(parentLibraryPath(result.entry.path), result.entry.fileId ?? undefined);
  };

  const handleRestored = async (result: FileWriteResult) => {
    toast.success(`已恢复为新的 v${String(result.entry.versionSeq ?? '')}`);
    await invalidateLibrary();
    navigate(parentLibraryPath(result.entry.path), result.entry.fileId ?? undefined);
  };

  const handleMoved = async (entry: FileEntryView) => {
    setMoveEntry(null);
    toast.success(`已移动到 ${entry.path}`);
    await invalidateLibrary();
    navigate(parentLibraryPath(entry.path), entry.fileId ?? undefined);
  };

  const listError = listQuery.isError ? describeLibraryError(listQuery.error) : null;
  const unavailable =
    listError !== null &&
    (isLibraryUnavailable(listQuery.error) || listError.code === 'UNAVAILABLE');
  const refreshing = listQuery.isFetching || searchQuery.isFetching || retryLibrary.isPending;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <LibraryToolbar
        path={path}
        canWrite={canWrite}
        searchDraft={searchDraft}
        scopeCurrent={scopeCurrent}
        searchActive={search !== null}
        searchError={searchValidation}
        refreshing={refreshing}
        onSearchDraftChange={setSearchDraft}
        onScopeCurrentChange={setScopeCurrent}
        onSearch={submitSearch}
        onClearSearch={clearSearch}
        onNavigate={(next) => navigate(next)}
        onNewFile={() => setNewFileOpen(true)}
        onUpload={() => startUpload(null)}
        onRefresh={() => void refresh()}
        onOpenTree={() => setTreeOpen(true)}
      />

      {space !== null && space.status !== 'ready' ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs">
          <Badge variant="outline" className="font-normal">
            空间{spaceStatusLabel(space.status)}
          </Badge>
          <span className="text-muted-foreground">
            {space.status === 'provisioning'
              ? '文件服务正在初始化，稍后刷新即可。'
              : (space.lastError ?? '初始化失败，请联系项目管理员重试。')}
          </span>
          {space.status === 'error' && canManageSpace ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto"
              disabled={retryLibrary.isPending}
              onClick={() => void retryProvisioning()}
            >
              {retryLibrary.isPending ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw aria-hidden="true" />
              )}
              重试初始化
            </Button>
          ) : null}
        </div>
      ) : null}

      {!validPath ? (
        <div className="rounded-xl border border-destructive/25 bg-destructive/5 p-4">
          <p className="text-sm font-medium">路径不在固定模板内</p>
          <p className="mt-1 text-xs text-muted-foreground">
            项目资料库只允许浏览 Research、Decisions、Deliverables
            三个目录。模板外路径不会被创建或写入。
          </p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => navigate('/')}>
            返回资料库根目录
          </Button>
        </div>
      ) : null}

      <div className="@container">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 @min-[760px]:grid-cols-[220px_minmax(0,1fr)]">
          <aside className="hidden min-w-0 @min-[760px]:block">
            <LibraryTree
              key={path}
              projectId={projectId}
              currentPath={path}
              template={space?.template ?? EMPTY_DIRECTORIES}
              onNavigate={(next) => navigate(next)}
            />
          </aside>

          <div className="min-w-0">
            {fileId !== null ? (
              <FileViewer
                key={`${fileId}:${versionId ?? 'head'}`}
                projectId={projectId}
                fileId={fileId}
                versionId={versionId}
                canWrite={canWrite}
                onBack={() => navigate(path)}
                onOpenVersion={(nextVersion) => navigate(path, fileId, nextVersion ?? undefined)}
                onMove={setMoveEntry}
                onShare={setShareEntry}
                onSaved={(result) => void handleSaved(result)}
                onRestored={(result) => void handleRestored(result)}
              />
            ) : search !== null ? (
              <LibrarySearchResults
                hits={searchHits}
                loading={searchQuery.isPending}
                errorMessage={
                  searchQuery.isError ? describeLibraryError(searchQuery.error).message : null
                }
                hasMore={searchQuery.hasNextPage === true}
                loadingMore={searchQuery.isFetchingNextPage}
                onLoadMore={() => void searchQuery.fetchNextPage()}
                onRetry={() => void searchQuery.refetch()}
                onOpenHit={openSearchHit}
              />
            ) : listQuery.isPending ? (
              <div className="flex flex-col gap-2 rounded-xl border bg-card p-4" aria-busy="true">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : listError !== null ? (
              <div className="rounded-xl border border-destructive/25 bg-destructive/5 p-4">
                <p className="text-sm font-medium">{listError.title}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {listError.message}
                </p>
                {retryLibrary.isError ? (
                  <p className="mt-2 text-xs text-destructive" role="alert">
                    {libraryErrorMessage(retryLibrary.error)}
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => void listQuery.refetch()}>
                    <RefreshCw aria-hidden="true" />
                    刷新
                  </Button>
                  {unavailable && canManageSpace ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={retryLibrary.isPending}
                      onClick={() => void retryProvisioning()}
                    >
                      {retryLibrary.isPending ? (
                        <LoaderCircle className="animate-spin" aria-hidden="true" />
                      ) : null}
                      重试初始化
                    </Button>
                  ) : null}
                </div>
                {unavailable && !canManageSpace ? (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    只有项目所有者或管理员可以触发初始化重试。
                  </p>
                ) : null}
              </div>
            ) : (
              <div
                onDragOver={(event) => {
                  if (canWrite && path !== '/') event.preventDefault();
                }}
                onDrop={(event) => {
                  if (!canWrite) return;
                  event.preventDefault();
                  startUpload(event.dataTransfer.files.item(0));
                }}
              >
                <FileList
                  entries={entries}
                  spaceStatus={space?.status ?? 'ready'}
                  canWrite={canWrite}
                  onOpenFolder={(entry) => navigate(entry.path)}
                  onOpenFile={openFile}
                  onMove={setMoveEntry}
                  onShare={setShareEntry}
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground">
                  <span>
                    每页 {LIBRARY_PAGE_LIMIT} 条，服务端最多 {LIBRARY_PAGE_MAX}{' '}
                    条；使用游标继续加载。
                    {canWrite && path !== '/' ? ' 也可以把文件拖到这里上传。' : ''}
                  </span>
                  {listQuery.hasNextPage === true ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={listQuery.isFetchingNextPage}
                      onClick={() => void listQuery.fetchNextPage()}
                    >
                      {listQuery.isFetchingNextPage ? '正在加载…' : '加载更多'}
                    </Button>
                  ) : (
                    <span>已加载全部 {entries.length} 项</span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {space !== null ? (
        <p className="text-[10px] text-muted-foreground/80">
          空间状态：{spaceStatusLabel(space.status)} · 最近更新 {formatLibraryTime(space.updatedAt)}
        </p>
      ) : null}

      <Sheet open={treeOpen} onOpenChange={setTreeOpen}>
        <SheetContent side="left" className="w-[290px] p-4">
          <SheetHeader className="p-0">
            <SheetTitle>资料库目录</SheetTitle>
          </SheetHeader>
          <LibraryTree
            key={`sheet-${path}`}
            projectId={projectId}
            currentPath={path}
            template={space?.template ?? EMPTY_DIRECTORIES}
            onNavigate={(next) => navigate(next)}
          />
        </SheetContent>
      </Sheet>

      {newFileOpen ? (
        <NewFileDialog
          projectId={projectId}
          directory={path === '/' ? '/Research' : path}
          directories={directories}
          onClose={() => setNewFileOpen(false)}
          onCreated={(result) => void handleCreated(result)}
        />
      ) : null}

      {uploadOpen ? (
        <UploadFileDialog
          projectId={projectId}
          directory={path}
          initialFile={uploadInitialFile}
          onClose={() => {
            setUploadOpen(false);
            setUploadInitialFile(null);
          }}
          onUploaded={(result) => void handleUploaded(result)}
        />
      ) : null}

      {moveEntry === null ? null : (
        <MoveFileDialog
          projectId={projectId}
          entry={moveEntry}
          directories={directories}
          onClose={() => setMoveEntry(null)}
          onMoved={(entry) => void handleMoved(entry)}
          onStale={() => void refresh()}
        />
      )}

      {shareEntry === null || shareEntry.fileId === null || shareEntry.versionId === null ? null : (
        <ShareFileDialog
          projectId={projectId}
          fileId={shareEntry.fileId}
          name={shareEntry.name}
          versionId={shareEntry.versionId}
          versionSeq={shareEntry.versionSeq ?? 0}
          onClose={() => setShareEntry(null)}
        />
      )}
    </div>
  );
}
