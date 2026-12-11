ALTER TABLE krampus_radio_book DROP CONSTRAINT krampus_radio_book_writer_check;
ALTER TABLE krampus_radio_book ADD CHECK (writer IN ('luna','qwen','book'));
ALTER TABLE krampus_radio_book ALTER COLUMN writer SET DEFAULT 'luna';
UPDATE krampus_radio_book b SET writer='luna',revision=revision+1
FROM games g JOIN rooms r ON r.id=g.room_id
WHERE g.id=b.game_id AND lower(r.name)='krampus house' AND b.writer='qwen';
