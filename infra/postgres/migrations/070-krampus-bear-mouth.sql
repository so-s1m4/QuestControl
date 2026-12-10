-- Seeing the opening is further along than noticing the bear. It does not prove a rope pull.
CREATE FUNCTION pg_temp.krampus_bear_mouth(card jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  observation jsonb := '{
    "hintLevel":1,
    "clues":["дыр горл","отверст горл","дыр глотк","отверст глотк","дыр глубин паст","отверст глубин паст",
      "дыр глубин рта","отверст глубин рта","дыр глубоко паст","дыр глубоко рту",
      "loch rachen","öffnung rachen","loch schlund","öffnung schlund","loch hals","loch hinten maul","öffnung hinten maul",
      "hole throat","opening throat","hole back mouth","opening back mouth",
      "В глубине пасти медведя виднеется отверстие.","Hinten im Maul des Bären sehe ich eine Öffnung.",
      "I can see an opening at the back of its mouth."]
  }';
  stock jsonb := $lines$
  {
    "ru":["Присмотритесь к пасти медведя.","Если речь о медведе, попробуйте нащупать, что у него в глубине пасти."],
    "de":["Schaut euch das Maul des Bären an.","Wenn ihr den Bären meint, tastet vorsichtig in seinem Maul. Was spürt ihr?"],
    "en":["Take a closer look inside the bear's mouth.","If you mean the bear, what can you feel inside its mouth?"]
  }$lines$;
  lang text;
BEGIN
  FOREACH lang IN ARRAY ARRAY['ru','de','en'] LOOP
    IF card#>>ARRAY['levels',lang,'1'] = stock->lang->>0
       AND card#>>ARRAY['recordings',lang,'1'] IS NULL THEN
      card := jsonb_set(card,ARRAY['levels',lang,'1'],stock->lang->1);
    END IF;
  END LOOP;
  RETURN jsonb_set(card,'{observations}',coalesce(card->'observations','[]') || jsonb_build_array(observation));
END $$;

UPDATE krampus_radio_book b SET cards=(
  SELECT jsonb_agg(CASE WHEN card->>'id'='ankh' THEN pg_temp.krampus_bear_mouth(card) ELSE card END ORDER BY pos)
  FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS c(card,pos)
), revision=b.revision+1
FROM games g JOIN rooms r ON r.id=g.room_id
WHERE b.game_id=g.id AND lower(r.name)='krampus house' AND b.cards @> '[{"id":"ankh"}]';
