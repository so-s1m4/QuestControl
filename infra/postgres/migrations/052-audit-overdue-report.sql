ALTER TABLE compliance_audit_reports
  ADD COLUMN IF NOT EXISTS overdue_due_dates jsonb NOT NULL DEFAULT '{}'::jsonb;
