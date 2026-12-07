ALTER TABLE inventory_assets ALTER COLUMN registration_photo_required SET DEFAULT false;

UPDATE inventory_assets SET registration_photo_required = false WHERE registration_photo_required;
