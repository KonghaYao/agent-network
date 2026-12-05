-- 0008 Agent management: claim codes, ownership transfer and profile lifecycle.
--
-- A claim code is a one-time secret: only its SHA-256 digest is stored, the
-- plaintext exists solely in the create response. Transfers are two-sided and
-- keep every user row so historical message/task/file authors never change.
-- Nothing here cascades from users; deleting an author or owner must fail and
-- be handled by an explicit archival flow instead.
--
-- Schema is resolved through the connection's search_path (webots, public).

-- ---------------------------------------------------------------------------
-- Claim codes: one active code per Agent, consumed exactly once.
-- ---------------------------------------------------------------------------

CREATE TABLE agent_claim_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_user_id uuid NOT NULL REFERENCES users(id),
  code_hash text NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'active',
  single_use boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  request_key text NOT NULL,
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_claim_codes_hash_check
    CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT agent_claim_codes_status_check
    CHECK (status IN ('active', 'used', 'revoked', 'expired')),
  CONSTRAINT agent_claim_codes_single_use_check CHECK (single_use),
  CONSTRAINT agent_claim_codes_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT agent_claim_codes_used_shape_check
    CHECK ((status = 'used') = (used_at IS NOT NULL)),
  CONSTRAINT agent_claim_codes_revoked_shape_check
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CONSTRAINT agent_claim_codes_request_key_length_check
    CHECK (char_length(request_key) BETWEEN 1 AND 200),
  CONSTRAINT agent_claim_codes_request_hash_check
    CHECK (request_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX agent_claim_codes_code_hash_key
  ON agent_claim_codes (code_hash);
CREATE UNIQUE INDEX agent_claim_codes_request_key
  ON agent_claim_codes (created_by_user_id, request_key);
-- Expired codes stay visible for audit; the service moves them to
-- status='expired' before issuing a replacement.
CREATE UNIQUE INDEX agent_claim_codes_active_agent_key
  ON agent_claim_codes (agent_user_id)
  WHERE status = 'active';
CREATE INDEX agent_claim_codes_agent_status_idx
  ON agent_claim_codes (agent_user_id, status, created_at DESC);
CREATE INDEX agent_claim_codes_expires_at_idx
  ON agent_claim_codes (expires_at);

CREATE FUNCTION agent_claim_codes_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Used/revoked codes are audit records. A concurrent second redemption
    -- updates the same row, then hits this guard after the first commit.
    IF OLD.used_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'claim code % is already terminal', OLD.id
        USING ERRCODE = '23514', CONSTRAINT = 'agent_claim_codes_terminal';
    END IF;
    IF NEW.code_hash IS DISTINCT FROM OLD.code_hash
      OR NEW.agent_user_id IS DISTINCT FROM OLD.agent_user_id
      OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
      OR NEW.request_key IS DISTINCT FROM OLD.request_key
      OR NEW.request_hash IS DISTINCT FROM OLD.request_hash THEN
      RAISE EXCEPTION 'claim code % identity is immutable', OLD.id
        USING ERRCODE = '23514', CONSTRAINT = 'agent_claim_codes_immutable';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM webots.users
    WHERE id = NEW.agent_user_id
      AND kind = 'agent'
  ) THEN
    RAISE EXCEPTION 'claim code target % must be an agent', NEW.agent_user_id
      USING ERRCODE = '23514', CONSTRAINT = 'agent_claim_codes_agent_only';
  END IF;

  -- A code may expire naturally after insertion; it must never be inserted or
  -- reactivated as an already-expired active code.
  IF NEW.status = 'active' AND NEW.expires_at <= now() THEN
    RAISE EXCEPTION 'claim code % is already expired', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'agent_claim_codes_expired';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER agent_claim_codes_guard
  BEFORE INSERT OR UPDATE ON agent_claim_codes
  FOR EACH ROW EXECUTE FUNCTION agent_claim_codes_guard();

-- ---------------------------------------------------------------------------
-- Ownership transfers: pending -> accepted/rejected/cancelled/expired.
-- Acceptance needs confirmations from both the old and the new owner.
-- ---------------------------------------------------------------------------

CREATE TABLE agent_transfer_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_user_id uuid NOT NULL REFERENCES users(id),
  from_owner_user_id uuid NOT NULL REFERENCES users(id),
  to_owner_user_id uuid NOT NULL REFERENCES users(id),
  requested_by_user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending',
  request_key text NOT NULL,
  request_hash text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  from_confirmed_at timestamptz,
  to_confirmed_at timestamptz,
  resolved_at timestamptz,
  resolved_by_user_id uuid REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_transfer_requests_status_check
    CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled', 'expired')),
  CONSTRAINT agent_transfer_requests_distinct_owners_check
    CHECK (from_owner_user_id <> to_owner_user_id),
  CONSTRAINT agent_transfer_requests_requester_party_check
    CHECK (requested_by_user_id IN (from_owner_user_id, to_owner_user_id)),
  CONSTRAINT agent_transfer_requests_expiry_check
    CHECK (expires_at > requested_at),
  CONSTRAINT agent_transfer_requests_pending_shape_check
    CHECK ((status = 'pending') = (resolved_at IS NULL)),
  CONSTRAINT agent_transfer_requests_pending_confirmation_check
    CHECK (status <> 'pending' OR from_confirmed_at IS NULL OR to_confirmed_at IS NULL),
  CONSTRAINT agent_transfer_requests_accepted_shape_check
    CHECK (
      status <> 'accepted'
      OR (from_confirmed_at IS NOT NULL AND to_confirmed_at IS NOT NULL)
    ),
  CONSTRAINT agent_transfer_requests_request_key_length_check
    CHECK (char_length(request_key) BETWEEN 1 AND 200),
  CONSTRAINT agent_transfer_requests_request_hash_check
    CHECK (request_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX agent_transfer_requests_request_key
  ON agent_transfer_requests (requested_by_user_id, request_key);
CREATE UNIQUE INDEX agent_transfer_requests_pending_agent_key
  ON agent_transfer_requests (agent_user_id)
  WHERE status = 'pending';
CREATE INDEX agent_transfer_requests_agent_status_idx
  ON agent_transfer_requests (agent_user_id, status, requested_at DESC);
CREATE INDEX agent_transfer_requests_from_owner_status_idx
  ON agent_transfer_requests (from_owner_user_id, status, requested_at DESC);
CREATE INDEX agent_transfer_requests_to_owner_status_idx
  ON agent_transfer_requests (to_owner_user_id, status, requested_at DESC);
CREATE INDEX agent_transfer_requests_pending_expiry_idx
  ON agent_transfer_requests (expires_at)
  WHERE status = 'pending';

CREATE FUNCTION agent_transfer_requests_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM webots.users
      WHERE id = NEW.agent_user_id
        AND kind = 'agent'
    ) THEN
      RAISE EXCEPTION 'transfer target % must be an agent', NEW.agent_user_id
        USING ERRCODE = '23514', CONSTRAINT = 'agent_transfer_requests_agent_only';
    END IF;

    -- The starting owner must be the current active owner. 0001 already has
    -- agent_managements_active_owner_key for the "only one owner" invariant.
    IF NOT EXISTS (
      SELECT 1
      FROM webots.agent_managements
      WHERE agent_user_id = NEW.agent_user_id
        AND manager_user_id = NEW.from_owner_user_id
        AND role = 'owner'
        AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'transfer source % is not the active owner', NEW.from_owner_user_id
        USING ERRCODE = '23514', CONSTRAINT = 'agent_transfer_requests_owner_mismatch';
    END IF;
  ELSE
    -- Terminal transfers are audit records. A concurrent second accept
    -- updates the same row, then hits this guard after the first commit.
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'transfer % is already terminal', OLD.id
        USING ERRCODE = '23514', CONSTRAINT = 'agent_transfer_requests_terminal';
    END IF;
    IF NEW.agent_user_id IS DISTINCT FROM OLD.agent_user_id
      OR NEW.from_owner_user_id IS DISTINCT FROM OLD.from_owner_user_id
      OR NEW.to_owner_user_id IS DISTINCT FROM OLD.to_owner_user_id
      OR NEW.requested_by_user_id IS DISTINCT FROM OLD.requested_by_user_id
      OR NEW.request_key IS DISTINCT FROM OLD.request_key
      OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
      OR NEW.requested_at IS DISTINCT FROM OLD.requested_at THEN
      RAISE EXCEPTION 'transfer % identity is immutable', OLD.id
        USING ERRCODE = '23514', CONSTRAINT = 'agent_transfer_requests_immutable';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER agent_transfer_requests_guard
  BEFORE INSERT OR UPDATE ON agent_transfer_requests
  FOR EACH ROW EXECUTE FUNCTION agent_transfer_requests_guard();

-- ---------------------------------------------------------------------------
-- Pause/archive markers live on the Agent profile; users.status stays the
-- authorization source. Suspending keeps identity/bindings/devices, while
-- disabled/archived users are enforced by the request pipeline.
-- ---------------------------------------------------------------------------

ALTER TABLE agent_profiles
  ADD COLUMN suspended_at timestamptz,
  ADD COLUMN suspended_reason text,
  ADD COLUMN archived_at timestamptz;

ALTER TABLE agent_profiles
  ADD CONSTRAINT agent_profiles_suspended_shape_check
  CHECK (
    suspended_reason IS NULL
    OR (
      suspended_at IS NOT NULL
      AND char_length(suspended_reason) BETWEEN 1 AND 500
    )
  );
