import {
  AcdError,
  type AcdEntry,
  type AcdEntryPage,
  type AcdFile,
  type AcdFileHead,
  type AcdGrant,
  type AcdPort,
  type AcdSearchHit,
  type AcdSearchPage,
  type AcdShareCreated,
  type AcdSpace,
  type AcdVersion,
  type AcdVersionPage,
  type AcdWriteResult,
} from '@webots/files';
import { createUserTokenSigner } from './jwt.ts';

export interface AcdAdapterOptions {
  readonly baseUrl: string;
  readonly serviceToken: string;
  readonly issuer: string;
  readonly audience: string;
  readonly privateKeyPem: string;
  readonly timeoutMs: number;
  readonly tokenTtlSeconds: number;
  readonly now?: () => number;
  readonly fetchImpl?: typeof fetch;
}

export type AcdAdapter = AcdPort;

type Json = Record<string, unknown>;

/**
 * ACD REST adapter. Service credentials are used only for space/grant/share
 * administration; every user read/write mints a per-request EdDSA token.
 */
export function createAcdAdapter(options: AcdAdapterOptions): AcdAdapter {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  if (baseUrl === '') throw new Error('ACD_URL is required');
  if (options.serviceToken.trim() === '') throw new Error('ACD service token is required');
  const fetchImpl = options.fetchImpl ?? fetch;
  const signUser = createUserTokenSigner({
    privateKeyPem: options.privateKeyPem,
    issuer: options.issuer,
    audience: options.audience,
    ttlSeconds: options.tokenTtlSeconds,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const service = (): string => options.serviceToken;
  const user = (userId: string): string => signUser(userId);

  return {
    ready: async () => {
      try {
        const response = await fetchImpl(`${baseUrl}/readyz`, {
          signal: AbortSignal.timeout(Math.min(options.timeoutMs, 3000)),
        });
        return response.ok;
      } catch {
        return false;
      }
    },

    createSpace: async (input) =>
      mapSpace(
        await json(baseUrl, fetchImpl, '/v2/spaces', {
          method: 'POST',
          token: service(),
          body: {
            request_id: input.requestId,
            name: input.name,
            mode: input.mode,
            ...(input.folders === undefined ? {} : { folders: input.folders }),
          },
        }),
      ),

    listServiceSpaces: async () => {
      const payload = obj(
        await json(baseUrl, fetchImpl, '/v2/spaces', { method: 'GET', token: service() }),
        'spaces response',
      );
      return array(payload, 'spaces').map((item) => mapSpace(item));
    },

    listGrants: async (spaceId) => {
      const payload = obj(
        await json(
          baseUrl,
          fetchImpl,
          `/v2/spaces/${segment(spaceId)}/grants`,
          { method: 'GET', token: service() },
        ),
        'grants response',
      );
      return array(payload, 'grants').map((item) => mapGrant(item));
    },

    grantRole: async (spaceId, userId, role) => {
      await json(
        baseUrl,
        fetchImpl,
        `/v2/spaces/${segment(spaceId)}/grants/${segment(`wb_${userId}`)}`,
        { method: 'PUT', token: service(), body: { role } },
      );
    },

    revokeGrant: async (spaceId, userId) => {
      await json(
        baseUrl,
        fetchImpl,
        `/v2/spaces/${segment(spaceId)}/grants/${segment(`wb_${userId}`)}`,
        { method: 'DELETE', token: service() },
      );
    },

    createShare: async (spaceId, input) =>
      mapShareCreated(
        await json(baseUrl, fetchImpl, `/v2/spaces/${segment(spaceId)}/shares`, {
          method: 'POST',
          token: service(),
          body: {
            file_id: input.fileId,
            version_id: input.versionId,
            ttl_seconds: input.ttlSeconds,
          },
        }),
      ),

    revokeShare: async (spaceId, shareId) => {
      await json(
        baseUrl,
        fetchImpl,
        `/v2/spaces/${segment(spaceId)}/shares/${segment(shareId)}`,
        { method: 'DELETE', token: service() },
      );
    },

    readShared: async (token) => {
      const response = await raw(baseUrl, fetchImpl, `/s/${segment(token)}`, {
        method: 'GET',
        timeoutMs: options.timeoutMs,
      });
      return {
        body: response.body,
        contentType: response.headers.get('content-type') ?? 'application/octet-stream',
        contentLength: response.headers.get('content-length'),
        etag: response.headers.get('etag'),
        contentDisposition: response.headers.get('content-disposition'),
      };
    },

    getFile: async (userId, spaceId, fileId) =>
      mapFile(
        await json(baseUrl, fetchImpl, `/v2/spaces/${segment(spaceId)}/files/${segment(fileId)}`, {
          method: 'GET',
          token: user(userId),
        }),
      ),

    getFileForMaintenance: async (spaceId, fileId) =>
      mapFile(
        await json(baseUrl, fetchImpl, `/v2/spaces/${segment(spaceId)}/files/${segment(fileId)}`, {
          method: 'GET',
          token: service(),
        }),
      ),

    deleteFile: async (spaceId, fileId, revision) => {
      await json(
        baseUrl,
        fetchImpl,
        withQuery(`/v2/spaces/${segment(spaceId)}/files/${segment(fileId)}`, {
          revision: String(revision),
        }),
        { method: 'DELETE', token: service() },
      );
    },

    getVersion: async (userId, spaceId, versionId) =>
      mapVersion(
        await json(
          baseUrl,
          fetchImpl,
          `/v2/spaces/${segment(spaceId)}/versions/${segment(versionId)}`,
          { method: 'GET', token: user(userId) },
        ),
      ),

    readVersion: async (userId, spaceId, versionId) => {
      const response = await raw(
        baseUrl,
        fetchImpl,
        `/v2/spaces/${segment(spaceId)}/versions/${segment(versionId)}/content`,
        { method: 'GET', token: user(userId), timeoutMs: options.timeoutMs },
      );
      const data = new Uint8Array(await response.arrayBuffer());
      return { data, etag: response.headers.get('etag') };
    },

    listEntries: async (userId, spaceId, listOptions) =>
      mapEntryPage(
        await json(baseUrl, fetchImpl, withQuery(`/v2/spaces/${segment(spaceId)}/entries`, {
          ...(listOptions.parentId === undefined ? {} : { parent_id: listOptions.parentId }),
          ...(listOptions.cursor === undefined ? {} : { cursor: listOptions.cursor }),
          ...(listOptions.limit === undefined ? {} : { limit: String(listOptions.limit) }),
        }), { method: 'GET', token: user(userId) }),
      ),

    resolveEntry: async (userId, spaceId, path) =>
      mapEntry(
        await json(
          baseUrl,
          fetchImpl,
          withQuery(`/v2/spaces/${segment(spaceId)}/resolve`, { path }),
          { method: 'GET', token: user(userId) },
        ),
      ),

    listVersions: async (userId, spaceId, fileId, pageOptions) =>
      mapVersionPage(
        await json(
          baseUrl,
          fetchImpl,
          withQuery(`/v2/spaces/${segment(spaceId)}/files/${segment(fileId)}/versions`, {
            ...(pageOptions.cursor === undefined ? {} : { cursor: pageOptions.cursor }),
            ...(pageOptions.limit === undefined ? {} : { limit: String(pageOptions.limit) }),
          }),
          { method: 'GET', token: user(userId) },
        ),
      ),

    search: async (userId, spaceId, searchOptions) =>
      mapSearchPage(
        await json(
          baseUrl,
          fetchImpl,
          withQuery(`/v2/spaces/${segment(spaceId)}/search`, {
            ...(searchOptions.query === undefined ? {} : { q: searchOptions.query }),
            ...(searchOptions.prefix === undefined ? {} : { prefix: searchOptions.prefix }),
            ...(searchOptions.metadata === undefined
              ? {}
              : { metadata: JSON.stringify(searchOptions.metadata) }),
            ...(searchOptions.cursor === undefined ? {} : { cursor: searchOptions.cursor }),
            ...(searchOptions.limit === undefined ? {} : { limit: String(searchOptions.limit) }),
          }),
          { method: 'GET', token: user(userId) },
        ),
      ),

    write: async (userId, spaceId, input) =>
      mapWriteResult(
        await json(baseUrl, fetchImpl, `/v2/spaces/${segment(spaceId)}/writes`, {
          method: 'POST',
          token: user(userId),
          body: {
            request_id: input.requestId,
            ...(input.path === undefined ? {} : { path: input.path }),
            ...(input.fileId === undefined ? {} : { file_id: input.fileId }),
            ...(input.baseVersion === undefined ? {} : { base_version: input.baseVersion }),
            ...(input.data === undefined
              ? {}
              : { data_base64: Buffer.from(input.data).toString('base64') }),
            ...(input.source === undefined
              ? {}
              : {
                  source_version: {
                    space_id: input.source.spaceId,
                    version_id: input.source.versionId,
                  },
                }),
            ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
          },
          timeoutMs: options.timeoutMs,
        }),
      ),

    patchFile: async (userId, spaceId, fileId, input) =>
      mapFile(
        await json(
          baseUrl,
          fetchImpl,
          `/v2/spaces/${segment(spaceId)}/files/${segment(fileId)}`,
          {
            method: 'PATCH',
            token: user(userId),
            body: { revision: input.revision, path: input.path },
          },
        ),
      ),
  };
}

interface RequestOptions {
  readonly method: string;
  readonly token?: string;
  readonly body?: unknown;
  readonly timeoutMs?: number;
}

async function json(
  baseUrl: string,
  fetchImpl: typeof fetch,
  path: string,
  options: RequestOptions,
): Promise<unknown> {
  const response = await raw(baseUrl, fetchImpl, path, options);
  const text = await response.text();
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AcdError('ACD returned an invalid JSON response', {
      kind: 'http',
      status: response.status,
    });
  }
}

async function raw(
  baseUrl: string,
  fetchImpl: typeof fetch,
  path: string,
  options: RequestOptions,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}${path}`, {
      method: options.method,
      headers: {
        ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        accept: 'application/json, application/octet-stream',
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new AcdError('ACD request timed out', { kind: 'timeout', cause: error });
    }
    throw new AcdError('ACD is unavailable', { kind: 'unavailable', cause: error });
  }
  if (!response.ok) throw await failure(response);
  return response;
}

async function failure(response: Response): Promise<AcdError> {
  let code: string | null = null;
  let message = `ACD request failed with status ${response.status}`;
  let requestId: string | null = null;
  try {
    const body = (await response.json()) as unknown;
    if (isObject(body)) {
      if (typeof body.error === 'string') code = body.error;
      if (typeof body.message === 'string' && response.status < 500) message = body.message;
      if (typeof body.request_id === 'string') requestId = body.request_id;
    }
  } catch {
    // Non-JSON failures keep the status-only message.
  }
  return new AcdError(message, {
    kind: 'http',
    status: response.status,
    code,
    acdRequestId: requestId,
  });
}

function mapSpace(value: unknown): AcdSpace {
  const item = obj(value, 'space');
  return {
    id: str(item, 'id'),
    name: str(item, 'name'),
    mode: item.mode === 'fixed' ? 'fixed' : 'free',
    folders: stringArray(item, 'folders'),
    createdAt: str(item, 'created_at'),
  };
}

function mapGrant(value: unknown): AcdGrant {
  const item = obj(value, 'grant');
  return {
    actorId: str(item, 'actor_id'),
    spaceId: str(item, 'space_id'),
    role: item.role === 'owner' ? 'owner' : item.role === 'reader' ? 'reader' : 'writer',
    createdAt: str(item, 'created_at'),
  };
}

function mapEntryPage(value: unknown): AcdEntryPage {
  const item = obj(value, 'entry page');
  return {
    entries: array(item, 'entries').map((entry) => mapEntry(entry)),
    nextCursor: optionalStr(item, 'next_cursor'),
  };
}

function mapEntry(value: unknown): AcdEntry {
  const item = obj(value, 'entry');
  const file = item.file === undefined || item.file === null ? null : mapFileHead(item.file);
  return {
    id: str(item, 'id'),
    spaceId: str(item, 'space_id'),
    parentId: optionalStr(item, 'parent_id'),
    kind: item.kind === 'folder' ? 'folder' : 'file',
    name: str(item, 'name'),
    path: str(item, 'path'),
    revision: integer(item, 'revision'),
    createdAt: str(item, 'created_at'),
    file,
  };
}

function mapFile(value: unknown): AcdFile {
  const item = obj(value, 'file');
  return {
    id: str(item, 'id'),
    spaceId: str(item, 'space_id'),
    parentId: optionalStr(item, 'parent_id'),
    name: str(item, 'name'),
    path: str(item, 'path'),
    revision: integer(item, 'revision'),
    metadata: isObject(item.metadata) ? item.metadata : {},
    expiresAt: optionalStr(item, 'expires_at'),
    createdAt: str(item, 'created_at'),
    updatedAt: str(item, 'updated_at'),
    head: mapVersion(item.head),
    mediaType: str(item, 'media_type'),
    indexed: item.indexed === true,
    indexState: typeof item.index_state === 'string' ? item.index_state : 'unknown',
  };
}

function mapFileHead(value: unknown): AcdFileHead {
  const item = obj(value, 'file head');
  return {
    versionId: str(item, 'version_id'),
    seq: integer(item, 'seq'),
    hash: str(item, 'hash'),
    size: integer(item, 'size'),
    mediaType: str(item, 'media_type'),
    author: str(item, 'author'),
    createdAt: str(item, 'created_at'),
    expiresAt: optionalStr(item, 'expires_at'),
  };
}

function mapVersion(value: unknown): AcdVersion {
  const item = obj(value, 'version');
  return {
    id: str(item, 'id'),
    spaceId: str(item, 'space_id'),
    fileId: str(item, 'file_id'),
    seq: integer(item, 'seq'),
    hash: str(item, 'hash'),
    size: integer(item, 'size'),
    mediaType: str(item, 'media_type'),
    author: str(item, 'author'),
    createdAt: str(item, 'created_at'),
  };
}

function mapVersionPage(value: unknown): AcdVersionPage {
  const item = obj(value, 'version page');
  return {
    versions: array(item, 'versions').map((version) => mapVersion(version)),
    nextCursor: optionalStr(item, 'next_cursor'),
  };
}

function mapSearchPage(value: unknown): AcdSearchPage {
  const item = obj(value, 'search page');
  return {
    hits: array(item, 'hits').map((hit) => mapSearchHit(hit)),
    nextCursor: optionalStr(item, 'next_cursor'),
  };
}

function mapSearchHit(value: unknown): AcdSearchHit {
  const item = obj(value, 'search hit');
  return {
    fileId: str(item, 'file_id'),
    spaceId: str(item, 'space_id'),
    name: str(item, 'name'),
    path: str(item, 'path'),
    versionId: str(item, 'version_id'),
    seq: integer(item, 'seq'),
    hash: str(item, 'hash'),
    size: integer(item, 'size'),
    mediaType: str(item, 'media_type'),
    author: str(item, 'author'),
    createdAt: str(item, 'created_at'),
    indexed: item.indexed === true,
    metadata: isObject(item.metadata) ? item.metadata : {},
  };
}

function mapWriteResult(value: unknown): AcdWriteResult {
  const item = obj(value, 'write result');
  return {
    spaceId: str(item, 'space_id'),
    fileId: str(item, 'file_id'),
    versionId: str(item, 'version_id'),
    path: str(item, 'path'),
    seq: integer(item, 'seq'),
    hash: str(item, 'hash'),
    size: integer(item, 'size'),
  };
}

function mapShareCreated(value: unknown): AcdShareCreated {
  const item = obj(value, 'share');
  return {
    id: str(item, 'id'),
    spaceId: str(item, 'space_id'),
    fileId: str(item, 'file_id'),
    versionId: str(item, 'version_id'),
    createdBy: str(item, 'created_by'),
    createdAt: str(item, 'created_at'),
    expiresAt: str(item, 'expires_at'),
    token: str(item, 'token'),
  };
}

function withQuery(path: string, query: Readonly<Record<string, string>>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) params.set(key, value);
  const encoded = params.toString();
  return encoded === '' ? path : `${path}?${encoded}`;
}

function segment(value: string): string {
  return encodeURIComponent(value);
}

function obj(value: unknown, label: string): Json {
  if (!isObject(value)) throw invalid(label);
  return value;
}

function array(value: Json, key: string): unknown[] {
  const item = value[key];
  if (!Array.isArray(item)) throw invalid(`ACD ${key}`);
  return item;
}

function stringArray(value: Json, key: string): string[] {
  const item = value[key];
  if (item === undefined) return [];
  if (!Array.isArray(item) || item.some((entry) => typeof entry !== 'string')) {
    throw invalid(`ACD ${key}`);
  }
  return item as string[];
}

function str(value: Json, key: string): string {
  const item = value[key];
  if (typeof item !== 'string' || item === '') throw invalid(`ACD ${key}`);
  return item;
}

function optionalStr(value: Json, key: string): string | null {
  const item = value[key];
  if (item === undefined || item === null) return null;
  if (typeof item !== 'string') throw invalid(`ACD ${key}`);
  return item;
}

function integer(value: Json, key: string): number {
  const item = value[key];
  if (typeof item !== 'number' || !Number.isInteger(item)) throw invalid(`ACD ${key}`);
  return item;
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(label: string): AcdError {
  return new AcdError(`ACD response is missing ${label}`, { kind: 'http' });
}
