-- 0005 Project rooms and Board: tasks, todos, dependencies and activity.
-- Board is the only task truth; activity is a projection of domain events and
-- never a second state store. File references stay uuids until migration 0002.

-- ---------------------------------------------------------------------------
-- Project rooms: a group room belongs to at most one project.
-- ---------------------------------------------------------------------------

CREATE TABLE project_rooms (
  project_id uuid NOT NULL REFERENCES projects(id),
  room_id uuid NOT NULL REFERENCES rooms(id),
  linked_by uuid NOT NULL REFERENCES users(id),
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, room_id),
  -- The primary key covers project_id; this makes room ownership single-valued.
  CONSTRAINT project_rooms_room_key UNIQUE (room_id)
);

CREATE INDEX project_rooms_project_linked_idx
  ON project_rooms (project_id, linked_at, room_id);

-- Only group rooms can back project discussions; direct rooms stay private.
CREATE FUNCTION project_rooms_group_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM webots.rooms
    WHERE id = NEW.room_id
      AND kind = 'group'
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'project room % must be an active group room', NEW.room_id
      USING ERRCODE = '23514', CONSTRAINT = 'project_rooms_group_required';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER project_rooms_group_only_guard
  BEFORE INSERT OR UPDATE ON project_rooms
  FOR EACH ROW EXECUTE FUNCTION project_rooms_group_only();

-- Linking a room never widens history: every current member must already be an
-- active project member. The same invariant is enforced when members are added
-- to a linked room or removed from the project.
CREATE FUNCTION project_room_members_subset() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM webots.room_memberships rm
    WHERE rm.room_id = NEW.room_id
      AND rm.left_at IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM webots.project_members pm
        WHERE pm.project_id = NEW.project_id
          AND pm.user_id = rm.user_id
          AND pm.removed_at IS NULL
      )
  ) THEN
    RAISE EXCEPTION 'room % has members outside project %', NEW.room_id, NEW.project_id
      USING ERRCODE = '23514', CONSTRAINT = 'project_room_members_not_subset';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER project_room_members_subset_guard
  AFTER INSERT ON project_rooms
  FOR EACH ROW EXECUTE FUNCTION project_room_members_subset();

CREATE FUNCTION room_membership_project_subset() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target_project_id uuid;
BEGIN
  IF NEW.left_at IS NOT NULL THEN
    RETURN NULL;
  END IF;

  SELECT project_id INTO target_project_id
  FROM webots.project_rooms
  WHERE room_id = NEW.room_id;

  IF target_project_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM webots.project_members pm
    WHERE pm.project_id = target_project_id
      AND pm.user_id = NEW.user_id
      AND pm.removed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'room % member % is not an active project member',
      NEW.room_id, NEW.user_id
      USING ERRCODE = '23514', CONSTRAINT = 'project_room_member_not_project_member';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER room_membership_project_subset_guard
  AFTER INSERT OR UPDATE OF room_id, user_id, left_at ON room_memberships
  FOR EACH ROW EXECUTE FUNCTION room_membership_project_subset();

-- Deferred so removal can revoke project-room memberships first in the same
-- transaction; raw removals that skip that step fail at commit.
CREATE FUNCTION project_member_leaves_rooms() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target_project_id uuid := OLD.project_id;
  target_user_id uuid := OLD.user_id;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.removed_at IS NULL OR OLD.removed_at IS NOT NULL) THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM webots.project_rooms pr
    JOIN webots.room_memberships rm
      ON rm.room_id = pr.room_id
     AND rm.user_id = target_user_id
     AND rm.left_at IS NULL
    WHERE pr.project_id = target_project_id
  ) THEN
    RAISE EXCEPTION 'project member % still belongs to a project room', target_user_id
      USING ERRCODE = '23514', CONSTRAINT = 'project_member_still_in_project_room';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER project_member_leaves_rooms_guard
  AFTER UPDATE OR DELETE ON project_members
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION project_member_leaves_rooms();

-- ---------------------------------------------------------------------------
-- Tasks: two visible levels (Task -> Todo), five shared states.
-- ---------------------------------------------------------------------------

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  title text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'pending',
  created_by uuid NOT NULL REFERENCES users(id),
  assignee_user_id uuid REFERENCES users(id),
  source_room_id uuid REFERENCES rooms(id),
  source_message_id uuid REFERENCES messages(id),
  result_summary text,
  -- FK arrives with the files migration; keeping the value now avoids a second
  -- update path once FileRef lands.
  result_file_ref_id uuid,
  blocked_reason text,
  closed_reason text,
  sort_key text NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  assignment_revision bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CONSTRAINT tasks_title_length_check
    CHECK (char_length(title) BETWEEN 1 AND 200),
  CONSTRAINT tasks_description_length_check
    CHECK (description IS NULL OR char_length(description) <= 20000),
  CONSTRAINT tasks_result_summary_length_check
    CHECK (result_summary IS NULL OR char_length(result_summary) <= 20000),
  CONSTRAINT tasks_status_check
    CHECK (status IN ('pending', 'running', 'blocked', 'done', 'closed')),
  CONSTRAINT tasks_sort_key_check
    CHECK (sort_key ~ '^[0-9]{1,20}$'),
  CONSTRAINT tasks_revision_check CHECK (revision > 0),
  CONSTRAINT tasks_assignment_revision_check CHECK (assignment_revision > 0),
  CONSTRAINT tasks_blocked_reason_check
    CHECK (status <> 'blocked' OR nullif(btrim(blocked_reason), '') IS NOT NULL),
  CONSTRAINT tasks_blocked_reason_clear_check
    CHECK (status = 'blocked' OR blocked_reason IS NULL),
  CONSTRAINT tasks_closed_reason_check
    CHECK (status <> 'closed' OR nullif(btrim(closed_reason), '') IS NOT NULL),
  CONSTRAINT tasks_closed_reason_clear_check
    CHECK (status = 'closed' OR closed_reason IS NULL),
  CONSTRAINT tasks_closed_at_check
    CHECK ((status IN ('done', 'closed')) = (closed_at IS NOT NULL)),
  CONSTRAINT tasks_source_message_room_check
    CHECK (source_message_id IS NULL OR source_room_id IS NOT NULL),
  -- Composite target for task_dependencies' same-project foreign keys.
  CONSTRAINT tasks_id_project_key UNIQUE (id, project_id),
  CONSTRAINT tasks_source_message_room_fkey
    FOREIGN KEY (source_room_id, source_message_id) REFERENCES messages (room_id, id)
);

CREATE INDEX tasks_project_status_sort_idx
  ON tasks (project_id, status, sort_key, id);
CREATE INDEX tasks_assignee_status_idx
  ON tasks (assignee_user_id, status, updated_at DESC);
CREATE INDEX tasks_source_room_idx ON tasks (source_room_id);
CREATE INDEX tasks_project_updated_idx
  ON tasks (project_id, updated_at DESC, id);

CREATE FUNCTION task_assignee_is_project_member() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.assignee_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM webots.project_members pm
    WHERE pm.project_id = NEW.project_id
      AND pm.user_id = NEW.assignee_user_id
      AND pm.removed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'assignee % is not an active project member', NEW.assignee_user_id
      USING ERRCODE = '23514', CONSTRAINT = 'task_assignee_project_member';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER task_assignee_project_member_guard
  BEFORE INSERT OR UPDATE OF assignee_user_id, project_id ON tasks
  FOR EACH ROW EXECUTE FUNCTION task_assignee_is_project_member();

CREATE FUNCTION task_source_room_is_project_room() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.source_room_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM webots.project_rooms pr
    WHERE pr.project_id = NEW.project_id
      AND pr.room_id = NEW.source_room_id
  ) THEN
    RAISE EXCEPTION 'source room % is not linked to project %',
      NEW.source_room_id, NEW.project_id
      USING ERRCODE = '23514', CONSTRAINT = 'task_source_room_not_in_project';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER task_source_room_project_guard
  BEFORE INSERT OR UPDATE OF source_room_id, source_message_id, project_id ON tasks
  FOR EACH ROW EXECUTE FUNCTION task_source_room_is_project_room();

-- ---------------------------------------------------------------------------
-- Todos: exactly one level below a task; no parent column exists.
-- ---------------------------------------------------------------------------

CREATE TABLE todos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  assignee_user_id uuid REFERENCES users(id),
  created_by uuid NOT NULL REFERENCES users(id),
  sort_key text NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  blocked_reason text,
  closed_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CONSTRAINT todos_title_length_check
    CHECK (char_length(title) BETWEEN 1 AND 200),
  CONSTRAINT todos_status_check
    CHECK (status IN ('pending', 'running', 'blocked', 'done', 'closed')),
  CONSTRAINT todos_sort_key_check
    CHECK (sort_key ~ '^[0-9]{1,20}$'),
  CONSTRAINT todos_revision_check CHECK (revision > 0),
  CONSTRAINT todos_blocked_reason_check
    CHECK (status <> 'blocked' OR nullif(btrim(blocked_reason), '') IS NOT NULL),
  CONSTRAINT todos_blocked_reason_clear_check
    CHECK (status = 'blocked' OR blocked_reason IS NULL),
  CONSTRAINT todos_closed_reason_check
    CHECK (status <> 'closed' OR nullif(btrim(closed_reason), '') IS NOT NULL),
  CONSTRAINT todos_closed_reason_clear_check
    CHECK (status = 'closed' OR closed_reason IS NULL),
  CONSTRAINT todos_closed_at_check
    CHECK ((status IN ('done', 'closed')) = (closed_at IS NOT NULL))
);

CREATE INDEX todos_task_sort_idx ON todos (task_id, sort_key, id);
CREATE INDEX todos_assignee_status_idx
  ON todos (assignee_user_id, status, updated_at DESC);

CREATE FUNCTION todo_assignee_is_project_member() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target_project_id uuid;
BEGIN
  SELECT project_id INTO target_project_id FROM webots.tasks WHERE id = NEW.task_id;
  IF target_project_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.assignee_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM webots.project_members pm
    WHERE pm.project_id = target_project_id
      AND pm.user_id = NEW.assignee_user_id
      AND pm.removed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'todo assignee % is not an active project member', NEW.assignee_user_id
      USING ERRCODE = '23514', CONSTRAINT = 'todo_assignee_project_member';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER todo_assignee_project_member_guard
  BEFORE INSERT OR UPDATE OF assignee_user_id, task_id ON todos
  FOR EACH ROW EXECUTE FUNCTION todo_assignee_is_project_member();

-- ---------------------------------------------------------------------------
-- Dependencies: same project, no self-link and no cycles.
-- ---------------------------------------------------------------------------

CREATE TABLE task_dependencies (
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  depends_on_task_id uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, depends_on_task_id),
  CONSTRAINT task_dependencies_not_self_check CHECK (task_id <> depends_on_task_id),
  CONSTRAINT task_dependencies_task_project_fkey
    FOREIGN KEY (task_id, project_id) REFERENCES tasks (id, project_id),
  CONSTRAINT task_dependencies_depends_project_fkey
    FOREIGN KEY (depends_on_task_id, project_id) REFERENCES tasks (id, project_id)
);

CREATE INDEX task_dependencies_depends_idx
  ON task_dependencies (depends_on_task_id);

CREATE FUNCTION task_dependency_no_cycle() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (
    WITH RECURSIVE chain(task_id) AS (
      SELECT NEW.depends_on_task_id
      UNION
      SELECT d.depends_on_task_id
      FROM webots.task_dependencies d
      JOIN chain c ON d.task_id = c.task_id
    )
    SELECT 1 FROM chain WHERE task_id = NEW.task_id
  ) THEN
    RAISE EXCEPTION 'dependency % -> % would create a cycle',
      NEW.task_id, NEW.depends_on_task_id
      USING ERRCODE = '23514', CONSTRAINT = 'task_dependencies_no_cycle';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER task_dependencies_no_cycle_guard
  AFTER INSERT ON task_dependencies
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION task_dependency_no_cycle();

-- ---------------------------------------------------------------------------
-- Activity: permission-filtered projection of domain events.
-- ---------------------------------------------------------------------------

CREATE TABLE activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_event_id uuid NOT NULL REFERENCES events(id),
  project_id uuid NOT NULL REFERENCES projects(id),
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  actor_user_id uuid REFERENCES users(id),
  action text NOT NULL,
  ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT activity_source_event_key UNIQUE (source_event_id),
  CONSTRAINT activity_action_length_check
    CHECK (char_length(action) BETWEEN 1 AND 100),
  CONSTRAINT activity_ref_object_check CHECK (jsonb_typeof(ref) = 'object')
);

CREATE INDEX activity_project_created_idx
  ON activity (project_id, created_at DESC, id DESC);
CREATE INDEX activity_task_created_idx
  ON activity (task_id, created_at DESC, id DESC);
