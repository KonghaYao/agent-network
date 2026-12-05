import type { ServerConfig } from './config.ts';

export type DependencyName = 'postgres' | 'logto' | 'acd' | 'swarm';

export type CheckStatus = 'ready' | 'not_configured' | 'unreachable';

export interface DependencyCheck {
  readonly name: DependencyName;
  readonly status: CheckStatus;
  /** Machine-readable hint only; never include configured values. */
  readonly detail?: string;
}

export interface ReadinessReport {
  readonly status: 'ready' | 'not_ready';
  readonly service: string;
  readonly version: string;
  readonly checked_at: string;
  readonly checks: readonly DependencyCheck[];
}

export type DependencyProbe = (
  config: ServerConfig,
) => Promise<Omit<DependencyCheck, 'name'>>;

export interface ReadinessOptions {
  readonly now?: () => Date;
  readonly probes?: Partial<Record<DependencyName, DependencyProbe>>;
}

const DEPENDENCY_NAMES: readonly DependencyName[] = ['postgres', 'logto', 'acd', 'swarm'];

/** M1 serves Web/API from PostgreSQL and Logto; ACD/Swarm arrive later. */
const REQUIRED_DEPENDENCIES: ReadonlySet<DependencyName> = new Set(['postgres', 'logto']);

const DEFAULT_PROBES: Readonly<Record<DependencyName, DependencyProbe>> = {
  postgres: (config) => configuredOnly(config.dependencies.databaseUrl),
  logto: (config) => configuredOnly(config.dependencies.logtoIssuer),
  acd: (config) => configuredOnly(config.dependencies.acdUrl),
  swarm: (config) => configuredOnly(config.dependencies.swarmUrl),
};

async function configuredOnly(
  value: string | undefined,
): Promise<Omit<DependencyCheck, 'name'>> {
  if (value === undefined) return { status: 'not_configured' };
  return { status: 'unreachable', detail: 'probe_not_implemented' };
}

export function postgresProbe(query: () => Promise<unknown>): DependencyProbe {
  return async () => {
    try {
      await withTimeout(query(), 2000);
      return { status: 'ready' };
    } catch {
      return { status: 'unreachable', detail: 'database_unreachable' };
    }
  };
}

export function logtoProbe(discover: () => Promise<unknown>): DependencyProbe {
  return async () => {
    try {
      await withTimeout(discover(), 2500);
      return { status: 'ready' };
    } catch {
      return { status: 'unreachable', detail: 'discovery_unreachable' };
    }
  };
}

export function acdProbe(check: () => Promise<boolean>): DependencyProbe {
  return async () => {
    try {
      const ready = await withTimeout(check(), 3000);
      return ready ? { status: 'ready' } : { status: 'unreachable', detail: 'acd_unready' };
    } catch {
      return { status: 'unreachable', detail: 'acd_unreachable' };
    }
  };
}

/** Swarm exposes an unauthenticated `/healthz`; never send credentials from readiness. */
export function swarmProbe(
  baseUrl: string,
  fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response> = fetch,
): DependencyProbe {
  return async () => {
    try {
      const url = new URL('/healthz', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
      const response = await withTimeout(fetchImpl(url), 2500);
      await response.body?.cancel();
      return response.ok
        ? { status: 'ready' }
        : { status: 'unreachable', detail: 'swarm_unhealthy' };
    } catch {
      return { status: 'unreachable', detail: 'swarm_unreachable' };
    }
  };
}

export async function checkReadiness(
  config: ServerConfig,
  options: ReadinessOptions = {},
): Promise<ReadinessReport> {
  const checks = await Promise.all(
    DEPENDENCY_NAMES.map(async (name): Promise<DependencyCheck> => {
      const probe = options.probes?.[name] ?? DEFAULT_PROBES[name];
      return { name, ...(await probe(config)) };
    }),
  );

  const ready = checks.every(
    (check) =>
      check.status === 'ready' ||
      (check.status === 'not_configured' && !REQUIRED_DEPENDENCIES.has(check.name)),
  );

  return {
    status: ready ? 'ready' : 'not_ready',
    service: config.service,
    version: config.version,
    checked_at: (options.now?.() ?? new Date()).toISOString(),
    checks,
  };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
