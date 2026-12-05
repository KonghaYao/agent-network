-- 0004 device connections, delivery connection binding and event read boundaries.
-- 0003 already created devices, bindings, pairing codes, deliveries, events,
-- outbox and cursors. This migration only adds the missing connection lifecycle
-- and the columns needed to invalidate stale sync/claim contexts.

-- ---------------------------------------------------------------------------
-- Connections: short-lived sessions for a device binding.
-- ---------------------------------------------------------------------------

CREATE TABLE connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  binding_id uuid NOT NULL REFERENCES device_bindings(id),
  device_id uuid NOT NULL REFERENCES devices(id),
  user_id uuid NOT NULL REFERENCES users(id),
  generation bigint NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_reason text,
  CONSTRAINT connections_generation_check CHECK (generation > 0),
  CONSTRAINT connections_closed_reason_length_check
    CHECK (closed_reason IS NULL OR char_length(closed_reason) <= 200),
  CONSTRAINT connections_binding_generation_key UNIQUE (binding_id, generation)
);

-- The composite FK makes device/user denormalization safe to query without a
-- second lookup when revoking a device.
CREATE UNIQUE INDEX device_bindings_identity_key
  ON device_bindings (id, device_id, user_id);

ALTER TABLE connections
  ADD CONSTRAINT connections_binding_identity_fkey
  FOREIGN KEY (binding_id, device_id, user_id)
  REFERENCES device_bindings (id, device_id, user_id);

CREATE INDEX connections_user_open_idx
  ON connections (user_id)
  WHERE closed_at IS NULL;
CREATE INDEX connections_heartbeat_idx
  ON connections (last_heartbeat_at)
  WHERE closed_at IS NULL;
CREATE INDEX connections_device_connected_idx
  ON connections (device_id, connected_at DESC);

-- ---------------------------------------------------------------------------
-- Delivery claims remember the connection, so closing one connection releases
-- only its own work while other devices of the same user keep running.
-- ---------------------------------------------------------------------------

ALTER TABLE deliveries
  ADD COLUMN claimed_by_connection_id uuid REFERENCES connections(id);
ALTER TABLE deliveries
  ADD CONSTRAINT deliveries_claimed_connection_shape_check
  CHECK (claimed_by_connection_id IS NULL OR claimed_by_device_id IS NOT NULL);

ALTER TABLE delivery_attempts
  ADD COLUMN connection_id uuid REFERENCES connections(id);

CREATE INDEX deliveries_claimed_device_idx
  ON deliveries (claimed_by_device_id)
  WHERE status = 'claimed';
CREATE INDEX deliveries_claimed_connection_idx
  ON deliveries (claimed_by_connection_id)
  WHERE status = 'claimed';

-- ---------------------------------------------------------------------------
-- Room event read boundary. readable_from_seq is a message sequence; event
-- stream_seq is a different sequence, so each membership records the first
-- room event it may read. Existing memberships default to 0 (no retroactive
-- narrowing); new memberships are written by the room service.
-- ---------------------------------------------------------------------------

ALTER TABLE room_memberships
  ADD COLUMN readable_from_event_seq bigint NOT NULL DEFAULT 0;
ALTER TABLE room_memberships
  ADD CONSTRAINT room_memberships_readable_from_event_seq_check
  CHECK (readable_from_event_seq >= 0);
