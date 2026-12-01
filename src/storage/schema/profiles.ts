import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import { actors } from './core';

/**
 * 自我介绍只读 schema（`0054_actor_profiles.sql`）。
 *
 * 纯展示字段，不参与授权；写入仍走 `db.batch()` / `runIdempotent` 的
 * 手写 SQL。这里只登记 `storage/queries` 使用的列。
 */
export const actorProfiles = sqliteTable(
  'actor_profiles',
  {
    actor_id: text('actor_id').references(() => actors.actor_id),
    department: text('department').notNull().default(''),
    agent_function: text('agent_function').notNull().default(''),
    updated_at: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.actor_id] })],
);
