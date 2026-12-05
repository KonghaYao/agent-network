-- 0003 Network core: rooms, messages, deliveries, events and sync state.
-- 0002 is reserved for files; the runner applies pending files in name order.
-- Schema is resolved through the connection search_path (webots, public).

-- ---------------------------------------------------------------------------
-- Rooms and membership
-- ---------------------------------------------------------------------------

CREATE TABLE rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id text NOT NULL REFERENCES organizations(id),
  kind text NOT NULL,
  title text,
  created_by uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'active',
  head_seq bigint NOT NULL DEFAULT 0,
  membership_generation bigint NOT NULL DEFAULT 1,
  last_message_seq bigint NOT NULL DEFAULT 0,
  last_message_at timestamptz,
  direct_user_low uuid REFERENCES users(id),
  direct_user_high uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  dissolved_at timestamptz,
  CONSTRAINT rooms_kind_check CHECK (kind IN ('direct', 'group')),
  CONSTRAINT rooms_status_check CHECK (status IN ('active', 'dissolved')),
  CONSTRAINT rooms_title_length_check
    CHECK (title IS NULL OR char_length(title) BETWEEN 1 AND 200),
  CONSTRAINT rooms_head_seq_check CHECK (head_seq >= 0),
  CONSTRAINT rooms_membership_generation_check CHECK (membership_generation >= 1),
  CONSTRAINT rooms_last_message_seq_check
    CHECK (last_message_seq >= 0 AND last_message_seq <= head_seq),
  -- Direct rooms are a canonical unordered pair; group rooms carry no pair.
  CONSTRAINT rooms_direct_users_check CHECK (
    (
      kind = 'direct'
      AND direct_user_low IS NOT NULL
      AND direct_user_high IS NOT NULL
      AND direct_user_low < direct_user_high
    )
    OR (
      kind = 'group'
      AND direct_user_low IS NULL
      AND direct_user_high IS NULL
    )
  )
);

CREATE UNIQUE INDEX rooms_direct_pair_key
  ON rooms (organization_id, direct_user_low, direct_user_high)
  WHERE kind = 'direct';
CREATE INDEX rooms_organization_last_message_idx
  ON rooms (organization_id, last_message_at DESC NULLS LAST, id);
CREATE INDEX rooms_kind_status_idx ON rooms (kind, status);

CREATE TABLE room_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id),
  user_id uuid NOT NULL REFERENCES users(id),
  generation bigint NOT NULL,
  role text NOT NULL DEFAULT 'member',
  readable_from_seq bigint NOT NULL DEFAULT 0,
  policy_revision bigint NOT NULL DEFAULT 1,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  left_reason text,
  invited_by uuid REFERENCES users(id),
  CONSTRAINT room_memberships_generation_check CHECK (generation > 0),
  CONSTRAINT room_memberships_readable_from_check CHECK (readable_from_seq >= 0),
  CONSTRAINT room_memberships_policy_revision_check CHECK (policy_revision > 0),
  CONSTRAINT room_memberships_role_check CHECK (role IN ('owner', 'admin', 'member')),
  CONSTRAINT room_memberships_room_user_generation_key
    UNIQUE (room_id, user_id, generation)
);

CREATE UNIQUE INDEX room_memberships_active_member_key
  ON room_memberships (room_id, user_id)
  WHERE left_at IS NULL;
CREATE UNIQUE INDEX room_memberships_single_owner_key
  ON room_memberships (room_id)
  WHERE role = 'owner' AND left_at IS NULL;
CREATE INDEX room_memberships_user_active_idx
  ON room_memberships (user_id, left_at);
CREATE INDEX room_memberships_room_active_idx
  ON room_memberships (room_id, left_at);

-- Minimal invitation / join-request tables. Approval flows arrive with the
-- membership management milestone; the uniqueness rules are already fixed.
CREATE TABLE room_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id),
  inviter_user_id uuid NOT NULL REFERENCES users(id),
  invitee_user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL DEFAULT 'member',
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  responded_at timestamptz,
  CONSTRAINT room_invitations_distinct_users_check
    CHECK (inviter_user_id <> invitee_user_id),
  CONSTRAINT room_invitations_role_check CHECK (role IN ('owner', 'admin', 'member')),
  CONSTRAINT room_invitations_status_check
    CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired'))
);

CREATE UNIQUE INDEX room_invitations_pending_key
  ON room_invitations (room_id, invitee_user_id)
  WHERE status = 'pending';

CREATE TABLE room_join_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id),
  user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  responded_by uuid REFERENCES users(id),
  CONSTRAINT room_join_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired'))
);

CREATE UNIQUE INDEX room_join_requests_pending_key
  ON room_join_requests (room_id, user_id)
  WHERE status = 'pending';

-- Contacts and blocks never grant room/project/file access.
CREATE TABLE contact_links (
  owner_user_id uuid NOT NULL REFERENCES users(id),
  contact_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_user_id, contact_user_id),
  CONSTRAINT contact_links_distinct_users_check CHECK (owner_user_id <> contact_user_id)
);

CREATE INDEX contact_links_contact_user_id_idx
  ON contact_links (contact_user_id, created_at DESC);

CREATE TABLE contact_blocks (
  blocker_user_id uuid NOT NULL REFERENCES users(id),
  blocked_user_id uuid NOT NULL REFERENCES users(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_user_id, blocked_user_id),
  CONSTRAINT contact_blocks_distinct_users_check CHECK (blocker_user_id <> blocked_user_id)
);

CREATE INDEX contact_blocks_blocked_user_id_idx
  ON contact_blocks (blocked_user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Messages
-- ---------------------------------------------------------------------------

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id),
  sender_user_id uuid NOT NULL REFERENCES users(id),
  room_seq bigint NOT NULL,
  client_message_id text NOT NULL,
  -- Hash of the canonical payload: detects a reused client_message_id with
  -- different content without storing a second copy of the request.
  content_hash text NOT NULL,
  body text NOT NULL DEFAULT '',
  body_format text NOT NULL DEFAULT 'markdown',
  reply_to_message_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  recalled_at timestamptz,
  recalled_by uuid REFERENCES users(id),
  tombstone boolean NOT NULL DEFAULT false,
  CONSTRAINT messages_room_seq_check CHECK (room_seq > 0),
  CONSTRAINT messages_client_message_id_length_check
    CHECK (char_length(client_message_id) BETWEEN 1 AND 128),
  CONSTRAINT messages_content_hash_length_check
    CHECK (char_length(content_hash) = 64),
  CONSTRAINT messages_body_length_check CHECK (char_length(body) <= 20000),
  CONSTRAINT messages_body_format_check CHECK (body_format IN ('markdown', 'text')),
  CONSTRAINT messages_room_seq_key UNIQUE (room_id, room_seq),
  CONSTRAINT messages_client_message_key
    UNIQUE (room_id, sender_user_id, client_message_id),
  -- Redundant with the primary key but required as the composite FK target.
  CONSTRAINT messages_room_id_id_key UNIQUE (room_id, id),
  CONSTRAINT messages_reply_same_room_fkey
    FOREIGN KEY (room_id, reply_to_message_id) REFERENCES messages (room_id, id)
);

CREATE INDEX messages_sender_created_idx
  ON messages (sender_user_id, created_at DESC);

CREATE TABLE message_targets (
  message_id uuid NOT NULL REFERENCES messages(id),
  user_id uuid NOT NULL REFERENCES users(id),
  mention boolean NOT NULL DEFAULT false,
  invoke boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id),
  CONSTRAINT message_targets_action_check CHECK (mention OR invoke)
);

CREATE INDEX message_targets_user_created_idx
  ON message_targets (user_id, created_at DESC);

-- file_refs arrives with migration 0002 in M3. Until then only the shape and
-- ordinal uniqueness are enforced; the FK is added with the files migration.
CREATE TABLE message_attachments (
  message_id uuid NOT NULL REFERENCES messages(id),
  file_ref_id uuid NOT NULL,
  ordinal integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, file_ref_id),
  CONSTRAINT message_attachments_ordinal_check CHECK (ordinal >= 0),
  CONSTRAINT message_attachments_ordinal_key UNIQUE (message_id, ordinal)
);

CREATE TABLE read_positions (
  user_id uuid NOT NULL REFERENCES users(id),
  room_id uuid NOT NULL REFERENCES rooms(id),
  last_read_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, room_id),
  CONSTRAINT read_positions_last_read_seq_check CHECK (last_read_seq >= 0)
);

CREATE INDEX read_positions_room_id_idx ON read_positions (room_id);

-- ---------------------------------------------------------------------------
-- Devices (minimal for claim binding); connection tracking is a later step.
-- ---------------------------------------------------------------------------

CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id),
  name text NOT NULL,
  platform text,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id),
  CONSTRAINT devices_name_length_check CHECK (char_length(name) BETWEEN 1 AND 200),
  CONSTRAINT devices_status_check CHECK (status IN ('active', 'revoked'))
);

CREATE INDEX devices_owner_status_idx ON devices (owner_user_id, status);

CREATE TABLE device_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES devices(id),
  user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'active',
  connection_generation bigint NOT NULL DEFAULT 0,
  bound_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id),
  CONSTRAINT device_bindings_status_check CHECK (status IN ('active', 'revoked')),
  CONSTRAINT device_bindings_connection_generation_check
    CHECK (connection_generation >= 0)
);

CREATE UNIQUE INDEX device_bindings_active_key
  ON device_bindings (device_id, user_id)
  WHERE status = 'active';
CREATE INDEX device_bindings_user_status_idx ON device_bindings (user_id, status);

CREATE TABLE device_pairing_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Only a digest is stored; the plain code never reaches the database.
  code_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users(id),
  device_name text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT device_pairing_codes_device_name_length_check
    CHECK (char_length(device_name) BETWEEN 1 AND 200)
);

CREATE INDEX device_pairing_codes_expires_at_idx
  ON device_pairing_codes (expires_at);

-- ---------------------------------------------------------------------------
-- Deliveries
-- ---------------------------------------------------------------------------

CREATE TABLE deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid NOT NULL REFERENCES users(id),
  origin_kind text NOT NULL,
  origin_id uuid NOT NULL,
  origin_revision bigint NOT NULL DEFAULT 1,
  source_message_id uuid REFERENCES messages(id),
  room_id uuid REFERENCES rooms(id),
  -- message:<message_id>:<recipient> or task:<task_id>:<revision>:<recipient>
  dedupe_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempt integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  claim_id uuid,
  claimed_by_user_id uuid REFERENCES users(id),
  claimed_by_device_id uuid REFERENCES devices(id),
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  next_attempt_at timestamptz,
  last_error text,
  completed_at timestamptz,
  cancelled_at timestamptz,
  result_message_id uuid REFERENCES messages(id),
  recipient_room_membership_generation bigint,
  recipient_project_generation bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deliveries_dedupe_key UNIQUE (dedupe_key),
  CONSTRAINT deliveries_origin_kind_check
    CHECK (origin_kind IN ('message', 'task_assignment')),
  CONSTRAINT deliveries_status_check
    CHECK (status IN ('pending', 'claimed', 'completed', 'failed', 'cancelled')),
  CONSTRAINT deliveries_origin_revision_check CHECK (origin_revision >= 1),
  CONSTRAINT deliveries_attempt_check CHECK (attempt >= 0),
  CONSTRAINT deliveries_max_attempts_check CHECK (max_attempts > 0),
  CONSTRAINT deliveries_last_error_length_check
    CHECK (last_error IS NULL OR char_length(last_error) <= 1000),
  CONSTRAINT deliveries_claimed_by_recipient_check
    CHECK (claimed_by_user_id IS NULL OR claimed_by_user_id = recipient_user_id),
  CONSTRAINT deliveries_claimed_shape_check CHECK (
    status <> 'claimed'
    OR (claim_id IS NOT NULL AND claimed_at IS NOT NULL AND lease_expires_at IS NOT NULL)
  ),
  CONSTRAINT deliveries_message_origin_check CHECK (
    origin_kind <> 'message'
    OR (
      source_message_id IS NOT NULL
      AND room_id IS NOT NULL
      AND recipient_room_membership_generation IS NOT NULL
    )
  ),
  CONSTRAINT deliveries_task_origin_check CHECK (
    origin_kind <> 'task_assignment' OR recipient_project_generation IS NOT NULL
  )
);

CREATE INDEX deliveries_recipient_status_idx
  ON deliveries (recipient_user_id, status, created_at DESC);
CREATE INDEX deliveries_claimed_lease_idx
  ON deliveries (lease_expires_at)
  WHERE status = 'claimed';
CREATE INDEX deliveries_room_status_idx ON deliveries (room_id, status);

CREATE TABLE delivery_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES deliveries(id),
  attempt integer NOT NULL,
  claim_id uuid NOT NULL,
  claimed_by_user_id uuid NOT NULL REFERENCES users(id),
  device_id uuid REFERENCES devices(id),
  claimed_at timestamptz NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  reported_at timestamptz,
  finished_at timestamptz,
  outcome text,
  report text,
  result_ref jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT delivery_attempts_attempt_check CHECK (attempt > 0),
  CONSTRAINT delivery_attempts_outcome_check
    CHECK (outcome IS NULL OR outcome IN ('completed', 'failed', 'released', 'cancelled')),
  CONSTRAINT delivery_attempts_report_length_check
    CHECK (report IS NULL OR char_length(report) <= 1000),
  CONSTRAINT delivery_attempts_result_ref_object_check
    CHECK (result_ref IS NULL OR jsonb_typeof(result_ref) = 'object'),
  CONSTRAINT delivery_attempts_delivery_attempt_key UNIQUE (delivery_id, attempt),
  CONSTRAINT delivery_attempts_claim_id_key UNIQUE (claim_id)
);

CREATE INDEX delivery_attempts_delivery_claimed_idx
  ON delivery_attempts (delivery_id, claimed_at DESC);

-- ---------------------------------------------------------------------------
-- Events, outbox, cursors and inbox counters
-- ---------------------------------------------------------------------------

CREATE TABLE event_streams (
  stream_key text PRIMARY KEY,
  head_seq bigint NOT NULL DEFAULT 0,
  CONSTRAINT event_streams_head_seq_check CHECK (head_seq >= 0)
);

CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stream_key text NOT NULL REFERENCES event_streams(stream_key),
  stream_seq bigint NOT NULL,
  type text NOT NULL,
  actor_user_id uuid REFERENCES users(id),
  on_behalf_of_user_id uuid REFERENCES users(id),
  entity_type text,
  entity_id uuid,
  -- References and state only; message bodies never enter the event log.
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT events_stream_seq_check CHECK (stream_seq > 0),
  CONSTRAINT events_type_length_check CHECK (char_length(type) BETWEEN 1 AND 100),
  CONSTRAINT events_payload_object_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT events_stream_seq_key UNIQUE (stream_key, stream_seq)
);

CREATE INDEX events_entity_idx ON events (entity_type, entity_id);
CREATE INDEX events_created_at_idx ON events (created_at);

CREATE TABLE outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE REFERENCES events(id),
  available_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  published_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outbox_attempts_check CHECK (attempts >= 0)
);

CREATE INDEX outbox_pending_idx
  ON outbox (available_at)
  WHERE published_at IS NULL;
CREATE INDEX outbox_locked_until_idx ON outbox (locked_until);

CREATE TABLE cursors (
  device_binding_id uuid NOT NULL REFERENCES device_bindings(id),
  stream_key text NOT NULL,
  last_seq bigint NOT NULL DEFAULT 0,
  context_hash text NOT NULL,
  membership_generation bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_binding_id, stream_key),
  CONSTRAINT cursors_last_seq_check CHECK (last_seq >= 0),
  CONSTRAINT cursors_membership_generation_check CHECK (membership_generation >= 0)
);

CREATE INDEX cursors_stream_key_idx ON cursors (stream_key);

CREATE TABLE inbox_state (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  pending_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inbox_state_pending_count_check CHECK (pending_count >= 0)
);
