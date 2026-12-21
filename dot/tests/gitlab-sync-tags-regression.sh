#!/usr/bin/env bash
# Isolated regression coverage for scripts/gitlab-sync.sh tag retry behavior.
# It replaces git with a stateful local mock; no network or real repository
# refs are read or written.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SANDBOX="$(mktemp -d)"
trap 'rm -rf "$SANDBOX"' EXIT

STATE="$SANDBOX/state"
MOCK_BIN="$SANDBOX/bin"
SYNC="$SANDBOX/gitlab-sync.sh"
mkdir -p "$STATE" "$MOCK_BIN"
cp "$ROOT/scripts/gitlab-sync.sh" "$SYNC"
chmod +x "$SYNC"

cat > "$MOCK_BIN/git" <<'MOCK_GIT'
#!/usr/bin/env bash
set -euo pipefail

state="${MOCK_STATE:?MOCK_STATE is required}"
local_tags="$state/local-tags"
remote_tags="$state/remote-tags"
commit="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

tag_sha() {
  local file="$1" tag="$2"
  [ -f "$file" ] || return 0
  awk -v tag="$tag" '$1 == tag { print $2; exit }' "$file"
}

case "${1:-}" in
  check-ref-format)
    exit 0
    ;;
  config)
    [ "${2:-}" = "--get" ] && [ "${3:-}" = "remote.origin.url" ]
    printf '%s\n' "https://gitlab.com/example/project"
    ;;
  push)
    printf '%s\n' "$*" >> "$state/push-commands"
    if [[ " $* " != *" refs/tags/"* ]]; then
      printf '%s\n' "branch push accepted"
      exit 0
    fi
    if [ "${MOCK_TAG_PUSH_MODE:-success}" = "fail" ]; then
      printf '%s\n' "remote: simulated tag push failure" >&2
      exit 1
    fi
    for refspec in "$@"; do
      case "$refspec" in
        refs/tags/*:refs/tags/*)
          tag="${refspec#refs/tags/}"
          tag="${tag%%:*}"
          sha="$(tag_sha "$local_tags" "$tag")"
          [ -n "$sha" ]
          printf '%s %s\n' "$tag" "$sha" >> "$remote_tags"
          ;;
      esac
    done
    printf '%s\n' "tag push accepted"
    ;;
  fetch)
    if [ "${MOCK_TAG_FETCH_FAIL:-0}" = "1" ]; then
      printf '%s\n' "fatal: simulated remote tag fetch failure" >&2
      exit 9
    fi
    printf '%s\n' "tag fetch accepted"
    ;;
  ls-remote)
    if [ -f "$remote_tags" ]; then
      awk '{ print $2 " refs/tags/" $1 }' "$remote_tags"
    fi
    ;;
  log)
    printf '%s\n' "$commit Published your App"
    ;;
  show)
    printf '%s\n' "2026-09-14"
    ;;
  tag)
    if [ "${2:-}" = "--points-at" ]; then
      sha="${3:-}"
      [ -f "$local_tags" ] && awk -v sha="$sha" '$2 == sha { print $1 }' "$local_tags"
      exit 0
    fi
    tag="${2:?tag name required}"
    sha="${3:?tag target required}"
    printf '%s %s\n' "$tag" "$sha" >> "$local_tags"
    ;;
  rev-parse)
    if [ "${2:-}" = "-q" ] && [ "${3:-}" = "--verify" ]; then
      tag="${4#refs/tags/}"
      [ -n "$(tag_sha "$local_tags" "$tag")" ]
      exit $?
    fi
    printf '%s\n' "$commit"
    ;;
  *)
    printf 'unexpected git mock invocation: %s\n' "$*" >&2
    exit 97
    ;;
esac
MOCK_GIT
chmod +x "$MOCK_BIN/git"

assert_contains() {
  local needle="$1" file="$2"
  grep -Fq -- "$needle" "$file" || {
    printf 'expected output to contain: %s\n' "$needle" >&2
    cat "$file" >&2
    exit 1
  }
}

assert_tag() {
  local file="$1" expected_tag="$2" expected_sha="$3"
  grep -Fxq -- "$expected_tag $expected_sha" "$file" || {
    printf 'expected %s to contain %s %s\n' "$file" "$expected_tag" "$expected_sha" >&2
    exit 1
  }
}

run_sync() {
  local output="$1"
  PATH="$MOCK_BIN:$PATH" \
  MOCK_STATE="$STATE" \
  GITLAB_TOKEN="mock-token-not-a-secret" \
  "$SYNC" main > "$output" 2>&1
}

COMMIT="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
TAG="deploy-2026-09-14"

# First run creates a local tag, but the simulated remote tag push fails.
# The tag must remain eligible for a later retry rather than being skipped.
MOCK_TAG_PUSH_MODE=fail run_sync "$SANDBOX/first.out"
assert_contains "Release tag push failed" "$SANDBOX/first.out"
assert_tag "$STATE/local-tags" "$TAG" "$COMMIT"
[ ! -s "$STATE/remote-tags" ]

# A later successful tag inventory shows the tag is not remote, so the script
# retries the existing local ref instead of silently deduplicating it.
MOCK_TAG_PUSH_MODE=success run_sync "$SANDBOX/retry.out"
assert_contains "Retrying local release tag '$TAG'" "$SANDBOX/retry.out"
assert_contains "Pushed 1 release tag(s) to GitLab." "$SANDBOX/retry.out"
assert_tag "$STATE/remote-tags" "$TAG" "$COMMIT"

# If the tag fetch itself fails, the script does not create a local-only tag
# or use its local tag set as a substitute for the remote inventory.
rm -f "$STATE/local-tags" "$STATE/remote-tags"
MOCK_TAG_FETCH_FAIL=1 run_sync "$SANDBOX/fetch-failure.out"
assert_contains "Could not fetch existing deploy tags from GitLab" "$SANDBOX/fetch-failure.out"
assert_contains "Skipping release-tag creation/retry" "$SANDBOX/fetch-failure.out"
assert_contains "OUTCOME: tags pushed=0 failed=1 reason=remote-tag-fetch" "$SANDBOX/fetch-failure.out"
[ ! -e "$STATE/local-tags" ]

# The connected proxy mode needs no manual token, and an approved reporting
# target changes only the non-force branch refspec. Other sources are refused.
PATH="$MOCK_BIN:$PATH" MOCK_STATE="$STATE" GITLAB_SYNC_AUTH=proxy GITLAB_TOKEN="" \
  GITLAB_SYNC_TARGET_BRANCH=replit-main GITLAB_TAGS_DISABLED=1 \
  "$SYNC" main > "$SANDBOX/proxy.out" 2>&1
assert_contains "main:replit-main" "$STATE/push-commands"
if grep -q -- '--force' "$STATE/push-commands"; then
  echo "routine synchronization must not force-push" >&2
  exit 1
fi
if PATH="$MOCK_BIN:$PATH" MOCK_STATE="$STATE" GITLAB_SYNC_AUTH=proxy \
  GITLAB_SYNC_TARGET_BRANCH=replit-main "$SYNC" feature > "$SANDBOX/refused.out" 2>&1; then
  echo "configured reporting targets must refuse a task branch" >&2
  exit 1
fi
assert_contains "Only the authoritative main branch" "$SANDBOX/refused.out"

printf '%s\n' "gitlab-sync tag retry regression tests passed"