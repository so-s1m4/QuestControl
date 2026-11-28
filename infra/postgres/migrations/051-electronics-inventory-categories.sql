CREATE TABLE IF NOT EXISTS inventory_asset_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80)
);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_asset_categories_location_name_idx
  ON inventory_asset_categories(location_id, lower(name));

ALTER TABLE inventory_assets
  ADD COLUMN IF NOT EXISTS category_id uuid REFERENCES inventory_asset_categories(id) ON DELETE SET NULL;
