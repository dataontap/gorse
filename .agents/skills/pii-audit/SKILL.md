---
name: pii-audit
description: Scan the repo for exposed PII/secrets and unauthenticated PII routes before publishing. Use when publishing/deploying, when a publish build fails on the audit, when adding a new API key or public value, or when the user asks about the PII/secret gate.
---

# PII / Secret Audit Gate

A static pre-publish check that blocks a deploy when real secrets or personal
information are committed in the open, and reports HTTP routes that serve user
data without an authentication guard.

## Where it lives

- `scripts/pii_audit.py` — the audit (Python stdlib only, no dependencies).
- `scripts/pii_audit_allowlist.json` — known-safe values / domains / paths.
- Wired as the **publish build command** in `.replit` `[deployment].build`
  (`python scripts/pii_audit.py`). A non-zero exit fails the build, so a leak
  blocks the publish.
- Also registered as the `pii-audit` validation command (run it any time).

## How to run

```bash
python scripts/pii_audit.py              # report; exit 1 if any ERROR
python scripts/pii_audit.py --json       # machine-readable
python scripts/pii_audit.py --strict-auth  # unauthenticated PII routes -> ERROR
python scripts/pii_audit.py --no-auth-check  # secrets/PII only
```

## What it detects

**ERROR (blocks publish):**
- Private key blocks (`-----BEGIN … PRIVATE KEY-----`)
- Live Stripe secret keys (`sk_live_`/`rk_live_`), Stripe webhook secrets (`whsec_`)
- Google API keys (`AIza…`), AWS (`AKIA…`), GitHub (`ghp_`/`gho_`…), Slack (`xox…`), OpenAI (`sk-…`)
- 3-part JSON Web Tokens (`eyJ….eyJ….sig`)
- Personal-provider emails in the open (gmail/yahoo/outlook/icloud/proton/…)
- ICCID / IMSI SIM identifiers (`89…`) that are not obvious placeholders

**WARNING (reported, non-blocking):**
- Phone numbers, Ethereum wallet addresses (public on-chain data)
- Emails on non-personal domains (vendor / own domain)
- Test-mode Stripe keys (`sk_test_`)
- **Unauthenticated PII routes** — `@app.route` handlers whose path looks like it
  serves user data but that have no known auth decorator and no inline auth
  signal in the body. Promote these to ERROR with `--strict-auth`.

## Reducing false positives

The scanner enumerates files via `git ls-files`, so it audits exactly what is
committed to the repo (the true "in the open" set). This respects `.gitignore`,
so gitignored scratch — dependency dirs, `.local` agent state, and
`attached_assets/` chat-upload dumps — is not scanned, while committed content
like `.agents/`, `gstack/`, and `docs/` **is**. If git is unavailable it falls
back to a filesystem walk that approximates `.gitignore` via `EXCLUDE_DIRS`.

Note: `attached_assets/` (gitignored, never shipped) often contains real pasted
debug dumps with customer data — it is intentionally out of scope because it is
not committed. If you ever start committing that directory, remove it from
`EXCLUDE_DIRS` and clean it first.

The scanner also ignores obvious placeholders (`...`, `your_`, `example`,
`fake`, `<…>`, all-zero/repeated digit runs, etc.) and non-text/binary files.

When a flagged value is genuinely safe, add it to
`scripts/pii_audit_allowlist.json`:

- `allowed_values` — exact strings that are intentionally public
  (business phone, public smart-contract address, **Firebase Web API keys**).
  Firebase web keys are public by design; a *new/unknown* `AIza…` key still
  fails until reviewed and added here.
- `allowed_email_domains` — domains that are fine in the open (`example.com`,
  own domains, vendor domains).
- `allowed_email_addresses` — specific safe addresses.
- `ignore_paths` — path prefixes to skip entirely (use sparingly; it creates
  blind spots).

**Prefer fixing over allowlisting.** For example emails, normalize to
`@example.com` rather than allowlisting a personal address.

## Unblocking a blocked publish

1. Run `python scripts/pii_audit.py` and read the ERROR list.
2. For a **real** secret: remove it from source, move it to a Replit Secret,
   and rotate the credential (assume it is compromised).
3. For an **example/placeholder** flagged by mistake: rewrite it as an obvious
   placeholder, or add it to the allowlist with a justifying comment.
4. Re-run until `RESULT: PASS`, then publish.

## Maintenance

- Add new secret formats to `PATTERNS` in `scripts/pii_audit.py`.
- Tune route auth detection via `AUTH_DECORATORS`, `AUTH_BODY_SIGNALS`,
  `PII_ROUTE_HINTS`, and `PUBLIC_ROUTE_ALLOW` in the same file.
- The auth check is warning-only by default because static analysis of Flask
  auth is imperfect; keep it that way unless the route surface is fully
  decorator-based, then enable `--strict-auth` in the build command.
