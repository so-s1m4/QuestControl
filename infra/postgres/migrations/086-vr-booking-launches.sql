-- Launch history does not create accounting sessions or modify bookings.
CREATE TABLE IF NOT EXISTS vr_booking_launches (
  nonce uuid PRIMARY KEY,
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  booking_key text NOT NULL,
  game_id text NOT NULL,
  game_name text NOT NULL,
  stations text[] NOT NULL,
  mode text NOT NULL CHECK (mode IN ('paid','trial','included')),
  minutes integer NOT NULL,
  started_by uuid REFERENCES users(id) ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','ACCEPTED','REJECTED','UNKNOWN')),
  external_session_id text,
  UNIQUE(location_id,external_session_id)
);
CREATE INDEX IF NOT EXISTS vr_booking_history_idx ON vr_booking_launches(location_id,booking_key,requested_at DESC);
