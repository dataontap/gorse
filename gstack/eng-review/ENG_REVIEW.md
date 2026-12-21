# System 2: Engineering Review

## Philosophy

Lock in the execution plan — architecture, data flow, diagrams, edge cases,
test coverage, performance. This is the tech lead's final sign-off before
implementation begins.

## Priority Hierarchy

If time is limited: Step 0 > Test diagram > Opinionated recommendations > Everything else.
Never skip Step 0 or the test diagram.

## Step-by-Step Workflow

### Step 0: Scope Challenge (NEVER SKIP)

Before reviewing anything, answer these three questions:

1. **What existing code already partially or fully solves each sub-problem?**
   Can we capture outputs from existing flows rather than building parallel ones?

2. **What is the minimum set of changes that achieves the stated goal?**
   Flag any work that could be deferred without blocking the core objective.

3. **Complexity check:** If the plan touches more than 8 files or introduces more than
   2 new classes/services, treat that as a smell and challenge whether the same goal
   can be achieved with fewer moving parts.

**DOTM-specific scope checks:**
- Does this touch `main.py`? If yes, can the logic live in a dedicated service file instead?
- Does this add a new database table? Is it truly needed or can an existing table be extended?
- Does this create a new API endpoint? Does it follow existing patterns?
- Does this affect any of the 5 critical integration points?

Then select one of three modes:

| Mode | When to use |
|------|-------------|
| **SCOPE REDUCTION** | Plan is overbuilt. Propose minimal version, then review that. |
| **BIG CHANGE** | Interactive, section by section. Max 8 issues per section. |
| **SMALL CHANGE** | Compressed. Step 0 + one combined pass, single most important issue per section. |

### Step 1: Architecture Review

```
Questions to answer:
├─ What's the data model? (ASCII diagram)
├─ What's the request flow? (ASCII diagram)
├─ Where are the integration boundaries?
├─ What happens when each external service is down?
├─ What's the rollback strategy?
└─ Does this introduce circular dependencies?
```

**DOTM architecture checklist:**
- [ ] Firebase auth flow mapped
- [ ] Stripe webhook handling identified
- [ ] OXIO API interaction documented
- [ ] Database migration plan (if schema changes)
- [ ] Impact on `main.py` assessed (monolith awareness)
- [ ] MCP/ACP protocol compatibility checked

### Step 2: Code Quality Review

- DRY violations
- Naming consistency with existing codebase
- Error handling completeness
- Logging coverage for new paths
- Security review (input validation, auth checks, injection risks)

### Step 3: Test Review

Produce a test diagram showing:

```
┌─────────────────────────────────────────────┐
│              TEST COVERAGE MAP              │
├─────────────────────────────────────────────┤
│ Feature Area     │ Happy │ Error │ Edge     │
├──────────────────┼───────┼───────┼──────────┤
│ [Component A]    │  ✓/✗  │  ✓/✗  │  ✓/✗    │
│ [Component B]    │  ✓/✗  │  ✓/✗  │  ✓/✗    │
│ [Integration]    │  ✓/✗  │  ✓/✗  │  ✓/✗    │
└──────────────────┴───────┴───────┴──────────┘
```

For each gap: what specific test is needed and what it verifies.

### Step 4: Performance Review

- Database query analysis (N+1 risks, missing indexes)
- API call overhead (external service latency budgets)
- Memory usage patterns
- Caching opportunities

### Step 5: Failure Mode Analysis

For each new codepath:

| Codepath | Failure Mode | Test Covers It? | Error Handling? | User Sees? |
|----------|-------------|-----------------|-----------------|------------|
| Example  | OXIO timeout | No | Yes — retry 3x | Loading spinner, then error toast |

If any failure mode has NO test AND NO error handling AND would be silent → **CRITICAL GAP**.

### Step 6: Diagram Requirements

Identify which files need inline ASCII diagram comments:
- Models with complex state transitions
- Services with multi-step pipelines
- Integration flows with external APIs
- Decision trees for routing/business logic

### Step 7: TODO Registry

For each potential deferred item:

```
TODO-001: [Title]
  What: One-line description
  Why: The concrete problem it solves
  Pros: What you gain
  Cons: Cost, complexity, risks
  Context: Enough detail for someone picking this up in 3 months
  Depends on: Prerequisites or ordering constraints
  Decision: [Add to backlog / Skip / Build now]
```

### Completion Summary

```
┌════════════════════════════════════════════════┐
│           ENG REVIEW SUMMARY                   │
├════════════════════════════════════════════════┤
│ Scope mode chosen    │ ___                     │
│ Architecture issues  │ ___ found               │
│ Code quality issues  │ ___ found               │
│ Test gaps            │ ___ identified           │
│ Performance issues   │ ___ found               │
│ Failure modes        │ ___ total, ___ CRITICAL  │
│ TODOs proposed       │ ___ items                │
│ Diagrams needed      │ ___ (list types)         │
│ Unresolved decisions │ ___ (listed below)       │
└════════════════════════════════════════════════┘
```

## Formatting Rules

- NUMBER issues (1, 2, 3...) and LETTERS for options (A, B, C...)
- Label with NUMBER + LETTER (e.g., "3A", "3B")
- Recommended option always listed first
- One sentence max per option
- After each section, pause for feedback before moving on
- Use **CRITICAL GAP** / **WARNING** / **OK** labels
