-- Recognize the material, shape and markings together, even across ASR sentence boundaries.
WITH observation AS (SELECT '{"clues":[
  "holz eck zeichen","holz viereck zeichen","holz eck symbol","holz viereck symbol",
  "holz teil zeichen","holz stück zeichen","holz plätt zeichen","holz quadrat zeichen",
  "holzteil zeichen","holzstück zeichen","holzplätt zeichen","holzquadrat symbol",
  "wood square symbol","wood piece symbol","wood tile mark",
  "дерев квадрат знак","дерев детал символ","дерев плитк знак"
]}'::jsonb AS row)
UPDATE krampus_radio_book b SET cards=(
  SELECT jsonb_agg(CASE WHEN c->>'id'='tiles' THEN jsonb_set(c,'{observations}',
    coalesce(c->'observations','[]'::jsonb)||jsonb_build_array(observation.row)) ELSE c END ORDER BY n)
  FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS e(c,n)
),revision=revision+1
FROM games g JOIN rooms r ON r.id=g.room_id CROSS JOIN observation
WHERE g.id=b.game_id AND lower(r.name)='krampus house'
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(b.cards) c WHERE c->>'id'='tiles'
    AND NOT coalesce(c->'observations','[]'::jsonb) @> jsonb_build_array(observation.row));
