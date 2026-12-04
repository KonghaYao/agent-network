import { createLogger } from '@webots/kernel';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';

const config = loadConfig();
const logger = createLogger({ service: config.service });
const app = createApp({ config, logger });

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
    await server.stop(true);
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
