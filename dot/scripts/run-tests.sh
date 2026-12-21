#!/usr/bin/env bash
# Runs the automated test suite for the Release Gate (and any future *.test.ts
# files added under tests/). Uses Node's built-in test runner with tsx as the
# TypeScript loader so we don't need to edit package.json.
#
# Usage:
#   ./scripts/run-tests.sh                  # run all tests
#   ./scripts/run-tests.sh tests/foo.test.ts  # run a single file
set -euo pipefail
cd "$(dirname "$0")/.."

# --test-force-exit: some tests import the real @shared/db / server modules
# which open long-lived handles (pg session Pool, websocket manager). Without
# forcing exit the runner hangs after all tests pass. Safe for stub-only tests.
if [ "$#" -gt 0 ]; then
  exec node --import tsx --test --test-force-exit "$@"
fi

# Default: run every *.test.ts under tests/
shopt -s nullglob
files=(tests/*.test.ts)
if [ "${#files[@]}" -eq 0 ]; then
  echo "No test files found under tests/"
  exit 0
fi
exec node --import tsx --test --test-force-exit "${files[@]}"
