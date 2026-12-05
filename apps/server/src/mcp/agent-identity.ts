import type { PrincipalKind, RepresentativeScope } from '@webots/contracts';
import type { Db } from '@webots/db';

export interface AgentProfileSummary {
  readonly runtimeKind: string;
  readonly runtimeRef: string | null;
}

/**
 * The authenticated MCP caller. `/mcp` only resolves agents; `/mcp/manual`
 * also resolves human OIDC bindings so a human can drive the three delivery
 * tools with their own bearer token.
 */
export interface AgentPrincipal {
  readonly userId: string;
  readonly kind: PrincipalKind;
  readonly name: string;
  readonly organization: {
    readonly id: string;
    readonly name: string;
  };
  readonly roles: readonly string[];
  readonly scopes: readonly string[];
  readonly agentProfile: AgentProfileSummary | null;
  /** M1 has no device/session tables; both are intentionally null. */
  readonly agentSession: null;
  readonly device: null;
  /** Set only by the Coordinator capability-token authenticator. */
  readonly representative?: RepresentativeScope;
}

export type AgentIdentityFailure =
  | 'unknown_binding'
  | 'revoked_binding'
  | 'user_unavailable'
  | 'not_agent'
  | 'not_human'
  | 'organization_unavailable'
  | 'not_organization_member';

export type AgentIdentityResolution =
  | { readonly ok: true; readonly principal: AgentPrincipal }
  | { readonly ok: false; readonly failure: AgentIdentityFailure };

interface IdentityRow {
  readonly user_id: string;
  readonly binding_type: string;
  readonly revoked_at: Date | null;
  readonly user_kind: string | null;
  readonly display_name: string | null;
  readonly user_status: string | null;
  readonly organization_name: string | null;
  readonly organization_status: string | null;
  readonly membership_status: string | null;
  readonly roles: string[] | null;
  readonly runtime_kind: string | null;
  readonly runtime_ref: string | null;
}

export interface ResolveAgentIdentityInput {
  readonly issuer: string;
  readonly subject: string;
  readonly organizationId: string;
  readonly scopes: readonly string[];
}

/**
 * Maps a verified Logto subject to the local User, organization membership and
 * (for agents) Agent profile. A verified token is not sufficient on its own:
 * every request also needs an active binding and active membership.
 */
export class AgentIdentityStore {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** `/mcp` identity: an active M2M binding mapped to an Agent user. */
  async resolve(input: ResolveAgentIdentityInput): Promise<AgentIdentityResolution> {
    const resolution = await this.#resolve(input, 'm2m_app');
    if (!resolution.ok) return resolution;
    if (resolution.principal.kind !== 'agent') {
      return { ok: false, failure: 'not_agent' };
    }
    return resolution;
  }

  /**
   * `/mcp/manual` identity: either an active M2M binding (Agent) or an active
   * OIDC user binding (human). Each binding type must match the local user kind.
   */
  async resolveAny(input: ResolveAgentIdentityInput): Promise<AgentIdentityResolution> {
    return this.#resolve(input, null);
  }

  async #resolve(
    input: ResolveAgentIdentityInput,
    bindingType: 'm2m_app' | null,
  ): Promise<AgentIdentityResolution> {
    const rows = (await this.#db`
      select
        b.user_id,
        b.binding_type,
        b.revoked_at,
        u.kind as user_kind,
        u.display_name,
        u.status as user_status,
        o.name as organization_name,
        o.status as organization_status,
        om.status as membership_status,
        om.roles,
        ap.runtime_kind,
        ap.runtime_ref
      from identity_bindings b
      left join users u on u.id = b.user_id
      left join organization_members om
        on om.user_id = b.user_id
       and om.organization_id = ${input.organizationId}
      left join organizations o on o.id = ${input.organizationId}
      left join agent_profiles ap on ap.user_id = b.user_id
      where b.issuer = ${input.issuer}
        and b.subject = ${input.subject}
        and (${bindingType}::text is null or b.binding_type = ${bindingType})
      order by (b.revoked_at is null) desc, b.created_at desc
      limit 1
    `) as unknown as IdentityRow[];

    const row = rows[0];
    if (!row) return { ok: false, failure: 'unknown_binding' };
    if (row.revoked_at !== null) return { ok: false, failure: 'revoked_binding' };
    if (row.binding_type === 'm2m_app' && row.user_kind !== 'agent') {
      return { ok: false, failure: 'not_agent' };
    }
    if (row.binding_type === 'oidc_user' && row.user_kind !== 'human') {
      return { ok: false, failure: 'not_human' };
    }
    if (row.user_status !== 'active' || row.display_name === null) {
      return { ok: false, failure: 'user_unavailable' };
    }
    if (row.organization_status !== 'active' || row.organization_name === null) {
      return { ok: false, failure: 'organization_unavailable' };
    }
    if (row.membership_status !== 'active') {
      return { ok: false, failure: 'not_organization_member' };
    }

    return {
      ok: true,
      principal: {
        userId: row.user_id,
        kind: row.binding_type === 'm2m_app' ? 'agent' : 'human',
        name: row.display_name,
        organization: {
          id: input.organizationId,
          name: row.organization_name,
        },
        roles: row.roles ?? [],
        scopes: input.scopes,
        agentProfile:
          row.runtime_kind === null
            ? null
            : { runtimeKind: row.runtime_kind, runtimeRef: row.runtime_ref },
        agentSession: null,
        device: null,
      },
    };
  }
}
