CREATE TABLE IF NOT EXISTS compliance_audit_capture_pairs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  audit_month date NOT NULL CHECK (EXTRACT(DAY FROM audit_month) = 1),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  current_check_id uuid REFERENCES compliance_checks(id) ON DELETE SET NULL,
  selection_revision bigint NOT NULL DEFAULT 0 CHECK (selection_revision BETWEEN 0 AND 9007199254740991),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  UNIQUE (location_id, audit_month, user_id)
);

CREATE INDEX IF NOT EXISTS compliance_audit_capture_pairs_expiry_idx
  ON compliance_audit_capture_pairs (expires_at);
