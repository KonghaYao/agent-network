import { createBoardService } from '@webots/board';
import { createDb } from '@webots/db';
import { LogtoClient, LogtoResourceVerifier } from '@webots/identity';
import { createLogger } from '@webots/kernel';
import { createNetworkService } from '@webots/network';
import { createProjectService } from '@webots/project';
import { createApp } from './app.ts';
import { AuthServiceImpl } from './auth/service.ts';
import { SessionStore } from './auth/store.ts';
import { loadConfig } from './config.ts';
import { AgentIdentityStore } from './mcp/agent-identity.ts';
import { McpAuthenticator } from './mcp/auth.ts';
import { createMcpService } from './mcp/service.ts';
import { logtoProbe, postgresProbe, type ReadinessOptions } from './readiness.ts';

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

const network = db === undefined ? null : createNetworkService(db);
const project =
  db === undefined || network === null ? null : createProjectService(db, network);
const board = db === undefined ? null : createBoardService(db);

const mcp =
  config.mcp !== null && db !== undefined && network !== null
    ? {
        authenticator: new McpAuthenticator({
          config: config.mcp,
          verifier: new LogtoResourceVerifier({
            issuer: config.mcp.issuer,
            internalBaseUrl: config.mcp.internalBaseUrl,
            audience: config.mcp.audience,
            organizationId: config.mcp.organizationId,
            requiredScopes: config.mcp.requiredScopes,
            clockToleranceSeconds: config.mcp.clockToleranceSeconds,
          }),
          store: new AgentIdentityStore(db),
        }),
        service: createMcpService({
          name: `${config.service}-mcp`,
          version: config.version,
          logger,
          network,
        }),
      }
    : null;

if (config.mcp !== null && mcp === null) {
  logger.warn('mcp_configuration_incomplete');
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

const app = createApp({
  config,
  logger,
  auth,
  mcp,
  network,
  project,
  board,
  ...(Object.keys(probes).length === 0 ? {} : { readiness: { probes } }),
});

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch: app.fetch,
});

logger.info('server_started', {
  service: config.service,
  version: config.version,
  host: config.host,
  port: server.port ?? config.port,
  auth_configured: auth !== null,
  mcp_configured: mcp !== null,
  network_configured: db !== undefined,
  database_configured: db !== undefined,
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('server_stopping', { signal });

  // Force exit if a client keeps a connection open past the grace window.
  const forceExit = setTimeout(() => process.exit(0), 5_000);
  forceExit.unref();

  try {
    await mcp?.service.close();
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
