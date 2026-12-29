-- A new restore target needs this table before the first API startup.
CREATE TABLE IF NOT EXISTS inventory_movements(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  delta numeric(12,2) NOT NULL CHECK(delta<>0),
  quantity_after numeric(12,2) NOT NULL CHECK(quantity_after>=0),
  reason text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  operation_count integer NOT NULL DEFAULT 1 CHECK(operation_count>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_event_at timestamptz NOT NULL DEFAULT now()
);
