DROP TRIGGER IF EXISTS trg_sync_camera_room_to_zones ON cameras;
DROP FUNCTION IF EXISTS sync_camera_room_to_zones();

DROP TABLE IF EXISTS ai_capture_sessions;
DROP TABLE IF EXISTS activity_dataset_samples;
DROP TABLE IF EXISTS activity_model_releases;
DROP TABLE IF EXISTS activity_events;
DROP TABLE IF EXISTS activity_settings;
DROP TABLE IF EXISTS camera_headset_events;
DROP TABLE IF EXISTS camera_headset_states;
DROP TABLE IF EXISTS camera_headset_zones;
DROP TABLE IF EXISTS camera_ai_events;
DROP TABLE IF EXISTS camera_ai_states;

ALTER TABLE cameras
  DROP COLUMN IF EXISTS ai_enabled,
  DROP COLUMN IF EXISTS tracking_enabled,
  DROP COLUMN IF EXISTS analysis_enabled,
  DROP COLUMN IF EXISTS headset_tracking_enabled;

ALTER TABLE rooms DROP COLUMN IF EXISTS expected_headset_count;
