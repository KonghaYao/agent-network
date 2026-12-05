-- 0011 Personal task hides: a per-user visibility overlay.
--
-- Hiding a Task only removes it from that user's own views. It never changes
-- the shared Task row, its revision, Activity or Delivery, and it never grants
-- access. The composite foreign key keeps a hide row inside the Task's project
-- so an unrelated project id cannot be smuggled in.

CREATE TABLE task_personal_hides (
  task_id uuid NOT NULL,
  project_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  hidden_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, user_id),
  CONSTRAINT task_personal_hides_task_project_fkey
    FOREIGN KEY (task_id, project_id) REFERENCES tasks (id, project_id)
);

CREATE INDEX task_personal_hides_user_idx
  ON task_personal_hides (user_id, hidden_at DESC);
