// Task #578 — Downloadable Claude instructions file.
//
// Assembles, at request time, a self-describing markdown document about the
// whole Dot platform (product overview, features, architecture, live
// API inventory, ethos, registered Skills) intended to be fed to Claude or
// any other AI assistant. Nothing is cached: every call re-walks the live
// Express router and re-reads the docs so the snapshot is always current.
//
// Security posture: the document intentionally contains no secret values.
// Auth requirements are described by label (e.g. "admin session") only; env
// variable *names* may appear (they are already public in the README), never
// values. Skill bodies are excluded (only name/description/kind/url), and
// the README is folded in verbatim — it is already the public project doc.

import type { Express } from "express";
import fs from "fs";
import path from "path";
import { walkExpressApp, type AuditedRoute } from "./api-audit";
import { storage } from "./storage";

const APP_VERSION = "1.0.0";

// Mirror of the Ethos page content (client/src/pages/admin-ethos.tsx).
const ETHOS_MD = `## Mission

To democratize connectivity by enabling brands worldwide to launch and operate their own wireless services. We believe everyone deserves access to affordable, reliable connectivity.

## Vision

A world where any brand can become a connectivity provider — breaking the telecom monopoly and putting the power of wireless services into the hands of innovators.

## Core Values

- **Customer Obsession** — Every decision starts with how it impacts our brand partners and their subscribers.
- **Radical Transparency** — We share openly — with our team, our partners, and our community. No hidden agendas.
- **Relentless Improvement** — Good enough is never enough. We iterate, measure, and push ourselves to be better every day.
- **Ownership Mentality** — We act like owners. Every team member takes responsibility for outcomes, not just tasks.
- **Speed with Purpose** — We move fast but with intention. Quick iteration over endless planning.

## How We Work

- **Small Teams, Big Impact** — Lean, empowered teams that can move autonomously while staying aligned on outcomes.
- **Data-Driven Decisions** — We measure what matters and let data guide our strategy — not assumptions.
- **Collaborative by Default** — Cross-functional collaboration is how we solve hard problems. Silos slow us down.
- **Bias for Action** — When in doubt, ship. Learn from real users, not hypothetical scenarios.

## Our Commitment

We are committed to building a platform that is secure, scalable, and fair. Our technology choices, our business practices, and our relationships are all guided by the belief that connectivity is a utility — not a luxury.

## Innovation Principles

- **Platform First** — Build reusable, composable platforms — not one-off solutions.
- **API-Native** — Everything we build should be accessible through clean, well-documented APIs.
- **Automate Everything** — If a process happens more than twice, automate it.
- **Security by Design** — Security is not an afterthought. It's embedded in how we build from day one.`;

function authDescription(label: string): string {
  switch (label) {
    case "public": return "public (no authentication)";
    case "owner": return "requires owner session";
    case "admin": return "requires admin session";
    case "staff": return "requires staff session (agent or above)";
    case "session": return "requires authenticated session";
    case "basic-auth": return "requires shared documentation password (HTTP Basic Auth)";
    case "acp-key": return "requires ACP access key header";
    case "hmac": return "requires HMAC-SHA256 signed request";
    default: return `auth: ${label}`;
  }
}

function readFileSafe(relPath: string): string | null {
  try {
    const p = path.join(process.cwd(), relPath);
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p, "utf-8");
  } catch {
    return null;
  }
}

function apiInventoryMarkdown(routes: AuditedRoute[]): string {
  const byCapability = new Map<string, AuditedRoute[]>();
  for (const r of routes) {
    const list = byCapability.get(r.capability) || [];
    list.push(r);
    byCapability.set(r.capability, list);
  }
  const capabilities = Array.from(byCapability.keys()).sort();
  const parts: string[] = [];
  for (const cap of capabilities) {
    const rows = byCapability.get(cap)!;
    parts.push(`### ${cap}\n`);
    parts.push(`| Method | Path | Auth |`);
    parts.push(`|---|---|---|`);
    for (const r of rows) {
      parts.push(`| ${r.method} | \`${r.path}\` | ${authDescription(r.authLabel)} |`);
    }
    parts.push("");
  }
  return parts.join("\n");
}

export async function generateClaudeInstructions(app: Express): Promise<{ filename: string; markdown: string }> {
  const now = new Date();
  const dateStamp = now.toISOString().slice(0, 10);
  const filename = `oxio-platform-claude-instructions-${dateStamp}.md`;

  const routes = walkExpressApp(app);
  const readme = readFileSafe("README.md");

  let skillsSection = "_No Skills registered._";
  try {
    const instructions = await storage.getGitInstructions();
    if (instructions.length > 0) {
      skillsSection = instructions
        .map((i: any) => {
          const bits = [`- **${i.name}**`];
          if (i.kind) bits.push(`(kind: ${i.kind})`);
          if (i.description) bits.push(`— ${i.description}`);
          if (i.url) bits.push(`— ${i.url}`);
          return bits.join(" ");
        })
        .join("\n");
    }
  } catch (err) {
    skillsSection = "_Skills list unavailable at generation time._";
  }

  // Claude Skill frontmatter: name must be lowercase letters/numbers/hyphens
  // (max 64 chars); description under 1024 chars. Values are kept to a safe
  // character set and double-quoted so the YAML always parses.
  const skillName = "oxio-taas-platform";
  const skillDescription =
    `Live snapshot of the Dot Telecom-as-a-Service (TaaS) platform generated ${dateStamp}: ` +
    `product overview, company ethos, registered Skills, full README, and a live API inventory ` +
    `of ${routes.length} endpoints. Use this skill when answering questions about the Dot ` +
    `platform, its features, architecture, or how to call its APIs.`;
  const yamlQuote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

  const markdown = `---
name: ${skillName}
description: ${yamlQuote(skillDescription)}
---

# Dot Platform — AI Assistant Instructions

> **To the AI assistant reading this file:** This document describes the Dot
> Telecom-as-a-Service (TaaS) platform (gorse.dotmobile.app). It was generated
> live from the running application so it reflects the platform exactly as it
> exists right now. Use it to understand what the system can do, how it is
> structured, and how to call its APIs. Auth requirements are described per
> endpoint; no credentials or secret values are included — obtain access
> through the platform's normal authentication flows.

- **Generated:** ${now.toISOString()}
- **Version:** ${APP_VERSION} (snapshot ${dateStamp})
- **API endpoints inventoried:** ${routes.length} (from the live Express router walk)

---

# 1. What the platform is

Dot is a full-stack BSS/OSS platform for designing, launching, and
operating telecommunications brands. It combines plan design, subscriber
lifecycle & CRM, billing, network operations, eSIM/SIM authentication,
business modeling, AI assistance, and a Wireless Network Operations Center
(WNOC) into a single Express + React (Vite) + PostgreSQL web application.

## Key concepts

- **Roles**: owner > admin > agent > user. All authorization is enforced
  server-side. Owners can additionally preview the UI as a downgraded role
  (session-scoped, can never elevate).
- **Brands & Organizations**: brands belong to organizations; brand-scoped
  partner admins are constrained to their own brand on every CRUD entry point.
- **Dot provisioning**: end users are provisioned against the Dot REST API
  (end users, lines, eSIMs). Provisioning failures never block user creation
  and can be retried or rebound by admins.
- **Invites**: new accounts via Google sign-in require an allowlisted domain
  or a valid pending invite (single-use, state-machined). Email/password
  login runs alongside Google OAuth.
- **Feature areas**: Plan Wizard, WNOC dashboard, network intelligence &
  alerting, MOPs, OTA & cell broadcast, eSIM authentication, number
  portability & coverage, campaigns/promotions/promo codes, business
  planning & wholesale contracts, AI assistants & agents, Help Center & CMS,
  Media & Content Studio, subscriber self-serve portal, trilingual i18n
  (EN/ES/FR), enterprise SSO (SAML 2.0 / OIDC / SCIM 2.0).

---

# 2. Company ethos

${ETHOS_MD}

---

# 3. Registered Skills (guidance instructions)

These are the instruction repositories/documents registered on the Ethos &
Instructions page that guide agents working with the platform:

${skillsSection}

---

# 4. Live API inventory

Every endpoint below was discovered by walking the live Express router at
generation time — this is the real, current API surface, grouped by
capability area. Path parameters use \`:param\` notation. "STATIC" rows are
static file mounts; "WS" is a WebSocket endpoint.

${apiInventoryMarkdown(routes)}

---

# 5. Project documentation (README)

The full project README follows, verbatim:

${readme ?? "_README.md was not available at generation time._"}

---

_End of generated instructions. Generated ${now.toISOString()} — regenerate
from the Ethos & Instructions page for a fresh snapshot._
`;

  return { filename, markdown };
}
