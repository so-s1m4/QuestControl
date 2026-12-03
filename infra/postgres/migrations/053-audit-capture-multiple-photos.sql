ALTER TABLE compliance_capture_evidence
  DROP CONSTRAINT IF EXISTS compliance_capture_evidence_session_id_type_key;

CREATE UNIQUE INDEX IF NOT EXISTS compliance_capture_evidence_single_attachment
  ON compliance_capture_evidence (session_id, type) WHERE type <> 'PHOTO';

CREATE INDEX IF NOT EXISTS compliance_capture_evidence_session_order
  ON compliance_capture_evidence (session_id, type, updated_at, id);
