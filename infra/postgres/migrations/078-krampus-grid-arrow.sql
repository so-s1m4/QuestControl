-- A player can describe the gate without knowing its name. An arrow alone is ambiguous.
WITH observation AS (SELECT '{"fallbackOnly":true,"hintLevel":2,"clues":[
  "pfeil teil beweg","pfeil teil verschieb","pfeil stück beweg","pfeil stück verschieb",
  "pfeil stab beweg","pfeil stange schieb","pfeil teil schieb","pfeil teil rutsch",
  "arrow piece mov","arrow part mov","arrow piece slid","arrow bar slid",
  "стрелк детал двиг","стрелк детал сдви","стрелк част движ","стрелк прут двига"
]}'::jsonb AS row)
UPDATE krampus_radio_book b SET cards=(
  SELECT jsonb_agg(CASE WHEN c->>'id'='grid' THEN jsonb_set(c,'{observations}',
    coalesce(c->'observations','[]'::jsonb)||jsonb_build_array(observation.row)) ELSE c END ORDER BY n)
  FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS e(c,n)
),revision=revision+1
FROM games g JOIN rooms r ON r.id=g.room_id CROSS JOIN observation
WHERE g.id=b.game_id AND lower(r.name)='krampus house'
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(b.cards) c WHERE c->>'id'='grid'
    AND NOT coalesce(c->'observations','[]'::jsonb) @> jsonb_build_array(observation.row));
