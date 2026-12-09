-- 0017 Attachment upload ledger and orphan cleanup.
--
-- The composer uploads an ACD version before the message exists. A cancel, a
-- failed send, or an edited draft can therefore leave a version that no
-- `file_refs` row ever references. This ledger is written at upload time and
-- claimed in the same transaction as the message, so the cleanup sweep and a
-- concurrent send have one atomic handshake:
--
--   uploaded -> deleting -> deleted
--            \-> claimed (a message transaction owns the version)
--
-- `deleting` is a short lease. A sweep that crashes after claiming the row is
-- picked up again after `attachmentCleanupLeaseMs`; ACD's soft-delete makes a
-- repeated delete converge on `not_found`.

CREATE TABLE attachment_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES file_spaces (id),
  room_id uuid NOT NULL REFERENCES rooms (id),
  uploader_user_id uuid NOT NULL REFERENCES users (id),
  acd_file_id text NOT NULL,
  acd_version_id text NOT NULL,
  -- File revision observed after upload; refreshed by the sweep before delete.
  acd_revision bigint,
  path text NOT NULL,
  attachment_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  version_seq bigint NOT NULL,
  sha256 text NOT NULL,
  request_id text NOT NULL,
  -- uploaded: no message owns it yet; claimed: a message committed;
  -- deleting: sweep lease; deleted: ACD soft-delete confirmed;
  -- skipped: intentionally retained (referenced/newer head/other owner).
  status text NOT NULL DEFAULT 'uploaded',
  message_id uuid REFERENCES messages (id),
  cleanup_attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  last_error text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attachment_uploads_status_check
    CHECK (status IN ('uploaded', 'claimed', 'deleting', 'deleted', 'skipped')),
  CONSTRAINT attachment_uploads_version_key
    UNIQUE (space_id, acd_file_id, acd_version_id),
  CONSTRAINT attachment_uploads_ids_check
    CHECK (
      char_length(acd_file_id) BETWEEN 1 AND 200
      AND char_length(acd_version_id) BETWEEN 1 AND 200
    ),
  CONSTRAINT attachment_uploads_size_check CHECK (size_bytes >= 0),
  CONSTRAINT attachment_uploads_version_seq_check CHECK (version_seq >= 1),
  CONSTRAINT attachment_uploads_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT attachment_uploads_path_check
    CHECK (path LIKE '/%' AND path <> '/' AND char_length(path) <= 1800),
  CONSTRAINT attachment_uploads_name_check CHECK (char_length(attachment_name) BETWEEN 1 AND 512),
  CONSTRAINT attachment_uploads_attempts_check CHECK (cleanup_attempts >= 0),
  CONSTRAINT attachment_uploads_last_error_check
    CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  CONSTRAINT attachment_uploads_deleted_state_check
    CHECK (status <> 'deleted' OR deleted_at IS NOT NULL)
);

CREATE INDEX attachment_uploads_cleanup_idx
  ON attachment_uploads (status, created_at)
  WHERE status IN ('uploaded', 'deleting');
CREATE INDEX attachment_uploads_room_created_idx
  ON attachment_uploads (room_id, created_at DESC);
CREATE INDEX attachment_uploads_uploader_idx
  ON attachment_uploads (uploader_user_id, created_at DESC);

-- The orphan check asks whether any ref (message or library) pins this ACD
-- file. Version lookups are already covered by file_refs_version_key.
CREATE INDEX file_refs_acd_file_idx ON file_refs (acd_file_id);
