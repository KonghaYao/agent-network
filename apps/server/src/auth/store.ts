import { createHash } from 'node:crypto';
import type { Db } from '@webots/db';
import type {
  OrganizationProjectionInput,
  ProjectSummary,
  StoredSession,
} from './types.ts';

interface IdentityRow {
  readonly user_id: string;
  readonly display_name: string;
  readonly avatar_url: string | null;
}

interface SessionRow {
  readonly id: string;
  readonly user_id: string;
  readonly active_organization_id: string | null;
  readonly refresh_token_enc: Uint8Array;
  readonly refresh_token_expires_at: Date | null;
  readonly scopes: string[] | null;
  readonly scope_expires_at: Date | null;
  readonly expires_at: Date;
  readonly display_name: string;
  readonly avatar_url: string | null;
  readonly user_status: string;
  readonly issuer: string | null;
  readonly subject: string | null;
}

interface OrganizationRow {
  readonly id: string;
  readonly name: string;
  readonly roles: string[] | null;
}

interface ProjectRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: string;
  readonly role: string;
  readonly updated_at: Date;
}

export interface UpsertIdentityInput {
  readonly issuer: string;
  readonly subject: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

export interface CreateSessionInput {
  readonly userId: string;
  readonly activeOrganizationId: string | null;
  readonly refreshTokenEnc: Uint8Array;
  readonly refreshTokenExpiresAt: Date | null;
  readonly scopes: readonly string[];
  readonly scopeExpiresAt: Date | null;
  readonly expiresAt: Date;
  readonly userAgentHash: string | null;
  readonly ipHash: string | null;
  readonly keyVersion: number;
}

export interface UpdateSessionOrganizationInput {
  readonly activeOrganizationId: string;
  readonly scopes: readonly string[];
  readonly scopeExpiresAt: Date | null;
  readonly refreshTokenEnc: Uint8Array | null;
  readonly refreshTokenExpiresAt: Date | null;
}

export interface SyncOrganizationsInput {
  readonly userId: string;
  readonly organizations: readonly OrganizationProjectionInput[];
  readonly defaultOrganizationId: string | null;
}

export class SessionStore {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async upsertIdentity(input: UpsertIdentityInput): Promise<{
    userId: string;
    displayName: string;
    avatarUrl: string | null;
  }> {
    const lockKey = `oidc:${input.issuer}:${input.subject}`;
    return this.#db.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`;

      const rows = (await tx`
        select b.user_id, u.display_name, u.avatar_url
        from identity_bindings b
        join users u on u.id = b.user_id
        where b.issuer = ${input.issuer}
          and b.subject = ${input.subject}
          and b.revoked_at is null
        limit 1
      `) as unknown as IdentityRow[];

      const existing = rows[0];
      if (existing) {
        await tx`
          update users
          set display_name = ${input.displayName},
              avatar_url = coalesce(${input.avatarUrl}::text, avatar_url),
              updated_at = now()
          where id = ${existing.user_id}
        `;
        await tx`
          update identity_bindings
          set last_seen_at = now()
          where issuer = ${input.issuer}
            and subject = ${input.subject}
            and revoked_at is null
        `;
        return {
          userId: existing.user_id,
          displayName: input.displayName,
          avatarUrl: input.avatarUrl ?? existing.avatar_url,
        };
      }

      const userId = crypto.randomUUID();
      await tx`
        insert into users (id, kind, display_name, avatar_url, status)
        values (${userId}, 'human', ${input.displayName}, ${input.avatarUrl}, 'active')
      `;
      await tx`
        insert into identity_bindings
          (user_id, issuer, subject, binding_type, last_seen_at)
        values (${userId}, ${input.issuer}, ${input.subject}, 'oidc_user', now())
      `;
      return { userId, displayName: input.displayName, avatarUrl: input.avatarUrl };
    });
  }

  async syncOrganizations(input: SyncOrganizationsInput): Promise<void> {
    if (input.organizations.length === 0) return;
    await this.#db.begin(async (tx) => {
      for (const organization of input.organizations) {
        if (organization.name === organization.id) {
          await tx`
            insert into organizations (id, name, status, synced_at)
            values (${organization.id}, ${organization.name}, 'active', now())
            on conflict (id) do update
            set status = 'active', synced_at = now(), updated_at = now()
          `;
        } else {
          await tx`
            insert into organizations (id, name, status, synced_at)
            values (${organization.id}, ${organization.name}, 'active', now())
            on conflict (id) do update
            set name = excluded.name, status = 'active', synced_at = now(), updated_at = now()
          `;
        }
        await tx`
          insert into organization_members
            (organization_id, user_id, roles, status, synced_at)
          values (
            ${organization.id},
            ${input.userId},
            ${organization.roles as string[]},
            'active',
            now()
          )
          on conflict (organization_id, user_id) do update
          set roles = excluded.roles,
              status = 'active',
              synced_at = now(),
              revoked_at = null
        `;
      }

      if (input.defaultOrganizationId !== null) {
        await tx`
          update users
          set default_organization_id = coalesce(default_organization_id, ${input.defaultOrganizationId}),
              updated_at = now()
          where id = ${input.userId}
        `;
      }
    });
  }

  async createSession(input: CreateSessionInput): Promise<string> {
    const sessionId = crypto.randomUUID();
    await this.#db`
      insert into web_sessions (
        id, user_id, active_organization_id, refresh_token_enc,
        refresh_token_expires_at, key_version, scopes, scope_expires_at,
        last_seen_at, expires_at, user_agent_hash, ip_hash
      ) values (
        ${sessionId}, ${input.userId}, ${input.activeOrganizationId},
        ${Buffer.from(input.refreshTokenEnc)}::bytea, ${input.refreshTokenExpiresAt},
        ${input.keyVersion}, ${input.scopes as string[]}, ${input.scopeExpiresAt},
        now(), ${input.expiresAt}, ${input.userAgentHash}, ${input.ipHash}
      )
    `;
    return sessionId;
  }

  async loadSession(sessionId: string): Promise<StoredSession | null> {
    const rows = (await this.#db`
      select
        s.id, s.user_id, s.active_organization_id, s.refresh_token_enc,
        s.refresh_token_expires_at, s.scopes, s.scope_expires_at, s.expires_at,
        u.display_name, u.avatar_url, u.status as user_status,
        b.issuer, b.subject
      from web_sessions s
      join users u on u.id = s.user_id
      left join lateral (
        select ib.issuer, ib.subject
        from identity_bindings ib
        where ib.user_id = s.user_id
          and ib.binding_type = 'oidc_user'
          and ib.revoked_at is null
        order by ib.created_at desc
        limit 1
      ) b on true
      where s.id = ${sessionId}
        and s.revoked_at is null
        and s.expires_at > now()
      limit 1
    `) as unknown as SessionRow[];

    const row = rows[0];
    if (!row || row.user_status !== 'active' || !row.issuer || !row.subject) return null;

    await this.#touch(sessionId);
    return {
      id: row.id,
      userId: row.user_id,
      userDisplayName: row.display_name,
      userAvatarUrl: row.avatar_url,
      issuer: row.issuer,
      subject: row.subject,
      activeOrganizationId: row.active_organization_id,
      refreshTokenEnc: row.refresh_token_enc,
      refreshTokenExpiresAt: row.refresh_token_expires_at,
      scopes: row.scopes ?? [],
      scopeExpiresAt: row.scope_expires_at,
      expiresAt: row.expires_at,
    };
  }

  async loadRefreshTokenForLogout(sessionId: string): Promise<Uint8Array | null> {
    const rows = (await this.#db`
      select refresh_token_enc
      from web_sessions
      where id = ${sessionId} and revoked_at is null
      limit 1
    `) as unknown as { refresh_token_enc: Uint8Array }[];
    return rows[0]?.refresh_token_enc ?? null;
  }

  async updateSessionOrganization(
    sessionId: string,
    input: UpdateSessionOrganizationInput,
  ): Promise<void> {
    await this.#db`
      update web_sessions
      set active_organization_id = ${input.activeOrganizationId},
          scopes = ${input.scopes as string[]},
          scope_expires_at = ${input.scopeExpiresAt},
          refresh_token_enc = coalesce(${
            input.refreshTokenEnc === null ? null : Buffer.from(input.refreshTokenEnc)
          }::bytea, refresh_token_enc),
          refresh_token_expires_at = coalesce(${input.refreshTokenExpiresAt}::timestamptz, refresh_token_expires_at),
          last_seen_at = now()
      where id = ${sessionId} and revoked_at is null
    `;
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.#db`
      update web_sessions
      set revoked_at = now()
      where id = ${sessionId} and revoked_at is null
    `;
  }

  async listOrganizations(userId: string): Promise<OrganizationRow[]> {
    return (await this.#db`
      select o.id, o.name, om.roles
      from organization_members om
      join organizations o on o.id = om.organization_id
      where om.user_id = ${userId}
        and om.status = 'active'
        and o.status = 'active'
      order by o.name, o.id
    `) as unknown as OrganizationRow[];
  }

  async getMembership(
    userId: string,
    organizationId: string,
  ): Promise<{ roles: string[] } | null> {
    const rows = (await this.#db`
      select om.roles
      from organization_members om
      join organizations o on o.id = om.organization_id
      where om.user_id = ${userId}
        and om.organization_id = ${organizationId}
        and om.status = 'active'
        and o.status = 'active'
      limit 1
    `) as unknown as { roles: string[] | null }[];
    const row = rows[0];
    return row === undefined ? null : { roles: row.roles ?? [] };
  }

  async listProjects(userId: string, organizationId: string): Promise<ProjectSummary[]> {
    const rows = (await this.#db`
      select
        p.id::text as id, p.name, p.description, p.status, pm.role, p.updated_at
      from projects p
      join project_members pm on pm.project_id = p.id
      where p.organization_id = ${organizationId}
        and p.status = 'active'
        and pm.user_id = ${userId}
        and pm.removed_at is null
      order by p.updated_at desc, p.id
      limit 100
    `) as unknown as ProjectRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      status: row.status,
      role: row.role,
      updatedAt: row.updated_at.toISOString(),
    }));
  }

  async #touch(sessionId: string): Promise<void> {
    try {
      await this.#db`
        update web_sessions
        set last_seen_at = now()
        where id = ${sessionId}
          and (last_seen_at is null or last_seen_at < now() - interval '5 minutes')
      `;
    } catch {
      // A read must not fail because the activity timestamp could not be written.
    }
  }
}

export function hashUserAgent(value: string | undefined): string | null {
  if (value === undefined || value.trim() === '') return null;
  return createHash('sha256').update(value.slice(0, 1024)).digest('hex');
}

export function hashIp(value: string | undefined): string | null {
  if (value === undefined || value.trim() === '') return null;
  return createHash('sha256').update(value.slice(0, 128)).digest('hex');
}
