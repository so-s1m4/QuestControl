ALTER TABLE krampus_radio_book ALTER COLUMN voice SET DEFAULT 'sturm';

UPDATE krampus_radio_book b SET voice='sturm', revision=revision+1
FROM games g JOIN rooms r ON r.id=g.room_id
WHERE b.game_id=g.id AND lower(r.name)='krampus house'
  AND b.voice IN ('winter','frost');
