import { AppError } from '@webots/contracts';
import type { Hono } from 'hono';
import type { AuthConfig } from '../../config.ts';
import type { AuthService } from '../../auth/types.ts';
import { requireCsrf } from '../../auth/cookies.ts';
import { ensureCsrfCookie, requireSessionId } from './auth.ts';
import type { AppEnv } from '../types.ts';

export interface ApiRouteOptions {
  readonly config: AuthConfig;
  readonly auth: AuthService;
  /** Project routes own GET /api/projects when the service is composed. */
  readonly projectRoutesRegistered?: boolean;
}

export function registerApiRoutes(app: Hono<AppEnv>, options: ApiRouteOptions): void {
  const { config, auth } = options;

  app.use('/api/*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });

  app.get('/api/me', async (c) => {
    const sessionId = requireSessionId(c);
    const me = await auth.getMe(sessionId);
    if (me === null) throw new AppError('UNAUTHORIZED', 'Authentication required');
    ensureCsrfCookie(c, config);
    return c.json(me);
  });

  if (!options.projectRoutesRegistered) {
    app.get('/api/projects', async (c) => {
      const sessionId = requireSessionId(c);
      const me = await auth.getMe(sessionId);
      if (me === null) throw new AppError('UNAUTHORIZED', 'Authentication required');
      const projects = await auth.listProjects(sessionId);
      return c.json({
        organizationId: me.organization?.id ?? null,
        projects,
      });
    });
  }

  app.post('/api/org/switch', async (c) => {
    requireCsrf(c, config);
    const sessionId = requireSessionId(c);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new AppError('INVALID_ARGUMENT', 'Request body must be JSON');
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new AppError('INVALID_ARGUMENT', 'Invalid request body');
    }
    const organizationId = (body as Record<string, unknown>).organizationId;
    if (typeof organizationId !== 'string') {
      throw new AppError('INVALID_ARGUMENT', 'organizationId is required');
    }

    const me = await auth.switchOrganization(sessionId, organizationId);
    return c.json(me);
  });
}
