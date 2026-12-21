// Sanitizer for post-login "return to" destinations.
//
// Only same-origin RELATIVE paths are honored so the login round-trip can
// never be abused as an open redirect. Anything else (absolute URLs,
// protocol-relative `//host`, backslash tricks, header-splitting newlines,
// API paths, or the login page itself) is rejected and the caller should
// fall back to the default landing page.
export function sanitizeReturnTo(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (raw.length === 0 || raw.length > 512) return null;
  if (!raw.startsWith("/")) return null;
  // `//evil.com` and `/\evil.com` are treated as protocol-relative by browsers.
  if (raw.startsWith("//") || raw.includes("\\")) return null;
  // Never allow CR/LF (response-splitting) or embedded schemes.
  if (/[\r\n]/.test(raw)) return null;
  if (raw.toLowerCase().includes("://")) return null;
  // Redirecting back to an auth page would loop; API paths are not pages.
  for (const authPage of ["/login", "/sign-in", "/sign-up"]) {
    if (raw === authPage || raw.startsWith(`${authPage}?`) || raw.startsWith(`${authPage}/`)) return null;
  }
  if (raw === "/api" || raw.startsWith("/api/")) return null;
  return raw;
}

// True when a (already-sanitized) post-login destination points into the
// subscriber portal (/me...). Used to auto-enter the downgrade-only
// "View as User" preview for Admins/Owners who follow the login page's
// subscriber-portal deep link, so they land in the User dashboard instead
// of being bounced to /admin by the SubscriberRoute guard.
export function isSubscriberPortalPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return path === "/me" || path.startsWith("/me/") || path.startsWith("/me?");
}
