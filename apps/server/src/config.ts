export const SERVICE_NAME = 'webots-server';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 18090;

export type EnvSource = Readonly<Record<string, string | undefined>>;

export interface DependencyEndpoints {
  readonly databaseUrl: string | undefined;
  readonly logtoIssuer: string | undefined;
  readonly acdUrl: string | undefined;
  readonly swarmUrl: string | undefined;
}

export interface ServerConfig {
  readonly service: string;
  readonly version: string;
  readonly host: string;
  readonly port: number;
  readonly dependencies: DependencyEndpoints;
}

export function loadConfig(env: EnvSource = process.env): ServerConfig {
  return {
    service: SERVICE_NAME,
    version: normalized(env.SERVICE_VERSION) ?? '0.1.0',
    host: normalized(env.HOST) ?? DEFAULT_HOST,
    port: parsePort(env.PORT),
    dependencies: {
      databaseUrl: normalized(env.DATABASE_URL),
      logtoIssuer: normalized(env.LOGTO_ISSUER),
      acdUrl: normalized(env.ACD_URL),
      swarmUrl: normalized(env.SWARM_URL),
    },
  };
}

function normalized(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === '' ? undefined : trimmed;
}

function parsePort(raw: string | undefined): number {
  const value = normalized(raw);
  if (value === undefined) return DEFAULT_PORT;

  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    // Do not echo the value: env can contain unrelated secrets.
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return port;
}
