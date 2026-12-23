#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
store=$(mktemp -d /tmp/dot-checkout-test.XXXXXXXX)
trap 'pg_ctl -D "$store/pg" -m immediate stop >/dev/null || true; rm -rf "$store"' EXIT
initdb -D "$store/pg" -A trust -U dot --no-locale -E UTF8 >/dev/null
pg_ctl -D "$store/pg" -o "-h '' -k $store -p 5557" -l "$store/log" start
createdb -h "$store" -p 5557 -U dot dot_preview
export DOT_ISOLATED_CHECKOUT_TEST=1 NODE_ENV=test DOT_DATABASE_URL="postgresql://dot@localhost:5557/dot_preview?host=$store"
psql -h "$store" -p 5557 -U dot -d dot_preview -v ON_ERROR_STOP=1 -c 'CREATE TABLE users(id varchar PRIMARY KEY)' -f checkout.sql -f checkout.sql
node --input-type=module -e "import {runMigrations} from 'stripe-replit-sync';await runMigrations({databaseUrl:process.env.DOT_DATABASE_URL})"
export SESSION_SECRET=fixture-session CLERK_PUBLISHABLE_KEY="pk_test_$(printf 'fixture.clerk.accounts.dev$' | base64)" REPLIT_DEV_DOMAIN=preview.example.test
unset DOT_TOKEN_MINTING DOT_TEST_MINT DOT_ESIM_EMAIL_KEY CLERK_SIGNIN_RECOVERY_ACCOUNTS
node --import tsx --test --test-force-exit server/checkout/fulfill.test.ts
