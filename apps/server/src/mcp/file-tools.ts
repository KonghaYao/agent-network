import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { ActorPrincipal, ErrorBody } from '@webots/contracts';
import { AppError, toErrorBody } from '@webots/contracts';
import type {
  FileDownloadTicket,
  FileEntryView,
  FileHistoryResult,
  FileListResult,
  FileReadResult,
  FileSearchHitView,
  FileSearchResult,
  FileService,
  FileSpaceView,
  FileVersionView,
  FileWriteResult,
} from '@webots/files';
import type { Logger } from '@webots/kernel';
import { z } from 'zod';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID = z.string().regex(UUID_PATTERN, 'must be a UUID');
const FILE_ID = z.string().min(1).max(200);
const CURSOR = z.string().min(1).max(4096);
const LIMIT = z.number().int().min(1).max(200);
const PATH = z.string().min(1).max(1800);
const METADATA = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
  .optional();

export interface FileToolOptions {
  readonly principal: ActorPrincipal;
  readonly files: FileService;
  readonly logger: Logger;
}

/**
 * Registers the six Files tools. Each use case re-checks project membership and
 * ACD grants; these handlers only shape input/output and scopes.
 */
export function registerFileTools(server: McpServer, options: FileToolOptions): void {
  const scopes = new Set(options.principal.scopes);
  const canRead = scopes.has('file:read');
  const canWrite = scopes.has('file:write');
  if (canRead) registerList(server, options);
  if (canRead) registerSearch(server, options);
  if (canRead) registerRead(server, options);
  if (canWrite) registerWrite(server, options);
  if (canWrite) registerMove(server, options);
  if (canRead) registerHistory(server, options);
}

function registerList(server: McpServer, options: FileToolOptions): void {
  server.registerTool(
    'file_list',
    {
      title: 'Files list',
      description:
        'List project libraries the caller can access, or one folder\'s entries. Pass project_id for a folder; omit it to list authorized libraries. Returns stable ACD file ids, pinned version ids and authors; never ACD space ids.',
      inputSchema: z
        .object({
          project_id: UUID.optional(),
          path: PATH.optional(),
          cursor: CURSOR.optional(),
          limit: LIMIT.optional(),
        })
        .strict(),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      project_id?: string;
      path?: string;
      cursor?: string;
      limit?: number;
    }): Promise<CallToolResult> =>
      runTool('file_list', options, async () => {
        if (input.project_id === undefined) {
          if (input.path !== undefined || input.cursor !== undefined || input.limit !== undefined) {
            throw new AppError('INVALID_ARGUMENT', 'path/cursor/limit require project_id');
          }
          const spaces = await options.files.listSpaces(options.principal);
          return { spaces: spaces.spaces.map(spacePayload) };
        }
        return listPayload(
          await options.files.list(options.principal, {
            projectId: input.project_id,
            ...(input.path === undefined ? {} : { path: input.path }),
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
          }),
        );
      }),
  );
}

function registerSearch(server: McpServer, options: FileToolOptions): void {
  server.registerTool(
    'file_search',
    {
      title: 'Files search',
      description:
        'Search current versions inside one project library by file name, path, extracted text or exact metadata. At least one of query, path_prefix or metadata is required. Results never cross the project boundary.',
      inputSchema: z
        .object({
          project_id: UUID,
          query: z.string().min(1).max(512).optional(),
          path_prefix: PATH.optional(),
          metadata: METADATA,
          cursor: CURSOR.optional(),
          limit: LIMIT.optional(),
        })
        .strict(),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      project_id: string;
      query?: string;
      path_prefix?: string;
      metadata?: Record<string, string | number | boolean | null>;
      cursor?: string;
      limit?: number;
    }): Promise<CallToolResult> =>
      runTool('file_search', options, async () =>
        searchPayload(
          await options.files.search(options.principal, {
            projectId: input.project_id,
            ...(input.query === undefined ? {} : { query: input.query }),
            ...(input.path_prefix === undefined ? {} : { pathPrefix: input.path_prefix }),
            ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
          }),
        ),
      ),
  );
}

function registerRead(server: McpServer, options: FileToolOptions): void {
  server.registerTool(
    'file_read',
    {
      title: 'Files read',
      description:
        'Read the current head, a pinned version, or a fixed delivery ref. Pass exactly one of file_id or file_ref_id; version_id only applies to file_id. UTF-8 text up to 256 KiB is returned inline; larger or binary content returns a short-lived download URL plus version/hash. A fixed ref keeps returning the version a Task accepted even after the source file is updated.',
      inputSchema: z
        .object({
          project_id: UUID,
          file_id: FILE_ID.optional(),
          version_id: FILE_ID.optional(),
          file_ref_id: UUID.optional(),
        })
        .strict(),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      project_id: string;
      file_id?: string;
      version_id?: string;
      file_ref_id?: string;
    }): Promise<CallToolResult> =>
      runTool('file_read', options, async () => {
        if ((input.file_id === undefined) === (input.file_ref_id === undefined)) {
          throw new AppError(
            'INVALID_ARGUMENT',
            'exactly one of file_id or file_ref_id is required',
          );
        }
        if (input.file_ref_id !== undefined) {
          if (input.version_id !== undefined) {
            throw new AppError('INVALID_ARGUMENT', 'version_id requires file_id');
          }
          return readPayload(
            await options.files.read(options.principal, {
              projectId: input.project_id,
              fileRefId: input.file_ref_id,
            }),
          );
        }
        return readPayload(
          await options.files.read(options.principal, {
            projectId: input.project_id,
            fileId: input.file_id as string,
            ...(input.version_id === undefined ? {} : { versionId: input.version_id }),
          }),
        );
      }),
  );
}

function registerWrite(server: McpServer, options: FileToolOptions): void {
  server.registerTool(
    'file_write',
    {
      title: 'Files write',
      description:
        'Create a file by path or append an immutable version using file_id + base_version. Supply exactly one of text (UTF-8), data_base64 or source. request_id is idempotent per actor; a stale base_version returns STALE_REVISION with the current head id so the caller can re-read and merge. Returns a stable file_ref_id for the written version.',
      inputSchema: z
        .object({
          project_id: UUID,
          request_id: z.string().min(1).max(200),
          path: PATH.optional(),
          file_id: FILE_ID.optional(),
          base_version: FILE_ID.optional(),
          text: z.string().max(16 * 1024 * 1024).optional(),
          data_base64: z.string().optional(),
          source: z
            .object({
              project_id: UUID.optional(),
              file_id: FILE_ID,
              version_id: FILE_ID,
            })
            .strict()
            .optional(),
          metadata: z.record(z.string(), z.unknown()).optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      project_id: string;
      request_id: string;
      path?: string;
      file_id?: string;
      base_version?: string;
      text?: string;
      data_base64?: string;
      source?: { project_id?: string; file_id: string; version_id: string };
      metadata?: Record<string, unknown>;
    }): Promise<CallToolResult> =>
      runTool('file_write', options, async () =>
        writePayload(
          await options.files.write(options.principal, {
            projectId: input.project_id,
            requestId: input.request_id,
            ...(input.path === undefined ? {} : { path: input.path }),
            ...(input.file_id === undefined ? {} : { fileId: input.file_id }),
            ...(input.base_version === undefined ? {} : { baseVersion: input.base_version }),
            ...(input.text === undefined ? {} : { text: input.text }),
            ...(input.data_base64 === undefined ? {} : { dataBase64: input.data_base64 }),
            ...(input.source === undefined
              ? {}
              : {
                  source: {
                    ...(input.source.project_id === undefined
                      ? {}
                      : { projectId: input.source.project_id }),
                    fileId: input.source.file_id,
                    versionId: input.source.version_id,
                  },
                }),
            ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
          }),
        ),
      ),
  );
}

function registerMove(server: McpServer, options: FileToolOptions): void {
  server.registerTool(
    'file_move',
    {
      title: 'Files move',
      description:
        'Move or rename a file inside its current project library. expected_revision is an optimistic precondition; a mismatch returns STALE_REVISION. Cross-space copies use file_write with source instead.',
      inputSchema: z
        .object({
          project_id: UUID,
          file_id: FILE_ID,
          expected_revision: z.number().int().min(1),
          path: PATH,
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input: {
      project_id: string;
      file_id: string;
      expected_revision: number;
      path: string;
    }): Promise<CallToolResult> =>
      runTool('file_move', options, async () => {
        const result = await options.files.move(options.principal, {
          projectId: input.project_id,
          fileId: input.file_id,
          expectedRevision: input.expected_revision,
          path: input.path,
        });
        return { space: spacePayload(result.space), entry: entryPayload(result.entry) };
      }),
  );
}

function registerHistory(server: McpServer, options: FileToolOptions): void {
  server.registerTool(
    'file_history',
    {
      title: 'Files history',
      description:
        'List immutable versions newest first with version ids, sequence numbers, hashes and real authors. Every call re-checks current project membership and ACD grant.',
      inputSchema: z
        .object({
          project_id: UUID,
          file_id: FILE_ID,
          cursor: CURSOR.optional(),
          limit: LIMIT.optional(),
        })
        .strict(),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      project_id: string;
      file_id: string;
      cursor?: string;
      limit?: number;
    }): Promise<CallToolResult> =>
      runTool('file_history', options, async () =>
        historyPayload(
          await options.files.history(options.principal, {
            projectId: input.project_id,
            fileId: input.file_id,
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
          }),
        ),
      ),
  );
}

async function runTool(
  tool: string,
  options: FileToolOptions,
  work: () => Promise<unknown>,
): Promise<CallToolResult> {
  try {
    return ok(await work());
  } catch (error) {
    const body: ErrorBody = toErrorBody(error);
    options.logger.warn('mcp_tool_error', {
      tool,
      code: body.error.code,
      error_name: error instanceof Error ? error.name : typeof error,
      ...(isDbError(error) ? { db_code: error.code } : {}),
      ...(dbConstraint(error) === undefined ? {} : { db_constraint: dbConstraint(error) as string }),
    });
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(body) }],
    };
  }
}

function ok(payload: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function isDbError(error: unknown): error is { code: string } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string' &&
    /^[0-9A-Z]{5}$/.test((error as { code: string }).code)
  );
}

function dbConstraint(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const value = (error as { constraint_name?: unknown; constraint?: unknown });
  const name = value.constraint_name ?? value.constraint;
  return typeof name === 'string' && name.length <= 100 ? name : undefined;
}

function spacePayload(space: FileSpaceView): Record<string, unknown> {
  return {
    id: space.id,
    project_id: space.projectId,
    organization_id: space.organizationId,
    purpose: space.purpose,
    status: space.status,
    template: space.template,
    ready_at: space.readyAt,
    last_error: space.lastError,
    created_at: space.createdAt,
    updated_at: space.updatedAt,
  };
}

function entryPayload(entry: FileEntryView): Record<string, unknown> {
  return {
    id: entry.id,
    kind: entry.kind,
    name: entry.name,
    path: entry.path,
    revision: entry.revision,
    created_at: entry.createdAt,
    file_id: entry.fileId,
    version_id: entry.versionId,
    version_seq: entry.versionSeq,
    hash: entry.hash,
    size_bytes: entry.sizeBytes,
    media_type: entry.mediaType,
    author_user_id: entry.authorUserId,
    author_actor_id: entry.authorActorId,
    author_name: entry.authorName,
    expires_at: entry.expiresAt,
  };
}

function listPayload(result: FileListResult): Record<string, unknown> {
  return {
    space: spacePayload(result.space),
    path: result.path,
    entries: result.entries.map(entryPayload),
    next_cursor: result.nextCursor,
    eof: result.eof,
  };
}

function searchHitPayload(hit: FileSearchHitView): Record<string, unknown> {
  return {
    file_id: hit.fileId,
    version_id: hit.versionId,
    name: hit.name,
    path: hit.path,
    version_seq: hit.versionSeq,
    hash: hit.hash,
    size_bytes: hit.sizeBytes,
    media_type: hit.mediaType,
    author_user_id: hit.authorUserId,
    author_actor_id: hit.authorActorId,
    author_name: hit.authorName,
    metadata: hit.metadata,
    created_at: hit.createdAt,
    indexed: hit.indexed,
  };
}

function searchPayload(result: FileSearchResult): Record<string, unknown> {
  return {
    space: spacePayload(result.space),
    hits: result.hits.map(searchHitPayload),
    next_cursor: result.nextCursor,
    eof: result.eof,
  };
}

function downloadPayload(ticket: FileDownloadTicket): Record<string, unknown> {
  return {
    url: ticket.url,
    share_id: ticket.shareId,
    expires_at: ticket.expiresAt,
  };
}

function readPayload(result: FileReadResult): Record<string, unknown> {
  return {
    space: spacePayload(result.space),
    file_ref_id: result.fileRefId,
    file_id: result.fileId,
    version_id: result.versionId,
    version_seq: result.versionSeq,
    revision: result.revision,
    path: result.path,
    name: result.name,
    media_type: result.mediaType,
    size_bytes: result.sizeBytes,
    hash: result.hash,
    author_user_id: result.authorUserId,
    author_actor_id: result.authorActorId,
    author_name: result.authorName,
    metadata: result.metadata,
    created_at: result.createdAt,
    encoding: result.encoding,
    content_text: result.contentText,
    download: result.download === null ? null : downloadPayload(result.download),
  };
}

function writePayload(result: FileWriteResult): Record<string, unknown> {
  return {
    space: spacePayload(result.space),
    entry: entryPayload(result.entry),
    file_ref_id: result.fileRefId,
    created: result.created,
  };
}

function versionPayload(version: FileVersionView): Record<string, unknown> {
  return {
    version_id: version.versionId,
    version_seq: version.versionSeq,
    hash: version.hash,
    size_bytes: version.sizeBytes,
    media_type: version.mediaType,
    author_user_id: version.authorUserId,
    author_actor_id: version.authorActorId,
    author_name: version.authorName,
    created_at: version.createdAt,
  };
}

function historyPayload(result: FileHistoryResult): Record<string, unknown> {
  return {
    space: spacePayload(result.space),
    file_id: result.fileId,
    versions: result.versions.map(versionPayload),
    next_cursor: result.nextCursor,
    eof: result.eof,
  };
}
