WITH stages AS (SELECT '[
 {"ru":"Чтобы узнать порядок этих знаков, сначала поищите зацепку у медведя.","de":"Um die Reihenfolge dieser Zeichen herauszufinden, sucht zuerst beim Bären nach einem Hinweis.","en":"To learn the order of these symbols, look for a clue by the bear first."},
 {"ru":"После натяжения верёвки осмотрите подставку медведя. Что там появилось?","de":"Schaut nach dem Zug an der Schnur am Sockel des Bären nach. Was ist dort zum Vorschein gekommen?","en":"After pulling the cord, look by the bear’s pedestal. What appeared there?"},
 {"ru":"Сравните форму вашей находки со знаком на маске. Поднесите находку к совпадающему знаку.","de":"Vergleicht die Form eures Fundstücks mit dem Zeichen auf der Maske. Haltet es an das passende Zeichen.","en":"Compare the shape of your find with the mark on the mask. Hold it against the matching mark."},
 {"ru":"Прислушайтесь к словам маски. Они помогут найти нужное место в книге.","de":"Hört auf die Worte der Maske. Sie führen euch zur richtigen Stelle im Buch.","en":"Listen to the mask’s words. They will lead you to the right place in the book."},
 {"ru":"Найдите в книге слова, которые вы услышали от маски. Какие руны стоят рядом?","de":"Sucht im Buch die Worte, die ihr von der Maske gehört habt. Welche Runen stehen daneben?","en":"Find the words you heard from the mask in the book. Which runes are beside them?"},
 {"ru":"Сдвигайте плитки, пока порядок знаков не совпадёт с образцом на странице.","de":"Verschiebt die Plättchen, bis die Zeichen so liegen wie auf der Buchseite.","en":"Slide the tiles until the symbols match the pattern on the page."}
]'::jsonb AS hints)
UPDATE krampus_radio_book b SET cards=(SELECT jsonb_agg(CASE WHEN c->>'id'='tiles' AND NOT c?'tileHints'
  THEN c||jsonb_build_object('tileHints',hints) ELSE c END ORDER BY n)
  FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS e(c,n)),revision=revision+1
FROM games g JOIN rooms r ON r.id=g.room_id CROSS JOIN stages
WHERE g.id=b.game_id AND lower(r.name)='krampus house' AND b.cards @> '[{"id":"tiles"}]';
