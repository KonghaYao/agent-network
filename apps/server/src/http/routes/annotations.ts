import { AppError } from '@webots/contracts';
import type { NetworkPrincipal, NetworkService } from '@webots/network';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../types.ts';

/**
 * Private annotations are mounted under `/api/network` so they reuse the
 * network principal, scope and CSRF middleware. Every handler passes the
 * caller's own principal to the service; there is no target-scoped bypass.
 */
export function registerAnnotationRoutes(
  app: Hono<AppEnv>,
  network: NetworkService,
): void {
  app.get('/api/network/annotations', async (c) => {
    const raw = c.req.query('userIds');
    if (raw === undefined || raw.trim() === '') {
      throw new AppError('INVALID_ARGUMENT', 'userIds is required');
    }
    const userIds = raw.split(',').map((value) => value.trim());
    const annotations = await network.annotations.list(principalOf(c), userIds);
    return c.json({ annotations });
  });

  app.put('/api/network/annotations/:userId', async (c) => {
    const body = await readBody(c);
    const annotation = await network.annotations.update(
      principalOf(c),
      c.req.param('userId'),
      {
        ...(body.remark === undefined ? {} : { remark: body.remark as string | null }),
        ...(body.tagIds === undefined ? {} : { tagIds: body.tagIds as string[] }),
      },
    );
    return c.json({ annotation });
  });

  app.get('/api/network/tags', async (c) => {
    const tags = await network.annotations.listTags(principalOf(c));
    return c.json({ tags });
  });

  app.post('/api/network/tags', async (c) => {
    const body = await readBody(c);
    const tag = await network.annotations.createTag(principalOf(c), {
      name: requireStringField(body, 'name'),
    });
    return c.json({ tag });
  });

  app.delete('/api/network/tags/:tagId', async (c) => {
    await network.annotations.deleteTag(principalOf(c), c.req.param('tagId'));
    return c.body(null, 204);
  });
}

function principalOf(c: Context<AppEnv>): NetworkPrincipal {
  return c.get('networkPrincipal');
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

function requireStringField(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  }
  return value;
}
