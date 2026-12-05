-- 0002 Files: project libraries, pinned version references and explicit shares.
-- ACD owns bytes, versions, search and grants. This schema records only the
-- WeBots-side space mapping, the fixed (space,file,version) delivery reference
-- and share audit rows.

CREATE TABLE file_spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id uuid,
  purpose text NOT NULL,
  acd_space_id text,
  template text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'provisioning',
  -- The caller-supplied idempotency key is reused verbatim on every retry, so
  -- a lost ACD response cannot create a second space.
  request_key text NOT NULL,
  last_error text,
  ready_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT file_spaces_purpose_check
    CHECK (purpose IN ('library', 'workspace')),
  CONSTRAINT file_spaces_status_check
    CHECK (status IN ('provisioning', 'ready', 'error')),
  CONSTRAINT file_spaces_project_purpose_check
    CHECK ((purpose = 'library') = (project_id IS NOT NULL)),
  CONSTRAINT file_spaces_project_org_fkey
    FOREIGN KEY (project_id, organization_id) REFERENCES projects (id, organization_id),
  CONSTRAINT file_spaces_request_key_check
    CHECK (char_length(request_key) BETWEEN 1 AND 200),
  CONSTRAINT file_spaces_acd_space_id_check
    CHECK (
      acd_space_id IS NULL
      OR (
        char_length(acd_space_id) BETWEEN 1 AND 200
        AND acd_space_id !~ '[[:space:][:cntrl:]]'
      )
    ),
  -- ready is an externally visible claim; it is impossible without a real ACD
  -- space id and the timestamp at which authorization completed.
  CONSTRAINT file_spaces_ready_state_check
    CHECK (status <> 'ready' OR (acd_space_id IS NOT NULL AND ready_at IS NOT NULL)),
  CONSTRAINT file_spaces_error_state_check
    CHECK (status <> 'error' OR last_error IS NOT NULL),
  CONSTRAINT file_spaces_template_check
    CHECK (purpose <> 'library' OR cardinality(template) > 0)
);

CREATE UNIQUE INDEX file_spaces_project_library_key
  ON file_spaces (project_id)
  WHERE purpose = 'library';
CREATE UNIQUE INDEX file_spaces_organization_workspace_key
  ON file_spaces (organization_id)
  WHERE purpose = 'workspace';
CREATE UNIQUE INDEX file_spaces_acd_space_key
  ON file_spaces (acd_space_id)
  WHERE acd_space_id IS NOT NULL;
CREATE UNIQUE INDEX file_spaces_request_key_key ON file_spaces (request_key);
CREATE INDEX file_spaces_organization_created_idx
  ON file_spaces (organization_id, created_at DESC);

-- A file_ref pins one immutable ACD version. It is the durable delivery
-- reference used by messages and Board results; it never stores bytes.
CREATE TABLE file_refs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES file_spaces (id),
  acd_file_id text NOT NULL,
  acd_version_id text NOT NULL,
  path text NOT NULL,
  name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  author_user_id uuid NOT NULL REFERENCES users (id),
  version_seq bigint NOT NULL,
  sha256 text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_file_ref_id uuid REFERENCES file_refs (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT file_refs_version_key
    UNIQUE (space_id, acd_file_id, acd_version_id),
  CONSTRAINT file_refs_size_check CHECK (size_bytes >= 0),
  CONSTRAINT file_refs_version_seq_check CHECK (version_seq >= 1),
  CONSTRAINT file_refs_path_check
    CHECK (path LIKE '/%' AND path <> '/' AND char_length(path) <= 1800),
  CONSTRAINT file_refs_name_check CHECK (char_length(name) BETWEEN 1 AND 512),
  CONSTRAINT file_refs_ids_check
    CHECK (
      char_length(acd_file_id) BETWEEN 1 AND 200
      AND char_length(acd_version_id) BETWEEN 1 AND 200
    ),
  CONSTRAINT file_refs_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT file_refs_metadata_object_check
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX file_refs_space_created_idx ON file_refs (space_id, created_at DESC);
CREATE INDEX file_refs_author_idx ON file_refs (author_user_id);
CREATE INDEX file_refs_source_idx
  ON file_refs (source_file_ref_id)
  WHERE source_file_ref_id IS NOT NULL;

-- ACD keeps the share token and enforces expiry/revocation. WeBots records the
-- audit row and the fixed version the link was issued for.
CREATE TABLE file_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES file_spaces (id),
  file_ref_id uuid NOT NULL REFERENCES file_refs (id),
  acd_file_id text NOT NULL,
  acd_version_id text NOT NULL,
  acd_share_id text NOT NULL,
  scope text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT file_shares_acd_share_key UNIQUE (acd_share_id),
  CONSTRAINT file_shares_scope_check CHECK (char_length(scope) BETWEEN 1 AND 64),
  CONSTRAINT file_shares_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX file_shares_file_ref_idx ON file_shares (file_ref_id, revoked_at);
CREATE INDEX file_shares_space_created_idx ON file_shares (space_id, created_at DESC);
