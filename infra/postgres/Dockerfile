FROM postgres:16-alpine

COPY init.sql /docker-entrypoint-initdb.d/001-init.sql
COPY migrations /migrations
COPY adopt-migration-ledger.sql /usr/local/share/questcontrol/adopt-migration-ledger.sql
COPY migrate.sh /usr/local/bin/questcontrol-migrate
