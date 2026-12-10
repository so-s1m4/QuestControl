WITH additions(id,obs) AS (VALUES
 ('grid','{"clues":["gitter raus","gitter hinaus"],"hintLevel":1}'::jsonb),
 ('knife','{"clues":["stern oben","sterne kopf","звезд голов","stars above"],"hintLevel":1}'::jsonb),
 ('ankh','{"clues":["seil wieder loslass","schnur wieder loslass"],"next":{
   "de":"Wenn ihr das Seil schon gezogen und wieder losgelassen habt, schaut euch den Sockel beim Bären an. Was hat sich dort verändert?",
   "ru":"Если вы уже потянули за верёвку и отпустили её, осмотрите подставку у медведя. Что там изменилось?",
   "en":"If you have already pulled and released the rope, look at the bear’s pedestal. What changed there?"
 }}'::jsonb))
UPDATE krampus_radio_book b SET cards=(
 SELECT jsonb_agg(CASE WHEN obs IS NULL THEN card ELSE jsonb_set(card,'{observations}',
   coalesce(card->'observations','[]') || jsonb_build_array(obs)) END ORDER BY pos)
 FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS c(card,pos)
 LEFT JOIN additions a ON a.id=card->>'id'
),revision=b.revision+1
FROM games g JOIN rooms r ON r.id=g.room_id
WHERE b.game_id=g.id AND lower(r.name)='krampus house' AND b.cards @> '[{"id":"knife"}]';
