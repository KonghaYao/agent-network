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

/**
 * M1-01 only verifies configuration presence. Swap entries for real probes as
 * each dependency lands; until then a configured dependency is not "ready".
 */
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

  return {
    status: checks.every((check) => check.status === 'ready') ? 'ready' : 'not_ready',
    service: config.service,
    version: config.version,
    checked_at: (options.now?.() ?? new Date()).toISOString(),
    checks,
  };
}
