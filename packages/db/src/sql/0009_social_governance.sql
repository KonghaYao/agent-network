-- 0009 Social requests and room governance.
-- 0003 already installs contacts, blocks, invitations and join requests; this
-- migration adds the request lifecycle, minimal reports and pinned messages.
-- Applied migrations are never edited.

-- ---------------------------------------------------------------------------
-- Contact requests and reports
-- ---------------------------------------------------------------------------

CREATE TABLE contact_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_user_id uuid NOT NULL REFERENCES users(id),
  recipient_user_id uuid NOT NULL REFERENCES users(id),
  message text,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CONSTRAINT contact_requests_distinct_users_check
    CHECK (requester_user_id <> recipient_user_id),
  CONSTRAINT contact_requests_status_check
    CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  CONSTRAINT contact_requests_message_length_check
    CHECK (message IS NULL OR char_length(message) <= 500)
);

-- A repeat request is replayed by the unique pending row rather than adding a
-- queue of duplicates. Accepted requests remain as audit history.
CREATE UNIQUE INDEX contact_requests_pending_key
  ON contact_requests (requester_user_id, recipient_user_id)
  WHERE status = 'pending';
CREATE INDEX contact_requests_recipient_status_idx
  ON contact_requests (recipient_user_id, status, created_at DESC);
CREATE INDEX contact_requests_requester_status_idx
  ON contact_requests (requester_user_id, status, created_at DESC);

-- Minimal moderation record. Review workflow and moderation actions belong to
-- the operating process, not to this table.
CREATE TABLE contact_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_user_id uuid NOT NULL REFERENCES users(id),
  target_user_id uuid NOT NULL REFERENCES users(id),
  room_id uuid REFERENCES rooms(id),
  message_id uuid REFERENCES messages(id),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_reports_distinct_users_check
    CHECK (reporter_user_id <> target_user_id),
  CONSTRAINT contact_reports_reason_length_check
    CHECK (char_length(reason) BETWEEN 1 AND 1000),
  CONSTRAINT contact_reports_message_room_check
    CHECK (message_id IS NULL OR room_id IS NOT NULL)
);

CREATE INDEX contact_reports_target_created_idx
  ON contact_reports (target_user_id, created_at DESC);
CREATE INDEX contact_reports_reporter_created_idx
  ON contact_reports (reporter_user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Join requests carry an optional note for the room approvers.
-- ---------------------------------------------------------------------------

ALTER TABLE room_join_requests ADD COLUMN message text;
ALTER TABLE room_join_requests
  ADD CONSTRAINT room_join_requests_message_length_check
  CHECK (message IS NULL OR char_length(message) <= 500);

-- ---------------------------------------------------------------------------
-- Room pins
-- ---------------------------------------------------------------------------

CREATE TABLE room_pins (
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  message_id uuid NOT NULL,
  pinned_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, message_id),
  -- Composite target is messages(room_id, id), so a pin can never point at a
  -- message from another room.
  CONSTRAINT room_pins_message_room_fkey
    FOREIGN KEY (room_id, message_id) REFERENCES messages (room_id, id)
    ON DELETE CASCADE
);

CREATE INDEX room_pins_room_created_idx
  ON room_pins (room_id, created_at DESC, message_id);
CREATE INDEX room_pins_message_idx ON room_pins (message_id);
