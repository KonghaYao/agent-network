import { AppError, toErrorBody } from '@webots/contracts';
import type { AgentClaimService, AgentsService } from '@webots/agents';
import type { BoardService } from '@webots/board';
import type { CoordinatorController } from '@webots/coordinator';
import type { FileService } from '@webots/files';
import { createLogger, type Logger } from '@webots/kernel';
import type { NetworkService } from '@webots/network';
import type { MeetingService } from '@webots/meetings';
import type { ProjectService } from '@webots/project';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { join } from 'node:path';
import type { AuthService } from './auth/types.ts';
import type { ServerConfig } from './config.ts';
import { registerApiRoutes } from './http/routes/api.ts';
import { registerAgentRoutes } from './http/routes/agents.ts';
import {
  registerAgentClaimRoutes,
  registerUnavailableAgentClaimRoutes,
} from './http/routes/agent-claims.ts';
import { registerFileRoutes } from './http/routes/files.ts';
import {
  registerAuthRoutes,
  registerUnavailableAuthRoutes,
} from './http/routes/auth.ts';
import { registerHealthRoutes } from './http/routes/health.ts';
import {
  registerMcpRoutes,
  registerUnavailableCoordinatorRoutes,
  registerUnavailableManualRoutes,
  registerUnavailableMcpRoutes,
} from './http/routes/mcp.ts';
import { registerCoordinatorRoutes } from './http/routes/coordinator.ts';
import { registerNetworkRoutes } from './http/routes/network.ts';
import { registerMeetingRoutes } from './http/routes/meetings.ts';
import type { WebStreamTiming } from './http/routes/network.ts';
import { registerProjectRoutes } from './http/routes/projects.ts';
import { registerWebRoutes } from './http/routes/web.ts';
import { classifyHttpError } from './http/infrastructure-error.ts';
import type { AppEnv } from './http/types.ts';
import type { AgentClaimAuthenticator } from './mcp/claim-auth.ts';
import type { McpAuthService } from './mcp/auth.ts';
import type { McpService } from './mcp/service.ts';
import type { ReadinessOptions } from './readiness.ts';

export interface CreateAppOptions {
  readonly config: ServerConfig;
  readonly startedAt?: number;
  readonly logger?: Logger;
  readonly now?: () => number;
  readonly readiness?: ReadinessOptions;
  readonly auth?: AuthService | null;
  /** Composed MCP resource server; `null`/omitted serves a fail-closed 503. */
  readonly mcp?: { readonly authenticator: McpAuthService; readonly service: McpService } | null;
  /** Coordinator capability-token MCP endpoint, sharing the same service. */
  readonly coordinatorMcp?:
    | { readonly authenticator: McpAuthService; readonly service: McpService }
    | null;
  /** Manual delivery endpoint: Agent or human bearer, 20-tool catalog. */
  readonly manualMcp?:
    | { readonly authenticator: McpAuthService; readonly service: McpService }
    | null;
  /** Coordinator run controller; omitted leaves the project coordinator routes unregistered. */
  readonly coordinator?: CoordinatorController | null;
  /** Network use cases; omitted leaves `/api/network/*` unregistered. */
  readonly network?: NetworkService | null;
  /** Meeting use cases; omitted leaves `/api/meetings/*` unregistered. */
  readonly meetings?: MeetingService | null;
  /** Test-only SSE timing overrides; production uses NETWORK_LIMITS. */
  readonly webStreamTiming?: WebStreamTiming;
  /** Project and Board use cases; both are required for `/api/projects` and `/api/tasks`. */
  readonly project?: ProjectService | null;
  readonly board?: BoardService | null;
  /** Files use cases; omitted leaves `/api/files/*` and file MCP tools unregistered. */
  readonly files?: FileService | null;
  /** Agent administration use cases; omitted leaves `/api/agents/*` unregistered. */
  readonly agents?: AgentsService | null;
  /** Agent self-claim: verified M2M bearer + one-time claim code. */
  readonly agentClaims?:
    | {
        readonly authenticator: AgentClaimAuthenticator;
        readonly service: AgentClaimService;
      }
    | null;
  /** `null` disables static Web serving (tests and API-only deployments). */
  readonly webDistDir?: string | null;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

export function createApp(options: CreateAppOptions): Hono<AppEnv> {
  const { config } = options;
  const startedAt = options.startedAt ?? Date.now();
  const logger = options.logger ?? createLogger({ service: config.service });
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    const requestId = normalizeRequestId(c.req.header('x-request-id'));
    c.set('requestId', requestId);
    c.header('x-request-id', requestId);

    const method = c.req.method;
    // Query strings may carry credentials; only the path is logged.
    const path = new URL(c.req.url).pathname;
    const started = performance.now();

    const logRequest = (status: number): void => {
      logger.info('http_request', {
        request_id: requestId,
        method,
        path,
        status,
        duration_ms: Math.round(performance.now() - started),
      });
    };

    try {
      await next();
      logRequest(c.res.status);
    } catch (error) {
      logRequest(classifyHttpError(error).status);
      throw error;
    }
  });

  registerHealthRoutes(app, {
    config,
    startedAt,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.readiness === undefined ? {} : { readiness: options.readiness }),
  });

  if (options.auth && config.auth) {
    registerAuthRoutes(app, {
      config: config.auth,
      auth: options.auth,
      logger,
    });
    const projectRoutes =
      options.project != null && options.board != null
        ? { project: options.project, board: options.board }
        : null;
    if (projectRoutes !== null) {
      registerProjectRoutes(app, {
        config: config.auth,
        auth: options.auth,
        agentAuthenticator: options.mcp?.authenticator ?? null,
        project: projectRoutes.project,
        board: projectRoutes.board,
        logger,
      });
      if (options.coordinator && options.network) {
        registerCoordinatorRoutes(app, {
          network: options.network,
          controller: options.coordinator,
          project: projectRoutes.project,
          logger,
        });
      }
    }
    registerApiRoutes(app, {
      config: config.auth,
      auth: options.auth,
      projectRoutesRegistered: projectRoutes !== null,
    });
    if (options.meetings) {
      registerMeetingRoutes(app, {
        config: config.auth,
        auth: options.auth,
        agentAuthenticator: options.mcp?.authenticator ?? null,
        meetings: options.meetings,
        logger,
      });
    }
    if (options.agents) {
      registerAgentRoutes(app, {
        config: config.auth,
        auth: options.auth,
        agentAuthenticator: options.mcp?.authenticator ?? null,
        agents: options.agents,
        devices: options.network?.devices ?? null,
        logger,
      });
    }
    if (options.agentClaims) {
      registerAgentClaimRoutes(app, {
        authenticator: options.agentClaims.authenticator,
        claims: options.agentClaims.service,
        logger,
      });
    } else {
      registerUnavailableAgentClaimRoutes(app);
    }
    if (options.network) {
      registerNetworkRoutes(app, {
        config: config.auth,
        auth: options.auth,
        agentAuthenticator: options.mcp?.authenticator ?? null,
        network: options.network,
        files: options.files ?? null,
        logger,
        ...(options.webStreamTiming === undefined
          ? {}
          : { webStreamTiming: options.webStreamTiming }),
      });
    }
    if (options.files) {
      registerFileRoutes(app, {
        config: config.auth,
        auth: options.auth,
        agentAuthenticator: options.mcp?.authenticator ?? null,
        files: options.files,
        logger,
      });
    }
  } else {
    registerUnavailableAuthRoutes(app);
    registerUnavailableAgentClaimRoutes(app);
  }

  if (options.mcp) {
    registerMcpRoutes(app, {
      authenticator: options.mcp.authenticator,
      service: options.mcp.service,
      logger,
    });
  } else {
    registerUnavailableMcpRoutes(app);
  }

  if (options.coordinatorMcp) {
    registerMcpRoutes(app, {
      path: '/mcp/coordinator',
      authenticator: options.coordinatorMcp.authenticator,
      service: options.coordinatorMcp.service,
      logger,
      deniedLogEvent: 'mcp_coordinator_auth_denied',
    });
  } else {
    registerUnavailableCoordinatorRoutes(app);
  }

  if (options.manualMcp) {
    registerMcpRoutes(app, {
      path: '/mcp/manual',
      authenticator: options.manualMcp.authenticator,
      service: options.manualMcp.service,
      logger,
      deniedLogEvent: 'mcp_manual_auth_denied',
    });
  } else {
    registerUnavailableManualRoutes(app);
  }

  const webDistDir =
    options.webDistDir === null
      ? null
      : (options.webDistDir ?? join(import.meta.dir, '../../web/dist'));
  if (webDistDir !== null) {
    registerWebRoutes(app, webDistDir);
  }

  app.notFound((c) => {
    const requestId = c.get('requestId');
    c.header('x-request-id', requestId);
    return c.json(toErrorBody(new AppError('NOT_FOUND', 'Route not found'), requestId), 404);
  });

  app.onError((error, c) => {
    const requestId = c.get('requestId');
    c.header('x-request-id', requestId);
    const classified = classifyHttpError(error);

    // Correlate by request_id; keep error messages out of logs.
    const fields = {
      request_id: requestId,
      ...(classified.errorCode === null
        ? { error_name: classified.errorName }
        : { error_code: classified.errorCode }),
    };
    if (classified.status >= 500) {
      logger.error('http_error', fields);
    } else {
      logger.warn('http_error', fields);
    }

    return c.json(
      toErrorBody(classified.appError ?? error, requestId),
      classified.status as ContentfulStatusCode,
    );
  });

  return app;
}

function normalizeRequestId(value: string | undefined): string {
  return value !== undefined && REQUEST_ID_PATTERN.test(value) ? value : crypto.randomUUID();
}
