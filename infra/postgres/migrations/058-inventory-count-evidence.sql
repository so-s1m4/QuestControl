ALTER TABLE inventory_assets ADD COLUMN count_photo_required boolean NOT NULL DEFAULT false;
ALTER TABLE inventory_count_entries ADD COLUMN count_photo_required boolean NOT NULL DEFAULT false;

CREATE TABLE inventory_count_photos (
  count_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  mime_type text NOT NULL,
  photo bytea NOT NULL,
  submitted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (count_id,asset_id),
  FOREIGN KEY (count_id,asset_id) REFERENCES inventory_count_entries(count_id,asset_id) ON DELETE CASCADE
);
