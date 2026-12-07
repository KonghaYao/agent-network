import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  ContactAnnotationView,
  ContactTagView,
  CreateContactTagInput,
  NetworkPrincipal,
  UpdateContactAnnotationInput,
} from './contracts.ts';
import { NETWORK_LIMITS } from './limits.ts';
import { parseUuid } from './sql.ts';

interface TargetRow {
  readonly id: string;
}

interface RemarkRow {
  readonly target_user_id: string;
  readonly remark: string;
}

interface LinkRow {
  readonly target_user_id: string;
  readonly id: string;
  readonly name: string;
}

interface TagRow {
  readonly id: string;
  readonly name: string;
}

interface CountRow {
  readonly count: number;
}

/**
 * Private per-user remarks and tags. Every statement filters by the
 * principal's own user id; no annotation grants access or is visible to the
 * annotated user.
 */
export class AnnotationService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async list(
    principal: NetworkPrincipal,
    userIds: readonly string[],
  ): Promise<readonly ContactAnnotationView[]> {
    const targets = normalizeTargets(userIds);
    if (targets.length === 0) return [];

    return this.#db.begin(async (tx) => {
      const existing = await activeTargets(tx, principal.organizationId, targets);
      const ids = targets.filter((id) => existing.has(id));
      if (ids.length === 0) return [];
      return loadAnnotations(tx, principal.userId, ids);
    });
  }

  async listTags(principal: NetworkPrincipal): Promise<readonly ContactTagView[]> {
    const rows = (await this.#db`
      select id, name
      from contact_tags
      where owner_user_id = ${principal.userId}
      order by created_at asc, id asc
      limit ${NETWORK_LIMITS.contactTagCountMax}
    `) as unknown as TagRow[];
    return rows.map((row) => ({ id: row.id, name: row.name }));
  }

  async createTag(
    principal: NetworkPrincipal,
    input: CreateContactTagInput,
  ): Promise<ContactTagView> {
    const name = normalizeTagName(input.name);

    return this.#db.begin(async (tx) => {
      await lockOwner(tx, principal.userId);
      const counts = (await tx`
        select count(*)::int as count
        from contact_tags
        where owner_user_id = ${principal.userId}
      `) as unknown as CountRow[];
      if ((counts[0]?.count ?? 0) >= NETWORK_LIMITS.contactTagCountMax) {
        throw new AppError(
          'INVALID_ARGUMENT',
          `At most ${NETWORK_LIMITS.contactTagCountMax} tags are allowed`,
        );
      }

      const rows = (await tx`
        insert into contact_tags (owner_user_id, name)
        values (${principal.userId}, ${name})
        on conflict (owner_user_id, name) do nothing
        returning id, name
      `) as unknown as TagRow[];
      const row = rows[0];
      if (row === undefined) {
        throw new AppError('CONFLICT', 'A tag with this name already exists');
      }
      return { id: row.id, name: row.name };
    });
  }

  async deleteTag(principal: NetworkPrincipal, tagId: string): Promise<void> {
    const id = parseUuid(tagId, 'tagId');
    await this.#db.begin(async (tx) => {
      await lockOwner(tx, principal.userId);
      const rows = (await tx`
        delete from contact_tags
        where owner_user_id = ${principal.userId} and id = ${id}
        returning id
      `) as unknown as { id: string }[];
      if (rows[0] === undefined) {
        throw new AppError('NOT_FOUND', 'Tag not found');
      }
    });
  }

  async update(
    principal: NetworkPrincipal,
    targetUserId: string,
    input: UpdateContactAnnotationInput,
  ): Promise<ContactAnnotationView> {
    const target = parseUuid(targetUserId, 'userId');
    const hasRemark = input.remark !== undefined;
    const hasTags = input.tagIds !== undefined;
    if (!hasRemark && !hasTags) {
      throw new AppError('INVALID_ARGUMENT', 'remark or tagIds is required');
    }
    const remark = hasRemark ? normalizeRemark(input.remark) : undefined;
    const tagIds = hasTags ? normalizeTagIds(input.tagIds) : undefined;

    return this.#db.begin(async (tx) => {
      await lockOwner(tx, principal.userId);
      const existing = await activeTargets(tx, principal.organizationId, [target]);
      if (!existing.has(target)) {
        throw new AppError('NOT_FOUND', 'Target user not found');
      }

      if (tagIds !== undefined && tagIds.length > 0) {
        const owned = (await tx`
          select id from contact_tags
          where owner_user_id = ${principal.userId}
            and id = any(${tagIds}::uuid[])
        `) as unknown as { id: string }[];
        if (owned.length !== tagIds.length) {
          throw new AppError('FORBIDDEN', 'Tag does not belong to the current user');
        }
      }

      if (remark === null) {
        await tx`
          delete from contact_remarks
          where owner_user_id = ${principal.userId} and target_user_id = ${target}
        `;
      } else if (remark !== undefined) {
        await tx`
          insert into contact_remarks (owner_user_id, target_user_id, remark)
          values (${principal.userId}, ${target}, ${remark})
          on conflict (owner_user_id, target_user_id)
          do update set remark = excluded.remark, updated_at = now()
        `;
      }

      if (tagIds !== undefined) {
        await tx`
          delete from contact_tag_links
          where owner_user_id = ${principal.userId} and target_user_id = ${target}
        `;
        if (tagIds.length > 0) {
          await tx`
            insert into contact_tag_links (owner_user_id, tag_id, target_user_id)
            select ${principal.userId}, unnest(${tagIds}::uuid[]), ${target}
          `;
        }
      }

      const views = await loadAnnotations(tx, principal.userId, [target]);
      return views[0] ?? { userId: target, remark: null, tags: [] };
    });
  }
}

async function lockOwner(tx: DbExecutor, ownerUserId: string): Promise<void> {
  // One owner writes annotations from one account at a time. This keeps the
  // 50-tag cap and tag replacement deterministic under concurrent requests.
  // FOR NO KEY UPDATE still conflicts with itself, without blocking the
  // foreign-key key-share checks other tables take on users.
  await tx`select id from users where id = ${ownerUserId} for no key update`;
}

async function activeTargets(
  tx: DbExecutor,
  organizationId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  const rows = (await tx`
    select u.id
    from users u
    join organizations o on o.id = ${organizationId}
    join organization_members om
      on om.user_id = u.id and om.organization_id = o.id
    where u.id = any(${userIds}::uuid[])
      and u.status = 'active'
      and om.status = 'active'
      and o.status = 'active'
  `) as unknown as TargetRow[];
  return new Set(rows.map((row) => row.id));
}

async function loadAnnotations(
  tx: DbExecutor,
  ownerUserId: string,
  userIds: readonly string[],
): Promise<ContactAnnotationView[]> {
  const remarks = (await tx`
    select target_user_id, remark
    from contact_remarks
    where owner_user_id = ${ownerUserId}
      and target_user_id = any(${userIds}::uuid[])
  `) as unknown as RemarkRow[];
  const remarkByTarget = new Map(remarks.map((row) => [row.target_user_id, row.remark]));

  const links = (await tx`
    select l.target_user_id, t.id, t.name
    from contact_tag_links l
    join contact_tags t
      on t.owner_user_id = l.owner_user_id and t.id = l.tag_id
    where l.owner_user_id = ${ownerUserId}
      and l.target_user_id = any(${userIds}::uuid[])
    order by t.created_at asc, t.id asc
  `) as unknown as LinkRow[];

  const tagsByTarget = new Map<string, ContactTagView[]>();
  for (const link of links) {
    const tags = tagsByTarget.get(link.target_user_id) ?? [];
    tags.push({ id: link.id, name: link.name });
    tagsByTarget.set(link.target_user_id, tags);
  }

  return userIds.map((userId) => ({
    userId,
    remark: remarkByTarget.get(userId) ?? null,
    tags: tagsByTarget.get(userId) ?? [],
  }));
}

function normalizeTargets(userIds: readonly string[]): string[] {
  if (!Array.isArray(userIds)) {
    throw new AppError('INVALID_ARGUMENT', 'userIds must be an array');
  }
  if (userIds.length > NETWORK_LIMITS.annotationTargetsMax) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `userIds must contain at most ${NETWORK_LIMITS.annotationTargetsMax} ids`,
    );
  }
  const seen = new Set<string>();
  const targets: string[] = [];
  for (const value of userIds) {
    const id = parseUuid(value, 'userIds');
    if (!seen.has(id)) {
      seen.add(id);
      targets.push(id);
    }
  }
  return targets;
}

function normalizeTagIds(tagIds: readonly string[]): string[] {
  if (!Array.isArray(tagIds)) {
    throw new AppError('INVALID_ARGUMENT', 'tagIds must be an array');
  }
  if (tagIds.length > NETWORK_LIMITS.annotationTagsPerTargetMax) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `tagIds must contain at most ${NETWORK_LIMITS.annotationTagsPerTargetMax} ids`,
    );
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of tagIds) {
    const id = parseUuid(value, 'tagIds');
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function normalizeRemark(value: string | null): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'remark must be a string or null');
  }
  const remark = value.trim();
  if (remark.length < 1 || remark.length > NETWORK_LIMITS.annotationRemarkMax) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `remark must be between 1 and ${NETWORK_LIMITS.annotationRemarkMax} characters`,
    );
  }
  return remark;
}

function normalizeTagName(value: string): string {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_ARGUMENT', 'name must be a string');
  }
  const name = value.trim();
  if (name.length < 1 || name.length > NETWORK_LIMITS.contactTagNameMax) {
    throw new AppError(
      'INVALID_ARGUMENT',
      `name must be between 1 and ${NETWORK_LIMITS.contactTagNameMax} characters`,
    );
  }
  return name;
}
