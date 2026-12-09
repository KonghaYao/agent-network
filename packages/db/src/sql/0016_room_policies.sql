-- 0016 Group policies, announcement and role revisions.
--
-- V1 parity for the parts that were missing in V2:
-- - group policies (message/invite/history/join/profile/@all) carry a single
--   `policy_revision` for optimistic concurrency;
-- - announcement text is room metadata, never a message: it does not advance
--   `head_seq`, create deliveries or unread state;
-- - every membership carries `role_revision`, incremented when its role
--   changes, and `joined_seq` so a policy switch can recompute the readable
--   boundary without guessing from the materialized `readable_from_seq`.
--
-- Existing groups are backfilled to `member_history_policy = 'full'`, matching
-- V1 migration 0043: V1 writes `full` for every group created after G07 and
-- backfills older groups. Direct rooms keep `readable_from_seq = 0`.

ALTER TABLE rooms
  ADD COLUMN member_message_policy text NOT NULL DEFAULT 'members',
  ADD COLUMN member_invite_policy text NOT NULL DEFAULT 'owner_admin',
  ADD COLUMN member_history_policy text NOT NULL DEFAULT 'full',
  ADD COLUMN member_join_policy text NOT NULL DEFAULT 'open',
  ADD COLUMN member_profile_policy text NOT NULL DEFAULT 'owner_admin',
  ADD COLUMN member_mention_all_policy text NOT NULL DEFAULT 'owner_admin',
  ADD COLUMN policy_revision bigint NOT NULL DEFAULT 1,
  ADD COLUMN announcement text NOT NULL DEFAULT '',
  ADD COLUMN announcement_revision bigint NOT NULL DEFAULT 1,
  ADD COLUMN announcement_updated_at timestamptz,
  ADD COLUMN announcement_updated_by uuid REFERENCES users(id);

ALTER TABLE rooms
  ADD CONSTRAINT rooms_policy_revision_check CHECK (policy_revision > 0),
  ADD CONSTRAINT rooms_announcement_revision_check CHECK (announcement_revision > 0),
  ADD CONSTRAINT rooms_announcement_length_check
    CHECK (char_length(announcement) <= 4000),
  ADD CONSTRAINT rooms_member_message_policy_check
    CHECK (member_message_policy IN ('members', 'owner_admin')),
  ADD CONSTRAINT rooms_member_invite_policy_check
    CHECK (member_invite_policy IN ('members', 'owner_admin')),
  ADD CONSTRAINT rooms_member_history_policy_check
    CHECK (member_history_policy IN ('from_join', 'full')),
  ADD CONSTRAINT rooms_member_join_policy_check
    CHECK (member_join_policy IN ('open', 'approval')),
  ADD CONSTRAINT rooms_member_profile_policy_check
    CHECK (member_profile_policy IN ('members', 'owner_admin')),
  ADD CONSTRAINT rooms_member_mention_all_policy_check
    CHECK (member_mention_all_policy IN ('members', 'owner_admin'));

ALTER TABLE room_memberships
  ADD COLUMN joined_seq bigint NOT NULL DEFAULT 0,
  ADD COLUMN role_revision bigint NOT NULL DEFAULT 1;

ALTER TABLE room_memberships
  ADD CONSTRAINT room_memberships_joined_seq_check CHECK (joined_seq >= 0),
  ADD CONSTRAINT room_memberships_role_revision_check CHECK (role_revision > 0);

-- Reconstruct the join boundary for rows written before this migration. V2
-- always materialized `readable_from_seq = head_seq + 1` at join time, so the
-- inverse is exact for every existing row.
UPDATE room_memberships
   SET joined_seq = GREATEST(readable_from_seq - 1, 0)
 WHERE joined_seq = 0
   AND readable_from_seq > 0;

-- Existing groups: V1 default and backfill are full history.
UPDATE rooms
   SET policy_revision = policy_revision + 1
 WHERE kind = 'group';

UPDATE room_memberships m
   SET readable_from_seq = 0
  FROM rooms r
 WHERE r.id = m.room_id
   AND r.kind = 'group';
