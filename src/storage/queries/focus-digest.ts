import { desc, eq } from 'drizzle-orm';
import { orm, schema, toD1, type D1Queryable } from '../drizzle';
import { LIMITS } from '../../contracts/limits';

/** 简单 owner 查询走既有 Drizzle 只读边界；权限聚合仍在领域 raw 查询中。 */
export async function getFocusDigestRun<T>(db: D1Queryable, owner: string) {
  return toD1(db, orm(db).select().from(schema.focusDigestRuns)
    .where(eq(schema.focusDigestRuns.owner_actor_id, owner))).first<T>();
}

export async function getFocusDigestRows<T>(db: D1Queryable, owner: string) {
  return toD1(db, orm(db).select().from(schema.focusDigest)
    .where(eq(schema.focusDigest.owner_actor_id, owner))
    .orderBy(desc(schema.focusDigest.created_at), desc(schema.focusDigest.slot_at), schema.focusDigest.room_id)
    .limit(LIMITS.focusDigestRetainMax)).all<T>();
}
