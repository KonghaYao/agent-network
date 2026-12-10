-- 0018 隐藏会议房间、归档纪要及主群通知。
ALTER TABLE rooms DROP CONSTRAINT rooms_kind_check;
ALTER TABLE rooms ADD CONSTRAINT rooms_kind_check CHECK (kind IN ('direct', 'group', 'meeting'));
ALTER TABLE rooms DROP CONSTRAINT rooms_direct_users_check;
ALTER TABLE rooms ADD CONSTRAINT rooms_direct_users_check CHECK (
  (kind = 'direct' AND direct_user_low IS NOT NULL AND direct_user_high IS NOT NULL
    AND direct_user_low < direct_user_high)
  OR (kind IN ('group', 'meeting') AND direct_user_low IS NULL AND direct_user_high IS NULL)
);

CREATE TABLE meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id text NOT NULL REFERENCES organizations(id),
  parent_room_id uuid NOT NULL,
  room_id uuid NOT NULL UNIQUE,
  project_id uuid,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  ended_by_user_id uuid REFERENCES users(id),
  end_reason text CHECK (end_reason IN ('manual', 'idle_timeout', 'max_duration', 'parent_dissolved')),
  summary_status text NOT NULL DEFAULT 'pending'
    CHECK (summary_status IN ('pending', 'generating', 'ready', 'failed')),
  summary_storage text CHECK (summary_storage IN ('inline', 'library')),
  summary_markdown text CHECK (char_length(summary_markdown) <= 20000),
  summary_file_ref_id uuid REFERENCES file_refs(id),
  summary_file_path text,
  summary_run_id uuid REFERENCES coordinator_runs(id),
  summary_attempts integer NOT NULL DEFAULT 0 CHECK (summary_attempts >= 0),
  summary_coordinator_attempts integer NOT NULL DEFAULT 0 CHECK (summary_coordinator_attempts >= 0),
  summary_next_attempt_at timestamptz,
  summary_lease_expires_at timestamptz,
  summary_deadline_at timestamptz,
  summary_error_code text,
  summary_error_message text CHECK (char_length(summary_error_message) <= 1000),
  summary_ready_at timestamptz,
  notify_on_ready boolean NOT NULL DEFAULT true,
  notification_message_id uuid REFERENCES messages(id),
  notification_error text CHECK (char_length(notification_error) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meetings_parent_id_key UNIQUE (parent_room_id, id),
  CONSTRAINT meetings_parent_org_fkey FOREIGN KEY (parent_room_id, organization_id)
    REFERENCES rooms(id, organization_id),
  CONSTRAINT meetings_room_org_fkey FOREIGN KEY (room_id, organization_id)
    REFERENCES rooms(id, organization_id),
  CONSTRAINT meetings_project_org_fkey FOREIGN KEY (project_id, organization_id)
    REFERENCES projects(id, organization_id),
  CONSTRAINT meetings_archive_shape_check CHECK ((status = 'archived') = (ended_at IS NOT NULL)),
  CONSTRAINT meetings_archived_reason_check CHECK (status = 'active' OR end_reason IS NOT NULL),
  CONSTRAINT meetings_summary_ready_check CHECK (summary_status <> 'ready' OR summary_storage IS NOT NULL),
  CONSTRAINT meetings_summary_library_check CHECK (summary_storage <> 'library' OR summary_file_ref_id IS NOT NULL)
);
CREATE INDEX meetings_parent_status_started_idx ON meetings(parent_room_id, status, started_at DESC, id DESC);
CREATE INDEX meetings_summary_pending_idx ON meetings(summary_next_attempt_at)
  WHERE status = 'archived' AND summary_status IN ('pending', 'failed');
CREATE INDEX meetings_summary_lease_idx ON meetings(summary_lease_expires_at)
  WHERE summary_status = 'generating';

ALTER TABLE messages ADD COLUMN system_kind text, ADD COLUMN meeting_id uuid;
ALTER TABLE messages ADD CONSTRAINT messages_system_kind_check
  CHECK (system_kind IS NULL OR system_kind IN ('meeting_summary')) NOT VALID;
-- IS NOT DISTINCT FROM 避免 SQL NULL 令无 system_kind 的 meeting_id 绕过检查。
ALTER TABLE messages ADD CONSTRAINT messages_meeting_shape_check
  CHECK ((system_kind IS NOT DISTINCT FROM 'meeting_summary') = (meeting_id IS NOT NULL)) NOT VALID;
ALTER TABLE messages ADD CONSTRAINT messages_meeting_parent_fkey
  FOREIGN KEY (room_id, meeting_id) REFERENCES meetings(parent_room_id, id) NOT VALID;
ALTER TABLE messages VALIDATE CONSTRAINT messages_system_kind_check;
ALTER TABLE messages VALIDATE CONSTRAINT messages_meeting_shape_check;
ALTER TABLE messages VALIDATE CONSTRAINT messages_meeting_parent_fkey;
CREATE UNIQUE INDEX messages_meeting_summary_key ON messages(meeting_id) WHERE meeting_id IS NOT NULL;

ALTER TABLE coordinator_runs ADD COLUMN source_meeting_id uuid REFERENCES meetings(id);
ALTER TABLE coordinator_runs DROP CONSTRAINT coordinator_runs_source_kind_check;
ALTER TABLE coordinator_runs ADD CONSTRAINT coordinator_runs_source_kind_check CHECK (source_kind IN (
  'direct', 'group_invoke', 'group_mention', 'group_digest', 'task_followup', 'retry', 'manual', 'proactive', 'meeting_summary'
));
ALTER TABLE coordinator_runs ADD CONSTRAINT coordinator_runs_source_meeting_check
  CHECK (source_kind <> 'meeting_summary' OR source_meeting_id IS NOT NULL);
CREATE INDEX coordinator_runs_source_meeting_idx ON coordinator_runs(source_meeting_id) WHERE source_meeting_id IS NOT NULL;
