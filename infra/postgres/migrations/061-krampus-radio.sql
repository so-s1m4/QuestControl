CREATE TABLE krampus_radio_location (
  location_id uuid PRIMARY KEY REFERENCES locations ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE krampus_radio_book (
  game_id uuid PRIMARY KEY REFERENCES games ON DELETE CASCADE,
  language text NOT NULL DEFAULT 'de', ttl integer NOT NULL DEFAULT 120,
  voice text NOT NULL DEFAULT 'winter', microphone text NOT NULL DEFAULT 'phone', output_device text NOT NULL DEFAULT '', cards jsonb NOT NULL DEFAULT '[]',
  revision integer NOT NULL DEFAULT 1
);
CREATE TABLE krampus_radio_state (
  session_id uuid PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,
  automatic boolean NOT NULL DEFAULT true, puzzle text, epoch integer NOT NULL DEFAULT 0,
  ticket_hash text, ticket_until timestamptz, question jsonb
);
CREATE TABLE krampus_radio_audio (
  key text PRIMARY KEY, audio bytea NOT NULL, mime text NOT NULL
);
CREATE TABLE krampus_radio_draft (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES locations, room_id uuid NOT NULL REFERENCES rooms,
  puzzle text NOT NULL, epoch integer NOT NULL, revision integer NOT NULL, level integer NOT NULL,
  answer text NOT NULL, audio_key text NOT NULL REFERENCES krampus_radio_audio,
  expires timestamptz NOT NULL, status text NOT NULL DEFAULT 'draft', agent_id text,
  updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON krampus_radio_draft(session_id,created_at);
INSERT INTO krampus_radio_location(location_id,enabled)
SELECT DISTINCT location_id,true FROM rooms WHERE lower(name)='krampus house' ON CONFLICT DO NOTHING;
INSERT INTO krampus_radio_book(game_id,cards)
SELECT g.id,'[{"id": "crystal", "name": "Кристалл · Kristall", "signs": "Команда собирает руны и ищет заклинание. Само состояние датчика mask не определяет этап.", "facts": "Одна из масок знает заклинание. У неё горят глаза. Анкх подносят к маске.", "difficulty": "Команда не знает, как услышать заклинание.", "keywords": ["маск", "mask", "рун", "runen"], "levels": {"ru": ["Нужное вам заклинание знает одна из масок.", "Обратите внимание на маску с горящими глазами. На ней есть уже знакомый вам символ.", "Поднесите Анкх к маске, и она заговорит."], "de": ["Eine der Masken kennt das Zauberwort, das ihr benötigt.", "Achtet auf die Maske mit den brennenden Augen. Auf ihr befindet sich ein euch bereits bekanntes Symbol.", "Haltet das Ankh an die Maske, und sie wird zu euch sprechen."]}}, {"id": "grid", "name": "Клетка · Gitter", "signs": "Команда у решётки, лаз ещё закрыт.", "facts": "У решётки есть подвижные части. Нужна правильная последовательность.", "difficulty": "Команда не замечает подвижную часть решётки.", "keywords": ["решётк", "решетк", "клетк", "gitter"], "levels": {"ru": ["Обратите внимание на решётку. Возможно, у неё есть необычные элементы.", "Обратите внимание на часть решётки справа внизу.", "Части решётки подвижны. Найдите правильную последовательность и откройте её."], "de": ["Schaut euch das Gitter an. Hat es besondere Teile?", "Schaut euch den rechten unteren Teil des Gitters an.", "Die Teile des Gitters lassen sich bewegen. Findet die richtige Reihenfolge."]}}]'::jsonb
FROM games g JOIN rooms r ON r.id=g.room_id WHERE lower(r.name)='krampus house' ON CONFLICT DO NOTHING;
