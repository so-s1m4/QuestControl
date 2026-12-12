-- Keep the two pictures distinct. Only revise the original guide entries.
WITH revised AS (
 SELECT b.game_id, b.cards AS old_cards, jsonb_agg(CASE
 WHEN c->>'id'='crystal' AND c#>>'{guide,0,hint,de}'='Vergleicht das Zeichen auf eurem Fundstück mit den Zeichen der Masken.'
 AND c->>'facts'='Одна из масок знает заклинание. У неё горят глаза. Анкх подносят к маске.'
 THEN jsonb_set(jsonb_set(c,'{facts}','"Анкх прикладывают к знаку на маске с горящими глазами. Маска произносит заклинание."'),
   '{guide,0,hint}','{
   "de":"Schaut auf die Maske mit den leuchtenden Augen. Welches Zeichen passt zu eurem Fund?",
   "ru":"Посмотрите на маску с горящими глазами. Какой знак похож на вашу находку?",
   "en":"Look at the mask with glowing eyes. Which symbol matches what you found?"}')
 WHEN c->>'id'='elements' AND c#>>'{guide,0,hint,de}'='Sucht auf dem Bild im Gitter das Element, das zum Zeichen der Scheibe passt.'
 AND c#>>'{guide,1,hint,de}'='Lest die römische Zahl beim Element ab und stellt sie an der passenden Scheibe ein.'
 THEN jsonb_set(jsonb_set(c,'{guide,0,hint}', '{
   "de":"Sucht im Käfig das Bild mit der Landschaft. Es hängt neben der Sternkarte.",
   "ru":"Найдите в клетке картину с пейзажем. Она висит рядом со звёздной картой.",
   "en":"Find the landscape painting in the cage. It hangs next to the star map." }'),'{guide,1,hint}','{
   "de":"Sucht im Bild die römische Zahl für jedes Element. Stellt sie an der passenden Uhr ein.",
   "ru":"Найдите на картине римскую цифру каждой стихии. Выставьте её на соответствующих часах.",
   "en":"Find the Roman numeral for each element in the painting. Set it on the matching clock."}')
 WHEN c->>'id'='knife' AND jsonb_array_length(c->'guide')=5
 AND c#>>'{guide,2,done,de}'='Wir haben die Buchstaben von der Sternkarte schon'
 AND c#>>'{guide,2,hint,de}'='Lest auf der Karte zu jedem ausgewählten Stern den passenden Buchstaben ab.'
 THEN jsonb_insert(jsonb_set(c,'{guide,2,hint}','{
   "de":"Sucht auf der Sternkarte zu jedem großen Stern den griechischen Buchstaben.",
   "ru":"На звёздной карте найдите греческую букву для каждой крупной звезды.",
   "en":"Find the Greek letter for each large star on the star map."}'),'{guide,3}', '{
   "done":{"de":"Wir haben die lateinischen Buchstaben","ru":"Мы получили латинские буквы","en":"We have the Latin letters"},
   "ask":{"de":"Habt ihr die Buchstaben schon übersetzt?","ru":"Вы уже перевели буквы?","en":"Have you translated the letters yet?"},
   "hint":{"de":"Sucht das griechische Alphabet im Buch. Welche lateinischen Buchstaben passen dazu?",
           "ru":"Найдите в книге греческий алфавит. Какие латинские буквы соответствуют вашим знакам?",
           "en":"Find the Greek alphabet in the book. Which Latin letters match your symbols?"}
 }')
 ELSE c END ORDER BY n) AS cards
 FROM krampus_radio_book b JOIN games g ON g.id=b.game_id JOIN rooms r ON r.id=g.room_id
 CROSS JOIN LATERAL jsonb_array_elements(b.cards) WITH ORDINALITY AS entry(c,n)
 WHERE lower(r.name)='krampus house'
 GROUP BY b.game_id,b.cards
)
UPDATE krampus_radio_book b SET cards=u.cards, revision=b.revision+1
FROM revised u WHERE b.game_id=u.game_id AND u.cards IS DISTINCT FROM u.old_cards;
