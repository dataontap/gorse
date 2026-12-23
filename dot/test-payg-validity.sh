#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
store=$(mktemp -d /tmp/dot-validity.XXXXXXXX)
trap 'pg_ctl -D "$store/pg" -m immediate stop >/dev/null || true; rm -rf "$store"' EXIT
initdb -D "$store/pg" -A trust -U dot --no-locale -E UTF8 >/dev/null
start(){ pg_ctl -D "$store/pg" -o "-h '' -k $store -p 5557" -l "$store/log" start; }
start
createdb -h "$store" -p 5557 -U dot dot_preview
export NODE_ENV=test DOT_DATABASE_URL="postgresql://dot@localhost:5557/dot_preview?host=$store"
psql -h "$store" -p 5557 -U dot -d dot_preview -v ON_ERROR_STOP=1 -f payg-validity.sql
DOT_VALIDITY_PHASE=stage node --import tsx --test tests/payg-validity.test.ts
pg_ctl -D "$store/pg" stop
start
DOT_VALIDITY_PHASE=reopen node --import tsx --test tests/payg-validity.test.ts
