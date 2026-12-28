-- Only explicitly published GET resources, independent of the legacy local_sites tunnel.
CREATE TABLE external_lan_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  target text NOT NULL CHECK (char_length(target) BETWEEN 1 AND 512),
  UNIQUE (room_id,target)
);

INSERT INTO external_lan_services(room_id,name,target)
  SELECT id,'Крампус · состояние панели','/api/room-status' FROM rooms
  WHERE id='e0b682df-0692-43d7-b8ab-c0495c92b1bb';
