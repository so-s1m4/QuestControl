ALTER TABLE inventory_assets
  ADD COLUMN IF NOT EXISTS zone_id uuid REFERENCES rooms(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS inventory_assets_active_zone_idx ON inventory_assets (zone_id)
  WHERE zone_id IS NOT NULL AND retired_at IS NULL;

-- Keep the name and ID captured for the month even if a room is renamed or removed.
ALTER TABLE inventory_count_entries
  ADD COLUMN IF NOT EXISTS expected_zone_id uuid,
  ADD COLUMN IF NOT EXISTS expected_zone_name text;
