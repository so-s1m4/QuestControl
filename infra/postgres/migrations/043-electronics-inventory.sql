CREATE TABLE IF NOT EXISTS inventory_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  qr_token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  expected_storage text NOT NULL,
  label_scanned_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz
);
CREATE INDEX IF NOT EXISTS inventory_assets_active_item_idx ON inventory_assets(item_id) WHERE retired_at IS NULL;

CREATE TABLE IF NOT EXISTS inventory_asset_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id uuid NOT NULL REFERENCES inventory_assets(id) ON DELETE CASCADE,
  qr_token uuid NOT NULL,
  submitted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  mime_type text NOT NULL,
  photo bytea NOT NULL,
  verdict text CHECK (verdict IN ('ACCEPTED', 'REWORK', 'NONCOMPLIANT')),
  explanation text,
  evaluated_at timestamptz,
  retry_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  lease_token uuid,
  lease_until timestamptz
);
CREATE INDEX IF NOT EXISTS inventory_asset_checks_asset_idx ON inventory_asset_checks(asset_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS inventory_asset_checks_pending_idx ON inventory_asset_checks(retry_at) WHERE verdict IS NULL;

CREATE TABLE IF NOT EXISTS inventory_count_schedules (
  location_id uuid PRIMARY KEY REFERENCES locations(id) ON DELETE CASCADE,
  assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
  start_month date NOT NULL,
  start_day integer NOT NULL CHECK (start_day BETWEEN 1 AND 31),
  due_day integer NOT NULL CHECK (due_day BETWEEN start_day AND 31),
  reminder_hour integer NOT NULL CHECK (reminder_hour BETWEEN 0 AND 23),
  enabled boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS inventory_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
  period date NOT NULL,
  timezone text NOT NULL,
  starts_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  reminder_hour integer NOT NULL CHECK (reminder_hour BETWEEN 0 AND 23),
  completed_at timestamptz,
  completed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (location_id, period)
);

CREATE TABLE IF NOT EXISTS inventory_count_entries (
  count_id uuid NOT NULL REFERENCES inventory_counts(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES inventory_assets(id) ON DELETE CASCADE,
  item_name text NOT NULL,
  expected_storage text NOT NULL,
  actual_storage text,
  status text NOT NULL DEFAULT 'UNACCOUNTED' CHECK (status IN ('UNACCOUNTED', 'FOUND', 'MOVED', 'MISSING')),
  method text CHECK (method IN ('QR', 'MANUAL')),
  note text,
  checked_by uuid REFERENCES users(id) ON DELETE SET NULL,
  checked_at timestamptz,
  PRIMARY KEY (count_id, asset_id)
);

CREATE TABLE IF NOT EXISTS inventory_count_reminders (
  count_id uuid NOT NULL REFERENCES inventory_counts(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  local_day date NOT NULL,
  sent_at timestamptz,
  claim_token uuid,
  claim_until timestamptz,
  PRIMARY KEY (count_id, recipient_id, local_day)
);
