import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { EmptyBlock, ErrorBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import {
  LIBRARY_UPLOAD_MAX_BYTES,
  listEntries,
  readBrowserFileAsBase64,
  retryLibrary,
  searchFiles,
  writeFile,
  type FileEntryView,
  type FileSearchHitView,
  type FileSpaceView,
} from '../lib/library-api.ts';
import type { ProjectDetail } from '../lib/project-api.ts';
import { FilePanel } from './FilePanel.tsx';
import { NewFileDialog } from './NewFileDialog.tsx';
import {
  authorLabel,
  breadcrumbSegments,
  canWriteFiles,
  describeLibraryError,
  fileGlyph,
  formatBytes,
  formatLibraryTime,
  isTemplatePath,
  joinLibraryPath,
  LIBRARY_TEMPLATE,
  normalizeLibraryPath,
  parentLibraryPath,
  validateLibraryPath,
} from './library-rules.ts';
import './library.css';
import './library-markdown.css';

interface LibraryError {
  readonly title: string;
  readonly message: string;
  readonly status: number;
  readonly code: string;
}

interface SelectedFile {
  readonly fileId: string;
  readonly versionId: string | null;
}

interface SearchRequest {
  readonly query?: string;
  readonly pathPrefix?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
}

interface UrlState {
  readonly path: string;
  readonly selected: SelectedFile | null;
}

function readUrlState(): UrlState {
  const params = new URLSearchParams(window.location.search);
  const fileId = params.get('file');
  const version = params.get('version');
  return {
    path: normalizeLibraryPath(params.get('path')),
    selected:
      fileId === null || fileId === ''
        ? null
        : { fileId, versionId: version === null || version === '' ? null : version },
  };
}

function parseMetadataValue(value: string): string | number | boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  return value;
}

export function LibraryView({
  project,
}: {
  readonly project: ProjectDetail;
}) {
  const projectId = project.project.id;
  const canWrite = canWriteFiles(project);
  const initial = readUrlState();
  const [path, setPath] = useState(initial.path);
  const [selected, setSelected] = useState<SelectedFile | null>(initial.selected);
  const [space, setSpace] = useState<FileSpaceView | null>(null);
  const [entries, setEntries] = useState<readonly FileEntryView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<LibraryError | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const [query, setQuery] = useState('');
  const [scopeCurrent, setScopeCurrent] = useState(false);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [metadataKey, setMetadataKey] = useState('');
  const [metadataValue, setMetadataValue] = useState('');
  const [search, setSearch] = useState<SearchRequest | null>(null);
  const [searchValidation, setSearchValidation] = useState<string | null>(null);
  const [hits, setHits] = useState<readonly FileSearchHitView[]>([]);
  const [searchNextCursor, setSearchNextCursor] = useState<string | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<LibraryError | null>(null);

  const [newFileOpen, setNewFileOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const listingKeyRef = useRef('');
  const searchKeyRef = useRef('');

  const listingKey = search === null ? `dir:${path}` : `search:${JSON.stringify(search)}`;
  listingKeyRef.current = listingKey;
  searchKeyRef.current = listingKey;

  const syncFromUrl = useCallback(() => {
    const next = readUrlState();
    setPath(next.path);
    setSelected(next.selected);
  }, []);

  useEffect(() => {
    const onPop = () => syncFromUrl();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [syncFromUrl]);

  const writeUrl = useCallback((nextPath: string, nextSelected: SelectedFile | null) => {
    const url = new URL(window.location.href);
    if (nextPath === '/') url.searchParams.delete('path');
    else url.searchParams.set('path', nextPath);
    if (nextSelected === null) {
      url.searchParams.delete('file');
      url.searchParams.delete('version');
    } else {
      url.searchParams.set('file', nextSelected.fileId);
      if (nextSelected.versionId === null) url.searchParams.delete('version');
      else url.searchParams.set('version', nextSelected.versionId);
    }
    window.history.pushState({}, '', `${url.pathname}${url.search}`);
    setPath(nextPath);
    setSelected(nextSelected);
  }, []);

  const goToPath = (nextPath: string) => {
    setNotice(null);
    setActionError(null);
    setSearch(null);
    setSearchError(null);
    setHits([]);
    setSearchNextCursor(null);
    writeUrl(normalizeLibraryPath(nextPath), null);
  };

  const openFile = (fileId: string, versionId: string | null, atPath = path) => {
    setNotice(null);
    setActionError(null);
    writeUrl(atPath, { fileId, versionId });
  };

  const closeFile = () => {
    writeUrl(path, null);
  };

  useEffect(() => {
    if (search !== null) return;
    if (!isTemplatePath(path)) {
      setLoading(false);
      setError({
        title: '路径不在固定模板内',
        message:
          '项目 Library 只允许 Research、Decisions、Deliverables 三个固定目录。请返回根目录，模板外路径不会被创建或写入。',
        status: 0,
        code: 'TEMPLATE',
      });
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    listEntries(projectId, { path })
      .then((result) => {
        if (cancelled || listingKeyRef.current !== `dir:${path}`) return;
        setSpace(result.space);
        setEntries(result.entries);
        setNextCursor(result.nextCursor);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(describeLibraryError(caught));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, path, search, refreshKey]);

  useEffect(() => {
    if (search === null) return;
    let cancelled = false;
    setSearchLoading(true);
    setSearchError(null);
    searchFiles(projectId, {
      ...(search.query === undefined ? {} : { query: search.query }),
      ...(search.pathPrefix === undefined ? {} : { pathPrefix: search.pathPrefix }),
      ...(search.metadata === undefined ? {} : { metadata: search.metadata }),
      limit: 50,
    })
      .then((result) => {
        if (cancelled) return;
        setSpace(result.space);
        setHits(result.hits);
        setSearchNextCursor(result.nextCursor);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setSearchError(describeLibraryError(caught));
      })
      .finally(() => {
        if (!cancelled) setSearchLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, search, refreshKey]);

  const loadMoreEntries = async () => {
    if (nextCursor === null || loadingMore) return;
    const key = listingKey;
    setLoadingMore(true);
    setActionError(null);
    try {
      const result = await listEntries(projectId, { path, cursor: nextCursor });
      if (listingKeyRef.current !== key) return;
      setEntries((previous) => [...previous, ...result.entries]);
      setNextCursor(result.nextCursor);
    } catch (caught) {
      setActionError(describeLibraryError(caught).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const loadMoreSearch = async () => {
    if (search === null || searchNextCursor === null || searchLoadingMore) return;
    const key = searchKeyRef.current;
    setSearchLoadingMore(true);
    setSearchError(null);
    try {
      const result = await searchFiles(projectId, {
        ...(search.query === undefined ? {} : { query: search.query }),
        ...(search.pathPrefix === undefined ? {} : { pathPrefix: search.pathPrefix }),
        ...(search.metadata === undefined ? {} : { metadata: search.metadata }),
        cursor: searchNextCursor,
        limit: 50,
      });
      if (searchKeyRef.current !== key) return;
      setHits((previous) => [...previous, ...result.hits]);
      setSearchNextCursor(result.nextCursor);
    } catch (caught) {
      setSearchError(describeLibraryError(caught));
    } finally {
      setSearchLoadingMore(false);
    }
  };

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    const key = metadataKey.trim();
    const metadata =
      metadataOpen && key !== ''
        ? { [key]: parseMetadataValue(metadataValue.trim()) }
        : undefined;
    if (trimmed === '' && metadata === undefined) {
      setSearchValidation('请输入搜索关键词，或填写元数据键值');
      return;
    }
    setSearchValidation(null);
    setNotice(null);
    setActionError(null);
    setSearch({
      ...(trimmed === '' ? {} : { query: trimmed }),
      ...(scopeCurrent && path !== '/' ? { pathPrefix: path } : {}),
      ...(metadata === undefined ? {} : { metadata }),
    });
  };

  const clearSearch = () => {
    setSearch(null);
    setSearchValidation(null);
    setSearchError(null);
    setSearchLoadingMore(false);
    setHits([]);
    setSearchNextCursor(null);
    setQuery('');
    setMetadataKey('');
    setMetadataValue('');
  };

  const retryProvision = async () => {
    setRetrying(true);
    setActionError(null);
    try {
      const result = await retryLibrary(projectId);
      setSpace(result);
      setRefreshKey((value) => value + 1);
    } catch (caught) {
      const described = describeLibraryError(caught);
      setActionError(`${described.title}：${described.message}`);
    } finally {
      setRetrying(false);
    }
  };

  const upload = async (file: File) => {
    if (!canWrite || path === '/') return;
    setUploading(true);
    setActionError(null);
    setNotice(null);
    const targetPath = joinLibraryPath(path, file.name);
    const pathProblem = validateLibraryPath(targetPath);
    if (pathProblem !== null) {
      setActionError(pathProblem);
      setUploading(false);
      return;
    }
    try {
      const dataBase64 = await readBrowserFileAsBase64(file);
      const result = await writeFile(projectId, {
        requestId: crypto.randomUUID(),
        path: targetPath,
        dataBase64,
      });
      setNotice(`已上传 ${result.entry.name}（${formatBytes(result.entry.sizeBytes)}）。`);
      setRefreshKey((value) => value + 1);
      openFile(result.entry.fileId ?? result.entry.id, null);
    } catch (caught) {
      const described = describeLibraryError(caught);
      setActionError(`${described.title}：${described.message}`);
    } finally {
      setUploading(false);
      if (uploadRef.current !== null) uploadRef.current.value = '';
    }
  };

  const templates = space?.template.length ? space.template : [...LIBRARY_TEMPLATE];
  const rootError = error?.code === 'TEMPLATE';
  const currentRole = project.project.role;

  return (
    <section className="project-section library-section" aria-labelledby="library-title">
      <div className="library-head">
        <div>
          <p className="eyebrow">Library</p>
          <h2 id="library-title">项目文件</h2>
          <p className="field-hint">
            固定模板：Research / Decisions / Deliverables。保存会生成新版本，历史版本保留。
          </p>
        </div>
        <div className="library-head-actions">
          <button
            className="ghost"
            type="button"
            onClick={() => setRefreshKey((value) => value + 1)}
          >
            刷新
          </button>
          {canWrite ? (
            <>
              <button
                className="secondary"
                type="button"
                disabled={path === '/' || uploading}
                title={path === '/' ? '请先进入模板目录' : undefined}
                onClick={() => setNewFileOpen(true)}
              >
                新建文件
              </button>
              <button
                className="primary"
                type="button"
                disabled={path === '/' || uploading}
                title={path === '/' ? '请先进入模板目录' : undefined}
                onClick={() => uploadRef.current?.click()}
              >
                {uploading ? '正在上传…' : '上传文件'}
              </button>
              <input
                ref={uploadRef}
                className="sr-only"
                type="file"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file !== undefined) void upload(file);
                }}
              />
            </>
          ) : null}
        </div>
      </div>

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
          只读：viewer 角色可以浏览、搜索和下载项目文件；新建、编辑、移动和分享由服务端拒绝。
        </InlineNotice>
      ) : path === '/' ? (
        <InlineNotice tone="info">进入 Research、Decisions 或 Deliverables 后才能新建或上传文件。</InlineNotice>
      ) : null}

      <div className={`library-shell ${selected === null ? '' : 'is-file-open'}`.trim()}>
        <aside className="library-tree" aria-label="Library 目录树">
          <button
            className="library-tree-item library-tree-root"
            type="button"
            aria-current={path === '/' ? 'page' : undefined}
            onClick={() => goToPath('/')}
          >
            <span aria-hidden="true">⌂</span>
            <span>全部文件</span>
          </button>
          <p className="library-tree-label">固定模板</p>
          {templates.map((template) => {
            const normalized = normalizeLibraryPath(template);
            const active = path === normalized || path.startsWith(`${normalized}/`);
            return (
              <button
                key={template}
                className="library-tree-item"
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => goToPath(normalized)}
              >
                <span className="library-tree-glyph" aria-hidden="true">
                  ⌑
                </span>
                <span>{normalized.slice(1)}</span>
              </button>
            );
          })}
          <p className="library-tree-note">
            目录模板由服务端固定；模板外路径不会被创建或写入。
          </p>
        </aside>

        <div className="library-main">
          {selected === null ? (
            <>
              <nav className="library-breadcrumbs" aria-label="Library 面包屑">
                <button type="button" onClick={() => goToPath('/')}>
                  Library
                </button>
                {breadcrumbSegments(path).map((segment, index, all) => (
                  <span key={segment.path} className="library-crumb">
                    <span aria-hidden="true">/</span>
                    <button
                      type="button"
                      aria-current={index === all.length - 1 ? 'page' : undefined}
                      onClick={() => goToPath(segment.path)}
                    >
                      {segment.name}
                    </button>
                  </span>
                ))}
              </nav>

              <form className="library-search" role="search" onSubmit={submitSearch}>
                <div className="library-search-row">
                  <label className="library-search-input">
                    <span className="sr-only">搜索文件名、正文或元数据</span>
                    <input
                      type="search"
                      value={query}
                      maxLength={512}
                      placeholder="搜索文件名、正文、元数据…"
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </label>
                  <button className="secondary" type="submit">
                    搜索
                  </button>
                  {search === null ? null : (
                    <button className="ghost" type="button" onClick={clearSearch}>
                      清除
                    </button>
                  )}
                </div>
                <div className="library-search-options">
                  <label className="inline-check">
                    <input
                      type="checkbox"
                      checked={scopeCurrent}
                      disabled={path === '/'}
                      onChange={(event) => setScopeCurrent(event.target.checked)}
                    />
                    仅在当前目录
                  </label>
                  <button
                    className="link-button"
                    type="button"
                    aria-expanded={metadataOpen}
                    onClick={() => setMetadataOpen((value) => !value)}
                  >
                    元数据筛选
                  </button>
                </div>
                {metadataOpen ? (
                  <div className="library-search-metadata">
                    <label className="field">
                      <span>元数据键</span>
                      <input
                        type="text"
                        value={metadataKey}
                        autoComplete="off"
                        placeholder="例如 status"
                        onChange={(event) => setMetadataKey(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>精确值</span>
                      <input
                        type="text"
                        value={metadataValue}
                        autoComplete="off"
                        placeholder="例如 approved 或 true"
                        onChange={(event) => setMetadataValue(event.target.value)}
                      />
                    </label>
                  </div>
                ) : null}
                {searchValidation === null ? null : (
                  <p className="field-error" role="alert">
                    {searchValidation}
                  </p>
                )}
              </form>

              {search === null ? (
                <DirectoryListing
                  path={path}
                  entries={entries}
                  space={space}
                  loading={loading}
                  loadingMore={loadingMore}
                  error={error}
                  rootError={rootError}
                  canWrite={canWrite}
                  role={currentRole}
                  retrying={retrying}
                  onRetry={() => setRefreshKey((value) => value + 1)}
                  onRetryProvision={() => void retryProvision()}
                  onOpenFolder={goToPath}
                  onOpenFile={(fileId) => openFile(fileId, null)}
                  onLoadMore={() => void loadMoreEntries()}
                  onBackToRoot={() => goToPath('/')}
                  nextCursor={nextCursor}
                />
              ) : (
                <SearchResults
                  search={search}
                  hits={hits}
                  loading={searchLoading}
                  loadingMore={searchLoadingMore}
                  error={searchError}
                  nextCursor={searchNextCursor}
                  onRetry={() => setRefreshKey((value) => value + 1)}
                  onLoadMore={() => void loadMoreSearch()}
                  onOpenFile={(hit) => openFile(hit.fileId, null, parentLibraryPath(hit.path))}
                  onLocate={(hit) => {
                    goToPath(parentLibraryPath(hit.path));
                  }}
                />
              )}
            </>
          ) : (
            <FilePanel
              projectId={projectId}
              fileId={selected.fileId}
              versionId={selected.versionId}
              canWrite={canWrite}
              onClose={closeFile}
              onChanged={() => setRefreshKey((value) => value + 1)}
              onOpenVersion={(fileId, versionId) => openFile(fileId, versionId)}
            />
          )}
        </div>
      </div>

      {newFileOpen ? (
        <NewFileDialog
          projectId={projectId}
          directory={path}
          onClose={() => setNewFileOpen(false)}
          onCreated={(entry) => {
            setNewFileOpen(false);
            setNotice(`已创建 ${entry.path}。`);
            setRefreshKey((value) => value + 1);
            openFile(entry.fileId ?? entry.id, null);
          }}
        />
      ) : null}
    </section>
  );
}

function DirectoryListing({
  path,
  entries,
  space,
  loading,
  loadingMore,
  error,
  rootError,
  canWrite,
  role,
  retrying,
  nextCursor,
  onRetry,
  onRetryProvision,
  onOpenFolder,
  onOpenFile,
  onLoadMore,
  onBackToRoot,
}: {
  readonly path: string;
  readonly entries: readonly FileEntryView[];
  readonly space: FileSpaceView | null;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: LibraryError | null;
  readonly rootError: boolean;
  readonly canWrite: boolean;
  readonly role: string;
  readonly retrying: boolean;
  readonly nextCursor: string | null;
  readonly onRetry: () => void;
  readonly onRetryProvision: () => void;
  readonly onOpenFolder: (path: string) => void;
  readonly onOpenFile: (fileId: string) => void;
  readonly onLoadMore: () => void;
  readonly onBackToRoot: () => void;
}) {
  if (loading) return <LoadingBlock label="正在读取 Library…" />;
  if (error !== null) {
    return (
      <ErrorBlock
        title={error.title}
        message={error.message}
        onRetry={rootError ? undefined : onRetry}
      >
        {rootError ? (
          <button className="ghost" type="button" onClick={onBackToRoot}>
            返回 Library 根目录
          </button>
        ) : null}
        {error.code === 'UNAVAILABLE' && (role === 'owner' || role === 'admin') ? (
          <button
            className="secondary"
            type="button"
            disabled={retrying}
            onClick={onRetryProvision}
          >
            {retrying ? '正在重试初始化…' : '重试初始化 Library'}
          </button>
        ) : null}
      </ErrorBlock>
    );
  }
  if (entries.length === 0) {
    return (
      <EmptyBlock
        icon="⌑"
        title={path === '/' ? 'Library 还是空的' : '这个目录还是空的'}
        description={
          path === '/'
            ? '进入固定的 Research、Decisions 或 Deliverables 目录创建第一个文件。'
            : canWrite
              ? '使用右上角的新建或上传按钮，把文件放到这个目录。'
              : '当前项目角色只能读取，不能在这个目录创建文件。'
        }
      >
        {path === '/' ? (
          <button className="secondary" type="button" onClick={() => onOpenFolder('/Research')}>
            打开 Research
          </button>
        ) : null}
      </EmptyBlock>
    );
  }
  return (
    <div className="library-listing">
      <div className="library-listing-head">
        <p className="field-hint">
          {space === null
            ? '正在读取文件空间信息'
            : `空间状态 ${space.status === 'ready' ? '已就绪' : space.status}`}
          {' · '}
          {path}
        </p>
        <span className="count">{entries.length}</span>
      </div>
      <div className="library-table-wrap">
        <table className="library-table">
          <thead>
            <tr>
              <th scope="col">名称</th>
              <th scope="col" className="library-col-size">
                大小
              </th>
              <th scope="col" className="library-col-author">
                作者
              </th>
              <th scope="col" className="library-col-version">
                版本
              </th>
              <th scope="col">更新时间</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td className="library-col-name">
                  {entry.kind === 'folder' ? (
                    <button
                      className="library-entry-name"
                      type="button"
                      onClick={() => onOpenFolder(entry.path)}
                    >
                      <span className="library-glyph" aria-hidden="true">
                        {fileGlyph(entry.name, 'folder')}
                      </span>
                      <span className="library-entry-label">{entry.name}</span>
                    </button>
                  ) : (
                    <button
                      className="library-entry-name"
                      type="button"
                      onClick={() => {
                        if (entry.fileId !== null) onOpenFile(entry.fileId);
                      }}
                    >
                      <span className="library-glyph" aria-hidden="true">
                        {fileGlyph(entry.name, 'file')}
                      </span>
                      <span className="library-entry-label">{entry.name}</span>
                    </button>
                  )}
                  <span className="library-row-mobile-meta">
                    {entry.kind === 'folder'
                      ? '目录'
                      : `${formatBytes(entry.sizeBytes)} · ${authorLabel(entry)} · v${String(
                          entry.versionSeq ?? '—',
                        )}`}
                  </span>
                </td>
                <td className="library-col-size">
                  {entry.kind === 'folder' ? '—' : formatBytes(entry.sizeBytes)}
                </td>
                <td className="library-col-author">
                  {entry.kind === 'folder' ? '—' : authorLabel(entry)}
                </td>
                <td className="library-col-version">
                  {entry.versionSeq === null ? '—' : `v${String(entry.versionSeq)}`}
                </td>
                <td className="library-col-time">{formatLibraryTime(entry.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="library-mobile-list">
        {entries.map((entry) => (
          <li key={`mobile-${entry.id}`} className="library-mobile-row">
            {entry.kind === 'folder' ? (
              <button
                className="library-entry-name"
                type="button"
                onClick={() => onOpenFolder(entry.path)}
              >
                <span className="library-glyph" aria-hidden="true">
                  {fileGlyph(entry.name, 'folder')}
                </span>
                <span className="library-entry-label">{entry.name}</span>
              </button>
            ) : (
              <button
                className="library-entry-name"
                type="button"
                onClick={() => {
                  if (entry.fileId !== null) onOpenFile(entry.fileId);
                }}
              >
                <span className="library-glyph" aria-hidden="true">
                  {fileGlyph(entry.name, 'file')}
                </span>
                <span className="library-entry-label">{entry.name}</span>
              </button>
            )}
            <p className="library-mobile-meta">
              {entry.kind === 'folder'
                ? `目录 · ${formatLibraryTime(entry.createdAt)}`
                : `${formatBytes(entry.sizeBytes)} · ${authorLabel(entry)} · v${String(
                    entry.versionSeq ?? '—',
                  )} · ${formatLibraryTime(entry.createdAt)}`}
            </p>
          </li>
        ))}
      </ul>
      {nextCursor === null ? null : (
        <button className="secondary library-load-more" type="button" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? '正在加载…' : '加载更多'}
        </button>
      )}
    </div>
  );
}

function SearchResults({
  search,
  hits,
  loading,
  loadingMore,
  error,
  nextCursor,
  onRetry,
  onLoadMore,
  onOpenFile,
  onLocate,
}: {
  readonly search: SearchRequest;
  readonly hits: readonly FileSearchHitView[];
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: LibraryError | null;
  readonly nextCursor: string | null;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
  readonly onOpenFile: (hit: FileSearchHitView) => void;
  readonly onLocate: (hit: FileSearchHitView) => void;
}) {
  if (loading) return <LoadingBlock label="正在搜索文件…" />;
  if (error !== null) {
    return <ErrorBlock title={error.title} message={error.message} onRetry={onRetry} />;
  }
  const scope = search.pathPrefix === undefined ? '整个 Library' : `目录 ${search.pathPrefix}`;
  return (
    <div className="library-listing">
      <div className="library-listing-head">
        <p className="field-hint">
          搜索：{search.query === undefined ? '（仅元数据）' : `“${search.query}”`} · {scope}
        </p>
        <span className="count">{hits.length}</span>
      </div>
      {hits.length === 0 ? (
        <EmptyBlock
          icon="⌕"
          title="没有匹配的文件"
          description="尝试更短的中文关键词、换一个目录，或检查元数据键值。"
        />
      ) : (
        <ul className="library-search-results">
          {hits.map((hit) => (
            <li key={`${hit.fileId}:${hit.versionId}`} className="library-search-hit">
              <button
                className="library-entry-name"
                type="button"
                onClick={() => onOpenFile(hit)}
              >
                <span className="library-glyph" aria-hidden="true">
                  {fileGlyph(hit.name, 'file')}
                </span>
                <span className="library-entry-label">{hit.name}</span>
              </button>
              <p className="library-search-path">{hit.path}</p>
              <p className="library-search-meta">
                <span>{authorLabel(hit)}</span>
                <span>v{String(hit.versionSeq)}</span>
                <span>{formatBytes(hit.sizeBytes)}</span>
                <span>{formatLibraryTime(hit.createdAt)}</span>
                {hit.indexed ? <span>正文已索引</span> : <span>仅名称/元数据</span>}
              </p>
              <button className="link-button" type="button" onClick={() => onLocate(hit)}>
                在目录中定位
              </button>
            </li>
          ))}
        </ul>
      )}
      {nextCursor === null ? null : (
        <button className="secondary library-load-more" type="button" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? '正在加载…' : '加载更多结果'}
        </button>
      )}
    </div>
  );
}
