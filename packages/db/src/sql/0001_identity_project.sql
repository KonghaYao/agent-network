-- 0001 identity, organizations, projects, sessions and idempotency.
-- The runner executes this file inside one transaction and records its checksum.
-- Schema is resolved through the connection's search_path (webots, public).

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE organizations (
  id text PRIMARY KEY,
  name text NOT NULL,
  status text NOT NULL,
  synced_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organizations_id_format_check
    CHECK (char_length(id) BETWEEN 1 AND 256 AND id !~ '[[:cntrl:]]'),
  CONSTRAINT organizations_status_check
    CHECK (status IN ('active', 'suspended', 'archived'))
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  display_name text NOT NULL,
  avatar_url text,
  status text NOT NULL,
  default_organization_id text REFERENCES organizations(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  archived_at timestamptz,
  CONSTRAINT users_kind_check CHECK (kind IN ('human', 'agent')),
  CONSTRAINT users_status_check CHECK (status IN ('active', 'disabled', 'archived')),
  CONSTRAINT users_display_name_length_check
    CHECK (char_length(display_name) BETWEEN 1 AND 200)
);

CREATE INDEX users_kind_status_idx ON users (kind, status);
CREATE INDEX users_default_organization_id_idx ON users (default_organization_id);

-- One active external identity maps to exactly one local user. Revocation keeps
-- history; a later binding is a new row.
CREATE TABLE identity_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  issuer text NOT NULL,
  subject text NOT NULL,
  binding_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id),
  CONSTRAINT identity_bindings_binding_type_check
    CHECK (binding_type IN ('oidc_user', 'm2m_app'))
);

CREATE UNIQUE INDEX identity_bindings_active_identity_key
  ON identity_bindings (issuer, subject)
  WHERE revoked_at IS NULL;
CREATE INDEX identity_bindings_user_id_revoked_at_idx
  ON identity_bindings (user_id, revoked_at);

CREATE TABLE agent_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  runtime_kind text NOT NULL DEFAULT 'external',
  runtime_ref text,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_profiles_capabilities_object_check
    CHECK (jsonb_typeof(capabilities) = 'object')
);

CREATE TABLE agent_managements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_user_id uuid NOT NULL REFERENCES users(id),
  manager_user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL,
  status text NOT NULL,
  granted_by uuid NOT NULL REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id),
  CONSTRAINT agent_managements_distinct_users_check
    CHECK (agent_user_id <> manager_user_id),
  CONSTRAINT agent_managements_role_check
    CHECK (role IN ('owner', 'manager')),
  CONSTRAINT agent_managements_status_check
    CHECK (status IN ('active', 'revoked'))
);

CREATE UNIQUE INDEX agent_managements_active_owner_key
  ON agent_managements (agent_user_id)
  WHERE role = 'owner' AND status = 'active';
CREATE UNIQUE INDEX agent_managements_active_relation_key
  ON agent_managements (agent_user_id, manager_user_id, role)
  WHERE status = 'active';
CREATE INDEX agent_managements_manager_status_idx
  ON agent_managements (manager_user_id, status);

CREATE TABLE web_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  active_organization_id text REFERENCES organizations(id),
  refresh_token_enc bytea NOT NULL,
  refresh_token_expires_at timestamptz,
  key_version smallint NOT NULL DEFAULT 1,
  scopes text[] NOT NULL DEFAULT '{}',
  scope_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  user_agent_hash text,
  ip_hash text,
  CONSTRAINT web_sessions_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX web_sessions_user_id_revoked_at_idx
  ON web_sessions (user_id, revoked_at);
CREATE INDEX web_sessions_expires_at_idx ON web_sessions (expires_at);

CREATE TABLE organization_members (
  organization_id text NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id),
  roles text[] NOT NULL DEFAULT '{}',
  status text NOT NULL,
  synced_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (organization_id, user_id),
  CONSTRAINT organization_members_status_check
    CHECK (status IN ('active', 'revoked'))
);

CREATE INDEX organization_members_user_id_status_idx
  ON organization_members (user_id, status);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id text NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  description text,
  status text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  membership_generation bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT projects_id_organization_id_key UNIQUE (id, organization_id),
  CONSTRAINT projects_name_length_check
    CHECK (char_length(name) BETWEEN 1 AND 200),
  CONSTRAINT projects_status_check CHECK (status IN ('active', 'archived')),
  CONSTRAINT projects_membership_generation_check
    CHECK (membership_generation >= 0)
);

CREATE INDEX projects_organization_id_updated_at_idx
  ON projects (organization_id, updated_at DESC);

CREATE TABLE project_members (
  project_id uuid NOT NULL REFERENCES projects(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  invited_by uuid REFERENCES users(id),
  PRIMARY KEY (project_id, user_id),
  CONSTRAINT project_members_role_check
    CHECK (role IN ('owner', 'admin', 'member', 'viewer'))
);

CREATE INDEX project_members_user_id_removed_at_idx
  ON project_members (user_id, removed_at);

-- A project must keep at least one active owner. Deferred constraint triggers
-- allow create-project and owner transfer within one transaction.
CREATE FUNCTION project_require_owner() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target_project_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'projects' THEN
    target_project_id := NEW.id;
  ELSE
    target_project_id := OLD.project_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM webots.project_members
    WHERE project_id = target_project_id
      AND role = 'owner'
      AND removed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'project % must keep at least one active owner', target_project_id
      USING ERRCODE = '23514', CONSTRAINT = 'project_at_least_one_owner';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER projects_require_owner
  AFTER INSERT ON projects
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION project_require_owner();

CREATE CONSTRAINT TRIGGER project_members_require_owner
  AFTER UPDATE OR DELETE ON project_members
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION project_require_owner();

CREATE TABLE project_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  inviter_user_id uuid NOT NULL REFERENCES users(id),
  invitee_user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  responded_at timestamptz,
  CONSTRAINT project_invitations_distinct_users_check
    CHECK (inviter_user_id <> invitee_user_id),
  CONSTRAINT project_invitations_role_check
    CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  CONSTRAINT project_invitations_status_check
    CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired'))
);

CREATE UNIQUE INDEX project_invitations_pending_key
  ON project_invitations (project_id, invitee_user_id)
  WHERE status = 'pending';

CREATE TABLE idempotency_keys (
  organization_id text NOT NULL DEFAULT '',
  user_id uuid NOT NULL REFERENCES users(id),
  operation text NOT NULL,
  request_id text NOT NULL,
  request_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  PRIMARY KEY (organization_id, user_id, operation, request_id),
  CONSTRAINT idempotency_keys_result_object_check
    CHECK (jsonb_typeof(result) = 'object')
);

CREATE INDEX idempotency_keys_expires_at_idx ON idempotency_keys (expires_at);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id text,
  actor_user_id uuid,
  on_behalf_of_user_id uuid,
  device_id uuid,
  action text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  result text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_log_result_check
    CHECK (result IN ('success', 'denied', 'failed')),
  CONSTRAINT audit_log_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX audit_log_organization_id_created_at_idx
  ON audit_log (organization_id, created_at DESC);
CREATE INDEX audit_log_actor_user_id_created_at_idx
  ON audit_log (actor_user_id, created_at DESC);
CREATE INDEX audit_log_object_idx ON audit_log (object_type, object_id);

CREATE FUNCTION audit_log_reject_mutation() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only'
    USING ERRCODE = '42501', CONSTRAINT = 'audit_log_append_only';
  RETURN NULL;
END;
$$;

CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_reject_mutation();
