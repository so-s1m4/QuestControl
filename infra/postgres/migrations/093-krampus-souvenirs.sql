-- Only a deliberately published result is accessible outside the staff UI.
CREATE TABLE krampus_souvenirs (
  session_id uuid PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  encrypted_token bytea NOT NULL,
  result jsonb NOT NULL,
  photo bytea,
  published_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days'
);
CREATE INDEX krampus_souvenirs_expiry ON krampus_souvenirs(expires_at);

-- A reopened, moved or retimed session must not resurrect its old QR.
CREATE FUNCTION invalidate_krampus_souvenir() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM krampus_souvenirs WHERE session_id=OLD.id;
  RETURN NEW;
END $$;
CREATE TRIGGER krampus_result_changed AFTER UPDATE OF room_id,game_id,status,started_at,ended_at ON sessions
FOR EACH ROW WHEN ((OLD.room_id,OLD.game_id,OLD.status,OLD.started_at,OLD.ended_at)
  IS DISTINCT FROM (NEW.room_id,NEW.game_id,NEW.status,NEW.started_at,NEW.ended_at))
EXECUTE FUNCTION invalidate_krampus_souvenir();
