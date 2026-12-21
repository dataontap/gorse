# DOTM Development Excellence System (Adapted from gstack)

## Overview

Five integrated development systems that transform feature work from "code it and hope"
into a disciplined pipeline: **Think → Plan → Build → Verify → Learn**.

Each system operates as a distinct mode with specific goals, outputs, and quality gates.

```
┌─────────────────────────────────────────────────────────────────────┐
│                    DEVELOPMENT PIPELINE                             │
│                                                                     │
│  ┌──────────┐   ┌──────────┐   ┌──────────┐   ┌────┐   ┌───────┐ │
│  │   CEO    │──▶│   ENG    │──▶│   CODE   │──▶│ QA │──▶│ RETRO │ │
│  │  REVIEW  │   │  REVIEW  │   │  REVIEW  │   │    │   │       │ │
│  └──────────┘   └──────────┘   └──────────┘   └────┘   └───────┘ │
│   "Are we       "How do we     "Is this code   "Does   "What did  │
│    building      build it       production     it work  we learn?" │
│    the right     right?"        ready?"        for      "          │
│    thing?"                                     users?"             │
└─────────────────────────────────────────────────────────────────────┘
```

## The 5 Systems

| # | System | Mode | Purpose |
|---|--------|------|---------|
| 1 | [CEO Review](ceo-review/CEO_REVIEW.md) | Founder / Product | Challenge the premise. Find the 10-star product. |
| 2 | [Eng Review](eng-review/ENG_REVIEW.md) | Tech Lead / Architect | Lock architecture, data flow, edge cases, tests. |
| 3 | [Code Review](code-review/CODE_REVIEW.md) | Staff Engineer | Find bugs that pass tests but break production. |
| 4 | [QA](qa/QA_SYSTEM.md) | QA Engineer | Systematic testing with health scores and evidence. |
| 5 | [Retro](retro/RETRO_SYSTEM.md) | Engineering Manager | Analyze velocity, patterns, wins, and growth areas. |

## When to Use Each System

```
Feature Request Arrives
        │
        ▼
┌─ Is it a significant feature or pivot? ──── YES ──▶ CEO Review
│       │                                              │
│       NO                                             ▼
│       │                                         Eng Review
│       ▼                                              │
│  Is it a medium+ change (>3 files)?                  │
│       │                                              │
│      YES ──────────────────────────────────────▶ Eng Review
│       │                                              │
│       NO                                             │
│       │                                              ▼
│       └──────────────────────────────────────▶ Build It
│                                                      │
│                                                      ▼
│                                                Code Review
│                                                      │
│                                                      ▼
│                                                    QA
│                                                      │
│                                                      ▼
│                                              End of Sprint/Week
│                                                      │
│                                                      ▼
└─────────────────────────────────────────────────▶  Retro
```

## DOTM-Specific Context

This system is tailored for the DOTM MVNO platform:

- **Backend**: Flask / PostgreSQL / Firebase Auth
- **Payments**: Stripe (3 webhook endpoints)
- **Connectivity**: OXIO eSIM provisioning (190+ countries)
- **AI Commerce**: MCP + ACP protocols for AI agent purchases
- **Blockchain**: DOTM Token (ERC-20) on Ethereum
- **Voice**: ElevenLabs neural synthesis
- **Mobile**: Android WebView app
- **Core file**: `main.py` (~10,000+ lines — monolith awareness is critical)

### Critical Integration Points (high-risk zones)

1. Stripe webhook → OXIO activation → ICCID assignment
2. Firebase auth → internal user ID → OXIO user ID mapping
3. ACP session → Stripe payment → eSIM fulfillment
4. Ethereum token minting → cashback rewards
5. MCP protocol → pricing calculation → service activation

Any change touching these flows gets mandatory CEO + Eng + Code Review.

## Engineering Preferences

These preferences guide ALL review systems:

- **DRY is important** — flag repetition aggressively
- **Well-tested code is non-negotiable** — too many tests > too few
- **Engineered enough** — not under-engineered (fragile) and not over-engineered (premature abstraction)
- **Handle more edge cases, not fewer** — thoughtfulness > speed
- **Explicit over clever** — readability wins
- **Minimal diff** — achieve the goal with the fewest new abstractions
- **Observability is not optional** — new codepaths need logging
- **Security is not optional** — new codepaths need threat modeling
- **Zero silent failures** — every failure must be visible

## Quick Start

1. Read the system document for the mode you need
2. Follow its step-by-step workflow
3. Use the templates in `gstack/templates/` for structured output
4. Record findings and decisions for future reference
