#!/bin/bash
# Post-merge hook: mirror to GitLab, then install dependencies.
#
# IMPORTANT: we deliberately do NOT use `set -e` here. Under `set -e` a
# failure in `npm install` aborted the whole script before the GitLab mirror
# push ran, so a transient error — or the configured hook timeout — could
# silently leave the mirror behind. Instead we:
#   - run the best-effort GitLab mirror sync first, before any bounded setup
#     work can consume the hook's time budget;
#   - run each setup step, capture its exit code, and keep going;
#   - exit with the first real setup failure so the platform alert still
#     fires and setup keeps failing loud.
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

# Sync the freshly-merged commit to the GitLab mirror.
# This must NEVER fail the post-merge step — the merge into Replit's main
# is the source of truth; the GitLab push is best-effort. We log the
# outcome but never let it change FINAL_STATUS.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -x "$SCRIPT_DIR/gitlab-sync.sh" ]; then
  echo "[post-merge] Mirroring commit to GitLab..."
  if "$SCRIPT_DIR/gitlab-sync.sh" main; then
    echo "[post-merge] GitLab mirror sync OK."
  else
    echo "[post-merge] GitLab mirror sync FAILED (continuing). See docs/gitlab-sync.md." >&2
  fi
else
  echo "[post-merge] GitLab mirror sync script is missing or not executable (continuing)." >&2
fi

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
