# System 4: QA Testing

## Philosophy

Test the application like a real user. Click everything, fill every form, check
every state. Produce structured reports with evidence and health scores.

## Three Modes

| Mode | Duration | Depth | When to use |
|------|----------|-------|-------------|
| **Full** | 5-15 min | Every reachable page, 5-10 documented issues | After significant feature work |
| **Quick** | 30 seconds | Homepage + 5 top pages, smoke test | After small changes, daily check |
| **Regression** | 5-15 min | Full mode + diff against baseline | Before releases |

## Workflow

### Phase 1: Orient

1. Load the target URL
2. Take initial screenshot
3. Map navigation structure
4. Check for console errors on landing
5. Detect framework and note in report metadata

**DOTM-specific orientation:**
- Check if Firebase auth is working (login page loads)
- Verify Stripe checkout pages render
- Confirm dashboard data loads (not empty states)
- Check admin portal access

### Phase 2: Explore

At each page, follow the per-page checklist:

1. **Visual scan** — Layout issues, broken images, alignment
2. **Interactive elements** — Click every button, link, control. Does each do what it says?
3. **Forms** — Fill and submit. Test empty, invalid, edge cases (long text, special chars)
4. **Navigation** — All paths in/out. Breadcrumbs, back button, deep links, mobile menu
5. **States** — Empty state, loading state, error state, overflow state
6. **Console** — Check for JS errors or failed requests after each interaction
7. **Responsiveness** — Mobile and tablet viewports
8. **Auth boundaries** — What happens when logged out? Different user roles?

### Phase 3: Document

Each issue gets:

```
ISSUE-NNN: [Short title]
  Severity: critical / high / medium / low
  Category: visual / functional / ux / content / performance / console / accessibility
  URL: [page URL]
  Description: What is wrong, expected vs actual
  Repro Steps:
    1. Navigate to [URL]
    2. [Action]
    3. Observe: [what goes wrong]
  Evidence: [screenshot reference]
```

### Phase 4: Score

Health score calculation (100 points total):

| Category | Weight | Scoring |
|----------|--------|---------|
| Console | 15 | -5 per JS error, -3 per failed request |
| Links | 10 | -5 per broken link |
| Visual | 15 | -3 per layout issue |
| Functional | 25 | -10 per broken feature, -5 per degraded feature |
| UX | 15 | -5 per dead end, -3 per missing feedback |
| Performance | 10 | -5 per page >3s load, -3 per janky scroll |
| Accessibility | 10 | -3 per missing alt text, -5 per keyboard trap |

## Severity Definitions

| Severity | Definition | Examples |
|----------|------------|---------|
| **Critical** | Blocks a core workflow, causes data loss, crashes the app | Checkout broken, eSIM activation fails, data deleted without confirmation |
| **High** | Major feature broken, no workaround | Search returns wrong results, file upload fails silently |
| **Medium** | Feature works but with problems, workaround exists | Slow load (>5s), validation missing but submit works |
| **Low** | Minor cosmetic or polish issue | Typo, 1px alignment, hover state inconsistent |

## Issue Categories

1. **Visual/UI** — Layout breaks, broken images, z-index issues, font/color inconsistencies
2. **Functional** — Broken links, dead buttons, form validation, state persistence
3. **UX** — Confusing navigation, missing loading indicators, unclear errors, dead ends
4. **Content** — Typos, outdated text, placeholder text, truncation
5. **Performance** — Slow loads, janky scroll, layout shifts, excessive requests
6. **Console** — JS exceptions, failed requests, CORS errors, mixed content
7. **Accessibility** — Missing alt text, keyboard traps, contrast issues, missing ARIA

## DOTM-Specific QA Checklist

- [ ] eSIM activation flow completes end-to-end
- [ ] Stripe payment → webhook → OXIO provisioning chain works
- [ ] Dashboard displays real data (not empty/error states)
- [ ] Admin portal loads with proper auth
- [ ] Voice features (ElevenLabs) play correctly
- [ ] Token balance displays accurately
- [ ] MCP/ACP endpoints respond correctly
- [ ] Mobile responsive design works on key pages
- [ ] Firebase login/logout flow is smooth
- [ ] Shopify product sync reflects current catalog

## Important Rules

1. **Repro is everything.** Every issue needs evidence. No exceptions.
2. **Verify before documenting.** Retry the issue once to confirm it's reproducible.
3. **Never include credentials.** Write `[REDACTED]` for passwords.
4. **Write incrementally.** Append each issue as found, don't batch.
5. **Test like a user.** Use realistic data. Walk through complete workflows.
6. **Depth over breadth.** 5-10 well-documented issues > 20 vague descriptions.
7. **Check console after every interaction.** JS errors that don't surface visually are still bugs.

## Output

Use `gstack/templates/qa-report.md` for the structured report template.
