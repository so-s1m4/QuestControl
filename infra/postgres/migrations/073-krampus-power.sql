CREATE TABLE IF NOT EXISTS krampus_power_settings (
    room_id uuid PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
    auto_sleep boolean NOT NULL DEFAULT false,
    idle_since timestamptz,
    last_check timestamptz
);
