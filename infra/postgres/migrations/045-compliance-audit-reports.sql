CREATE TABLE IF NOT EXISTS compliance_audit_reports (
  audit_id uuid PRIMARY KEY REFERENCES compliance_monthly_audits(id) ON DELETE CASCADE,
  check_ids uuid[] NOT NULL CHECK (cardinality(check_ids) > 0),
  finalized_by uuid REFERENCES users(id) ON DELETE SET NULL,
  finalized_at timestamptz NOT NULL DEFAULT now(),
  recipient_id uuid REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RENDERING', 'READY', 'FAILED')),
  telegram_status text NOT NULL DEFAULT 'PENDING' CHECK (telegram_status IN ('PENDING', 'WAITING_LINK', 'SENT', 'FAILED')),
  pdf bytea,
  generated_at timestamptz,
  sent_at timestamptz,
  telegram_message_id bigint,
  error text,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_token uuid,
  CHECK (status <> 'READY' OR (pdf IS NOT NULL AND generated_at IS NOT NULL)),
  CHECK (telegram_status <> 'SENT' OR sent_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS compliance_audit_reports_pending_idx ON compliance_audit_reports(next_attempt_at)
  WHERE status IN ('QUEUED', 'RENDERING') OR (status = 'READY' AND telegram_status IN ('PENDING', 'WAITING_LINK'));
