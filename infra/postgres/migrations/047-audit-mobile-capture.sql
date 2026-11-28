CREATE TABLE IF NOT EXISTS compliance_capture_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  check_id uuid NOT NULL REFERENCES compliance_checks(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  draft_expires_at timestamptz NOT NULL,
  UNIQUE (check_id, user_id)
);

CREATE INDEX IF NOT EXISTS compliance_capture_sessions_expiry_idx
  ON compliance_capture_sessions (draft_expires_at);

CREATE TABLE IF NOT EXISTS compliance_capture_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES compliance_capture_sessions(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('PHOTO', 'QR', 'FILE')),
  value text,
  filename text,
  mime_type text,
  content bytea,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, type),
  CHECK (
    (type = 'QR' AND value IS NOT NULL AND filename IS NULL AND mime_type IS NULL AND content IS NULL)
    OR (type IN ('PHOTO', 'FILE') AND value IS NULL AND filename IS NOT NULL AND mime_type IS NOT NULL
      AND content IS NOT NULL AND octet_length(content) BETWEEN 1 AND 6291456)
  )
);
