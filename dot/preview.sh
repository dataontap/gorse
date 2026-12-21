#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
store="$(cd .. && pwd)/.dot-dev"
umask 077
mkdir -p "$store"
if [[ ! -f "$store/pg/PG_VERSION" ]]; then
  initdb -D "$store/pg" -A trust -U dot --no-locale -E UTF8 >/dev/null
fi
if ! pg_ctl -D "$store/pg" status >/dev/null; then
  pg_ctl -D "$store/pg" -o "-h '' -k $store -p 5556" -l "$store/log" start
fi
pg=( -h "$store" -p 5556 -U dot )
if ! psql "${pg[@]}" -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='dot_preview'" | grep -qx 1; then
  createdb "${pg[@]}" dot_preview
fi
export DOT_DATABASE_URL="postgresql://dot@localhost:5556/dot_preview?host=$store"
if [[ $(psql "${pg[@]}" -d dot_preview -Atc "SELECT to_regclass('public.users') IS NULL") == t ]]; then
  node_modules/.bin/drizzle-kit push
  psql "${pg[@]}" -d dot_preview -c "SELECT count(*) FROM users" >/dev/null
fi
psql "${pg[@]}" -v ON_ERROR_STOP=1 -d dot_preview -f preview-session.sql
psql "${pg[@]}" -v ON_ERROR_STOP=1 -d dot_preview -f checkout.sql
exec node launch.mjs
