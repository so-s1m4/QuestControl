ALTER TABLE inventory_counts
  ADD COLUMN IF NOT EXISTS report_admin_id uuid REFERENCES users(id) ON DELETE SET NULL;
