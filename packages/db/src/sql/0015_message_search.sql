-- 0015 Server-side message search (G13).
--
-- Exact search is a leading-wildcard ILIKE, so a btree index cannot help.
-- pg_trgm is trusted on PostgreSQL 13+; the database owner can install it
-- without a superuser. The GIN index is partial because recalled/tombstoned
-- rows are never candidates.
--
-- `scope=all` pages by (created_at DESC, id DESC) across every readable room,
-- which the second partial index serves directly.
--
-- Build cost: both indexes read every live message once. For the current M6
-- dataset (~745 messages per room, low thousands total) this is a sub-second
-- migration; a 100k-row table may take a few seconds and holds a SHARE lock on
-- `messages` for the duration, blocking writes but not reads.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX messages_search_body_trgm_idx
  ON messages USING gin (body gin_trgm_ops)
  WHERE tombstone = false;

CREATE INDEX messages_search_created_idx
  ON messages (created_at DESC, id DESC)
  WHERE tombstone = false;
