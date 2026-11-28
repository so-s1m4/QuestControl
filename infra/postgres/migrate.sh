#!/bin/sh
set -eu

export LC_ALL=C

run_psql() {
  psql --no-psqlrc --no-password --set=ON_ERROR_STOP=1 \
    --host postgres --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" "$@"
}

run_psql --file=/usr/local/share/questcontrol/adopt-migration-ledger.sql

for migration in /migrations/*.sql; do
  run_psql --file=- --set="migration_file=$migration" --set="migration_version=${migration##*/}" <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('questcontrol-schema-migrations'));
SELECT NOT EXISTS (
  SELECT 1 FROM schema_migrations WHERE version = :'migration_version'
) AS pending \gset
\if :pending
  \echo Applying :migration_version
  \i :migration_file
  INSERT INTO schema_migrations (version) VALUES (:'migration_version');
\endif
COMMIT;
SQL
done
