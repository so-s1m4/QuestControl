-- Existing keys retain their original expiry. NULL designates an explicitly non-expiring key.
ALTER TABLE external_api_keys ALTER COLUMN expires_at DROP NOT NULL;
