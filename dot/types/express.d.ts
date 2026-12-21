import type { User as DbUser } from "../shared/schema";

declare global {
  namespace Express {
    interface User extends DbUser {}

    // Request identity contract. Populated by server/clerk-auth.ts
    // (clerkIdentityBridge) from the verified Clerk session + the durable
    // local identity binding. The shape intentionally mirrors what Passport
    // used to provide so the ~340 existing consumers keep compiling unchanged.
    interface Request {
      /** Local application user (secrets stripped) or undefined when anonymous/denied. */
      user?: User;
      isAuthenticated(): boolean;
      isUnauthenticated(): boolean;
      /** Verified Clerk principal for this request (null when no Clerk session). */
      clerkAuth?: { userId: string; sessionId: string | null } | null;
      /** Why a Clerk-authenticated request has no application user. */
      authDenied?: "not_linked" | "account_disabled" | "account_missing" | "identity_revoked";
    }
  }
}

declare module "express-session" {
  interface SessionData {
    // Optional session-scoped role override for Admin/Owner "View as" preview.
    // Overrides can never elevate: non-owner roles are downgrades for
    // both Admin and Owner; "admin" is an Owner-only step-down preview.
    // Cleared on logout. Reset on a fresh login.
    portalPreviewBrand?: string;
    viewAsRole?: "agent" | "user" | "tester" | "partner" | "admin" | "curp";
  }
}

export {};
