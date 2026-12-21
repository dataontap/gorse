# Engineering Review: [Feature/Change Title]

**Date:** [YYYY-MM-DD]
**Scope mode:** SCOPE REDUCTION / BIG CHANGE / SMALL CHANGE

## Step 0: Scope Challenge

**Existing code that solves sub-problems:**
- [List existing modules/functions that partially cover this]

**Minimum changeset:**
- [The essential changes only]

**Complexity check:**
- Files touched: [N]
- New classes/services: [N]
- Verdict: [OK / SMELL — challenge needed]

## Architecture

```
[ASCII diagram of data flow / request flow]
```

**Integration boundaries:**
| External Service | Interaction | Failure Mode |
|-----------------|-------------|-------------|
| OXIO | [What we call] | [What happens if down] |
| Stripe | [What we call] | [What happens if down] |
| Firebase | [What we call] | [What happens if down] |

## Issues Found

### Architecture Issues

| # | Issue | Severity | Recommendation |
|---|-------|----------|---------------|
| 1 | | CRITICAL/WARNING/OK | Options: A) ... B) ... |

### Code Quality Issues

| # | Issue | Severity | Recommendation |
|---|-------|----------|---------------|
| 1 | | CRITICAL/WARNING/OK | Options: A) ... B) ... |

### Test Gaps

```
┌─────────────────────────────────────────────┐
│              TEST COVERAGE MAP              │
├──────────────────┬───────┬───────┬──────────┤
│ Feature Area     │ Happy │ Error │ Edge     │
├──────────────────┼───────┼───────┼──────────┤
│                  │       │       │          │
└──────────────────┴───────┴───────┴──────────┘
```

### Performance Issues

| # | Issue | Impact | Recommendation |
|---|-------|--------|---------------|
| 1 | | | |

## Failure Mode Analysis

| Codepath | Failure Mode | Test? | Error Handling? | User Sees? | Status |
|----------|-------------|-------|-----------------|------------|--------|
| | | Yes/No | Yes/No | [What] | OK/GAP/CRITICAL |

## Diagram Requirements

Files that need inline ASCII diagram comments:

| File | Diagram Type | Description |
|------|-------------|-------------|
| [file path] | State machine / Data flow / Decision tree / Pipeline | [What it should show] |

## TODO Registry

| # | What | Why | Pros | Cons | Context | Depends On | Decision |
|---|------|-----|------|------|---------|------------|----------|
| 1 | [One-line description] | [Problem it solves] | [What you gain] | [Cost/risk] | [Detail for someone in 3 months] | [Prerequisites] | Add / Skip / Build now |

## Completion Summary

```
┌════════════════════════════════════════════════┐
│         ENG REVIEW SUMMARY                     │
├════════════════════════════════════════════════┤
│ Scope mode         │ ___                       │
│ Architecture       │ ___ issues                │
│ Code quality       │ ___ issues                │
│ Test gaps          │ ___ identified             │
│ Performance        │ ___ issues                │
│ Failure modes      │ ___ total, ___ CRITICAL   │
│ Diagrams needed    │ ___ (list types)           │
│ TODOs              │ ___ proposed               │
│ Unresolved         │ ___                       │
└════════════════════════════════════════════════┘
```
