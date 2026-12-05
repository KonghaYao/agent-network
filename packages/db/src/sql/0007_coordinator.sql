-- 0007 Coordinator: per-project bindings, runs and watch cursors.
-- Coordinator state is additive: chat reuses direct rooms, work reuses Board and
-- Files, and events reuse events.on_behalf_of_user_id. No second message store.

-- ---------------------------------------------------------------------------
-- Bindings: one local Coordinator Agent per (project, requester).
-- ---------------------------------------------------------------------------

CREATE TABLE coordinator_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id uuid NOT NULL,
  requesting_user_id uuid NOT NULL REFERENCES users(id),
  coordinator_user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'active',
  direct_room_id uuid NOT NULL REFERENCES rooms(id),
  swarm_logical_id text NOT NULL,
  swarm_root_session_id text,
  swarm_model text NOT NULL,
  swarm_session_status text NOT NULL DEFAULT 'pending',
  swarm_session_generation integer NOT NULL DEFAULT 1,
  swarm_last_item_seq bigint NOT NULL DEFAULT 0,
  swarm_last_seen_at timestamptz,
  instructions_version text NOT NULL DEFAULT 'm4-02-v1',
  paused_at timestamptz,
  paused_reason text,
  revoked_at timestamptz,
  revoked_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT coordinator_bindings_project_org_fkey
    FOREIGN KEY (project_id, organization_id)
    REFERENCES projects(id, organization_id),
  CONSTRAINT coordinator_bindings_distinct_users_check
    CHECK (requesting_user_id <> coordinator_user_id),
  CONSTRAINT coordinator_bindings_status_check
    CHECK (status IN ('active', 'paused', 'revoked')),
  CONSTRAINT coordinator_bindings_paused_shape_check
    CHECK ((status = 'paused') = (paused_at IS NOT NULL)),
  CONSTRAINT coordinator_bindings_revoked_shape_check
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CONSTRAINT coordinator_bindings_session_status_check
    CHECK (swarm_session_status IN ('pending', 'active', 'unavailable')),
  CONSTRAINT coordinator_bindings_session_generation_check
    CHECK (swarm_session_generation >= 1),
  CONSTRAINT coordinator_bindings_last_item_seq_check
    CHECK (swarm_last_item_seq >= 0),
  CONSTRAINT coordinator_bindings_logical_id_format_check
    CHECK (swarm_logical_id ~ '^coordinator-[0-9a-f-]{36}$')
);

CREATE UNIQUE INDEX coordinator_bindings_logical_id_key
  ON coordinator_bindings (swarm_logical_id);
CREATE UNIQUE INDEX coordinator_bindings_direct_room_key
  ON coordinator_bindings (direct_room_id);
CREATE UNIQUE INDEX coordinator_bindings_active_requester_key
  ON coordinator_bindings (project_id, requesting_user_id)
  WHERE status <> 'revoked';
CREATE UNIQUE INDEX coordinator_bindings_active_coordinator_key
  ON coordinator_bindings (project_id, coordinator_user_id)
  WHERE status <> 'revoked';
CREATE INDEX coordinator_bindings_requester_status_idx
  ON coordinator_bindings (requesting_user_id, status, updated_at DESC);

-- Revocation is terminal. A replacement binding gets a new Agent and direct room
-- instead of reviving the old identity, so history never changes author.
CREATE FUNCTION coordinator_bindings_revoked_is_terminal() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.status = 'revoked' AND NEW.status <> 'revoked' THEN
    RAISE EXCEPTION 'revoked coordinator binding % cannot be reactivated', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'coordinator_bindings_revoked_terminal';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER coordinator_bindings_revoked_terminal_guard
  BEFORE UPDATE OF status ON coordinator_bindings
  FOR EACH ROW EXECUTE FUNCTION coordinator_bindings_revoked_is_terminal();

-- ---------------------------------------------------------------------------
-- Runs: one turn/input per row. A binding has at most one non-terminal run.
-- ---------------------------------------------------------------------------

CREATE TABLE coordinator_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  binding_id uuid NOT NULL REFERENCES coordinator_bindings(id),
  request_key text NOT NULL,
  request_hash text NOT NULL,
  source_kind text NOT NULL,
  source_room_id uuid REFERENCES rooms(id),
  source_message_id uuid,
  source_delivery_id uuid REFERENCES deliveries(id),
  trigger_delivery_attempt integer,
  trigger_delivery_claim_id uuid,
  retry_of_run_id uuid REFERENCES coordinator_runs(id),
  status text NOT NULL DEFAULT 'pending',
  swarm_logical_id text,
  swarm_turn_id text,
  swarm_input_id text,
  swarm_session_generation integer NOT NULL DEFAULT 1,
  last_item_seq bigint NOT NULL DEFAULT 0,
  last_event_at timestamptz,
  last_confirmed_event text,
  cancel_requested_at timestamptz,
  cancel_reason text,
  cancel_attempts integer NOT NULL DEFAULT 0,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  recovery jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text,
  error_class text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  CONSTRAINT coordinator_runs_request_key_length_check
    CHECK (char_length(request_key) BETWEEN 1 AND 200),
  CONSTRAINT coordinator_runs_request_hash_check
    CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT coordinator_runs_source_kind_check
    CHECK (source_kind IN (
      'direct', 'group_invoke', 'group_mention', 'group_digest',
      'task_followup', 'retry', 'manual'
    )),
  CONSTRAINT coordinator_runs_status_check
    CHECK (status IN (
      'pending', 'dispatching', 'running', 'waiting',
      'succeeded', 'failed', 'cancelled', 'unknown'
    )),
  CONSTRAINT coordinator_runs_source_message_room_check
    CHECK (source_message_id IS NULL OR source_room_id IS NOT NULL),
  CONSTRAINT coordinator_runs_last_item_seq_check
    CHECK (last_item_seq >= 0),
  CONSTRAINT coordinator_runs_cancel_attempts_check
    CHECK (cancel_attempts >= 0),
  CONSTRAINT coordinator_runs_result_object_check
    CHECK (jsonb_typeof(result) = 'object'),
  CONSTRAINT coordinator_runs_recovery_object_check
    CHECK (jsonb_typeof(recovery) = 'object'),
  CONSTRAINT coordinator_runs_terminal_time_check
    CHECK (
      (status IN ('succeeded', 'failed', 'cancelled')) = (completed_at IS NOT NULL)
    ),
  CONSTRAINT coordinator_runs_cancelled_time_check
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

CREATE UNIQUE INDEX coordinator_runs_request_key
  ON coordinator_runs (binding_id, request_key);
CREATE UNIQUE INDEX coordinator_runs_one_active_per_binding
  ON coordinator_runs (binding_id)
  WHERE status IN ('pending', 'dispatching', 'running', 'waiting', 'unknown');
CREATE UNIQUE INDEX coordinator_runs_swarm_turn_key
  ON coordinator_runs (binding_id, swarm_turn_id)
  WHERE swarm_turn_id IS NOT NULL;
CREATE INDEX coordinator_runs_binding_created_idx
  ON coordinator_runs (binding_id, created_at DESC, id DESC);
CREATE INDEX coordinator_runs_reconcile_idx
  ON coordinator_runs (status, updated_at)
  WHERE status IN ('pending', 'dispatching', 'running', 'waiting', 'unknown');
CREATE INDEX coordinator_runs_cancel_pending_idx
  ON coordinator_runs (cancel_requested_at)
  WHERE cancel_requested_at IS NOT NULL AND status IN ('dispatching', 'running', 'waiting', 'unknown');

-- ---------------------------------------------------------------------------
-- Watches: only project group rooms. Direct rooms stay private.
-- ---------------------------------------------------------------------------

CREATE TABLE coordinator_watches (
  binding_id uuid NOT NULL REFERENCES coordinator_bindings(id),
  room_id uuid NOT NULL REFERENCES rooms(id),
  mode text NOT NULL DEFAULT 'mentions',
  enabled boolean NOT NULL DEFAULT true,
  last_event_seq bigint NOT NULL DEFAULT 0,
  last_observed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (binding_id, room_id),
  CONSTRAINT coordinator_watches_mode_check
    CHECK (mode IN ('mentions', 'digest')),
  CONSTRAINT coordinator_watches_last_event_seq_check
    CHECK (last_event_seq >= 0)
);

CREATE INDEX coordinator_watches_enabled_idx
  ON coordinator_watches (enabled, last_observed_at)
  WHERE enabled;

CREATE FUNCTION coordinator_watches_scope() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target_binding webots.coordinator_bindings%ROWTYPE;
  target_room webots.rooms%ROWTYPE;
BEGIN
  SELECT * INTO target_binding
  FROM webots.coordinator_bindings
  WHERE id = NEW.binding_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'coordinator binding % does not exist', NEW.binding_id
      USING ERRCODE = '23514', CONSTRAINT = 'coordinator_watches_binding_required';
  END IF;

  SELECT * INTO target_room
  FROM webots.rooms
  WHERE id = NEW.room_id;

  IF NOT FOUND OR target_room.kind <> 'group' OR target_room.status <> 'active' THEN
    RAISE EXCEPTION 'watch room % must be an active group room', NEW.room_id
      USING ERRCODE = '23514', CONSTRAINT = 'coordinator_watches_group_room_required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM webots.project_rooms
    WHERE project_id = target_binding.project_id
      AND room_id = NEW.room_id
  ) THEN
    RAISE EXCEPTION 'watch room % is not linked to project %',
      NEW.room_id, target_binding.project_id
      USING ERRCODE = '23514', CONSTRAINT = 'coordinator_watches_project_room_required';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM webots.project_members
    WHERE project_id = target_binding.project_id
      AND user_id = target_binding.requesting_user_id
      AND removed_at IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM webots.project_members
    WHERE project_id = target_binding.project_id
      AND user_id = target_binding.coordinator_user_id
      AND removed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'both binding users must be active project members'
      USING ERRCODE = '23514', CONSTRAINT = 'coordinator_watches_project_member_required';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM webots.room_memberships
    WHERE room_id = NEW.room_id
      AND user_id = target_binding.requesting_user_id
      AND left_at IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM webots.room_memberships
    WHERE room_id = NEW.room_id
      AND user_id = target_binding.coordinator_user_id
      AND left_at IS NULL
  ) THEN
    RAISE EXCEPTION 'both binding users must be active room members'
      USING ERRCODE = '23514', CONSTRAINT = 'coordinator_watches_room_member_required';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER coordinator_watches_scope_guard
  BEFORE INSERT OR UPDATE OF binding_id, room_id ON coordinator_watches
  FOR EACH ROW EXECUTE FUNCTION coordinator_watches_scope();
