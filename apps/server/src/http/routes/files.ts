import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { FileService, FileSourceInput } from '@webots/files';
import type { Logger } from '@webots/kernel';
import type { Context, Hono } from 'hono';
import type { AuthConfig } from '../../config.ts';
import type { AuthService } from '../../auth/types.ts';
import type { McpAuthService } from '../../mcp/auth.ts';
import { resolveApiPrincipal } from '../principal.ts';
import type { AppEnv } from '../types.ts';

export interface FileRouteOptions {
  readonly config: AuthConfig;
  readonly auth: AuthService;
  readonly agentAuthenticator: McpAuthService | null;
  readonly files: FileService;
  readonly logger: Logger;
}

const READ_SCOPE = 'file:read';
const WRITE_SCOPE = 'file:write';

export function registerFileRoutes(app: Hono<AppEnv>, options: FileRouteOptions): void {
  const { config, auth, agentAuthenticator, files, logger } = options;

  app.use('/api/files/*', async (c, next) => {
    c.header('cache-control', 'no-store');
    const principal = await resolveApiPrincipal(c, {
      config,
      auth,
      agentAuthenticator,
      readScope: READ_SCOPE,
      writeScope: WRITE_SCOPE,
      logger,
      deniedLogEvent: 'file_agent_auth_denied',
    });
    c.set('principal', principal);
    await next();
  });

  app.get('/api/files/spaces', async (c) => c.json(await files.listSpaces(principalOf(c))));

  app.get('/api/files/projects/:projectId/entries', async (c) =>
    c.json(
      await files.list(principalOf(c), {
        projectId: c.req.param('projectId'),
        ...(c.req.query('path') === undefined ? {} : { path: c.req.query('path') as string }),
        ...(c.req.query('cursor') === undefined
          ? {}
          : { cursor: c.req.query('cursor') as string }),
        ...(c.req.query('limit') === undefined
          ? {}
          : { limit: parseIntegerQuery(c.req.query('limit'), 'limit') }),
      }),
    ),
  );

  app.get('/api/files/projects/:projectId/search', async (c) => {
    const metadata = parseMetadataQuery(c.req.query('metadata'));
    return c.json(
      await files.search(principalOf(c), {
        projectId: c.req.param('projectId'),
        ...(c.req.query('q') === undefined ? {} : { query: c.req.query('q') as string }),
        ...(c.req.query('path_prefix') === undefined
          ? {}
          : { pathPrefix: c.req.query('path_prefix') as string }),
        ...(metadata === undefined ? {} : { metadata }),
        ...(c.req.query('cursor') === undefined
          ? {}
          : { cursor: c.req.query('cursor') as string }),
        ...(c.req.query('limit') === undefined
          ? {}
          : { limit: parseIntegerQuery(c.req.query('limit'), 'limit') }),
      }),
    );
  });

  app.get('/api/files/projects/:projectId/files/:fileId', async (c) =>
    c.json(
      await files.read(principalOf(c), {
        projectId: c.req.param('projectId'),
        fileId: c.req.param('fileId'),
        ...(c.req.query('version_id') === undefined
          ? {}
          : { versionId: c.req.query('version_id') as string }),
      }),
    ),
  );

  app.get('/api/files/projects/:projectId/refs/:fileRefId', async (c) =>
    c.json(
      await files.readRef(principalOf(c), {
        projectId: c.req.param('projectId'),
        fileRefId: c.req.param('fileRefId'),
      }),
    ),
  );

  app.post('/api/files/projects/:projectId/writes', async (c) => {
    const body = await readBody(c);
    const source = readSource(body.source);
    const result = await files.write(principalOf(c), {
      projectId: c.req.param('projectId'),
      requestId: requireString(body, 'request_id'),
      ...(body.path === undefined ? {} : { path: body.path as string }),
      ...(body.file_id === undefined ? {} : { fileId: body.file_id as string }),
      ...(body.base_version === undefined
        ? {}
        : { baseVersion: body.base_version as string }),
      ...(body.data_base64 === undefined
        ? {}
        : { dataBase64: body.data_base64 as string }),
      ...(body.text === undefined ? {} : { text: body.text as string }),
      ...(source === undefined ? {} : { source }),
      ...(body.metadata === undefined
        ? {}
        : { metadata: body.metadata as Readonly<Record<string, unknown>> }),
    });
    return c.json(result, result.created ? 201 : 200);
  });

  app.post('/api/files/projects/:projectId/room-refs', async (c) => {
    const body = await readBody(c);
    const result = await files.copyRoomAttachmentToProject(principalOf(c), {
      projectId: c.req.param('projectId'),
      roomId: requireString(body, 'room_id'),
      fileRefId: requireString(body, 'file_ref_id'),
      requestId: requireString(body, 'request_id'),
      ...(body.path === undefined ? {} : { path: body.path as string }),
    });
    return c.json(result, result.created ? 201 : 200);
  });

  app.patch('/api/files/projects/:projectId/files/:fileId', async (c) => {
    const body = await readBody(c);
    const revision = body.expected_revision ?? body.revision;
    if (typeof revision !== 'number' && typeof revision !== 'string') {
      throw new AppError('INVALID_ARGUMENT', 'expected_revision is required');
    }
    return c.json(
      await files.move(principalOf(c), {
        projectId: c.req.param('projectId'),
        fileId: c.req.param('fileId'),
        expectedRevision:
          typeof revision === 'number' ? revision : parseIntegerQuery(revision, 'expected_revision'),
        path: requireString(body, 'path'),
      }),
    );
  });

  app.get('/api/files/projects/:projectId/files/:fileId/versions', async (c) =>
    c.json(
      await files.history(principalOf(c), {
        projectId: c.req.param('projectId'),
        fileId: c.req.param('fileId'),
        ...(c.req.query('cursor') === undefined
          ? {}
          : { cursor: c.req.query('cursor') as string }),
        ...(c.req.query('limit') === undefined
          ? {}
          : { limit: parseIntegerQuery(c.req.query('limit'), 'limit') }),
      }),
    ),
  );

  app.post('/api/files/projects/:projectId/library/retry', async (c) =>
    c.json({
      space: await files.retryProvision(principalOf(c), c.req.param('projectId')),
    }),
  );

  app.post('/api/files/projects/:projectId/files/:fileId/shares', async (c) => {
    const body = await readBody(c);
    return c.json(
      await files.share(principalOf(c), {
        projectId: c.req.param('projectId'),
        fileId: c.req.param('fileId'),
        ...(body.version_id === undefined ? {} : { versionId: body.version_id as string }),
      }),
      201,
    );
  });

  app.delete('/api/files/shares/:shareId', async (c) =>
    c.json(await files.revokeShare(principalOf(c), { shareId: c.req.param('shareId') })),
  );

  // The ticket is a short-lived capability and travels in the query string so
  // the request log (path only) never contains a credential.
  app.get('/files/download', async (c) => {
    c.header('cache-control', 'private, no-store');
    const ticket = c.req.query('ticket');
    if (ticket === undefined) throw new AppError('NOT_FOUND', 'Download ticket not found');
    const download = await files.openDownload(ticket);
    const headers = new Headers({
      'content-type': download.contentType,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    });
    if (download.contentLength !== null) headers.set('content-length', download.contentLength);
    if (download.etag !== null) headers.set('etag', download.etag);
    if (download.contentDisposition !== null) {
      headers.set('content-disposition', download.contentDisposition);
    }
    return new Response(download.body, { status: 200, headers });
  });
}

function principalOf(c: Context<AppEnv>): ActorPrincipal {
  return c.get('principal');
}

async function readBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'Request body must be JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('INVALID_ARGUMENT', 'Invalid request body');
  }
  return value as Record<string, unknown>;
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  }
  return value;
}

function readSource(value: unknown): FileSourceInput | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('INVALID_ARGUMENT', 'source must be an object');
  }
  const source = value as Record<string, unknown>;
  return {
    ...(source.project_id === undefined ? {} : { projectId: source.project_id as string }),
    fileId: requireString(source, 'file_id'),
    versionId: requireString(source, 'version_id'),
  };
}

function parseIntegerQuery(value: string | undefined, field: string): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be an integer`);
  }
  return Number(value);
}

function parseMetadataQuery(
  value: string | undefined,
): Record<string, string | number | boolean | null> | undefined {
  if (value === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'metadata must be a JSON object');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AppError('INVALID_ARGUMENT', 'metadata must be a JSON object');
  }
  const result: Record<string, string | number | boolean | null> = {};
  for (const [key, item] of Object.entries(parsed)) {
    if (
      typeof item !== 'string' &&
      typeof item !== 'number' &&
      typeof item !== 'boolean' &&
      item !== null
    ) {
      throw new AppError('INVALID_ARGUMENT', 'metadata filters must be scalar values');
    }
    if (typeof item === 'number' && !Number.isFinite(item)) {
      throw new AppError('INVALID_ARGUMENT', 'metadata filters must be finite numbers');
    }
    result[key] = item;
  }
  return result;
}
