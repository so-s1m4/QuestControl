ALTER TABLE work_time_entries
  ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES sessions(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS work_time_entries_session_id_idx
  ON work_time_entries(session_id);
