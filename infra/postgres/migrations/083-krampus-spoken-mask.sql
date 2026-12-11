-- Keep operator-edited hints, card order and other languages intact.
WITH updated AS (
  SELECT b.game_id, jsonb_agg(
    CASE WHEN c->>'id' = 'tiles' AND c #>> '{tileHints,2,de}' =
      'Vergleicht die Form eures Fundstücks mit dem Zeichen auf der Maske. Haltet es an das passende Zeichen.'
    THEN jsonb_set(c, '{tileHints,2,de}', to_jsonb('Haltet den Fund an das passende Zeichen auf der Maske.'::text))
    ELSE c END ORDER BY n) AS cards
  FROM krampus_radio_book b
  JOIN games g ON g.id = b.game_id
  JOIN rooms r ON r.id = g.room_id
  CROSS JOIN LATERAL jsonb_array_elements(b.cards) WITH ORDINALITY AS entry(c,n)
  WHERE lower(r.name) = 'krampus house'
  GROUP BY b.game_id
)
UPDATE krampus_radio_book b SET cards = u.cards, revision = b.revision + 1
FROM updated u WHERE b.game_id = u.game_id AND b.cards IS DISTINCT FROM u.cards;
