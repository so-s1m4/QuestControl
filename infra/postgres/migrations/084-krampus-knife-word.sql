-- Only the star-map puzzle uses the book as a Greek alphabet reference.
WITH updated AS (
  SELECT b.game_id, jsonb_agg(CASE WHEN c->>'id' = 'knife' THEN
    c || jsonb_build_object(
      'facts', concat_ws(' ', c->>'facts', 'Для этой загадки в книге есть только греческий алфавит. Готового слова там нет. Команда сама пробует составить слово из найденных букв.'),
      'guide', (SELECT jsonb_agg(CASE WHEN step #>> '{done,de}' = 'Wir haben aus den Buchstaben ein Wort gebildet'
        THEN step || jsonb_build_object('hint', jsonb_build_object(
          'de', 'Im Buch steht nur das griechische Alphabet. Probiert, welches Wort ihr aus euren Buchstaben bilden könnt.',
          'ru', 'В книге только греческий алфавит. Попробуйте сами составить слово из ваших букв.',
          'en', 'The book only shows the Greek alphabet. Try making a word with the letters you have.'))
        ELSE step END ORDER BY pos)
        FROM jsonb_array_elements(c->'guide') WITH ORDINALITY AS steps(step,pos))
    ) ELSE c END ORDER BY n) AS cards
  FROM krampus_radio_book b
  JOIN games g ON g.id = b.game_id
  JOIN rooms r ON r.id = g.room_id
  CROSS JOIN LATERAL jsonb_array_elements(b.cards) WITH ORDINALITY AS entry(c,n)
  WHERE lower(r.name) = 'krampus house' AND b.cards @> '[{"id":"knife"}]'
  GROUP BY b.game_id
)
UPDATE krampus_radio_book b SET cards=u.cards, revision=b.revision+1
FROM updated u WHERE b.game_id=u.game_id;
