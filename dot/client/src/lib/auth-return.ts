// Deep-link return + pending-invitation stash shared by the route guards, the
// sign-in pages, the legacy /login alias and the identity bridge.

export const RETURN_TO_KEY = "postLoginReturnTo";
export const PENDING_INVITE_KEY = "pendingInviteToken";

// Client-side mirror of the server's sanitizer (server/return-to.ts): only
// same-origin relative paths are honored so ?returnTo= can never become an
// open redirect. Anything else falls back to the default landing page.
export function sanitizeReturnTo(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (raw.length === 0 || raw.length > 512) return null;
  if (!raw.startsWith("/")) return null;
  if (raw.startsWith("//") || raw.includes("\\")) return null;
  if (/[\r\n]/.test(raw)) return null;
  if (raw.toLowerCase().includes("://")) return null;
  for (const authPath of ["/signup", "/login", "/sign-in", "/sign-up"]) {
    if (raw === authPath || raw.startsWith(`${authPath}?`) || raw.startsWith(`${authPath}/`)) return null;
  }
  if (raw === "/api" || raw.startsWith("/api/")) return null;
  return raw;
}

/** Old sign-in addresses, which Clerk and saved links still use, all open Dot's own form. */
export function dotAuthUrl(url: URL): string | null {
  const old = /^\/sign-(in|up)(\/|$)/.exec(url.pathname);
  if (!old) return null;
  const params = new URLSearchParams(url.search);
  const target = params.get("redirect_url");
  params.delete("redirect_url");
  if (target && URL.canParse(target)) {
    const next = new URL(target);
    if (next.origin === url.origin) {
      // The approval request is too long for a query value; its page keeps it.
      if (next.pathname === "/oauth-consent") return next.pathname + next.search;
      params.set("next", next.pathname + next.search);
    }
  }
  const query = params.toString();
  return (old[1] === "in" ? "/login" : "/signup") + (query ? `?${query}` : "");
}

export function isAuthPath(pathname: string): boolean {
  return ["/signup", "/login", "/sign-in", "/sign-up"].some((p) => pathname === p || pathname.startsWith(`${p}/`) || pathname.startsWith(`${p}?`));
}

function safeStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    // sessionStorage can be unavailable (private mode); deep-link return is
    // best-effort.
    return null;
  }
}

export function stashReturnTo(target: string) {
  const clean = sanitizeReturnTo(target);
  if (!clean) return;
  safeStorage()?.setItem(RETURN_TO_KEY, clean);
}

export function readStashedReturnTo(): string | null {
  return sanitizeReturnTo(safeStorage()?.getItem(RETURN_TO_KEY) ?? null);
}

export function consumeStashedReturnTo(): string | null {
  const target = readStashedReturnTo();
  safeStorage()?.removeItem(RETURN_TO_KEY);
  return target;
}

export function stashInviteToken(token: string) {
  if (!token || token.length > 256) return;
  safeStorage()?.setItem(PENDING_INVITE_KEY, token);
}

export function readStashedInviteToken(): string | null {
  const v = safeStorage()?.getItem(PENDING_INVITE_KEY) ?? null;
  return v && v.length <= 256 ? v : null;
}

export function clearStashedInviteToken() {
  safeStorage()?.removeItem(PENDING_INVITE_KEY);
}
