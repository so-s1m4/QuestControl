#!/bin/sh
set -eu
psql --set=ON_ERROR_STOP=1 --username postgres --dbname postgres --set=pass="$QC_DB_PASSWORD" <<'SQL'
CREATE ROLE quest LOGIN PASSWORD :'pass';
CREATE DATABASE quest OWNER quest;
SQL
psql --set=ON_ERROR_STOP=1 --username quest --dbname quest --file=/qc-init.sql
