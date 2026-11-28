ALTER TABLE inventory_assets
  ADD COLUMN IF NOT EXISTS location_id uuid REFERENCES locations(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS name text,
  ALTER COLUMN item_id DROP NOT NULL;

UPDATE inventory_assets a
SET location_id=COALESCE(a.location_id,i.location_id),
    name=COALESCE(a.name,i.name),
    retired_at=CASE WHEN i.is_active THEN a.retired_at ELSE COALESCE(a.retired_at,now()) END
FROM inventory_items i
WHERE i.id=a.item_id AND (a.location_id IS NULL OR a.name IS NULL);

ALTER TABLE inventory_assets
  ALTER COLUMN location_id SET NOT NULL,
  ALTER COLUMN name SET NOT NULL,
  DROP CONSTRAINT IF EXISTS inventory_assets_item_id_fkey;

ALTER TABLE inventory_assets
  ADD CONSTRAINT inventory_assets_item_id_fkey
    FOREIGN KEY (item_id) REFERENCES inventory_items(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS inventory_assets_active_location_idx ON inventory_assets(location_id)
  WHERE retired_at IS NULL;

-- Keep inserts from the previous API valid while the services are being updated.
CREATE OR REPLACE FUNCTION copy_legacy_inventory_asset_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT COALESCE(NEW.location_id,i.location_id),COALESCE(NEW.name,i.name)
    INTO NEW.location_id,NEW.name
    FROM inventory_items i WHERE i.id=NEW.item_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_copy_legacy_inventory_asset_identity ON inventory_assets;
CREATE TRIGGER trg_copy_legacy_inventory_asset_identity BEFORE INSERT ON inventory_assets
  FOR EACH ROW WHEN (NEW.item_id IS NOT NULL AND (NEW.location_id IS NULL OR NEW.name IS NULL))
  EXECUTE FUNCTION copy_legacy_inventory_asset_identity();
