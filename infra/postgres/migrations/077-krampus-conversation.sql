ALTER TABLE krampus_radio_book ADD COLUMN conversation_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE krampus_radio_utterance (
  question_key uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  original text NOT NULL,
  corrected text,
  language text,
  kind text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON krampus_radio_utterance(session_id,received_at);
ALTER TABLE krampus_radio_draft ADD COLUMN answer_language text, ADD COLUMN question_text text;
CREATE TABLE krampus_demo_turn (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation uuid NOT NULL,
  parent uuid,
  game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  turn jsonb NOT NULL,
  state jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON krampus_demo_turn(conversation,created_at);

-- Private authoring notes. Player-facing speech is selected from the approved translations.
WITH boundaries AS (SELECT '{
 "grid":"До осмотра решётки не выдавать порядок движений.",
 "knife":"До изучения карты не называть итоговые буквы или код цилиндра.",
 "ankh":"До находки не называть анкх и не раскрывать его местонахождение.",
 "crystal":"До наблюдения маски не раскрывать заклинание и награду.",
 "tiles":"Не выдавать готовую комбинацию рун или содержимое сундука.",
 "cup":"Не называть заранее награду и готовое решение.",
 "elements":"Не выдавать готовые положения всех дисков.",
 "tooth":"Не раскрывать результат действия до осмотра медведя.",
 "book":"Не называть будущую комбинацию и её результат.",
 "ritual-table":"Не перечислять неоткрытые предметы по названиям пустых мест.",
 "lid":"Не раскрывать содержимое и последующие загадки."
}'::jsonb AS notes)
UPDATE krampus_radio_book b SET cards=(SELECT jsonb_agg(
 CASE WHEN notes ? (card->>'id') AND NOT card ? 'spoilers' THEN card||jsonb_build_object('spoilers',notes->>(card->>'id')) ELSE card END ORDER BY n)
 FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS e(card,n)), revision=revision+1
FROM boundaries WHERE EXISTS(SELECT 1 FROM games g JOIN rooms r ON r.id=g.room_id WHERE g.id=b.game_id AND lower(r.name)='krampus house');

CREATE TABLE krampus_sensor_state (
  session_id uuid PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  measured_at timestamptz NOT NULL,
  readings jsonb NOT NULL
);
CREATE TABLE krampus_sensor_event (
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  measured_at timestamptz NOT NULL,
  key text NOT NULL,
  before_value jsonb,
  after_value jsonb NOT NULL,
  PRIMARY KEY(session_id,measured_at,key)
);
CREATE FUNCTION krampus_record_sensor_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO krampus_sensor_event(session_id,measured_at,key,before_value,after_value)
  SELECT NEW.session_id,NEW.measured_at,e.key,OLD.readings->e.key,e.value
  FROM jsonb_each(NEW.readings) e WHERE e.value IS DISTINCT FROM OLD.readings->e.key;
  RETURN NEW;
END $$;
CREATE TRIGGER krampus_sensor_changes AFTER INSERT OR UPDATE ON krampus_sensor_state
FOR EACH ROW EXECUTE FUNCTION krampus_record_sensor_change();
