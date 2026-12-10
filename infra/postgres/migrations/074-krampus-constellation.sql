-- A mention of the constellation or its solution need not mean the word was solved.
WITH hint AS (SELECT $hint$
{
  "clues":["sternbild","sternenbild","sternkarte","stern karte","созвезди","карт звезд","constellation","star map"],
  "next":{
    "de":"Vergleicht die größten Sterne mit den Buchstaben auf der Sternkarte. Habt ihr daraus schon ein Wort gebildet, probiert es am Buchstabenzylinder.",
    "ru":"Сопоставьте самые крупные звёзды с буквами на звёздной карте. Если из букв уже получилось слово, попробуйте его на цилиндре с буквами.",
    "en":"Match the largest stars to the letters on the star map. If you already have a word, try it on the letter cylinder."
  },
  "follow":{
    "de":"Nehmt die fünf größten Sterne. Das Buch hilft euch, die zugehörigen Buchstaben zu lesen.",
    "ru":"Возьмите пять самых крупных звёзд. Книга поможет прочитать соответствующие им буквы.",
    "en":"Use the five largest stars. The book will help you read their letters."
  }
}
$hint$::jsonb AS row)
UPDATE krampus_radio_book b SET cards=(
  SELECT jsonb_agg(CASE WHEN card->>'id'='knife' THEN jsonb_set(card,'{observations}',
    coalesce(card->'observations','[]') || jsonb_build_array(hint.row))
    ELSE card END ORDER BY pos)
  FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS c(card,pos)
), revision=b.revision+1
FROM hint,games g JOIN rooms r ON r.id=g.room_id
WHERE b.game_id=g.id AND lower(r.name)='krampus house' AND b.cards @> '[{"id":"knife"}]';
