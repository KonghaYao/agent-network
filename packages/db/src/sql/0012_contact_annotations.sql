-- 0012 Private contact annotations: one user's own remarks and tags.
--
-- Every row belongs to exactly one owner. Reads and writes filter by
-- owner_user_id, so an annotation never changes a contact link, room
-- membership, permission or what another user can see. The composite tag
-- foreign key stops a link from borrowing a tag the owner does not own.

CREATE TABLE contact_remarks (
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remark text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_user_id, target_user_id),
  CONSTRAINT contact_remarks_length_check
    CHECK (char_length(remark) BETWEEN 1 AND 64 AND remark = btrim(remark))
);

CREATE TABLE contact_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_tags_name_length_check
    CHECK (char_length(name) BETWEEN 1 AND 32 AND name = btrim(name)),
  CONSTRAINT contact_tags_owner_name_key UNIQUE (owner_user_id, name),
  -- Referenced by contact_tag_links so a link can only use its owner's tag.
  CONSTRAINT contact_tags_owner_id_key UNIQUE (owner_user_id, id)
);

CREATE TABLE contact_tag_links (
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tag_id uuid NOT NULL,
  target_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_user_id, tag_id, target_user_id),
  CONSTRAINT contact_tag_links_tag_owner_fkey
    FOREIGN KEY (owner_user_id, tag_id) REFERENCES contact_tags (owner_user_id, id)
    ON DELETE CASCADE
);

CREATE INDEX contact_tag_links_target_idx
  ON contact_tag_links (owner_user_id, target_user_id);
