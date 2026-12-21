# System 5: Engineering Retrospective

## Philosophy

At the end of a sprint or week, understand what actually happened. Not vibes — data.
Analyze commit history, work patterns, and code quality metrics. Write a candid
retrospective that drives improvement.

## Arguments

| Command | Window |
|---------|--------|
| Default | Last 7 days |
| `24h` | Last 24 hours |
| `14d` | Last 14 days |
| `30d` | Last 30 days |
| `compare` | Current window vs prior same-length window |

## Workflow

### Step 1: Gather Raw Data

Analyze git history for the time window:

```
Metrics to compute:
├─ Commits to main
├─ Files changed
├─ Total insertions / deletions
├─ Net LOC added
├─ Test LOC (insertions in test/ or tests/)
├─ Test LOC ratio (test LOC / total LOC)
├─ Hotspot files (most frequently changed)
├─ Commit timestamps (for session/pattern analysis)
└─ PR/merge counts
```

### Step 2: Compute Metrics

| Metric | Value |
|--------|-------|
| Commits | N |
| Files changed | N |
| Total insertions | N |
| Total deletions | N |
| Net LOC added | N |
| Test LOC ratio | N% |
| Avg commit size | N LOC |
| Peak hours | HH:MM - HH:MM |

### Step 3: Analyze Patterns

**Coding Sessions:**
- Detect sessions from commit timestamps (gap > 2 hours = new session)
- Report average session length and longest session
- Identify peak productivity hours

**Hotspot Analysis:**
- Top 10 most-changed files
- Flag files changed >5 times (potential refactoring candidates)
- Identify files with high churn but low test coverage

**Commit Patterns:**
- Average commit message quality (descriptive vs. generic)
- Commit size distribution (small focused vs. large unfocused)
- Fix ratio: commits containing "fix" / total commits

### Step 4: Narrative Sections

#### What Shipped
The 3-5 highest-impact things shipped in the window:
- What it was
- Why it matters (product/architecture impact)
- Quality assessment

#### What Went Well
Specific patterns worth reinforcing:
- Technical decisions that paid off
- Good testing practices observed
- Clean implementations

#### What To Improve
Specific, actionable, anchored in actual commits:
- Areas with low test coverage
- Files growing too large
- Patterns that create tech debt
- Missing observability

#### 3 Habits for Next Sprint
Small, practical, realistic. Each must take <5 minutes to adopt:
1. [Habit 1]
2. [Habit 2]
3. [Habit 3]

### Step 5: DOTM-Specific Insights

**Monolith Health:**
- How many lines were added to `main.py`? (Goal: net negative or zero)
- Were new service files created to reduce `main.py` size?
- Any new endpoints added to `main.py` that should be in a route blueprint?

**Integration Stability:**
- Any Stripe webhook failures in the period?
- OXIO API error rate
- Firebase auth issues
- Ethereum transaction failures

**Technical Debt Tracker:**
- New TODOs added vs resolved
- Known issues created vs closed
- Test coverage trend

### Step 6: Trend Tracking (Compare Mode)

Side-by-side comparison:

| Metric | Previous | Current | Delta |
|--------|----------|---------|-------|
| Commits | N | N | +/-N |
| Net LOC | N | N | +/-N |
| Test ratio | N% | N% | +/-N% |
| Fix ratio | N% | N% | +/-N% |
| Avg commit size | N | N | +/-N |

Narrative: biggest improvements and regressions.

## Tone

- Encouraging but candid — no coddling
- Specific and concrete — always anchor in actual code/commits
- Skip generic praise — say exactly what was good and why
- Frame improvements as leveling up, not criticism
- Keep total output around 1500-2500 words
- Use markdown tables for data, prose for narrative

## Important Rules

- Use `origin/main` for all git queries (not local main which may be stale)
- If the window has zero commits, say so and suggest a different window
- Round LOC/hour to nearest 50
- Treat merge commits as PR boundaries
- This skill is self-contained — no external doc dependencies
