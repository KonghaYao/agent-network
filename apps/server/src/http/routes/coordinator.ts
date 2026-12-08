import { createHash } from 'node:crypto';
import { AppError, type ActorPrincipal } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type { NetworkService } from '@webots/network';
import { NETWORK_LIMITS } from '@webots/network';
import type { ProjectService } from '@webots/project';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../types.ts';
import type { CoordinatorController } from '@webots/coordinator';

export interface CoordinatorRouteOptions {
  /** Present only after the project route middleware has authenticated. */
  readonly network: NetworkService;
  readonly controller: CoordinatorController;
  /** Authorizes project membership and supplies the Coordinator display name. */
  readonly project: ProjectService;
  readonly logger: Logger;
}

const REQUEST_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

/**
 * Minimal trigger surface for the Coordinator runtime. The human message is
 * written to the binding's direct room first; the run stores only that message
 * id, so a restart or replay re-reads the same request instead of duplicating it.
 */
export function registerCoordinatorRoutes(
  app: Hono<AppEnv>,
  options: CoordinatorRouteOptions,
): void {
  const { controller, network, project, logger } = options;

  // A GET must not create an Agent, room or management row: the web shell uses
  // this snapshot to decide whether to render the enable action.
  app.get('/api/projects/:projectId/coordinator', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:read');
    const projectId = c.req.param('projectId');
    const detail = await project.getProject(principal, projectId);
    const binding = await controller.findBinding(projectId, principal.userId);
    if (binding === null) {
      return c.json({ binding: null, runs: [], watches: [], coordinator: null });
    }
    const member = detail.members.find(
      (candidate) => candidate.userId === binding.coordinatorUserId,
    );
    return c.json({
      binding,
      runs: await controller.listRuns(binding.id, 20),
      watches: await controller.listWatches(binding.id),
      proactive: await controller.proactiveStatus(binding.id, binding.projectId),
      coordinator: {
        userId: binding.coordinatorUserId,
        displayName: member?.displayName ?? null,
        kind: 'agent',
      },
    });
  });

  // Explicit, idempotent enable. Agent principals and viewers without the
  // write scope never reach binding creation.
  app.post('/api/projects/:projectId/coordinator', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:write');
    if (principal.kind !== 'human') {
      throw new AppError('INVALID_ARGUMENT', 'Only a human can request a coordinator binding');
    }
    const projectId = c.req.param('projectId');
    await project.getProject(principal, projectId);
    const result = await controller.ensureBindingResult(projectId, principal.userId);
    return c.json(
      { binding: result.binding, replayed: result.replayed },
      result.replayed ? 200 : 201,
    );
  });

  // Event-driven Board triage switch. Only the requester can change it; the
  // repository also re-checks ownership and active status in the UPDATE.
  app.patch('/api/projects/:projectId/coordinator/proactive', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:write');
    if (principal.kind !== 'human') {
      throw new AppError('INVALID_ARGUMENT', 'Only a human can change proactive triage');
    }
    const binding = await requireRequesterBinding(
      project,
      controller,
      principal,
      c.req.param('projectId'),
    );
    const body = await readBody(c);
    const enabled = body.enabled;
    if (typeof enabled !== 'boolean') {
      throw new AppError('INVALID_ARGUMENT', 'enabled must be a boolean');
    }
    const updated = await controller.setProactiveEnabled(
      binding.id,
      principal.userId,
      enabled,
    );
    return c.json({
      binding: updated,
      proactive: await controller.proactiveStatus(updated.id, updated.projectId),
    });
  });

  // Terminal disable. Local binding revocation commits first; the Files
  // reconciler then removes the Coordinator's ACD grant and retries failures.
  app.delete('/api/projects/:projectId/coordinator', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:write');
    if (principal.kind !== 'human') {
      throw new AppError('INVALID_ARGUMENT', 'Only a human can revoke a coordinator binding');
    }
    const projectId = c.req.param('projectId');
    await project.getProject(principal, projectId);
    const binding = await controller.findBinding(projectId, principal.userId);
    if (binding === null) {
      throw new AppError('NOT_FOUND', 'Coordinator binding not found');
    }
    if (binding.status === 'revoked') return c.json({ binding });
    const revoked = await controller.revokeBinding(
      binding.id,
      principal.userId,
      'revoked_by_requester',
    );
    return c.json({ binding: revoked });
  });

  // Watch management. Only the binding's requester can change its watches; a
  // project member without a binding gets 404 instead of another user's state.
  app.get('/api/projects/:projectId/coordinator/watches', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:read');
    const binding = await requireRequesterBinding(
      project,
      controller,
      principal,
      c.req.param('projectId'),
    );
    return c.json({ watches: await controller.listWatches(binding.id) });
  });

  app.put('/api/projects/:projectId/coordinator/watches/:roomId', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:write');
    const binding = await requireRequesterBinding(
      project,
      controller,
      principal,
      c.req.param('projectId'),
    );
    const body = await readOptionalBody(c);
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      throw new AppError('INVALID_ARGUMENT', 'enabled must be a boolean');
    }
    const roomId = c.req.param('roomId');
    if (body.enabled === false) {
      const watch = await controller.disableWatch(binding.id, roomId);
      return c.json({ watch, watches: await controller.listWatches(binding.id) });
    }
    const watch = await controller.enableWatch(binding.id, roomId, parseWatchMode(body.mode));
    return c.json({ watch, watches: await controller.listWatches(binding.id) });
  });

  app.post('/api/projects/:projectId/coordinator/watches/:roomId/enable', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:write');
    const binding = await requireRequesterBinding(
      project,
      controller,
      principal,
      c.req.param('projectId'),
    );
    const body = await readOptionalBody(c);
    const watch = await controller.enableWatch(
      binding.id,
      c.req.param('roomId'),
      parseWatchMode(body.mode),
    );
    return c.json({ watch, watches: await controller.listWatches(binding.id) });
  });

  app.post('/api/projects/:projectId/coordinator/watches/:roomId/disable', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:write');
    const binding = await requireRequesterBinding(
      project,
      controller,
      principal,
      c.req.param('projectId'),
    );
    const watch = await controller.disableWatch(binding.id, c.req.param('roomId'));
    return c.json({ watch, watches: await controller.listWatches(binding.id) });
  });

  app.post('/api/projects/:projectId/coordinator/messages', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:write');
    if (principal.kind !== 'human') {
      throw new AppError('INVALID_ARGUMENT', 'Only a human can request a coordinator binding');
    }

    const body = await readBody(c);
    const requestKey = requireRequestKey(body);
    const text = requireBodyText(body);
    const projectId = c.req.param('projectId');

    const binding = await controller.ensureBinding(projectId, principal.userId);
    if (binding.status !== 'active') {
      throw new AppError('FORBIDDEN', 'Coordinator binding is not active');
    }

    const replay = await controller.findRunByRequestKey(binding.id, requestKey);
    if (replay !== null) {
      logger.info('coordinator_run_replayed', {
        request_id: c.get('requestId'),
        run_id: replay.id,
        binding_id: binding.id,
      });
      return c.json({ binding, run: replay, replayed: true }, 200);
    }
    await controller.assertNoActiveRun(binding.id);

    const message = await network.messages.sendMessage(principal, binding.directRoomId, {
      clientMessageId: requestClientMessageId(requestKey),
      requestId: requestKey,
      body: text,
      bodyFormat: 'text',
    });

    const submitted = await controller.submit({
      projectId,
      requestingUserId: principal.userId,
      requestKey,
      sourceKind: 'direct',
      sourceRoomId: binding.directRoomId,
      sourceMessageId: message.message.id,
    });

    logger.info('coordinator_run_submitted', {
      request_id: c.get('requestId'),
      run_id: submitted.run.id,
      binding_id: submitted.binding.id,
      replayed: submitted.replayed,
      message_id: message.message.id,
    });

    return c.json(
      {
        binding: submitted.binding,
        run: submitted.run,
        replayed: submitted.replayed,
        message_id: message.message.id,
      },
      submitted.replayed ? 200 : 202,
    );
  });

  app.get('/api/projects/:projectId/coordinator/runs/:runId', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:read');
    await project.getProject(principal, c.req.param('projectId'));
    const run = await controller.getRun(c.req.param('runId'));
    await requireOwnRun(controller, run.bindingId, c.req.param('projectId'), principal);
    return c.json({ run });
  });

  app.post('/api/projects/:projectId/coordinator/runs/:runId/retry', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:write');
    await project.getProject(principal, c.req.param('projectId'));
    const previous = await controller.getRun(c.req.param('runId'));
    await requireOwnRun(controller, previous.bindingId, c.req.param('projectId'), principal);
    if (previous.status !== 'failed' && previous.status !== 'cancelled') {
      throw new AppError('CONFLICT', 'Only a failed or cancelled run can be retried');
    }
    if (previous.sourceRoomId === null || previous.sourceMessageId === null) {
      throw new AppError('CONFLICT', 'Coordinator run has no source message to retry');
    }
    await controller.assertNoActiveRun(previous.bindingId);
    const body = await readOptionalBody(c);
    const requestKey =
      typeof body.request_key === 'string'
        ? requireRequestKey(body)
        : `retry:${previous.id}:${crypto.randomUUID()}`;
    const submitted = await controller.submit({
      projectId: c.req.param('projectId'),
      requestingUserId: principal.userId,
      requestKey,
      sourceKind: 'retry',
      sourceRoomId: previous.sourceRoomId,
      sourceMessageId: previous.sourceMessageId,
      retryOfRunId: previous.id,
    });
    return c.json(
      { binding: submitted.binding, run: submitted.run, replayed: submitted.replayed },
      submitted.replayed ? 200 : 202,
    );
  });

  app.post('/api/projects/:projectId/coordinator/runs/:runId/cancel', async (c) => {
    const principal = principalOf(c);
    requireScope(principal, 'network:write');
    await project.getProject(principal, c.req.param('projectId'));
    const run = await controller.getRun(c.req.param('runId'));
    await requireOwnRun(controller, run.bindingId, c.req.param('projectId'), principal);
    if (run.status === 'succeeded' || run.status === 'failed') {
      throw new AppError('CONFLICT', 'Coordinator run is already terminal');
    }
    const body = await readOptionalBody(c);
    const reason = body.cancel_reason ?? body.cancelReason;
    if (reason !== undefined && reason !== null && typeof reason !== 'string') {
      throw new AppError('INVALID_ARGUMENT', 'cancel_reason must be a string');
    }
    const cancelled = await controller.requestCancel(run.id, reason ?? null);
    return c.json({ run: cancelled });
  });
}

function parseWatchMode(value: unknown): 'mentions' | 'digest' {
  if (value === undefined) return 'mentions';
  if (value !== 'mentions' && value !== 'digest') {
    throw new AppError('INVALID_ARGUMENT', 'mode must be mentions or digest');
  }
  return value;
}

async function requireRequesterBinding(
  project: ProjectService,
  controller: CoordinatorController,
  principal: ActorPrincipal,
  projectId: string,
): Promise<{ readonly id: string }> {
  // Project visibility first: a non-member must not learn whether a binding
  // or room exists.
  await project.getProject(principal, projectId);
  const binding = await controller.findBinding(projectId, principal.userId);
  if (binding === null) {
    throw new AppError('NOT_FOUND', 'Coordinator binding not found');
  }
  if (binding.status !== 'active') {
    throw new AppError('FORBIDDEN', 'Coordinator binding is not active');
  }
  return binding;
}

async function requireOwnRun(
  controller: CoordinatorController,
  bindingId: string,
  projectId: string,
  principal: ActorPrincipal,
): Promise<void> {
  const binding = await controller.getBinding(bindingId);
  if (binding.projectId !== projectId || binding.requestingUserId !== principal.userId) {
    throw new AppError('FORBIDDEN', 'Coordinator run belongs to another requester');
  }
}

function requireScope(principal: ActorPrincipal, scope: string): void {
  if (!principal.scopes.includes(scope)) {
    throw new AppError('FORBIDDEN', `Missing required scope: ${scope}`);
  }
}

function principalOf(c: Context<AppEnv>): ActorPrincipal {
  const principal = c.get('principal');
  if (principal === undefined) {
    throw new AppError('UNAUTHORIZED', 'Authentication required');
  }
  return principal;
}

function requireRequestKey(body: Record<string, unknown>): string {
  const value = body.request_key ?? body.requestKey;
  if (typeof value !== 'string' || !REQUEST_KEY_PATTERN.test(value)) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `request_key must match ${REQUEST_KEY_PATTERN.source}`,
    );
  }
  return value;
}

function requireBodyText(body: Record<string, unknown>): string {
  const value = body.body;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('INVALID_ARGUMENT', 'body is required');
  }
  if (value.length > NETWORK_LIMITS.messageBodyMax) {
    throw new AppError('INVALID_ARGUMENT', 'body is too long');
  }
  return value;
}

function requestClientMessageId(requestKey: string): string {
  const digest = createHash('sha256').update(requestKey).digest('hex').slice(0, 32);
  return `coord-request-${digest}`;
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

async function readOptionalBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (text.trim().length === 0) return {};
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'Request body must be JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('INVALID_ARGUMENT', 'Invalid request body');
  }
  return value as Record<string, unknown>;
}
