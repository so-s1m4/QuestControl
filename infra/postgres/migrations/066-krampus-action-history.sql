CREATE TABLE krampus_radio_action (
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action text NOT NULL,
  observed_at timestamptz NOT NULL,
  PRIMARY KEY(session_id,action)
);
-- Reuse the administrator's follow-up wording for each mechanism. Use a distinct
-- historical condition, so the operator can tell an earlier action from a live input.
WITH mapping(card_id,signal,value,action,reason) AS (VALUES
 ('ankh','rope','1','pulledRope','В этой игре уже зафиксировано натяжение верёвки у медведя.'),
 ('crystal','mask','1','activatedMask','В этой игре уже срабатывал геркон маски.'),
 ('knife','bearItem','1','triggeredTooth','В этой игре уже срабатывал геркон у зуба медведя.'),
 ('tooth','bearItem','1','triggeredTooth','В этой игре уже срабатывал геркон у зуба медведя.'),
 ('tiles','puzzle15','triggered','reachedTileThreshold','В этой игре вход пятнашек уже достигал порога отпускания замка.'))
UPDATE krampus_radio_book b SET cards=(SELECT jsonb_agg(
 CASE WHEN remembered.rule IS NULL THEN card ELSE jsonb_set(card,'{sensorHints}',
 jsonb_build_array(remembered.rule)|| (card->'sensorHints')) END ORDER BY pos)
 FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS entries(card,pos)
 LEFT JOIN LATERAL (
   SELECT rule || jsonb_build_object('reason',m.reason,'when',jsonb_build_array(jsonb_build_array(m.action,1))) AS rule
   FROM mapping m CROSS JOIN jsonb_array_elements(card->'sensorHints') rule
   WHERE m.card_id=card->>'id' AND jsonb_array_length(rule->'when')=1
     AND rule#>>'{when,0,0}'=m.signal AND rule#>>'{when,0,1}'=m.value LIMIT 1
 ) remembered ON true),revision=revision+1 FROM games g JOIN rooms r ON r.id=g.room_id
 WHERE b.game_id=g.id AND lower(r.name)='krampus house';
