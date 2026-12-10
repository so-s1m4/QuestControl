ALTER TABLE krampus_radio_draft ALTER COLUMN puzzle DROP NOT NULL,
  ADD COLUMN question_key uuid;
