#!/bin/bash
# Post-merge hook: install dependencies and prepare development data.
#
# `set -e` is deliberately not used: each step runs, its exit code is captured,
# and the script exits with the first failure.
#
# Apply the reviewed communications migration to DEVELOPMENT explicitly.
# Do not rely on startup jobs (which may be disabled), or run a broad schema
# push that could remove unrelated tables. Production schema belongs to Publish.

set -uo pipefail

FINAL_STATUS=0

run_step() {
  local desc="$1"; shift
  echo "[post-merge] ${desc}..."
  if "$@"; then
    echo "[post-merge] ${desc} OK."
  else
    local rc=$?
    echo "[post-merge] ERROR: ${desc} failed (exit ${rc})." >&2
    # Preserve the FIRST failure as the script's exit code.
    if [ "$FINAL_STATUS" -eq 0 ]; then
      FINAL_STATUS=$rc
    fi
  fi
}

run_step "npm install" npm install
run_step "development communications schema" env NODE_ENV=development node scripts/setup-communications-development.mjs
run_step "development native top-up routines" env NODE_ENV=development node scripts/setup-native-reservation-development.mjs

if [ "${REPLIT_DEPLOYMENT:-}" != "1" ]; then
  run_step "subscriber portal rehearsal" env NODE_ENV=development npx --no-install tsx scripts/setup-subscriber-portal.ts rehearse
  run_step "subscriber portal defaults" env NODE_ENV=development npx --no-install tsx scripts/setup-subscriber-portal.ts apply
  run_step "reviewed starter walkthroughs (development only)" env NODE_ENV=development npx --no-install tsx scripts/install-walkthrough-defaults.ts
fi

if [ "$FINAL_STATUS" -ne 0 ]; then
  echo "[post-merge] Completed with errors (exit ${FINAL_STATUS}); see logs above." >&2
fi
exit "$FINAL_STATUS"
