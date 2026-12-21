#!/usr/bin/env bash
# Push a branch to the GitLab `origin` remote using the selected auth mode.
#
# - Reads GITLAB_TOKEN from the environment at runtime only.
# - Never writes the token to disk (no .netrc, no tracked file).
# - Exits non-zero with a clear message if the token is missing,
#   the remote is misconfigured, or the push fails.
#
# Usage:
#   GITLAB_TOKEN=... scripts/gitlab-sync.sh           # push current branch
#   GITLAB_TOKEN=... scripts/gitlab-sync.sh main      # push a specific branch
#   GITLAB_SYNC_DISABLED=1 scripts/gitlab-sync.sh     # no-op (used to disable)
#   GITLAB_TAGS_DISABLED=1 scripts/gitlab-sync.sh     # push branch but skip release tags
#   GITLAB_SYNC_AUTH=proxy scripts/gitlab-sync.sh main # use connected Git proxy
#   GITLAB_SYNC_TARGET_BRANCH=replit-main scripts/gitlab-sync.sh main # approved target
#
# Release tagging:
#   After a successful branch push, recent commits whose subject matches
#   the publish pattern ("Published your App" / "deploy") are tagged with
#   a lightweight `deploy-YYYY-MM-DD` tag (suffixed `.2`, `.3`, ... when
#   the same day already has a tag) and the tags are pushed to GitLab.
#   This is best-effort: tagging failures never change the exit code, and
#   the deployment timeline (getGitlabDeployments) shows tagged releases
#   with the tag badge.

set -u
set -o pipefail

# Git invokes this private mode as its credential helper. The token remains
# solely in the inherited environment: it is neither added to a URL nor passed
# as a command-line argument. Do not invoke this mode manually.
if [ "${1:-}" = "--credential-helper" ]; then
  while IFS= read -r line; do
    [ -z "$line" ] && break
  done
  if [ -z "${GITLAB_TOKEN:-}" ]; then
    exit 1
  fi
  printf 'username=oauth2\npassword=%s\n\n' "$GITLAB_TOKEN"
  exit 0
fi

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"

log() { printf '[gitlab-sync] %s\n' "$*"; }
err() { printf '[gitlab-sync] ERROR: %s\n' "$*" >&2; }
# Single, greppable machine-readable result line. Grep for
# "[gitlab-sync] OUTCOME:" to find the result of any sync run.
outcome() { printf '[gitlab-sync] OUTCOME: %s\n' "$*"; }

# Supply Git's smart-HTTP credentials from the process environment without
# placing the token in a remote URL, a git -c argument, or a temporary file.
git_with_auth() {
  if [ "${GITLAB_SYNC_AUTH:-token}" = "proxy" ]; then
    # Replit's Git provider proxy injects the connected account outside the
    # sandbox. No PAT is read, stored, passed to Git or substituted in URLs.
    GIT_TERMINAL_PROMPT=0 git "$@"
    return $?
  fi
  GIT_TERMINAL_PROMPT=0 \
  GIT_CONFIG_COUNT=1 \
  GIT_CONFIG_KEY_0=credential.helper \
  GIT_CONFIG_VALUE_0="!${SCRIPT_PATH} --credential-helper" \
  git "$@"
}

# Output is not expected to contain credentials because the helper keeps them
# out of URLs and arguments. Still redact common credential-shaped fragments
# without interpolating the secret into a command.
scrub_output() {
  sed -E \
    -e 's|(Authorization: Basic )[A-Za-z0-9+/=]+|\1***|g' \
    -e 's|(oauth2:)[^@[:space:]]+@|\1***@|g' \
    -e 's|(PRIVATE-TOKEN: )[[:graph:]]+|\1***|g'
}

if [ "${GITLAB_SYNC_DISABLED:-0}" = "1" ]; then
  log "GITLAB_SYNC_DISABLED=1 — skipping push to GitLab."
  exit 0
fi

case "${GITLAB_SYNC_AUTH:-token}" in
  token|proxy) ;;
  *) err "GITLAB_SYNC_AUTH must be token or proxy."; exit 1 ;;
esac
if [ "${GITLAB_SYNC_AUTH:-token}" = "token" ] && [ -z "${GITLAB_TOKEN:-}" ]; then
  err "GITLAB_TOKEN is not set. Add it to Replit Secrets or export it before running."
  err "To intentionally skip the sync, set GITLAB_SYNC_DISABLED=1."
  exit 1
fi

BRANCH="${1:-}"
if [ -z "$BRANCH" ]; then
  BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
fi
if [ -z "$BRANCH" ] || [ "$BRANCH" = "HEAD" ]; then
  err "Could not determine current branch (detached HEAD?). Pass a branch name explicitly."
  exit 1
fi
TARGET_BRANCH="${GITLAB_SYNC_TARGET_BRANCH:-$BRANCH}"
if [ -n "${GITLAB_SYNC_TARGET_BRANCH:-}" ]; then
  if [ "$BRANCH" != "main" ]; then
    err "A reporting target is configured. Only the authoritative main branch may be synchronized."
    exit 1
  fi
  if ! git check-ref-format --branch "$TARGET_BRANCH" >/dev/null 2>&1; then
    err "Invalid GITLAB_SYNC_TARGET_BRANCH."
    exit 1
  fi
fi

ORIGIN_URL="$(git config --get remote.origin.url 2>/dev/null || true)"
if [ -z "$ORIGIN_URL" ]; then
  err "No 'origin' remote configured. Add one pointing at the GitLab project."
  exit 1
fi

# Require an https://gitlab.com/... origin so we know how to inject the token.
case "$ORIGIN_URL" in
  https://gitlab.com/*) ;;
  *)
    err "origin is '$ORIGIN_URL'; expected an https://gitlab.com/... URL. Refusing to push."
    exit 1
    ;;
esac

log "Pushing source '$BRANCH' to GitLab target '$TARGET_BRANCH'..."

# Authenticate with Git's credential-helper protocol. The helper gets the
# token only through its inherited environment, keeping it out of remote URLs,
# process arguments, and tracked files. Normalize the URL to end in `.git` so
# GitLab does not redirect us to a different endpoint and prompt for auth.
PUSH_URL="$ORIGIN_URL"
case "$PUSH_URL" in
  *.git) ;;
  *) PUSH_URL="${PUSH_URL%/}.git" ;;
esac
PUSH_OUTPUT="$(git_with_auth push --no-verify "$PUSH_URL" "$BRANCH:$TARGET_BRANCH" 2>&1)"
PUSH_STATUS=$?

# Defense-in-depth: scrub anything that vaguely resembles a token from
# output before printing it.
SAFE_OUTPUT="$(printf '%s\n' "$PUSH_OUTPUT" \
  | scrub_output)"

if [ $PUSH_STATUS -ne 0 ]; then
  err "git push failed (exit $PUSH_STATUS):"
  printf '%s\n' "$SAFE_OUTPUT" >&2

  # Classify the failure so logs carry a single greppable reason and an
  # explicit, actionable next step. Matching is done against the already
  # token-scrubbed output, so nothing sensitive is inspected or printed.
  REASON="unknown"
  case "$SAFE_OUTPUT" in
    *non-fast-forward*|*"fetch first"*|*"Updates were rejected"*)
      REASON="non-fast-forward"
      err "ACTION: GitLab '$BRANCH' has diverged from Replit and rejects the push"
       err "as non-fast-forward. Stop and compare live history from the authoritative checkout."
       err "Preserve remote-only commits and obtain separate informed approval before"
       err "any history rewrite (see docs/gitlab-sync.md)."
      ;;
    *"HTTP Basic: Access denied"*|*"Authentication failed"*|*"401"*)
      REASON="auth"
      err "ACTION: GITLAB_TOKEN is invalid, expired, or improperly scoped. Rotate it"
      err "in Replit Secrets with the 'write_repository' scope; see docs/gitlab-sync.md."
      ;;
    *"protected branch"*|*"not allowed to push"*|*"pre-receive hook declined"*)
      REASON="protected-branch"
      err "ACTION: GitLab '$BRANCH' is a protected branch. Grant the token's user"
      err "push access to it or relax the protection rule; see docs/gitlab-sync.md."
      ;;
    *insufficient_granular_scope*|*"403"*)
      REASON="insufficient-scope"
      err "ACTION: Token is missing 'Code: Download/Push' (write_repository). Recreate"
      err "the token with the right scope; see docs/gitlab-sync.md."
      ;;
    *)
      err "Common causes: GITLAB_TOKEN missing 'write_repository' scope, expired token,"
      err "branch protection rules, or non-fast-forward updates. See docs/gitlab-sync.md."
      ;;
  esac
  outcome "failed branch=$BRANCH reason=$REASON exit=$PUSH_STATUS"
  exit $PUSH_STATUS
fi

printf '%s\n' "$SAFE_OUTPUT"
outcome "success branch=$BRANCH target=$TARGET_BRANCH"
log "Push of '$BRANCH' to '$TARGET_BRANCH' on GitLab succeeded."

# ---------------------------------------------------------------------------
# Release tagging (best-effort — never changes the exit code).
#
# Scan recent commits on the pushed branch for publish/deploy commits
# (same pattern the deployment timeline uses in server/gitlab-activity.ts)
# and push a lightweight `deploy-YYYY-MM-DD` tag for each untagged one, so
# the Code & Deployments timeline shows named releases with the tag badge.
# ---------------------------------------------------------------------------
if [ "${GITLAB_TAGS_DISABLED:-0}" = "1" ]; then
  log "GITLAB_TAGS_DISABLED=1 — skipping release tagging."
  exit 0
fi

TAGS_CREATED=0
TAGS_RETRIED=0
TAGS_QUEUED=0
TAGS_FAILED=0

# Fetch first, then read the remote tag inventory directly. A local tag can
# remain after a failed tag push, so local `tag --points-at` is never proof
# that GitLab received it. If either remote read fails, do not create or retry
# tags against an unknown inventory.
FETCH_OUTPUT="$(git_with_auth \
  fetch --no-tags "$PUSH_URL" '+refs/tags/deploy-*:refs/tags/deploy-*' 2>&1)"
FETCH_STATUS=$?
if [ $FETCH_STATUS -ne 0 ]; then
  SAFE_FETCH_OUTPUT="$(printf '%s\n' "$FETCH_OUTPUT" | scrub_output)"
  err "Could not fetch existing deploy tags from GitLab (exit $FETCH_STATUS)."
  err "Skipping release-tag creation/retry; local tags are not treated as remote evidence."
  printf '%s\n' "$SAFE_FETCH_OUTPUT" >&2
  outcome "tags pushed=0 failed=1 reason=remote-tag-fetch"
  exit 0
fi

REMOTE_TAG_OUTPUT="$(git_with_auth \
  ls-remote --tags "$PUSH_URL" 'refs/tags/deploy-*' 2>&1)"
REMOTE_TAG_STATUS=$?
if [ $REMOTE_TAG_STATUS -ne 0 ]; then
  SAFE_REMOTE_TAG_OUTPUT="$(printf '%s\n' "$REMOTE_TAG_OUTPUT" | scrub_output)"
  err "Could not verify the GitLab deploy-tag inventory (exit $REMOTE_TAG_STATUS)."
  err "Skipping release-tag creation/retry; local tags are not treated as remote evidence."
  printf '%s\n' "$SAFE_REMOTE_TAG_OUTPUT" >&2
  outcome "tags pushed=0 failed=1 reason=remote-tag-inventory"
  exit 0
fi

# Return the commit recorded by a named remote tag, or an empty value if that
# tag does not exist remotely. Prefer the peeled object when an older
# annotated deploy tag exists; the script itself creates lightweight tags.
remote_tag_sha() {
  local tag="$1"
  printf '%s\n' "$REMOTE_TAG_OUTPUT" \
    | awk -v ref="refs/tags/$tag" '
      $2 == ref { direct = $1 }
      $2 == ref "^{}" { peeled = $1 }
      END {
        if (peeled) print peeled
        else if (direct) print direct
      }
    '
}

# Commits (newest first, capped) on the pushed branch whose subject looks
# like a publish/deploy commit.
PUBLISH_COMMITS="$(git log "$BRANCH" -n 200 --pretty='%H %s' 2>/dev/null \
  | grep -iE '^[0-9a-f]{40} .*(publish(ed)?[[:space:]]+(your[[:space:]]+)?app|deploy)' \
  | awk '{print $1}' | tac)"

if [ -z "$PUBLISH_COMMITS" ]; then
  log "No publish/deploy commits found in recent history — nothing to tag."
else
  NEW_TAG_REFSPECS=""
  for SHA in $PUBLISH_COMMITS; do
    # A local deploy-* tag is not enough to skip this commit: a prior tag
    # push may have failed after the local tag was created. Skip only after
    # the direct remote inventory confirms the same lightweight tag and SHA.
    EXISTING="$(git tag --points-at "$SHA" 'deploy-*' 2>/dev/null)"
    REMOTE_CONFIRMED=0
    RETRY_TAG=""
    TAG_CONFLICT=0
    for LOCAL_TAG in $EXISTING; do
      REMOTE_TAG_SHA="$(remote_tag_sha "$LOCAL_TAG")"
      if [ "$REMOTE_TAG_SHA" = "$SHA" ]; then
        REMOTE_CONFIRMED=1
        break
      fi
      if [ -z "$REMOTE_TAG_SHA" ]; then
        RETRY_TAG="${RETRY_TAG:-$LOCAL_TAG}"
      else
        TAG_CONFLICT=1
        err "Local release tag '$LOCAL_TAG' for ${SHA:0:8} disagrees with GitLab's tag object."
      fi
    done
    if [ "$REMOTE_CONFIRMED" -eq 1 ]; then
      continue
    fi
    if [ "$TAG_CONFLICT" -eq 1 ]; then
      err "Refusing to overwrite the conflicting GitLab release tag for ${SHA:0:8} (continuing)."
      TAGS_FAILED=$((TAGS_FAILED + 1))
      continue
    fi
    if [ -n "$RETRY_TAG" ]; then
      log "Retrying local release tag '$RETRY_TAG' for ${SHA:0:8}; GitLab does not have it."
      NEW_TAG_REFSPECS="$NEW_TAG_REFSPECS refs/tags/$RETRY_TAG:refs/tags/$RETRY_TAG"
      TAGS_RETRIED=$((TAGS_RETRIED + 1))
      TAGS_QUEUED=$((TAGS_QUEUED + 1))
      continue
    fi
    DATE="$(git show -s --format=%cs "$SHA" 2>/dev/null)"
    if [ -z "$DATE" ]; then
      continue
    fi
    TAG="deploy-${DATE}"
    N=1
    while git rev-parse -q --verify "refs/tags/${TAG}" >/dev/null 2>&1; do
      N=$((N + 1))
      TAG="deploy-${DATE}.${N}"
    done
    if git tag "$TAG" "$SHA" 2>/dev/null; then
      log "Created release tag '$TAG' for commit ${SHA:0:8}."
      NEW_TAG_REFSPECS="$NEW_TAG_REFSPECS refs/tags/$TAG:refs/tags/$TAG"
      TAGS_CREATED=$((TAGS_CREATED + 1))
      TAGS_QUEUED=$((TAGS_QUEUED + 1))
    else
      err "Failed to create local tag '$TAG' for ${SHA:0:8} (continuing)."
      TAGS_FAILED=$((TAGS_FAILED + 1))
    fi
  done

  if [ -n "$NEW_TAG_REFSPECS" ]; then
    # shellcheck disable=SC2086  # word-splitting of refspecs is intentional
    TAG_PUSH_OUTPUT="$(git_with_auth \
      push --no-verify "$PUSH_URL" $NEW_TAG_REFSPECS 2>&1)"
    TAG_PUSH_STATUS=$?
    SAFE_TAG_OUTPUT="$(printf '%s\n' "$TAG_PUSH_OUTPUT" \
      | scrub_output)"
    if [ $TAG_PUSH_STATUS -ne 0 ]; then
      err "Release tag push failed (exit $TAG_PUSH_STATUS) — branch push already succeeded, continuing:"
      printf '%s\n' "$SAFE_TAG_OUTPUT" >&2
      TAGS_FAILED=$((TAGS_FAILED + TAGS_QUEUED))
      TAGS_QUEUED=0
    else
      printf '%s\n' "$SAFE_TAG_OUTPUT"
      log "Pushed $TAGS_QUEUED release tag(s) to GitLab."
    fi
  else
    log "All publish/deploy commits already have verified GitLab release tags."
  fi
fi

outcome "tags pushed=$TAGS_QUEUED failed=$TAGS_FAILED created=$TAGS_CREATED retried=$TAGS_RETRIED"
exit 0
