#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
store="$(cd .. && pwd)/.dot-dev"
umask 077
mkdir -p "$store"
if [[ ! -f "$store/pg/PG_VERSION" ]]; then
  initdb -D "$store/pg" -A trust -U dot --no-locale -E UTF8 >/dev/null
fi
# After a workspace restart an old lock's PID can belong to another program,
# which stops PostgreSQL from starting. Clear only locks not held by postgres.
for lock in "$store/pg/postmaster.pid" "$store/.s.PGSQL.5556.lock"; do
  [[ -f "$lock" ]] || continue
  pid=$(head -1 "$lock" | tr -d ' ')
  if [[ "$(basename "$(readlink "/proc/$pid/exe" 2>/dev/null || true)")" != *postgres* ]]; then
    rm -f "$lock"
  fi
done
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
psql "${pg[@]}" -v ON_ERROR_STOP=1 -d dot_preview -f checkout.sql -f payg-plan.sql -f payg-validity.sql -f inbox.sql -f inbox-claims.psql -f agents.sql -f migrations/0033_communications_policy.sql
exec node launch.mjs
