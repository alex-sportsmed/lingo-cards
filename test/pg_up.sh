#!/bin/bash
# Поднимает локальный PostgreSQL для тестов базы и накатывает схему.
# Использование: test/pg_up.sh   (каждый раз пересоздаёт базу `lingo` с нуля)
# Linux (облачная среда Claude): PostgreSQL 16 в /usr/lib/postgresql/16, запуск через su postgres.
# Mac: brew install postgresql@16; сервер работает от текущего пользователя, суперпользователь
# кластера всё равно называется postgres. Регистр не-ASCII букв в lower() — через ICU, как на glibc.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
D=/tmp/pgtest
if [ "$(uname)" = "Darwin" ]; then
  PGBIN="$(brew --prefix postgresql@16 2>/dev/null)/bin"
  [ -x "$PGBIN/initdb" ] || { echo "нужен PostgreSQL 16: brew install postgresql@16" >&2; exit 1; }
  run() { bash -c "$1"; }
  INITLOC="--locale=C.UTF-8 --locale-provider=icu --icu-locale=und"
else
  PGBIN=/usr/lib/postgresql/16/bin
  run() { su postgres -c "$1"; }
  INITLOC="--locale=C.UTF-8"
fi
if [ ! -d "$D/data" ]; then
  mkdir -p "$D"
  [ "$(uname)" = "Darwin" ] || chown postgres:postgres "$D"
  run "$PGBIN/initdb -D $D/data -U postgres --auth=trust -E UTF8 $INITLOC >/dev/null"
fi
if ! run "$PGBIN/pg_ctl -D $D/data status" >/dev/null 2>&1; then
  rm -f "$D/data/postmaster.pid"
  run "$PGBIN/pg_ctl -D $D/data -o '-k $D -p 55432 -c listen_addresses=' -l $D/log.txt -w start" >/dev/null
fi
P="$PGBIN/psql -h $D -p 55432 -U postgres -v ON_ERROR_STOP=1 -q"
$P -c "drop database if exists lingo" >/dev/null
$P -c "drop role if exists anon" -c "drop role if exists authenticated" -c "drop role if exists service_role" >/dev/null
$P -c "create database lingo" >/dev/null
$P -d lingo -f "$HERE/supabase_shim.sql"
$P -d lingo -c "revoke all on schema public from public"
$P -d lingo -f "$ROOT/supabase/schema.sql"
$P -d lingo -f "$HERE/seed.sql"
echo "pg up, schema applied"
