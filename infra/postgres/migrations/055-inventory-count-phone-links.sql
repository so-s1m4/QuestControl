CREATE TABLE IF NOT EXISTS inventory_count_phone_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  count_id uuid NOT NULL REFERENCES inventory_counts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  connected_at timestamptz,
  UNIQUE (count_id, user_id)
);

CREATE INDEX IF NOT EXISTS inventory_count_phone_links_expiry_idx
  ON inventory_count_phone_links (expires_at);
