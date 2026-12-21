#!/usr/bin/env bash
# Test on a fresh private PostgreSQL socket; never inherits app DB or provider credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."
scratch=$(mktemp -d /tmp/fixture-pg.XXXXX)
trap 'pg_ctl -D "$scratch/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$scratch"' EXIT
initdb -D "$scratch/data" -U demo -A trust --no-locale >/dev/null
pg_ctl -D "$scratch/data" -o "-h '' -k '$scratch'" -l "$scratch/log" -w start >/dev/null
createdb -h "$scratch" -U demo walkthrough_check
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=production DATABASE_URL="postgresql:///walkthrough_check?user=demo&host=$scratch" AI_INTEGRATIONS_GEMINI_API_KEY=fixture AI_INTEGRATIONS_OPENAI_API_KEY=fixture PLAYWRIGHT_BROWSERS_PATH="$PWD/.cache/ms-playwright" node_modules/.bin/tsx scripts/walkthrough-demo/check.ts
