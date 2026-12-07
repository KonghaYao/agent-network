import type {
  FileEntryView,
  FileHistoryResult,
  FileListResult,
  FileMoveResult,
  FileReadResult,
  FileSearchHitView,
  FileSearchResult,
  FileShareResult,
  FileSpaceStatus,
  FileSpaceView,
  FileVersionView,
  FileWriteResult,
} from '@/lib/api/types';
import { mockMe } from './fixtures';

const TEMPLATE = ['/Research', '/Decisions', '/Deliverables'] as const;
const CURRENT = {
  userId: mockMe.user.id,
  displayName: mockMe.user.displayName,
};

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

interface MockVersion {
  readonly versionId: string;
  readonly versionSeq: number;
  readonly content: string | null;
  readonly sizeBytes: number;
  readonly mediaType: string;
  readonly createdAt: string;
}

interface MockFile {
  readonly fileId: string;
  path: string;
  name: string;
  mediaType: string;
  revision: number;
  readonly createdAt: string;
  readonly versions: MockVersion[];
}

interface MockSpace {
  status: FileSpaceStatus;
  lastError: string | null;
  readonly createdAt: string;
  updatedAt: string;
}

interface MockShare {
  readonly projectId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly expiresAt: string;
  revoked: boolean;
}

interface MockRequest {
  readonly signature: string;
  readonly result: FileWriteResult;
}

interface MockLibrary {
  readonly space: MockSpace;
  readonly files: Map<string, MockFile>;
  readonly requests: Map<string, MockRequest>;
  readonly shares: Map<string, MockShare>;
}

export interface MockLibraryError {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

const libraries = new Map<string, MockLibrary>();

function isError(value: unknown): value is MockLibraryError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    'code' in value &&
    'message' in value
  );
}

export function isMockLibraryError(value: unknown): value is MockLibraryError {
  return isError(value);
}

function libraryError(status: number, code: string, message: string): MockLibraryError {
  return { status, code, message };
}

function inferMediaType(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown';
  if (lower.endsWith('.txt') || lower.endsWith('.log')) return 'text/plain';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(lower)) return 'image/png';
  if (/\.(ts|tsx|js|jsx)$/.test(lower)) return 'application/typescript';
  return 'application/octet-stream';
}

function textualMediaType(mediaType: string, name: string): boolean {
  if (mediaType.startsWith('text/')) return true;
  if (mediaType === 'application/json' || mediaType === 'application/typescript') return true;
  return /\.(md|markdown|txt|json|ya?ml|csv|ts|tsx|js|jsx|log)$/i.test(name);
}

function makeFile(
  projectId: string,
  path: string,
  content: string | null,
  minutes: number,
  mediaType = inferMediaType(path),
): MockFile {
  const fileId = `mock_file_${projectId}_${path.replace(/[^a-zA-Z0-9]+/g, '_')}`;
  const name = path.slice(path.lastIndexOf('/') + 1);
  return {
    fileId,
    path,
    name,
    mediaType,
    revision: 1,
    createdAt: minutesAgo(minutes),
    versions: [
      {
        versionId: `${fileId}_v1`,
        versionSeq: 1,
        content,
        sizeBytes: content === null ? 12_288 : new TextEncoder().encode(content).byteLength,
        mediaType,
        createdAt: minutesAgo(minutes),
      },
    ],
  };
}

function seedLibrary(projectId: string): MockLibrary {
  const files = new Map<string, MockFile>();
  const seed = (file: MockFile) => files.set(file.fileId, file);
  if (projectId === 'prj_peri_close') {
    seed(
      makeFile(
        projectId,
        '/Research/README.md',
        [
          '# 研究记录',
          '',
          '项目资料库的真实 Markdown 预览。',
          '',
          '| 结论 | 状态 |',
          '| --- | --- |',
          '| 模板目录固定 | 已验证 |',
          '',
          '- [外部资料](https://example.com/research)',
          '- 远程图片不会自动加载',
          '',
          '![追踪图](https://example.com/tracker.png)',
          '',
        ].join('\n'),
        90,
      ),
    );
    seed(makeFile(projectId, '/Research/notes.txt', '第一行\n第二行\n第三行\n', 180));
    seed(
      makeFile(projectId, '/Research/Archive/2026-plan.md', '# 归档计划\n\n- 保留历史版本\n', 240),
    );
    seed(makeFile(projectId, '/Decisions/adr-001.md', '# ADR-001\n\n采用嵌套项目路由。\n', 320));
    seed(makeFile(projectId, '/Deliverables/report.pdf', null, 420, 'application/pdf'));
    seed(makeFile(projectId, '/项目说明.md', '# 项目说明\n\n根目录浏览示例。\n', 500));
  } else {
    seed(makeFile(projectId, '/Research/索引.md', '# 索引\n\nWebNext 研究资料。\n', 120));
  }
  return {
    space: {
      status: 'ready',
      lastError: null,
      createdAt: minutesAgo(4_100),
      updatedAt: minutesAgo(30),
    },
    files,
    requests: new Map(),
    shares: new Map(),
  };
}

function libraryFor(projectId: string): MockLibrary {
  const existing = libraries.get(projectId);
  if (existing !== undefined) return existing;
  const created = seedLibrary(projectId);
  libraries.set(projectId, created);
  return created;
}

function spaceView(projectId: string, space: MockSpace): FileSpaceView {
  return {
    id: `space_${projectId}`,
    projectId,
    roomId: null,
    organizationId: 'org_peri',
    purpose: 'library',
    status: space.status,
    template: [...TEMPLATE],
    readyAt: space.status === 'ready' ? space.createdAt : null,
    lastError: space.lastError,
    createdAt: space.createdAt,
    updatedAt: space.updatedAt,
  };
}

function parentPath(path: string): string {
  const index = path.lastIndexOf('/');
  return index <= 0 ? '/' : path.slice(0, index);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function collectDirectories(files: Iterable<MockFile>): Set<string> {
  const directories = new Set<string>(TEMPLATE);
  for (const file of files) {
    let current = parentPath(file.path);
    while (current !== '/') {
      directories.add(current);
      current = parentPath(current);
    }
  }
  return directories;
}

function folderEntry(path: string): FileEntryView {
  return {
    id: `entry_dir_${path}`,
    kind: 'folder',
    name: nameOf(path),
    path,
    revision: 1,
    createdAt: minutesAgo(4_000),
    fileId: null,
    versionId: null,
    versionSeq: null,
    hash: null,
    sizeBytes: null,
    mediaType: null,
    authorUserId: CURRENT.userId,
    authorActorId: null,
    authorName: CURRENT.displayName,
    expiresAt: null,
  };
}

function fileEntry(file: MockFile): FileEntryView {
  const head = file.versions[file.versions.length - 1];
  if (head === undefined) throw new Error('Mock file has no version');
  return {
    id: `entry_${file.fileId}`,
    kind: 'file',
    name: file.name,
    path: file.path,
    revision: file.revision,
    createdAt: head.createdAt,
    fileId: file.fileId,
    versionId: head.versionId,
    versionSeq: head.versionSeq,
    hash: `mock_hash_${head.versionId}`,
    sizeBytes: head.sizeBytes,
    mediaType: file.mediaType,
    authorUserId: CURRENT.userId,
    authorActorId: 'actor_mock',
    authorName: CURRENT.displayName,
    expiresAt: null,
  };
}

function directoriesAt(files: Iterable<MockFile>, path: string): FileEntryView[] {
  return [...collectDirectories(files)]
    .filter((directory) => parentPath(directory) === path)
    .map(folderEntry);
}

function filesAt(files: Iterable<MockFile>, path: string): MockFile[] {
  return [...files].filter((file) => parentPath(file.path) === path);
}

function sortEntries(left: FileEntryView, right: FileEntryView): number {
  if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1;
  return left.name.localeCompare(right.name, 'zh-CN');
}

function page<T>(
  values: readonly T[],
  input: { readonly cursor?: string; readonly limit?: number },
  defaultLimit = 50,
): { values: T[]; nextCursor: string | null; eof: boolean } {
  const limit = Math.min(Math.max(input.limit ?? defaultLimit, 1), 200);
  const offset = input.cursor === undefined ? 0 : Number(input.cursor);
  const start = Number.isInteger(offset) && offset >= 0 ? offset : 0;
  const slice = values.slice(start, start + limit);
  const end = start + slice.length;
  return {
    values: slice,
    nextCursor: end < values.length ? String(end) : null,
    eof: end >= values.length,
  };
}

export function listMockFiles(
  projectId: string,
  input: { readonly path?: string; readonly cursor?: string; readonly limit?: number } = {},
): FileListResult {
  const library = libraryFor(projectId);
  const path = input.path ?? '/';
  const entries = [
    ...directoriesAt(library.files.values(), path),
    ...filesAt(library.files.values(), path).map(fileEntry),
  ].sort(sortEntries);
  const paged = page(entries, input);
  return {
    space: spaceView(projectId, library.space),
    path,
    entries: paged.values,
    nextCursor: paged.nextCursor,
    eof: paged.eof,
  };
}

export function searchMockFiles(
  projectId: string,
  input: {
    readonly query?: string;
    readonly pathPrefix?: string;
    readonly limit?: number;
    readonly cursor?: string;
  },
): FileSearchResult | MockLibraryError {
  if ((input.query ?? '') === '' && (input.pathPrefix ?? '') === '') {
    return libraryError(400, 'INVALID_ARGUMENT', 'at least one of q, path_prefix is required');
  }
  const library = libraryFor(projectId);
  const query = (input.query ?? '').toLowerCase();
  const prefix = input.pathPrefix ?? '';
  const hits = [...library.files.values()]
    .filter((file) => file.path.startsWith(prefix))
    .filter(
      (file) =>
        query === '' ||
        file.name.toLowerCase().includes(query) ||
        file.path.toLowerCase().includes(query),
    )
    .sort((left, right) => left.path.localeCompare(right.path, 'zh-CN'))
    .map((file): FileSearchHitView => {
      const head = file.versions[file.versions.length - 1];
      if (head === undefined) throw new Error('Mock file has no version');
      return {
        fileId: file.fileId,
        versionId: head.versionId,
        name: file.name,
        path: file.path,
        versionSeq: head.versionSeq,
        hash: `mock_hash_${head.versionId}`,
        sizeBytes: head.sizeBytes,
        mediaType: file.mediaType,
        authorUserId: CURRENT.userId,
        authorActorId: 'actor_mock',
        authorName: CURRENT.displayName,
        metadata: {},
        createdAt: head.createdAt,
        indexed: true,
      };
    });
  const paged = page(hits, input);
  return {
    space: spaceView(projectId, library.space),
    hits: paged.values,
    nextCursor: paged.nextCursor,
    eof: paged.eof,
  };
}

function fileById(projectId: string, fileId: string): MockFile | null {
  return libraryFor(projectId).files.get(fileId) ?? null;
}

function versionOf(file: MockFile, versionId: string | undefined): MockVersion | null {
  if (versionId === undefined) return file.versions[file.versions.length - 1] ?? null;
  return file.versions.find((version) => version.versionId === versionId) ?? null;
}

export function readMockFile(
  projectId: string,
  fileId: string,
  versionId?: string,
): FileReadResult | MockLibraryError {
  const library = libraryFor(projectId);
  const file = fileById(projectId, fileId);
  if (file === null) return libraryError(404, 'NOT_FOUND', 'File not found');
  const version = versionOf(file, versionId);
  if (version === null) return libraryError(404, 'NOT_FOUND', 'File version not found');
  const textual = version.content !== null && textualMediaType(file.mediaType, file.name);
  return {
    space: spaceView(projectId, library.space),
    fileRefId: `ref_${version.versionId}`,
    fileId: file.fileId,
    versionId: version.versionId,
    versionSeq: version.versionSeq,
    revision: file.revision,
    path: file.path,
    name: file.name,
    mediaType: file.mediaType,
    sizeBytes: version.sizeBytes,
    hash: `mock_hash_${version.versionId}`,
    authorUserId: CURRENT.userId,
    authorActorId: 'actor_mock',
    authorName: CURRENT.displayName,
    metadata: {},
    createdAt: version.createdAt,
    encoding: textual ? 'utf8' : 'ticket',
    contentText: textual ? version.content : null,
    download: textual
      ? null
      : {
          url: `/files/download?ticket=mock_ticket_${version.versionId}`,
          shareId: `share_ticket_${version.versionId}`,
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        },
  };
}

function decodeBase64(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function addVersion(
  file: MockFile,
  content: string | null,
  sizeBytes: number,
  mediaType: string,
): MockVersion {
  const version: MockVersion = {
    versionId: `${file.fileId}_v${String(file.versions.length + 1)}`,
    versionSeq: file.versions.length + 1,
    content,
    sizeBytes,
    mediaType,
    createdAt: new Date().toISOString(),
  };
  file.versions.push(version);
  file.revision += 1;
  file.mediaType = mediaType;
  return version;
}

export interface MockWriteBody {
  readonly path?: string;
  readonly file_id?: string;
  readonly base_version?: string;
  readonly text?: string;
  readonly data_base64?: string;
}

export function writeMockFile(
  projectId: string,
  requestId: string,
  body: MockWriteBody,
): FileWriteResult | MockLibraryError {
  const library = libraryFor(projectId);
  const signature = JSON.stringify([
    body.path ?? null,
    body.file_id ?? null,
    body.base_version ?? null,
    body.text ?? null,
    body.data_base64 ?? null,
  ]);
  const previous = library.requests.get(requestId);
  if (previous !== undefined) {
    if (previous.signature === signature) return previous.result;
    return libraryError(409, 'CONFLICT', 'request_id was already used with different input');
  }

  const decoded = body.data_base64 === undefined ? null : decodeBase64(body.data_base64);
  const text = body.text ?? decoded;
  const sizeBytes =
    decoded === null
      ? body.text === undefined
        ? 0
        : new TextEncoder().encode(body.text).byteLength
      : new TextEncoder().encode(decoded).byteLength;

  let file: MockFile;
  let created = false;
  if (body.file_id !== undefined) {
    const existing = fileById(projectId, body.file_id);
    if (existing === null) return libraryError(404, 'NOT_FOUND', 'File not found');
    const head = existing.versions[existing.versions.length - 1];
    if (head === undefined || head.versionId !== body.base_version) {
      return libraryError(
        409,
        'STALE_REVISION',
        'base_version does not match the current head; re-read the file and merge',
      );
    }
    file = existing;
  } else {
    const path = body.path ?? '';
    if (!TEMPLATE.some((root) => path === root || path.startsWith(`${root}/`)) || path === '/') {
      return libraryError(400, 'INVALID_ARGUMENT', 'path must be inside a template directory');
    }
    const existing = [...library.files.values()].find((item) => item.path === path);
    if (existing === undefined) {
      const fileId = `mock_file_${projectId}_${path.replace(/[^a-zA-Z0-9]+/g, '_')}`;
      file = {
        fileId,
        path,
        name: nameOf(path),
        mediaType: inferMediaType(path),
        revision: 1,
        createdAt: new Date().toISOString(),
        versions: [],
      };
      library.files.set(fileId, file);
      created = true;
    } else {
      file = existing;
    }
  }

  const content = text !== null && textualMediaType(file.mediaType, file.name) ? text : null;
  addVersion(file, content, sizeBytes, inferMediaType(file.name));
  file.name = nameOf(file.path);
  const entry = fileEntry(file);
  const result: FileWriteResult = {
    space: spaceView(projectId, library.space),
    entry,
    fileRefId: `ref_${entry.versionId ?? ''}`,
    created,
  };
  library.requests.set(requestId, { signature, result });
  library.space.updatedAt = new Date().toISOString();
  return result;
}

export function moveMockFile(
  projectId: string,
  fileId: string,
  body: { readonly path: string; readonly expected_revision: number },
): FileMoveResult | MockLibraryError {
  const library = libraryFor(projectId);
  const file = fileById(projectId, fileId);
  if (file === null) return libraryError(404, 'NOT_FOUND', 'File not found');
  if (file.revision !== body.expected_revision) {
    return libraryError(409, 'STALE_REVISION', 'File revision changed; re-read and retry');
  }
  if (!TEMPLATE.some((root) => body.path.startsWith(`${root}/`)) || body.path === '/') {
    return libraryError(400, 'INVALID_ARGUMENT', 'path must be inside a template directory');
  }
  const conflict = [...library.files.values()].find(
    (item) => item.fileId !== fileId && item.path === body.path,
  );
  if (conflict !== undefined) {
    return libraryError(409, 'CONFLICT', 'target path already exists');
  }
  file.path = body.path;
  file.name = nameOf(body.path);
  file.revision += 1;
  const entry = fileEntry(file);
  library.space.updatedAt = new Date().toISOString();
  return { space: spaceView(projectId, library.space), entry };
}

export function historyMockFile(
  projectId: string,
  fileId: string,
  input: { readonly cursor?: string; readonly limit?: number } = {},
): FileHistoryResult | MockLibraryError {
  const library = libraryFor(projectId);
  const file = fileById(projectId, fileId);
  if (file === null) return libraryError(404, 'NOT_FOUND', 'File not found');
  const versions = [...file.versions].reverse().map((version): FileVersionView => ({
    versionId: version.versionId,
    versionSeq: version.versionSeq,
    hash: `mock_hash_${version.versionId}`,
    sizeBytes: version.sizeBytes,
    mediaType: file.mediaType,
    authorUserId: CURRENT.userId,
    authorActorId: 'actor_mock',
    authorName: CURRENT.displayName,
    createdAt: version.createdAt,
  }));
  const paged = page(versions, input);
  return {
    space: spaceView(projectId, library.space),
    fileId,
    versions: paged.values,
    nextCursor: paged.nextCursor,
    eof: paged.eof,
  };
}

export function retryMockLibrary(projectId: string): FileSpaceView {
  const library = libraryFor(projectId);
  library.space.status = 'ready';
  library.space.lastError = null;
  library.space.updatedAt = new Date().toISOString();
  return spaceView(projectId, library.space);
}

export function setMockLibrarySpaceStatus(
  projectId: string,
  status: FileSpaceStatus,
  lastError: string | null = null,
): void {
  const library = libraryFor(projectId);
  library.space.status = status;
  library.space.lastError = lastError;
}

export function createMockShare(
  projectId: string,
  fileId: string,
  versionId: string | undefined,
): FileShareResult | MockLibraryError {
  const library = libraryFor(projectId);
  const file = fileById(projectId, fileId);
  if (file === null) return libraryError(404, 'NOT_FOUND', 'File not found');
  const version = versionOf(file, versionId);
  if (version === null) return libraryError(404, 'NOT_FOUND', 'File version not found');
  const shareId = `share_${fileId}_${String(library.shares.size + 1)}`;
  const expiresAt = new Date(Date.now() + 300_000).toISOString();
  library.shares.set(shareId, {
    projectId,
    fileId,
    versionId: version.versionId,
    expiresAt,
    revoked: false,
  });
  return {
    space: spaceView(projectId, library.space),
    fileId,
    versionId: version.versionId,
    versionSeq: version.versionSeq,
    name: file.name,
    path: file.path,
    shareId,
    url: `/files/download?ticket=mock_ticket_${shareId}`,
    expiresAt,
  };
}

export function revokeMockShare(
  shareId: string,
): { shareId: string; revokedAt: string } | MockLibraryError {
  for (const library of libraries.values()) {
    const share = library.shares.get(shareId);
    if (share !== undefined) {
      share.revoked = true;
      return { shareId, revokedAt: new Date().toISOString() };
    }
  }
  return libraryError(404, 'NOT_FOUND', 'Share not found');
}

export function resetMockLibraryState(): void {
  libraries.clear();
}
