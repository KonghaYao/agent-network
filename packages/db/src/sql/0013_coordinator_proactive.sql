-- 0013 Coordinator event-driven proactive board triage.
--
-- Board writes already append project-stream events in the same transaction
-- (`board.task.*`, `board.todo.*`, `board.dependency.*`, `project.member.*`).
-- The Coordinator does not write a second event log: a per-binding cursor
-- reads that committed stream, deduplicates into a small queue, and coalesces
-- one window into one run. Queue rows only reference events; they never copy
-- task bodies or message bodies.

ALTER TABLE coordinator_bindings
  ADD COLUMN proactive_enabled boolean NOT NULL DEFAULT true;

-- Existing active bindings are backfilled by the column default. Their cursor
-- starts at deployment time so enabling this feature never replays history.
CREATE TABLE coordinator_proactive_cursors (
  binding_id uuid PRIMARY KEY REFERENCES coordinator_bindings(id) ON DELETE CASCADE,
  last_event_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE coordinator_proactive_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  binding_id uuid NOT NULL REFERENCES coordinator_bindings(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id),
  source_event_id uuid NOT NULL REFERENCES events(id),
  event_type text NOT NULL,
  entity_type text,
  entity_id uuid,
  actor_user_id uuid REFERENCES users(id),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Project scope: every event in one coalescing window shares this key.
  coalesce_key text NOT NULL,
  event_created_at timestamptz NOT NULL,
  enqueued_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  run_id uuid REFERENCES coordinator_runs(id),
  ignored_reason text,
  CONSTRAINT coordinator_proactive_events_type_length_check
    CHECK (char_length(event_type) BETWEEN 1 AND 100),
  CONSTRAINT coordinator_proactive_events_payload_object_check
    CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT coordinator_proactive_events_processed_shape_check
    CHECK (
      processed_at IS NOT NULL OR (run_id IS NULL AND ignored_reason IS NULL)
    ),
  CONSTRAINT coordinator_proactive_events_ignored_shape_check
    CHECK (ignored_reason IS NULL OR run_id IS NULL),
  CONSTRAINT coordinator_proactive_events_source_key
    UNIQUE (binding_id, source_event_id)
);

CREATE INDEX coordinator_proactive_events_pending_idx
  ON coordinator_proactive_events (binding_id, enqueued_at, id)
  WHERE processed_at IS NULL;

CREATE INDEX coordinator_proactive_events_project_idx
  ON coordinator_proactive_events (project_id, enqueued_at DESC);

-- A proactive run may only be created for an active binding and leaves the
-- same active-run slot used by message-triggered runs. The source kind is
-- extended in place so old rows remain valid.
ALTER TABLE coordinator_runs
  DROP CONSTRAINT coordinator_runs_source_kind_check;

ALTER TABLE coordinator_runs
  ADD CONSTRAINT coordinator_runs_source_kind_check
  CHECK (source_kind IN (
    'direct', 'group_invoke', 'group_mention', 'group_digest',
    'task_followup', 'retry', 'manual', 'proactive'
  ));

INSERT INTO coordinator_proactive_cursors (binding_id, last_event_at)
SELECT id, now()
FROM coordinator_bindings
WHERE status <> 'revoked'
ON CONFLICT (binding_id) DO NOTHING;
