ALTER TABLE compliance_requirements
  ADD COLUMN IF NOT EXISTS removed_at timestamptz CHECK (removed_at IS NULL OR status = 'RETIRED');
