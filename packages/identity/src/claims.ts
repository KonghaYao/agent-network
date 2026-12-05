export interface LogtoClaims {
  readonly iss?: string;
  readonly sub?: string;
  readonly client_id?: string;
  readonly aud?: string | string[];
  readonly exp?: number;
  readonly iat?: number;
  readonly nonce?: string;
  readonly scope?: string;
  readonly gty?: string;
  readonly organization_id?: string;
  readonly organizations?: unknown;
  readonly organization_roles?: unknown;
  readonly name?: string;
  readonly username?: string;
  readonly picture?: string;
}

export interface OrganizationClaims {
  readonly ids: readonly string[];
  readonly roles: ReadonlyMap<string, readonly string[]>;
}

const MAX_ORGANIZATIONS = 100;
const MAX_ROLES_PER_ORGANIZATION = 20;

export function readOrganizationClaims(claims: LogtoClaims): OrganizationClaims {
  const ids: string[] = uniqueStrings(claims.organizations).slice(0, MAX_ORGANIZATIONS);
  const roles = new Map<string, string[]>();

  for (const entry of uniqueStrings(claims.organization_roles)) {
    const separator = entry.indexOf(':');
    if (separator < 1) continue;
    const organizationId = entry.slice(0, separator);
    const role = entry.slice(separator + 1).trim();
    if (role.length === 0) continue;
    const current = roles.get(organizationId) ?? [];
    if (current.length >= MAX_ROLES_PER_ORGANIZATION || current.includes(role)) continue;
    current.push(role);
    roles.set(organizationId, current);
  }

  // Some Logto versions only include roles for organizations that were
  // explicitly authorized. Keep role-only organizations visible too.
  for (const organizationId of roles.keys()) {
    if (!ids.includes(organizationId)) ids.push(organizationId);
  }

  return { ids, roles };
}

export function readScopes(claims: LogtoClaims): string[] {
  if (typeof claims.scope !== 'string') return [];
  return uniqueStrings(claims.scope.split(/\s+/));
}

export function readDisplayName(claims: LogtoClaims, fallback: string): string {
  for (const candidate of [claims.name, claims.username]) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed.slice(0, 200);
    }
  }
  return fallback.slice(0, 200);
}

export function uniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed.length === 0 || trimmed.length > 256 || result.includes(trimmed)) continue;
    result.push(trimmed);
  }
  return result;
}
