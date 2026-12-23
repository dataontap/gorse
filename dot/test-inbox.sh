#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
store=$(mktemp -d /tmp/dot-inbox-test.XXXXXXXX)
trap 'pg_ctl -D "$store/pg" -m immediate stop >/dev/null || true; rm -rf "$store"' EXIT
initdb -D "$store/pg" -A trust -U dot --no-locale -E UTF8 >/dev/null
pg_ctl -D "$store/pg" -o "-h '' -k $store -p 5583" -l "$store/log" start
createdb -h "$store" -p 5583 -U dot dot_preview
export DOT_ISOLATED_INBOX_TEST=1 NODE_ENV=test DOT_DATABASE_URL="postgresql://dot@localhost:5583/dot_preview?host=$store"
unset DOT_SUPPORT_KEY DOT_SUPPORT_WEBHOOK_SECRET DOT_SUPPORT_FORWARD_TO REPLIT_DEPLOYMENT
node_modules/.bin/drizzle-kit push > "$store/schema.log"
psql -h "$store" -p 5583 -U dot -d dot_preview -v ON_ERROR_STOP=1 -f inbox.sql -f inbox-claims.psql -f inbox.sql -f inbox-claims.psql >/dev/null
node --import tsx --test --test-force-exit server/inbox/inbox.test.ts
