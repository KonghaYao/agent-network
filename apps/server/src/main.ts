import { createAcdAdapter, type AcdAdapter } from '@webots/acd';
import { createAgentClaimService, createAgentsService } from '@webots/agents';
import { createBoardService } from '@webots/board';
import {
  createCoordinatorController,
  createCoordinatorService,
  type CoordinatorController,
  type CoordinatorRun,
  type CoordinatorService,
} from '@webots/coordinator';
import { createDb } from '@webots/db';
import { createFileService, taskFileRefPort } from '@webots/files';
import { LogtoClient, LogtoResourceVerifier } from '@webots/identity';
import { createLogger } from '@webots/kernel';
import { createMeetingService, createMeetingLibraryPort } from '@webots/meetings';
import { createNetworkService, createTaskAssignmentPort } from '@webots/network';
import { createSwarmClient } from '@webots/peri-swarm';
import { createProjectService } from '@webots/project';
import { readFileSync } from 'node:fs';
import { ServerMeetingCoordinatorAdapter } from './meetings/coordinator-adapter.ts';
import { createMeetingSummaryContextBuilder } from './meetings/summary-context.ts';
import { createApp } from './app.ts';
import { AuthServiceImpl } from './auth/service.ts';
import { SessionStore } from './auth/store.ts';
import { loadConfig } from './config.ts';
import { AgentIdentityStore } from './mcp/agent-identity.ts';
import { McpAuthenticator } from './mcp/auth.ts';
import { AgentClaimAuthenticator } from './mcp/claim-auth.ts';
import { CoordinatorMcpAuthenticator } from './mcp/coordinator-auth.ts';
import { ManualMcpAuthenticator } from './mcp/manual-auth.ts';
import { createMcpService, type McpService } from './mcp/service.ts';
import {
  acdProbe,
  logtoProbe,
  postgresProbe,
  swarmProbe,
  type ReadinessOptions,
} from './readiness.ts';

const config = loadConfig();
const logger = createLogger({ service: config.service });
const db = config.dependencies.databaseUrl
  ? createDb(config.dependencies.databaseUrl)
  : undefined;

const logto =
  config.auth === null
    ? undefined
    : new LogtoClient({
        issuer: config.auth.logtoIssuer,
        internalBaseUrl: config.auth.logtoInternalBaseUrl,
        clientId: config.auth.logtoClientId,
        clientSecret: config.auth.logtoClientSecret,
        redirectUri: config.auth.logtoRedirectUri,
        postLogoutRedirectUri: config.auth.logtoPostLogoutRedirectUri,
        apiResource: config.auth.logtoApiResource,
        apiScopes: config.auth.logtoApiScopes,
        ...(config.auth.management === undefined
          ? {}
          : { management: config.auth.management }),
      });

const auth =
  config.auth !== null && db !== undefined && logto !== undefined
    ? new AuthServiceImpl({
        config: config.auth,
        store: new SessionStore(db),
        logto,
        logger,
      })
    : null;

if (config.auth !== null && auth === null) {
  logger.warn('auth_configuration_incomplete');
}

const agents = db === undefined ? null : createAgentsService(db);

let acd: AcdAdapter | null = null;
if (config.acd !== null) {
  try {
    acd = createAcdAdapter({
      baseUrl: config.acd.url,
      serviceToken: config.acd.serviceToken,
      issuer: config.acd.issuer,
      audience: config.acd.audience,
      privateKeyPem: readFileSync(config.acd.signingPrivateKeyFile, 'utf8'),
      timeoutMs: config.acd.timeoutMs,
      tokenTtlSeconds: config.acd.tokenTtlSeconds,
    });
  } catch (error) {
    // Fail closed: no file tools/routes are advertised without signing config.
    logger.error('acd_adapter_initialization_failed', {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  }
}
if (config.dependencies.acdUrl !== undefined && config.acd === null) {
  logger.warn('acd_configuration_incomplete');
}

const files =
  db === undefined || acd === null ? null : createFileService(db, acd, { logger });
// Files owns ACD room workspaces and resolves attachment metadata before the
// message transaction. Network only exposes the post-commit hook and port.
// The Coordinator runtime is created after Network, so the post-commit
// observer is a late-bound callback rather than a second queue.
let notifyMessageCommitted: (() => void) | null = null;
const network =
  db === undefined
    ? null
    : createNetworkService(db, {
        workspace:
          files === null
            ? null
            : { reconcileRoom: (roomId) => files.roomWorkspaces.reconcile(roomId) },
        attachments: files === null ? null : files.roomWorkspaces,
        onMessageCommitted: (result) => {
          if (result.deliveries.some((delivery) => delivery.originKind === 'message')) {
            notifyMessageCommitted?.();
          }
        },
      });
const project =
  db === undefined || network === null
    ? null
    : createProjectService(db, network, { library: files?.spaces ?? null });
const board =
  db === undefined
    ? null
    : createBoardService(db, {
        assignments: createTaskAssignmentPort(),
        fileRefs: files === null ? null : taskFileRefPort,
      });

const mcpDeveloperVerifier =
  config.mcp === null
    ? null
    : new LogtoResourceVerifier({
        issuer: config.mcp.issuer,
        internalBaseUrl: config.mcp.internalBaseUrl,
        audience: config.mcp.audience,
        organizationId: config.mcp.organizationId,
        requiredScopes: config.mcp.requiredScopes,
        clockToleranceSeconds: config.mcp.clockToleranceSeconds,
      });
const mcpIdentityStore = db === undefined ? null : new AgentIdentityStore(db);

const mcp =
  config.mcp !== null &&
  db !== undefined &&
  network !== null &&
  mcpDeveloperVerifier !== null &&
  mcpIdentityStore !== null
    ? {
        authenticator: new McpAuthenticator({
          config: config.mcp,
          verifier: mcpDeveloperVerifier,
          store: mcpIdentityStore,
        }),
        service: createMcpService({
          name: `${config.service}-mcp`,
          version: config.version,
          logger,
          network,
          board,
          files,
        }),
      }
    : null;

const manualMcp =
  config.mcp !== null &&
  db !== undefined &&
  network !== null &&
  mcpDeveloperVerifier !== null &&
  mcpIdentityStore !== null
    ? {
        authenticator: new ManualMcpAuthenticator({
          config: config.mcp,
          verifier: mcpDeveloperVerifier,
          store: mcpIdentityStore,
        }),
        service: createMcpService({
          name: `${config.service}-mcp-manual`,
          version: config.version,
          logger,
          network,
          board,
          files,
          manualDeliveryTools: true,
        }),
      }
    : null;

if (config.mcp !== null && (mcp === null || manualMcp === null)) {
  logger.warn('mcp_configuration_incomplete');
}

const agentClaims =
  config.mcp !== null &&
  db !== undefined &&
  network !== null &&
  agents !== null &&
  mcpDeveloperVerifier !== null
    ? {
        authenticator: new AgentClaimAuthenticator({
          config: config.mcp,
          verifier: mcpDeveloperVerifier,
        }),
        service: createAgentClaimService(db, network.devices),
      }
    : null;

if (config.mcp !== null && agentClaims === null) {
  logger.warn('agent_claim_configuration_incomplete');
}

const meetings = db === undefined || network === null ? null : createMeetingService(db, network);

interface CoordinatorRuntime {
  readonly service: CoordinatorService;
  readonly controller: CoordinatorController;
  readonly authenticator: CoordinatorMcpAuthenticator;
  readonly mcpService: McpService;
}

const coordinator: CoordinatorRuntime | null = (() => {
  const coordinatorConfig = config.coordinator;
  if (coordinatorConfig === null || db === undefined || network === null || mcp === null) {
    return null;
  }
  const service = createCoordinatorService(db, network, {
    tokenSecret: coordinatorConfig.tokenSecret,
    model: coordinatorConfig.model,
    libraryGrants: files?.spaces ?? null,
  });
  const swarm = createSwarmClient({
    baseUrl: coordinatorConfig.swarmUrl,
    apiKey: coordinatorConfig.swarmApiKey,
  });
  const controller = createCoordinatorController({
      coordinator: service,
      network,
      swarm,
      logger,
      mcpUrl: coordinatorConfig.mcpUrl,
      model: coordinatorConfig.model,
      pollIntervalMs: coordinatorConfig.pollIntervalMs,
      reconcileTimeoutMs: coordinatorConfig.reconcileTimeoutMs,
      ...(meetings === null
        ? {}
        : { meetingSummaryContext: (run: CoordinatorRun) => createMeetingSummaryContextBuilder(meetings.summary, service).build(run) }),
    });
  return {
    service,
    controller,
    authenticator: new CoordinatorMcpAuthenticator({ coordinator: service, logger }),
    // A separate handler keeps task_dependency_update out of the regular MCP
    // catalog while the Coordinator gets the dependency write it needs.
    mcpService: createMcpService({
      name: `${config.service}-mcp-coordinator`,
      version: config.version,
      logger,
      network,
      board,
      files,
      dependencyTools: true,
    }),
  };
})();

if (config.coordinator !== null && coordinator === null) {
  logger.warn('coordinator_configuration_incomplete');
}

if (coordinator !== null) {
  // Message invoke is a low-latency trigger. The periodic tick below is the
  // recovery path if the process stops between commit and notification.
  notifyMessageCommitted = () => {
    void coordinator.controller.tickInvokes().catch((error: unknown) => {
      logger.warn('coordinator_invoke_notify_failed', {
        error_name: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  };
}

const probes: NonNullable<ReadinessOptions['probes']> = {};
if (db !== undefined) {
  probes.postgres = postgresProbe(async () => {
    await db`select 1`;
  });
}
if (logto !== undefined) {
  probes.logto = logtoProbe(() => logto.refreshDiscovery());
}
if (acd !== null) {
  probes.acd = acdProbe(() => acd.ready());
}
if (config.dependencies.swarmUrl !== undefined) {
  probes.swarm = swarmProbe(config.dependencies.swarmUrl);
}

const meetingsWithProviders = meetings;
if (meetingsWithProviders !== null) {
  meetingsWithProviders.summary.setProviders({
    coordinator: coordinator === null || files === null
      ? null
      : new ServerMeetingCoordinatorAdapter(coordinator.controller, coordinator.service, files),
    library: files === null ? null : createMeetingLibraryPort(files),
  });
}

const app = createApp({
  config,
  logger,
  auth,
  mcp,
  // Static Web assets: explicit WEB_DIST_DIR wins, otherwise createApp falls
  // back to the legacy apps/web/dist location.
  webDistDir: config.webDistDir,
  ...(manualMcp === null
    ? {}
    : {
        manualMcp: {
          authenticator: manualMcp.authenticator,
          service: manualMcp.service,
        },
      }),
  ...(coordinator === null
    ? {}
    : {
        coordinatorMcp: {
          authenticator: coordinator.authenticator,
          service: coordinator.mcpService,
        },
        coordinator: coordinator.controller,
      }),
  network,
  meetings,
  project,
  board,
  files,
  agents,
  ...(agentClaims === null ? {} : { agentClaims }),
  ...(Object.keys(probes).length === 0 ? {} : { readiness: { probes } }),
});

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch: app.fetch,
  // Bun defaults HTTP idle connections to 10s, which is shorter than the SSE
  // heartbeat (15s). Keep streams alive until the next heartbeat arrives.
  idleTimeout: 30,
});

logger.info('server_started', {
  service: config.service,
  version: config.version,
  host: config.host,
  port: server.port ?? config.port,
  auth_configured: auth !== null,
  mcp_configured: mcp !== null,
  manual_mcp_configured: manualMcp !== null,
  coordinator_configured: coordinator !== null,
  network_configured: db !== undefined,
  agents_configured: agents !== null,
  agent_claims_configured: agentClaims !== null,
  database_configured: db !== undefined,
});

const WATCH_TICK_INTERVAL_MS = 5_000;
// The invoke bridge is the delivery-to-run path; 1.5s matches the run poll and
// keeps a just-sent @mention responsive without holding the send request.
const INVOKE_TICK_INTERVAL_MS = 1_500;
const PROACTIVE_TICK_INTERVAL_MS = 5_000;
// Orphan cleanup never blocks a send: it runs after startup and on a slow
// timer, claims a bounded batch, and retries failures with backoff.
const ATTACHMENT_CLEANUP_TICK_INTERVAL_MS = 60_000;
const MEETING_SUMMARY_TICK_INTERVAL_MS = 2_000;
let watchTimer: ReturnType<typeof setInterval> | null = null;
let invokeTimer: ReturnType<typeof setInterval> | null = null;
let proactiveTimer: ReturnType<typeof setInterval> | null = null;
let attachmentCleanupTimer: ReturnType<typeof setInterval> | null = null;
let meetingSummaryTimer: ReturnType<typeof setInterval> | null = null;

if (meetings !== null) {
  const runMeetingSummary = (): void => {
    void meetings.summary.runOnce().catch((error: unknown) => {
      logger.warn('meeting_summary_tick_failed', {
        error_name: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  };
  runMeetingSummary();
  meetingSummaryTimer = setInterval(runMeetingSummary, MEETING_SUMMARY_TICK_INTERVAL_MS);
  meetingSummaryTimer.unref();
}

if (files !== null) {
  const sweepOrphans = (): void => {
    void files.attachmentCleanup.sweep().catch((error: unknown) => {
      logger.warn('attachment_orphan_sweep_failed', {
        error_name: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  };
  sweepOrphans();
  attachmentCleanupTimer = setInterval(sweepOrphans, ATTACHMENT_CLEANUP_TICK_INTERVAL_MS);
  attachmentCleanupTimer.unref();
}

if (coordinator !== null) {
  void coordinator.controller.start().catch((error: unknown) => {
    logger.warn('coordinator_reconcile_start_failed', {
      error_name: error instanceof Error ? error.name : 'UnknownError',
    });
  });
  // Enabled watches turn new group messages into runs without a second queue:
  // the cursor lives in coordinator_watches and each range is one request key.
  watchTimer = setInterval(() => {
    void coordinator.controller.tickWatches().catch((error: unknown) => {
      logger.warn('coordinator_watch_tick_crashed', {
        error_name: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }, WATCH_TICK_INTERVAL_MS);
  watchTimer.unref();
  invokeTimer = setInterval(() => {
    void coordinator.controller.tickInvokes().catch((error: unknown) => {
      logger.warn('coordinator_invoke_tick_crashed', {
        error_name: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }, INVOKE_TICK_INTERVAL_MS);
  invokeTimer.unref();
  // Board events are committed by the Board service in the same transaction.
  // This poller only turns them into a coalesced run; no human message needed.
  proactiveTimer = setInterval(() => {
    void coordinator.controller.tickProactive().catch((error: unknown) => {
      logger.warn('coordinator_proactive_tick_crashed', {
        error_name: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }, PROACTIVE_TICK_INTERVAL_MS);
  proactiveTimer.unref();
}

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('server_stopping', { signal });

  // Force exit if a client keeps a connection open past the grace window.
  const forceExit = setTimeout(() => process.exit(0), 5_000);
  forceExit.unref();

  try {
    if (watchTimer !== null) clearInterval(watchTimer);
    if (invokeTimer !== null) clearInterval(invokeTimer);
    if (proactiveTimer !== null) clearInterval(proactiveTimer);
    if (attachmentCleanupTimer !== null) clearInterval(attachmentCleanupTimer);
    if (meetingSummaryTimer !== null) clearInterval(meetingSummaryTimer);
    notifyMessageCommitted = null;
    await coordinator?.controller.stop();
    await mcp?.service.close();
    await manualMcp?.service.close();
    await coordinator?.mcpService.close();
    await server.stop(true);
    await db?.end({ timeout: 4 });
    logger.info('server_stopped');
  } finally {
    clearTimeout(forceExit);
    process.exit(0);
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
