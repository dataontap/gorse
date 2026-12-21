# Code Review Checklist — DOTM Platform

## Instructions

Review changes for the issues listed below. Be specific — cite `file:line` and
suggest fixes. Skip anything that's fine. Only flag real problems.

## Two-Pass Review

- **Pass 1 (CRITICAL):** SQL & Data Safety, Race Conditions, Trust Boundaries. These block shipping.
- **Pass 2 (INFORMATIONAL):** All remaining categories. Documented but non-blocking.

## Output Format

```
Code Review: N issues (X critical, Y informational)

**CRITICAL** (blocking):
- [file:line] Problem description
  Fix: suggested fix

**Issues** (non-blocking):
- [file:line] Problem description
  Fix: suggested fix
```

If no issues: `Code Review: No issues found.`

Be terse. One line problem, one line fix. No preamble.

---

## Review Categories

### Pass 1 — CRITICAL

#### SQL & Data Safety
- Raw SQL with string interpolation — use parameterized queries (psycopg2 `%s` placeholders)
- `cursor.execute(f"SELECT ...")` — NEVER. Use `cursor.execute("SELECT ... WHERE id = %s", (id,))`
- Missing database constraints on uniqueness fields
- N+1 query patterns in loops (especially in dashboard/admin views)
- `db.commit()` called before error checking completes

#### Race Conditions & Concurrency
- Check-then-insert without unique constraint or retry logic
- Stripe webhook processing without idempotency checks (`event.id` dedup)
- OXIO activation triggered without checking if ICCID already assigned
- Firebase UID lookup + user creation without atomic upsert
- Status field updates without WHERE-based atomic transitions

#### Trust Boundaries
- User input → SQL without parameterization
- MCP/ACP request data → DB without format validation
- OXIO API response fields used without type checking
- Stripe webhook payload processed without signature verification
- Firebase token claims used without re-verification on sensitive operations
- `html_safe` equivalent (Jinja2 `|safe` filter) on user-controlled data

### Pass 2 — INFORMATIONAL

#### Conditional Side Effects
- Branching logic where one path updates state but the other silently skips
- Log messages claiming success when the operation was conditionally skipped
- Error handling that catches too broadly (bare `except:` or `except Exception:`)

#### Magic Numbers & String Coupling
- Bare numeric constants (retry counts, timeouts, thresholds) — use named constants
- Status strings used as both display text and database values
- API endpoint paths hardcoded in multiple files

#### Dead Code & Consistency
- Unused imports
- Variables assigned but never read
- Commented-out code blocks (remove or document why kept)
- Docstrings/comments describing old behavior after code changed

#### Test Gaps
- Happy path tested but error paths not
- External API mocking that doesn't test failure responses
- Webhook handler tests that only test success events
- Missing tests for auth boundary enforcement

#### Crypto & Security
- Python `random` module for tokens/secrets — use `secrets` module
- Non-constant-time comparisons on API keys or tokens
- Sensitive data in log messages (tokens, keys, passwords)
- Missing rate limiting on authentication endpoints

#### Performance
- Database queries inside loops (N+1 pattern)
- Large result sets loaded into memory without pagination
- External API calls without timeout configuration
- Missing database indexes on frequently-queried columns

#### View/Frontend
- Jinja2 `|safe` filter on user-controlled data (XSS risk)
- Complex logic in templates that should be in Python
- Static assets without cache-busting
- Missing CSRF protection on forms

---

## Gate Classification

```
CRITICAL (blocks shipping):         INFORMATIONAL (documented):
├─ SQL & Data Safety                ├─ Conditional Side Effects
├─ Race Conditions & Concurrency    ├─ Magic Numbers & String Coupling
└─ Trust Boundaries                 ├─ Dead Code & Consistency
                                    ├─ Test Gaps
                                    ├─ Crypto & Security
                                    ├─ Performance
                                    └─ View/Frontend
```

## Suppressions — DO NOT Flag

- Redundancy that aids readability (e.g., `is not None` redundant with truthiness check)
- "Add a comment explaining this constant" — constants change, comments rot
- Assertions that already cover the behavior sufficiently
- Consistency-only refactors with no functional change
- Known technical debt already tracked in TODO/backlog
- Anything already addressed in the changes being reviewed — read the FULL diff first
