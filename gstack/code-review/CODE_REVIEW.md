# System 3: Code Review

## Philosophy

Find the bugs that pass tests but blow up in production.
This is NOT a style nitpick pass. This is a paranoid staff engineer looking for
structural issues that cause midnight pages.

## Two-Pass Review Process

### Pass 1 — CRITICAL (blocks shipping)

#### SQL & Data Safety
- String interpolation in SQL — use parameterized queries
- TOCTOU races: check-then-set patterns that should be atomic
- Missing database constraints on fields that need them
- N+1 queries: missing eager loading for associations used in loops/views

#### Race Conditions & Concurrency
- Read-check-write without uniqueness constraint
- Status transitions without atomic WHERE-based updates
- Concurrent webhook processing (Stripe can send duplicates)
- Flask request context leaks in async operations

#### Trust Boundaries
- User input written to DB without validation
- AI/LLM-generated values (from MCP/ACP) persisted without format checks
- External API responses (OXIO, Stripe) used without schema validation
- Firebase token verification gaps

#### DOTM-Specific Checks (apply to relevant categories above)
- [ ] Stripe webhook idempotency (duplicate event handling) → Race Conditions
- [ ] OXIO API error responses properly caught and logged → Trust Boundaries
- [ ] Firebase UID ↔ internal ID mapping consistency → Race Conditions
- [ ] ICCID assignment atomicity (no double-assignment) → Race Conditions
- [ ] Ethereum transaction signing security → Trust Boundaries
- [ ] ACP session state management (no orphaned sessions) → Race Conditions

### Pass 2 — INFORMATIONAL (non-blocking, documented)

#### Conditional Side Effects
- Code paths that branch but forget side effects on one branch
- Log messages that claim an action happened but the action was conditionally skipped

#### Magic Numbers & String Coupling
- Bare numeric literals used in multiple files — should be named constants
- Error message strings used as query filters elsewhere

#### Dead Code & Consistency
- Variables assigned but never read
- Comments/docstrings describing old behavior after code changed
- Import statements for unused modules

#### Test Gaps
- Negative-path tests that assert type/status but not side effects
- Security enforcement without integration tests
- Missing tests for webhook edge cases

#### Crypto & Entropy
- `random` module for security-sensitive values — use `secrets` module
- Non-constant-time comparisons on tokens or secrets
- Truncation instead of hashing

#### Type Coercion at Boundaries
- Values crossing Python → JSON → JS boundaries where type could change
- Hash inputs that don't normalize types before serialization

#### View/Frontend
- Inline styles in templates (should use CSS classes)
- O(n*m) lookups in templates (filter in Python, not Jinja2)
- Python-side filtering on DB results that could be a WHERE clause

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

## Gate Classification

```
CRITICAL (blocks shipping):        INFORMATIONAL (documented):
├─ SQL & Data Safety               ├─ Conditional Side Effects
├─ Race Conditions & Concurrency   ├─ Magic Numbers & String Coupling
└─ Trust Boundaries                ├─ Dead Code & Consistency
                                   ├─ Test Gaps
                                   ├─ Crypto & Entropy
                                   ├─ Type Coercion at Boundaries
                                   ├─ Performance
                                   └─ View/Frontend
```

## Suppressions — DO NOT Flag

- Redundancy that aids readability
- "Add a comment explaining why" — comments rot, thresholds change
- "This assertion could be tighter" when it already covers the behavior
- Consistency-only changes with no functional impact
- Harmless no-ops
- Anything already addressed in the changes being reviewed

## Important Rules

- Read the FULL diff before commenting. Do not flag issues already addressed.
- Read-only by default. Only modify files if explicitly asked to fix.
- Be terse. One line problem, one line fix. No preamble.
- Only flag real problems. Skip anything that's fine.
