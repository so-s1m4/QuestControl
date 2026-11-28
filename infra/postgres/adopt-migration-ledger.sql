BEGIN;
SELECT pg_advisory_xact_lock(hashtext('questcontrol-schema-migrations'));

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Old Portainer images applied these files in order, with ON_ERROR_STOP.
-- Recognize the complete old schema before recording its migration history.
-- A fresh init.sql already contains the work-time index, so it is not enough.
INSERT INTO schema_migrations (version)
SELECT version
FROM (VALUES
  ('002-camera-management.sql'),
  ('003-role-permissions.sql'),
  ('004-location-access.sql'),
  ('005-krampus-poelten.sql'),
  ('006-lsc-camera-krampus.sql'),
  ('007-remove-krampus-location.sql'),
  ('008-location-plans.sql'),
  ('009-pseudonymous-player-history.sql'),
  ('010-external-bookings.sql'),
  ('011-vr-central-products.sql'),
  ('012-zones-games-products.sql'),
  ('013-escapers-game-catalog.sql'),
  ('014-wien-game-catalog.sql'),
  ('015-wien-vr-catalog-after-import.sql'),
  ('016-voice-hints.sql'),
  ('017-doorbell-calls.sql'),
  ('018-vr-session-logs.sql'),
  ('019-camera-access.sql'),
  ('020-camera-share-qr.sql'),
  ('021-work-schedules-booking-confirmations.sql'),
  ('022-work-time-entries.sql'),
  ('023-user-account-settings.sql'),
  ('024-work-time-external-bookings.sql'),
  ('025-session-inventory.sql'),
  ('026-google-sheets-settings.sql'),
  ('027-session-sheet-sync.sql'),
  ('028-session-record-rollbacks.sql'),
  ('029-telegram-notifications.sql'),
  ('030-documents.sql'),
  ('031-document-library.sql'),
  ('032-camera-ai-intelligence.sql'),
  ('033-vr-headset-tracking.sql'),
  ('034-headset-zones-room-scope.sql'),
  ('035-ai-capture-sessions.sql'),
  ('036-activity-intelligence.sql'),
  ('037-activity-camera-integrity.sql'),
  ('038-ai-auto-capture-sessions.sql'),
  ('039-camera-archive.sql'),
  ('040-checkin-outbox.sql'),
  ('041-session-work-time.sql')
) AS historical(version)
WHERE NOT EXISTS (SELECT 1 FROM schema_migrations)
  AND to_regclass('inventory_items_game_idx') IS NOT NULL
  AND to_regclass('session_inventory_deductions') IS NOT NULL
  AND to_regclass('document_library_files') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = to_regclass('activity_dataset_samples')
      AND conname = 'activity_dataset_samples_camera_id_fkey'
  )
  AND to_regclass('work_time_entries_session_id_idx') IS NOT NULL
  AND to_regclass('checkin_reservations') IS NOT NULL
  AND to_regclass('checkin_submissions_pending_idx') IS NOT NULL;

COMMIT;
