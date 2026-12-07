ALTER TABLE inventory_assets
  ADD COLUMN IF NOT EXISTS registration_photo_required boolean NOT NULL DEFAULT true;
