import { desc, sql } from 'drizzle-orm';
import { check, index, integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';
import { actors, rooms } from './core';

export const focusDigest = sqliteTable('focus_digest', {
  digest_id: text('digest_id'),
  owner_actor_id: text('owner_actor_id').notNull().references(() => actors.actor_id),
  slot_at: integer('slot_at').notNull(),
  created_at: integer('created_at').notNull(),
  window_start: integer('window_start').notNull(),
  window_end: integer('window_end').notNull(),
  room_id: text('room_id').notNull().references(() => rooms.room_id),
  room_name: text('room_name').notNull(),
  new_message_count: integer('new_message_count').notNull(),
  progress: text('progress').notNull(),
  source_from_seq: integer('source_from_seq').notNull(),
  source_to_seq: integer('source_to_seq').notNull(),
  policy_revision: integer('policy_revision').notNull(),
  member_generation: integer('member_generation').notNull(),
}, (table) => [
  primaryKey({ columns: [table.digest_id] }),
  check('focus_digest_count', sql`${table.new_message_count} > 0`),
  unique().on(table.owner_actor_id, table.slot_at, table.room_id),
  index('idx_focus_digest_owner').on(table.owner_actor_id, desc(table.created_at)),
]);

export const focusDigestRuns = sqliteTable('focus_digest_runs', {
  owner_actor_id: text('owner_actor_id').references(() => actors.actor_id),
  slot_at: integer('slot_at').notNull(),
  status: text('status').notNull(),
  generation: integer('generation').notNull(),
  attempt_count: integer('attempt_count').notNull().default(0),
  retry_at: integer('retry_at').notNull(),
  input_id: text('input_id'),
  sources_json: text('sources_json').notNull().default('[]'),
  last_error: text('last_error'),
  updated_at: integer('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.owner_actor_id] }),
  check('focus_digest_run_status', sql`${table.status} IN ('pending', 'running', 'done', 'skipped', 'failed', 'blocked')`),
]);
