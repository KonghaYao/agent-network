import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type { BoardService, TaskDetailView, TaskStatus } from '@webots/board';
import type { ProjectService, ProjectRole } from '@webots/project';
import type { Context, Hono } from 'hono';
import type { AuthConfig } from '../../config.ts';
import { readSessionId } from '../../auth/cookies.ts';
import type { AuthService } from '../../auth/types.ts';
import type { McpAuthService } from '../../mcp/auth.ts';
import { requireScope, resolveApiPrincipal } from '../principal.ts';
import type { AppEnv } from '../types.ts';

export interface ProjectRouteOptions {
  readonly config: AuthConfig;
  readonly auth: AuthService;
  readonly agentAuthenticator: McpAuthService | null;
  readonly project: ProjectService;
  readonly board: BoardService;
  readonly logger: Logger;
}

const READ_SCOPE = 'task:read';
const WRITE_SCOPE = 'task:write';

export function registerProjectRoutes(
  app: Hono<AppEnv>,
  options: ProjectRouteOptions,
): void {
  const { config, auth, agentAuthenticator, project, board, logger } = options;

  const requirePrincipal = async (c: Context<AppEnv>): Promise<ActorPrincipal> => {
    const principal = await resolveApiPrincipal(c, {
      config,
      auth,
      agentAuthenticator,
      readScope: READ_SCOPE,
      writeScope: WRITE_SCOPE,
      logger,
      deniedLogEvent: 'project_agent_auth_denied',
    });
    c.set('principal', principal);
    return principal;
  };

  for (const path of ['/api/projects/*', '/api/tasks', '/api/tasks/*']) {
    app.use(path, async (c, next) => {
      c.header('cache-control', 'no-store');
      // The list route handles the no-organization case itself.
      if (c.req.method === 'GET' && c.req.path === '/api/projects') {
        await next();
        return;
      }
      await requirePrincipal(c);
      await next();
    });
  }

  // Kept outside the strict middleware so a human without an active
  // organization still gets the empty list the web shell expects.
  app.get('/api/projects', async (c) => {
    c.header('cache-control', 'no-store');
    if (c.req.header('authorization') !== undefined) {
      const principal = await requirePrincipal(c);
      const projects = await project.listProjects(principal);
      return c.json({ organizationId: principal.organizationId, projects });
    }

    const sessionId = readSessionId(c);
    const me = sessionId === undefined ? null : await auth.getMe(sessionId);
    if (me === null) throw new AppError('UNAUTHORIZED', 'Authentication required');
    if (me.organization === null) {
      return c.json({ organizationId: null, projects: [] });
    }
    const principal: ActorPrincipal = {
      userId: me.user.id,
      organizationId: me.organization.id,
      kind: 'human',
      scopes: me.scopes,
    };
    requireScope(principal, READ_SCOPE);
    const projects = await project.listProjects(principal);
    return c.json({ organizationId: principal.organizationId, projects });
  });

  app.post('/api/projects', async (c) => {
    const body = await readBody(c);
    const result = await project.createProject(principalOf(c), {
      ...(body.requestId === undefined ? {} : { requestId: body.requestId as string }),
      name: requireStringField(body, 'name'),
      ...(body.description === undefined
        ? {}
        : { description: body.description as string | null }),
      ...(body.memberUserIds === undefined
        ? {}
        : { memberUserIds: body.memberUserIds as readonly string[] }),
      ...(body.createGroup === undefined
        ? {}
        : {
            createGroup: body.createGroup as {
              readonly title?: string | null;
              readonly memberUserIds?: readonly string[];
            },
          }),
      ...(body.linkRoomId === undefined ? {} : { linkRoomId: body.linkRoomId as string }),
    });
    return c.json(
      { project: result.project, replayed: result.replayed },
      result.replayed ? 200 : 201,
    );
  });

  app.get('/api/projects/:projectId', async (c) => {
    const detail = await project.getProject(principalOf(c), c.req.param('projectId'));
    return c.json(detail);
  });

  app.get('/api/projects/:projectId/members', async (c) => {
    const members = await project.listMembers(principalOf(c), c.req.param('projectId'));
    return c.json({ members });
  });

  app.post('/api/projects/:projectId/invitations', async (c) => {
    const body = await readBody(c);
    const invitation = await project.inviteMember(principalOf(c), c.req.param('projectId'), {
      inviteeUserId: requireStringField(body, 'inviteeUserId'),
      ...(body.role === undefined ? {} : { role: body.role as ProjectRole }),
      ...(body.expiresInSeconds === undefined
        ? {}
        : { expiresInSeconds: body.expiresInSeconds as number }),
    });
    return c.json({ invitation }, 201);
  });

  app.get('/api/projects/:projectId/invitations', async (c) => {
    const invitations = await project.listInvitations(
      principalOf(c),
      c.req.param('projectId'),
    );
    return c.json({ invitations });
  });

  app.post('/api/projects/:projectId/invitations/:invitationId/accept', async (c) => {
    const member = await project.acceptInvitation(
      principalOf(c),
      c.req.param('projectId'),
      c.req.param('invitationId'),
    );
    return c.json({ member });
  });

  app.patch('/api/projects/:projectId/members/:userId', async (c) => {
    const body = await readBody(c);
    const member = await project.changeMemberRole(
      principalOf(c),
      c.req.param('projectId'),
      c.req.param('userId'),
      body.role,
    );
    return c.json({ member });
  });

  app.delete('/api/projects/:projectId/members/:userId', async (c) => {
    await project.removeMember(
      principalOf(c),
      c.req.param('projectId'),
      c.req.param('userId'),
    );
    return c.json({ ok: true });
  });

  app.get('/api/projects/:projectId/tasks', async (c) => {
    const tasks = await board.queries.listTasks(
      principalOf(c),
      c.req.param('projectId'),
      {
        ...(c.req.query('status') === undefined
          ? {}
          : { status: c.req.query('status') as TaskStatus }),
        ...(c.req.query('assigneeUserId') === undefined
          ? {}
          : { assigneeUserId: c.req.query('assigneeUserId') }),
        ...(c.req.query('roomId') === undefined ? {} : { roomId: c.req.query('roomId') }),
        ...(c.req.query('limit') === undefined
          ? {}
          : { limit: optionalNumber(c.req.query('limit')) }),
      },
    );
    return c.json({ tasks });
  });

  app.post('/api/projects/:projectId/tasks', async (c) => {
    const body = await readBody(c);
    const result = await board.tasks.createTask(
      principalOf(c),
      c.req.param('projectId'),
      {
        ...(body.requestId === undefined ? {} : { requestId: body.requestId as string }),
        title: requireStringField(body, 'title'),
        ...(body.description === undefined
          ? {}
          : { description: body.description as string | null }),
        ...(body.assigneeUserId === undefined
          ? {}
          : { assigneeUserId: body.assigneeUserId as string | null }),
        ...(body.sourceRoomId === undefined
          ? {}
          : { sourceRoomId: body.sourceRoomId as string | null }),
        ...(body.sourceMessageId === undefined
          ? {}
          : { sourceMessageId: body.sourceMessageId as string | null }),
        ...(body.sortKey === undefined ? {} : { sortKey: body.sortKey as string }),
        ...(body.todos === undefined
          ? {}
          : {
              todos: body.todos as readonly {
                readonly title: string;
                readonly assigneeUserId?: string | null;
                readonly sortKey?: string;
              }[],
            }),
      },
    );
    return c.json(
      { task: result.task, replayed: result.replayed },
      result.replayed ? 200 : 201,
    );
  });

  app.get('/api/projects/:projectId/activity', async (c) => {
    const activity = await board.activity.listActivity(
      principalOf(c),
      c.req.param('projectId'),
      {
        ...(c.req.query('taskId') === undefined
          ? {}
          : { taskId: c.req.query('taskId') }),
        ...(c.req.query('limit') === undefined
          ? {}
          : { limit: optionalNumber(c.req.query('limit')) }),
      },
    );
    return c.json({ activity });
  });

  // Registered before /api/tasks/:taskId so the literal segment wins.
  app.get('/api/tasks/my', async (c) => {
    const tasks = await board.queries.myTasks(principalOf(c), {
      ...(c.req.query('status') === undefined
        ? {}
        : { status: c.req.query('status') as TaskStatus }),
      ...(c.req.query('filter') === undefined
        ? {}
        : { filter: c.req.query('filter') as 'assigned' | 'created' }),
      ...(c.req.query('limit') === undefined
        ? {}
        : { limit: optionalNumber(c.req.query('limit')) }),
    });
    return c.json({ tasks });
  });

  app.get('/api/tasks/:taskId', async (c) => {
    const task = await board.queries.getTask(principalOf(c), c.req.param('taskId'));
    return c.json({ task });
  });

  app.patch('/api/tasks/:taskId', async (c) => {
    const body = await readBody(c);
    const hidden = optionalBooleanField(body, 'hidden');
    const sharedFields = [
      'title',
      'description',
      'status',
      'assigneeUserId',
      'sortKey',
      'blockedReason',
      'closedReason',
      'resultSummary',
      'expectedAssignmentRevision',
    ].filter((field) => body[field] !== undefined);
    // A hide is personal: it needs no shared revision and changes no Task row.
    if (hidden !== undefined && sharedFields.length === 0) {
      const task = await setPersonalHidden(board, c, hidden);
      return c.json({ task });
    }
    const task = await board.tasks.updateTask(principalOf(c), c.req.param('taskId'), {
      revision: requireStringOrNumberField(body, 'revision'),
      ...(body.title === undefined ? {} : { title: body.title as string }),
      ...(body.description === undefined
        ? {}
        : { description: body.description as string | null }),
      ...(body.status === undefined ? {} : { status: body.status as TaskStatus }),
      ...(body.assigneeUserId === undefined
        ? {}
        : { assigneeUserId: body.assigneeUserId as string | null }),
      ...(body.sortKey === undefined ? {} : { sortKey: body.sortKey as string }),
      ...(body.blockedReason === undefined
        ? {}
        : { blockedReason: body.blockedReason as string | null }),
      ...(body.closedReason === undefined
        ? {}
        : { closedReason: body.closedReason as string | null }),
      ...(body.resultSummary === undefined
        ? {}
        : { resultSummary: body.resultSummary as string | null }),
      ...(body.expectedAssignmentRevision === undefined
        ? {}
        : {
            expectedAssignmentRevision: requireStringOrNumberField(
              body,
              'expectedAssignmentRevision',
            ),
          }),
    });
    if (hidden === undefined) return c.json({ task });
    return c.json({ task: await setPersonalHidden(board, c, hidden) });
  });

  app.post('/api/tasks/:taskId/hide', async (c) => {
    const task = await board.tasks.hideTask(principalOf(c), c.req.param('taskId'));
    return c.json({ task });
  });

  app.delete('/api/tasks/:taskId/hide', async (c) => {
    const task = await board.tasks.unhideTask(principalOf(c), c.req.param('taskId'));
    return c.json({ task });
  });

  app.post('/api/tasks/:taskId/todos', async (c) => {
    const body = await readBody(c);
    const todo = await board.todos.createTodo(principalOf(c), c.req.param('taskId'), {
      title: requireStringField(body, 'title'),
      ...(body.assigneeUserId === undefined
        ? {}
        : { assigneeUserId: body.assigneeUserId as string | null }),
      ...(body.sortKey === undefined ? {} : { sortKey: body.sortKey as string }),
    });
    return c.json({ todo }, 201);
  });

  app.patch('/api/tasks/:taskId/todos/:todoId', async (c) => {
    const body = await readBody(c);
    const todo = await board.todos.updateTodo(
      principalOf(c),
      c.req.param('taskId'),
      c.req.param('todoId'),
      {
        revision: requireStringOrNumberField(body, 'revision'),
        ...(body.title === undefined ? {} : { title: body.title as string }),
        ...(body.status === undefined ? {} : { status: body.status as TaskStatus }),
        ...(body.assigneeUserId === undefined
          ? {}
          : { assigneeUserId: body.assigneeUserId as string | null }),
        ...(body.sortKey === undefined ? {} : { sortKey: body.sortKey as string }),
        ...(body.blockedReason === undefined
          ? {}
          : { blockedReason: body.blockedReason as string | null }),
        ...(body.closedReason === undefined
          ? {}
          : { closedReason: body.closedReason as string | null }),
      },
    );
    return c.json({ todo });
  });

  app.delete('/api/tasks/:taskId/todos/:todoId', async (c) => {
    await board.todos.deleteTodo(
      principalOf(c),
      c.req.param('taskId'),
      c.req.param('todoId'),
    );
    return c.json({ ok: true });
  });

  app.post('/api/tasks/:taskId/dependencies', async (c) => {
    const body = await readBody(c);
    const dependency = await board.tasks.addDependency(
      principalOf(c),
      c.req.param('taskId'),
      requireStringField(body, 'dependsOnTaskId'),
    );
    return c.json({ dependency }, 201);
  });

  app.delete('/api/tasks/:taskId/dependencies/:dependsOnTaskId', async (c) => {
    await board.tasks.removeDependency(
      principalOf(c),
      c.req.param('taskId'),
      c.req.param('dependsOnTaskId'),
    );
    return c.json({ ok: true });
  });
}

function principalOf(c: Context<AppEnv>): ActorPrincipal {
  return c.get('principal');
}

function setPersonalHidden(
  board: BoardService,
  c: Context<AppEnv>,
  hidden: boolean,
): Promise<TaskDetailView> {
  const taskId = c.req.param('taskId');
  if (taskId === undefined) throw new AppError('INVALID_ARGUMENT', 'taskId is required');
  return hidden
    ? board.tasks.hideTask(principalOf(c), taskId)
    : board.tasks.unhideTask(principalOf(c), taskId);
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

function requireStringOrNumberField(
  body: Record<string, unknown>,
  field: string,
): string | number {
  const value = body[field];
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new AppError('INVALID_ARGUMENT', `${field} is required`);
  }
  return value;
}

function optionalBooleanField(
  body: Record<string, unknown>,
  field: string,
): boolean | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a boolean`);
  }
  return value;
}

function optionalNumber(value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new AppError('INVALID_ARGUMENT', 'limit must be an integer');
  }
  return Number(value);
}
