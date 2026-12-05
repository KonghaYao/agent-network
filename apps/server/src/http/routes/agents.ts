import { AppError } from '@webots/contracts';
import type { AgentsService, ConfigureAgentInput, CreateAgentInput } from '@webots/agents';
import type { Logger } from '@webots/kernel';
import type { DeviceService } from '@webots/network';
import type { Context, Hono } from 'hono';
import type { AuthConfig } from '../../config.ts';
import type { AuthService } from '../../auth/types.ts';
import type { McpAuthService } from '../../mcp/auth.ts';
import { resolveApiPrincipal } from '../principal.ts';
import type { AppEnv } from '../types.ts';

export interface AgentRouteOptions {
  readonly config: AuthConfig;
  readonly auth: AuthService;
  readonly agentAuthenticator: McpAuthService | null;
  readonly agents: AgentsService;
  /** Device inventory is optional so a database-less composition still boots. */
  readonly devices: DeviceService | null;
  readonly logger: Logger;
}

// Agent administration rides on the same organization-level scopes as the
// rest of the resource server; there is no separate agent:admin scope.
const READ_SCOPE = 'network:read';
const WRITE_SCOPE = 'network:write';

export function registerAgentRoutes(
  app: Hono<AppEnv>,
  options: AgentRouteOptions,
): void {
  const { config, auth, agentAuthenticator, agents, devices, logger } = options;

  async function assertAgentDeviceAccess(c: Context<AppEnv>) {
    const principal = principalOf(c);
    const agentId = c.req.param('agentId');
    if (agentId === undefined) {
      throw new AppError('INVALID_ARGUMENT', 'agentId is required');
    }
    const agent = await agents.getAgent(principal, agentId);
    if (
      principal.kind !== 'human' ||
      (agent.myRole !== 'owner' && agent.myRole !== 'manager')
    ) {
      throw new AppError('FORBIDDEN', 'Agent owner or manager permission required');
    }
    return agent;
  }

  for (const path of ['/api/agents', '/api/agents/*']) {
    app.use(path, async (c, next) => {
      c.header('cache-control', 'no-store');
      const principal = await resolveApiPrincipal(c, {
        config,
        auth,
        agentAuthenticator,
        readScope: READ_SCOPE,
        writeScope: WRITE_SCOPE,
        logger,
        deniedLogEvent: 'agent_api_auth_denied',
      });
      c.set('principal', principal);
      await next();
    });
  }

  app.get('/api/agents', async (c) => {
    const scope = c.req.query('scope');
    if (scope !== undefined && !['all', 'owner', 'manager'].includes(scope)) {
      throw new AppError('INVALID_ARGUMENT', 'scope must be all, owner or manager');
    }
    const includeArchived = c.req.query('includeArchived') !== 'false';
    const list = await agents.listAgents(principalOf(c), {
      ...(scope === undefined ? {} : { scope: scope as 'all' | 'owner' | 'manager' }),
      includeArchived,
    });
    return c.json({ agents: list });
  });

  // Specific literal routes must precede `/api/agents/:agentId`.
  app.get('/api/agents/people', async (c) => {
    const people = await agents.listOrganizationPeople(principalOf(c));
    return c.json({ people });
  });

  app.get('/api/agents/transfers/incoming', async (c) => {
    const transfers = await agents.listIncomingTransfers(principalOf(c));
    return c.json({ transfers });
  });

  app.post('/api/agents', async (c) => {
    const body = await readBody(c);
    const input: CreateAgentInput = {
      requestId: requireString(body, 'requestId'),
      name: requireString(body, 'name'),
      ...(body.description === undefined
        ? {}
        : { description: body.description as string | null }),
      ...(body.avatarUrl === undefined ? {} : { avatarUrl: body.avatarUrl as string | null }),
      ...(body.runtimeKind === undefined
        ? {}
        : { runtimeKind: body.runtimeKind as string }),
      ...(body.runtimeRef === undefined
        ? {}
        : { runtimeRef: body.runtimeRef as string | null }),
    };
    const result = await agents.createAgent(principalOf(c), input);
    return c.json(result, result.replayed ? 200 : 201);
  });

  app.get('/api/agents/:agentId', async (c) => {
    const agent = await agents.getAgent(principalOf(c), c.req.param('agentId'));
    return c.json({ agent });
  });

  app.patch('/api/agents/:agentId', async (c) => {
    const body = await readBody(c);
    const input: ConfigureAgentInput = {
      requestId: requireString(body, 'requestId'),
      ...(body.name === undefined ? {} : { name: body.name as string }),
      ...(body.description === undefined
        ? {}
        : { description: body.description as string | null }),
      ...(body.avatarUrl === undefined ? {} : { avatarUrl: body.avatarUrl as string | null }),
      ...(body.runtimeKind === undefined
        ? {}
        : { runtimeKind: body.runtimeKind as string }),
      ...(body.runtimeRef === undefined
        ? {}
        : { runtimeRef: body.runtimeRef as string | null }),
    };
    const result = await agents.configureAgent(
      principalOf(c),
      c.req.param('agentId'),
      input,
    );
    return c.json(result);
  });

  app.post('/api/agents/:agentId/managers', async (c) => {
    const body = await readBody(c);
    const result = await agents.delegateManager(principalOf(c), c.req.param('agentId'), {
      requestId: requireString(body, 'requestId'),
      managerUserId: requireString(body, 'managerUserId'),
    });
    return c.json(result, result.replayed ? 200 : 201);
  });

  app.delete('/api/agents/:agentId/managers/:managerUserId', async (c) => {
    const result = await agents.removeManager(
      principalOf(c),
      c.req.param('agentId'),
      c.req.param('managerUserId'),
    );
    return c.json(result);
  });

  app.post('/api/agents/:agentId/claim-codes', async (c) => {
    const body = await readBody(c);
    const result = await agents.createClaimCode(
      principalOf(c),
      c.req.param('agentId'),
      {
        requestId: requireString(body, 'requestId'),
        ...(body.ttlSeconds === undefined
          ? {}
          : { ttlSeconds: body.ttlSeconds as number }),
      },
    );
    return c.json(result, 201);
  });

  app.get('/api/agents/:agentId/claim-codes', async (c) => {
    const claimCodes = await agents.listClaimCodes(
      principalOf(c),
      c.req.param('agentId'),
    );
    return c.json({ claimCodes });
  });

  app.delete('/api/agents/:agentId/claim-codes/:claimCodeId', async (c) => {
    const claimCode = await agents.revokeClaimCode(
      principalOf(c),
      c.req.param('agentId'),
      c.req.param('claimCodeId'),
    );
    return c.json({ claimCode });
  });

  if (devices !== null) {
    app.get('/api/agents/:agentId/devices', async (c) => {
      const agent = await assertAgentDeviceAccess(c);
      const list = await devices.listDevicesForUser(agent.id);
      return c.json({ devices: list });
    });

    app.delete('/api/agents/:agentId/devices/:deviceId', async (c) => {
      const agent = await assertAgentDeviceAccess(c);
      if (agent.status === 'archived') {
        throw new AppError('CONFLICT', 'Archived Agents are read-only');
      }
      const device = await devices.revokeDeviceForUser(
        agent.id,
        c.req.param('deviceId'),
        {
          actorUserId: principalOf(c).userId,
          reason: 'revoked_by_agent_manager',
        },
      );
      return c.json({ device });
    });
  }

  app.get('/api/agents/:agentId/transfer-requests', async (c) => {
    const status = c.req.query('status');
    const transfers = await agents.listTransferRequests(
      principalOf(c),
      c.req.param('agentId'),
      status as
        | 'pending'
        | 'accepted'
        | 'rejected'
        | 'cancelled'
        | 'expired'
        | undefined,
    );
    return c.json({ transfers });
  });

  app.post('/api/agents/:agentId/transfer-requests', async (c) => {
    const body = await readBody(c);
    const result = await agents.createTransferRequest(
      principalOf(c),
      c.req.param('agentId'),
      {
        requestId: requireString(body, 'requestId'),
        toOwnerUserId: requireString(body, 'toOwnerUserId'),
        ...(body.ttlSeconds === undefined
          ? {}
          : { ttlSeconds: body.ttlSeconds as number }),
      },
    );
    return c.json(result, result.replayed ? 200 : 201);
  });

  app.post('/api/agents/:agentId/transfer-requests/:transferId/accept', async (c) => {
    const body = await readBody(c);
    const result = await agents.acceptTransferRequest(
      principalOf(c),
      c.req.param('agentId'),
      c.req.param('transferId'),
      { requestId: requireString(body, 'requestId') },
    );
    return c.json(result);
  });

  app.post('/api/agents/:agentId/transfer-requests/:transferId/reject', async (c) => {
    const body = await readBody(c);
    const result = await agents.rejectTransferRequest(
      principalOf(c),
      c.req.param('agentId'),
      c.req.param('transferId'),
      { requestId: requireString(body, 'requestId') },
    );
    return c.json(result);
  });

  app.post('/api/agents/:agentId/transfer-requests/:transferId/cancel', async (c) => {
    const body = await readBody(c);
    const result = await agents.cancelTransferRequest(
      principalOf(c),
      c.req.param('agentId'),
      c.req.param('transferId'),
      { requestId: requireString(body, 'requestId') },
    );
    return c.json(result);
  });

  app.post('/api/agents/:agentId/pause', async (c) => {
    const body = await readOptionalBody(c);
    const result = await agents.pauseAgent(principalOf(c), c.req.param('agentId'), {
      ...(body.reason === undefined ? {} : { reason: body.reason as string | null }),
    });
    return c.json(result);
  });

  app.post('/api/agents/:agentId/resume', async (c) => {
    const result = await agents.resumeAgent(principalOf(c), c.req.param('agentId'));
    return c.json(result);
  });

  app.post('/api/agents/:agentId/disable', async (c) => {
    const body = await readOptionalBody(c);
    const result = await agents.disableAgent(principalOf(c), c.req.param('agentId'), {
      ...(body.reason === undefined ? {} : { reason: body.reason as string | null }),
    });
    return c.json(result);
  });

  app.post('/api/agents/:agentId/restore', async (c) => {
    const result = await agents.restoreAgent(principalOf(c), c.req.param('agentId'));
    return c.json(result);
  });

  app.post('/api/agents/:agentId/archive', async (c) => {
    const body = await readOptionalBody(c);
    const result = await agents.archiveAgent(principalOf(c), c.req.param('agentId'), {
      ...(body.reason === undefined ? {} : { reason: body.reason as string | null }),
    });
    return c.json(result);
  });

  app.get('/api/agents/:agentId/audit', async (c) => {
    const limit = optionalNumber(c.req.query('limit'));
    const audit = await agents.listAgentAudit(
      principalOf(c),
      c.req.param('agentId'),
      limit ?? 20,
    );
    return c.json({ audit });
  });
}

function principalOf(c: Context<AppEnv>) {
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

async function readOptionalBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (text.trim() === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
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

function optionalNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new AppError('INVALID_ARGUMENT', 'limit must be an integer');
  }
  return Number(value);
}
