CREATE TABLE IF NOT EXISTS compliance_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('LICENSE', 'INTERNAL')),
  active_version_id uuid,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS compliance_document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES compliance_documents(id) ON DELETE CASCADE,
  version_number integer NOT NULL,
  filename text NOT NULL,
  mime_type text NOT NULL,
  content bytea NOT NULL,
  extraction_status text NOT NULL DEFAULT 'QUEUED'
    CHECK (extraction_status IN ('QUEUED', 'PROCESSING', 'READY', 'FAILED')),
  extraction_error text,
  unreadable_sections jsonb NOT NULL DEFAULT '[]',
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  claim_token uuid,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version_number)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'compliance_documents'::regclass
      AND conname = 'compliance_documents_active_version_id_fkey'
  ) THEN
    ALTER TABLE compliance_documents ADD CONSTRAINT compliance_documents_active_version_id_fkey
      FOREIGN KEY (active_version_id) REFERENCES compliance_document_versions(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS compliance_requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  series_id uuid NOT NULL DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  version_id uuid REFERENCES compliance_document_versions(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'RETIRED')),
  configuration jsonb NOT NULL,
  activated_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS compliance_requirements_location_idx ON compliance_requirements (location_id, status);
CREATE INDEX IF NOT EXISTS compliance_requirements_version_idx ON compliance_requirements (version_id);
CREATE INDEX IF NOT EXISTS compliance_requirements_series_idx ON compliance_requirements (series_id);

CREATE TABLE IF NOT EXISTS compliance_monthly_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  month date NOT NULL CHECK (EXTRACT(DAY FROM month) = 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (location_id, month)
);

CREATE TABLE IF NOT EXISTS compliance_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requirement_id uuid NOT NULL REFERENCES compliance_requirements(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  audit_id uuid REFERENCES compliance_monthly_audits(id) ON DELETE SET NULL,
  occurrence_key text NOT NULL,
  snapshot jsonb NOT NULL,
  assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'PENDING_AI', 'UNDER_REVIEW', 'REWORK', 'NONCOMPLIANT', 'COMPLETED', 'SUPERSEDED')),
  opens_on date NOT NULL,
  due_date date NOT NULL CHECK (due_date >= opens_on),
  checked_on date,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (requirement_id, occurrence_key)
);
CREATE INDEX IF NOT EXISTS compliance_checks_location_due_idx ON compliance_checks (location_id, due_date);

CREATE TABLE IF NOT EXISTS compliance_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  check_id uuid NOT NULL REFERENCES compliance_checks(id) ON DELETE CASCADE,
  submitted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  checked_on date NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  review_comment text,
  reviewed_at timestamptz
);
CREATE INDEX IF NOT EXISTS compliance_submissions_check_idx ON compliance_submissions (check_id, submitted_at);

CREATE TABLE IF NOT EXISTS compliance_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES compliance_submissions(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('PHOTO', 'QR', 'READING', 'FILE', 'COMMENT')),
  value text,
  filename text,
  mime_type text,
  content bytea,
  verdict text CHECK (verdict IN ('ACCEPTED', 'REWORK', 'NONCOMPLIANT')),
  explanation text,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_token uuid
);
CREATE INDEX IF NOT EXISTS compliance_evidence_submission_idx ON compliance_evidence (submission_id);
CREATE INDEX IF NOT EXISTS compliance_evidence_pending_idx ON compliance_evidence (next_attempt_at)
  WHERE type = 'PHOTO' AND verdict IS NULL;

CREATE TABLE IF NOT EXISTS compliance_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  check_id uuid REFERENCES compliance_checks(id) ON DELETE CASCADE,
  audit_id uuid REFERENCES compliance_monthly_audits(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_token uuid,
  UNIQUE (recipient_id, event_key)
);
CREATE INDEX IF NOT EXISTS compliance_notifications_pending_idx ON compliance_notifications (next_attempt_at)
  WHERE sent_at IS NULL;
