import type { Request } from "express";
import { resolveBrandAccess } from "./brand-workspace-access";

export type RealtimeIdentity = { role: string; brandId?: string; contextKey?: string };

// The upgrade request retains an old session object. Check the shared session
// store as well as the live grant so logout/expiry on another instance revokes
// it. In Clerk mode the stored app-context session is only trusted while it is
// still bound to an admitted identity that resolves to this very user
// (`clerkAuth` binding, or the development test-login marker); a session that
// was destroyed by sign-out, rotated by a re-login or re-pointed to another
// principal closes the socket.
export async function realtimeIdentity(req: Request): Promise<RealtimeIdentity> {
  const session = await new Promise<any>((resolve,reject) => {
    req.sessionStore.get(req.sessionID,(error,session) => error ? reject(error) : resolve(session));
  });
  if (!session || (session.cookie?.expires && new Date(session.cookie.expires).getTime() <= Date.now())) {
    throw new Error("Session unavailable");
  }
  const { resolveSessionPrincipal } = await import("./clerk-auth");
  const principal = await resolveSessionPrincipal(session);
  if (!principal || principal !== req.user?.id) throw new Error("Session unavailable");
  const access = await resolveBrandAccess(req);
  if (!access) throw new Error("Account unavailable");
  // No global broadcasts or privileged subscriptions in a read-only portal preview.
  if (!access.scoped && session.viewAsRole === 'user' && ['admin','owner'].includes(access.realRole)) throw new Error('Realtime disabled in subscriber preview');
  if (!access.scoped) return {role:access.realRole};
  if (!access.brand || !access.contextKey) throw new Error("Brand unavailable");
  return {role:"brandadmin",brandId:access.brand.id,contextKey:access.contextKey};
}

export function sameRealtimeIdentity(a: RealtimeIdentity, b: RealtimeIdentity) {
  return a.role === b.role && a.brandId === b.brandId && a.contextKey === b.contextKey;
}
