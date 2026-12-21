import { useEffect, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { useAuth } from "@clerk/react";
import { Loader2 } from "lucide-react";
import type { User } from "@shared/schema";
import { LinkingIndicator, useAuthBridgeLinkState } from "@/components/AuthBridge";
import { isAuthPath, stashReturnTo } from "@/lib/auth-return";

// Shared route-guard primitive used by every <RoleRoute>-derived guard
// (AdminRoute, OwnerRoute, AgentRoute, PartnerRoute, SubscriberRoute,
// ProtectedRoute). Replaces six near-duplicate components that all fetched
// /api/auth/user, showed the same spinner, and redirected on a role check.
//
// `isAllowed` is `null` for ProtectedRoute (any authenticated user passes).
// `redirectFor` lets each guard send rejected users to a role-appropriate
// landing page (e.g. partners -> /partner, admins -> /admin).
//
// Authentication itself is Clerk's: a visitor without a Clerk session is sent
// to /sign-in. A visitor WITH a Clerk session but no application account is
// handled by AuthBridge (linking spinner, then portal or a terminal denial),
// so this guard never redirects such a visitor back to sign-in.

type AuthUser = Pick<User, "id" | "role"> & { viewAsRole?: string | null };

interface RoleRouteProps {
  children: ReactNode;
  // Returns true if this user is authorized for the wrapped route.
  // Pass `null` to require only that the user is authenticated.
  isAllowed: ((user: AuthUser) => boolean) | null;
  // Where to send a rejected (but signed-in) user. Defaults to "/".
  redirectFor?: (user: AuthUser) => string;
}

export function RoleRoute({ children, isAllowed, redirectFor }: RoleRouteProps) {
  const [, setLocation] = useLocation();
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const linkState = useAuthBridgeLinkState();

  const { data: user, isLoading, error } = useQuery<AuthUser | null>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });

  const authorized = !!user && (isAllowed === null || isAllowed(user));
  const waitingForClerk = !clerkLoaded;
  const bridgeBusy = !!isSignedIn && !user && !error && linkState.status !== "failed";

  useEffect(() => {
    if (isLoading || waitingForClerk) return;
    if (isSignedIn) {
      // Signed in with Clerk: AuthBridge owns the outcome (linking/denied).
      if (user && !authorized) setLocation(redirectFor ? redirectFor(user) : "/");
      return;
    }
    if (error || !user) {
      // Preserve the originally requested URL (path + query) so we can return
      // the visitor here after they sign in (see PostLoginReturn in App.tsx).
      const here = window.location.pathname + window.location.search;
      if (here && here !== "/" && !isAuthPath(here)) stashReturnTo(here);
      window.location.assign("/login?next=" + encodeURIComponent(here));
      return;
    }
    if (!authorized) {
      setLocation(redirectFor ? redirectFor(user) : "/");
    }
  }, [isLoading, waitingForClerk, isSignedIn, error, user, authorized, redirectFor, setLocation]);

  if (isLoading || waitingForClerk) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (bridgeBusy) return <LinkingIndicator />;

  if (!authorized) {
    return null;
  }

  return <>{children}</>;
}
