-- A player who points out the light beside the book has already found the book.
WITH detail AS (SELECT $detail$
{
  "clues":["луч книг","свет книг стол","звезд книг стол","часть звезд стол","кусочек звезд стол",
    "neben buch leucht","strahl buch","stern tischplatte buch","glow beside book","star book table","ray tabletop book"],
  "next":{"ru":"Луч светится возле места книги. Сравните очертания других мест на столе с формой ваших находок.",
    "de":"Der Strahl leuchtet am Platz des Buches. Vergleicht die anderen Umrisse auf dem Tisch mit euren Fundstücken.",
    "en":"The ray lights up beside the book’s place. Compare the other outlines on the table with the shapes of your finds."}
}
$detail$::jsonb AS row)
UPDATE krampus_radio_book b SET cards=(
  SELECT jsonb_agg(CASE WHEN card->>'id'='book' THEN jsonb_set(card,'{observations}',
    coalesce(card->'observations','[]') || jsonb_build_array(detail.row))
    WHEN card->>'id' IN ('cup','knife') AND jsonb_array_length(card->'observations')>0 THEN jsonb_set(card,'{observations}',(
      SELECT jsonb_agg(CASE WHEN obs#>>'{ask,ru}'='На вашем замке цифры или буквы?' AND NOT (obs ? 'hintLevel')
        THEN obs || jsonb_build_object('hintLevel',CASE WHEN card->>'id'='cup' THEN 2 ELSE 1 END)
        ELSE obs END ORDER BY n)
      FROM jsonb_array_elements(card->'observations') WITH ORDINALITY AS rows(obs,n)
    ))
    ELSE card END ORDER BY pos)
  FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS c(card,pos)
),revision=b.revision+1
FROM detail,games g JOIN rooms r ON r.id=g.room_id
WHERE b.game_id=g.id AND lower(r.name)='krampus house' AND b.cards @> '[{"id":"book"}]';
