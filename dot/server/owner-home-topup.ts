/**
 * Owner Home-assistant target resolution and Global PAYG top-up execution.
 *
 * The assistant never chooses a fuzzy subscriber match. A target must resolve
 * to exactly one subscriber from an exact email/name or an app user-profile
 * link. The resulting canonical user id is kept server-side in the pending
 * confirmation entry; confirmation copy contains only the subscriber's name
 * and masked email.
 */
import type { Request } from "express";
import type { User } from "@shared/schema";
import { storage } from "./storage";
import { maskEmail } from "./ai-assistant-user-lookup";
import { staffScopeAllows } from "./user360-scope";
import {
  performGlobalPaygTopUp,
  TopUpError,
  type TopUpResult,
} from "./topup";

type OwnerTopUpContext = {
  req: Request;
  userId: string;
  role: string;
};

export type OwnerTopUpToolResult = {
  success: boolean;
  message: string;
  data?: unknown;
  notPermitted?: boolean;
};

export type OwnerTopUpPreparation =
  | {
      ready: true;
      args: { targetUserId: string };
      confirmationSummary: string;
    }
  | {
      ready: false;
      result: OwnerTopUpToolResult;
    };

type TopUpPerformer = typeof performGlobalPaygTopUp;
let topUpPerformer: TopUpPerformer = performGlobalPaygTopUp;

/** Test-only seam: keeps automated assistant tests away from the real carrier. */
export function __setOwnerHomeTopUpPerformerForTests(
  performer: TopUpPerformer | null,
): void {
  topUpPerformer = performer ?? performGlobalPaygTopUp;
}

const SUBSCRIBER_ROLES = new Set(["user", "tester", "curp"]);
const PROFILE_PATH_RE = /^\/admin\/users\/([^/?#]+)\/?$/;

function joinedName(user: User): string {
  const explicit = (user.name || "").trim();
  if (explicit) return explicit;
  const composed = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim();
  return composed || "Unnamed subscriber";
}

function requestHost(req: Request): string | null {
  const raw = typeof req.headers?.host === "string" ? req.headers.host : "";
  return raw ? raw.split(":")[0].toLowerCase() : null;
}

function profileUserId(raw: string, req: Request): string | null {
  const text = raw.trim();
  const looksLikeProfile =
    text.startsWith("/admin/users/") ||
    /^https?:\/\//i.test(text);
  if (!looksLikeProfile) return null;

  let url: URL;
  try {
    url = new URL(text, "https://gorse.dotmobile.app");
  } catch {
    return null;
  }

  if (/^https?:\/\//i.test(text)) {
    const allowedHosts = new Set([
      "gorse.dotmobile.app",
      "dotmobile.app",
      requestHost(req),
    ].filter((v): v is string => !!v));
    if (!allowedHosts.has(url.hostname.toLowerCase())) return null;
  }

  const match = PROFILE_PATH_RE.exec(url.pathname);
  if (!match) return null;
  const id = decodeURIComponent(match[1]).trim();
  return /^[A-Za-z0-9_-]{8,128}$/.test(id) ? id : null;
}

function normalizedIdentity(value: string | null | undefined): string {
  return (value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function isExactUserMatch(user: User, query: string): boolean {
  const q = normalizedIdentity(query);
  if (!q) return false;
  const composed = normalizedIdentity(`${user.firstName ?? ""} ${user.lastName ?? ""}`);
  return (
    normalizedIdentity(user.email) === q ||
    normalizedIdentity(user.name) === q ||
    (!!composed && composed === q)
  );
}

function clarification(message: string): OwnerTopUpPreparation {
  return {
    ready: false,
    result: {
      success: false,
      message,
    },
  };
}

async function authorizeTarget(
  target: User,
  ctx: OwnerTopUpContext,
): Promise<Extract<OwnerTopUpPreparation, { ready: false }> | null> {
  // Defence-in-depth behind the registry's requiredRoles gate. This also
  // honours a View-as downgrade because ctx.role is the effective role.
  if (ctx.role !== "owner") {
    return {
      ready: false,
      result: {
        success: false,
        notPermitted: true,
        message: "Only an Owner can add a subscriber top-up from the Home assistant.",
      },
    };
  }

  if (!SUBSCRIBER_ROLES.has((target.role || "").toLowerCase())) {
    return {
      ready: false,
      result: {
        success: false,
        notPermitted: true,
        message: "That profile is not a subscriber account, so it is outside this action's target scope.",
      },
    };
  }

  const actor = await storage.getUser(ctx.userId);
  if (
    !actor ||
    !staffScopeAllows(
      ctx.role,
      actor.organizationId ?? null,
      target.organizationId ?? null,
    )
  ) {
    return {
      ready: false,
      result: {
        success: false,
        notPermitted: true,
        message: "That subscriber is outside your organization or subscriber-access scope.",
      },
    };
  }

  return null;
}

/**
 * Resolve a model-supplied reference without fuzzy matching or guessing.
 * Supported references are exact email, exact full/display name, and the
 * canonical /admin/users/:id profile link (relative or approved app host).
 */
export async function prepareOwnerHomeTopUp(
  args: unknown,
  ctx: OwnerTopUpContext,
): Promise<OwnerTopUpPreparation> {
  const rawTarget =
    args && typeof args === "object" && typeof (args as { target?: unknown }).target === "string"
      ? (args as { target: string }).target.trim()
      : "";
  const canonicalId =
    args && typeof args === "object" && typeof (args as { targetUserId?: unknown }).targetUserId === "string"
      ? (args as { targetUserId: string }).targetUserId.trim()
      : "";

  if (!rawTarget && !canonicalId) {
    return clarification(
      "Identify exactly one subscriber by their user-profile link, exact email, or exact full name before requesting the top-up.",
    );
  }
  if (rawTarget.length > 500) {
    return clarification("The subscriber reference is too long. Use a user-profile link, exact email, or exact full name.");
  }

  let target: User | undefined;
  if (canonicalId) {
    target = await storage.getUser(canonicalId);
  } else {
    const linkedId = profileUserId(rawTarget, ctx.req);
    if (
      (rawTarget.startsWith("/admin/users/") || /^https?:\/\//i.test(rawTarget)) &&
      !linkedId
    ) {
      return clarification(
        "That is not a supported in-app user-profile link. Open the subscriber's User Management profile and use its /admin/users/... link.",
      );
    }
    if (linkedId) {
      target = await storage.getUser(linkedId);
    } else {
      const all = await storage.getAllUsers();
      const matches = all.filter(
        (user) =>
          SUBSCRIBER_ROLES.has((user.role || "").toLowerCase()) &&
          isExactUserMatch(user, rawTarget),
      );
      if (matches.length > 1) {
        return clarification(
          `More than one subscriber exactly matches "${rawTarget}". Use the specific user's profile link or exact email instead of guessing.`,
        );
      }
      target = matches[0];
    }
  }

  if (!target) {
    return clarification(
      `No subscriber exactly matched "${rawTarget || canonicalId}". Use the subscriber's profile link or exact email.`,
    );
  }

  const denied = await authorizeTarget(target, ctx);
  if (denied) return denied;

  const displayName = joinedName(target).slice(0, 120);
  const emailMasked = maskEmail(target.email);
  return {
    ready: true,
    args: { targetUserId: target.id },
    confirmationSummary:
      `Request an additional 10 GB Global PAYG allotment for ${displayName} (${emailMasked}) using a test payment. ` +
      "Mock approval collects no money. This creates a separate 30-day top-up only after carrier delivery is confirmed.",
  };
}

/** Re-authorize the canonical target, then delegate to the proven top-up flow. */
export async function executeOwnerHomeTopUp(
  args: unknown,
  ctx: OwnerTopUpContext,
): Promise<OwnerTopUpToolResult> {
  const targetUserId =
    args && typeof args === "object" && typeof (args as { targetUserId?: unknown }).targetUserId === "string"
      ? (args as { targetUserId: string }).targetUserId.trim()
      : "";
  if (!targetUserId) {
    return {
      success: false,
      message: "The confirmed subscriber target is missing. Start the top-up request again.",
    };
  }

  const target = await storage.getUser(targetUserId);
  if (!target) {
    return {
      success: false,
      message: "The confirmed subscriber no longer exists. No top-up was purchased.",
    };
  }
  const denied = await authorizeTarget(target, ctx);
  if (denied) return denied.result;

  try {
    const result: TopUpResult = await topUpPerformer(
      target.id,
      { userId: ctx.userId, role: "owner" },
      "admin",
    );
    const displayName = joinedName(target).slice(0, 120);
    return {
      success: true,
      message:
        `Carrier delivery confirmed for the additional 10 GB Global PAYG allotment for ${displayName}. ` +
        "Payment was simulated; no money was collected. The top-up has its own 30-day validity window.",
      data: {
        target: {
          name: displayName,
          emailMasked: maskEmail(target.email),
        },
        subscription: {
          id: result.subscription.id,
          status: result.subscription.status,
        },
        plan: result.plan,
        carrierOutcome: result.oxioPlan.outcome,
      },
    };
  } catch (error) {
    if (error instanceof TopUpError) {
      return {
        success: false,
        message: error.message,
        data: { pendingReconcile: error.pendingReconcile },
      };
    }
    throw error;
  }
}