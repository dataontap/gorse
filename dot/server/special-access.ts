// Never inherit bootstrap identities from a different deployment.
function parseEmailList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);
}

// Default bootstrap owner(s): the initial Owner(s) promoted on a fresh
// database. Overridable via BOOTSTRAP_OWNER_EMAILS (comma-separated).
const DEFAULT_BOOTSTRAP_OWNER_EMAILS: string[] = [];

// Default external account that receives a pre-seeded pending owner invite.
// Overridable via EXTERNAL_OWNER_INVITE_EMAIL.
const DEFAULT_EXTERNAL_OWNER_INVITE_EMAIL = "";

// Default demo account the dev-only test-login route may impersonate (and
// auto-create). This is a non-routable `.local` address by design.
export const DEMO_OWNER_EMAIL = "demo-owner@oxio.local";

/** Emails (lowercased) to promote to `owner` during user seeding. */
export function getBootstrapOwnerEmails(): string[] {
  const fromEnv = parseEmailList(process.env.BOOTSTRAP_OWNER_EMAILS);
  return fromEnv.length > 0 ? fromEnv : [...DEFAULT_BOOTSTRAP_OWNER_EMAILS];
}

/** Email (lowercased) to pre-seed a pending owner invite for. */
export function getExternalOwnerInviteEmail(): string {
  const fromEnv = parseEmailList(process.env.EXTERNAL_OWNER_INVITE_EMAIL);
  return fromEnv[0] ?? DEFAULT_EXTERNAL_OWNER_INVITE_EMAIL;
}

/**
 * Emails (lowercased) the dev-only test-login route may impersonate.
 * Defaults to the demo owner plus any configured bootstrap owner(s), so the
 * walkthrough recorder keeps working out of the box. Overridable via
 * DEV_TEST_LOGIN_EMAILS (comma-separated).
 */
export function getDevTestLoginEmails(): string[] {
  const fromEnv = parseEmailList(process.env.DEV_TEST_LOGIN_EMAILS);
  const base = fromEnv.length > 0 ? fromEnv : [DEMO_OWNER_EMAIL];
  return Array.from(new Set([...base, ...getBootstrapOwnerEmails()]));
}
