ALTER TABLE krampus_radio_book ADD COLUMN writer text NOT NULL DEFAULT 'qwen'
  CHECK (writer IN ('qwen','book'));
ALTER TABLE krampus_radio_draft ADD COLUMN accepted_at timestamptz,
  ADD COLUMN started_at timestamptz, ADD COLUMN finished_at timestamptz;
ALTER TABLE krampus_radio_state ADD COLUMN listen_nonce text;
