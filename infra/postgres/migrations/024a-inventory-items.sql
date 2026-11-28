CREATE TABLE IF NOT EXISTS inventory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  name text NOT NULL,
  category text NOT NULL,
  unit text NOT NULL DEFAULT 'шт.',
  quantity numeric(12,2) NOT NULL DEFAULT 0 CHECK(quantity >= 0),
  minimum_quantity numeric(12,2) NOT NULL DEFAULT 0 CHECK(minimum_quantity >= 0),
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inventory_items_location_idx ON inventory_items(location_id, is_active);
