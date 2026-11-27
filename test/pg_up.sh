#!/bin/bash
# Поднимает локальный PostgreSQL для тестов базы и накатывает схему.
# Использование: test/pg_up.sh   (каждый раз пересоздаёт базу `lingo` с нуля)
# Нужен PostgreSQL 16 (/usr/lib/postgresql/16) и права su postgres — это тест для облачной
# рабочей среды Claude, не для Mac.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
PGBIN=/usr/lib/postgresql/16/bin
D=/tmp/pgtest
if [ ! -d "$D/data" ]; then
  mkdir -p "$D" && chown postgres:postgres "$D"
  su postgres -c "$PGBIN/initdb -D $D/data -U postgres --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null"
fi
if ! su postgres -c "$PGBIN/pg_ctl -D $D/data status" >/dev/null 2>&1; then
  rm -f "$D/data/postmaster.pid"
  su postgres -c "$PGBIN/pg_ctl -D $D/data -o '-k $D -p 55432 -c listen_addresses=' -l $D/log.txt -w start" >/dev/null
fi
P="psql -h $D -p 55432 -U postgres -v ON_ERROR_STOP=1 -q"
$P -c "drop database if exists lingo" >/dev/null
$P -c "drop role if exists anon" -c "drop role if exists authenticated" -c "drop role if exists service_role" >/dev/null
$P -c "create database lingo" >/dev/null
$P -d lingo -f "$HERE/supabase_shim.sql"
$P -d lingo -c "revoke all on schema public from public"
$P -d lingo -f "$ROOT/supabase/schema.sql"
$P -d lingo -f "$HERE/seed.sql"
echo "pg up, schema applied"
