/**
 * Minimal TCP proxy for fault injection. It is only used by M5-12/13 tests to
 * make a dependency unreachable without stopping the real ACD/Swarm service.
 */
import { createServer, connect } from 'node:net';

const port = Number(process.env.PROXY_PORT);
const host = process.env.PROXY_HOST ?? '127.0.0.1';
const targetHost = process.env.PROXY_TARGET_HOST ?? '127.0.0.1';
const targetPort = Number(process.env.PROXY_TARGET_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PROXY_PORT must be a valid port');
}
if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
  throw new Error('PROXY_TARGET_PORT must be a valid port');
}

const server = createServer((client) => {
  if (process.env.PROXY_BLACKHOLE === '1') {
    // Accept and never answer; the caller's own timeout is the assertion.
    client.on('error', () => undefined);
    return;
  }
  const upstream = connect(targetPort, targetHost);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.pipe(upstream);
  upstream.pipe(client);
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
});

server.listen(port, host, () => {
  console.log(JSON.stringify({ event: 'proxy_listening', host, port, target_port: targetPort }));
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
