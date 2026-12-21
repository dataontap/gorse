import { AccountCheckError, readAccountResponse } from "@/lib/account-check";
import { createContext, useContext, useLayoutEffect, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth, useClerk } from "@clerk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Loader2, RefreshCw, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useLanguage } from "@/components/LanguageProvider";
import { ConnectingHeadline } from "@/components/ConnectingHeadline";
import { RequestAccessDialog } from "@/components/RequestAccessDialog";
import { useAppSignOut } from "@/hooks/use-app-sign-out";
import { useLogoutConfirm } from "@/components/LogoutConfirmDialog";
import { toast } from "@/hooks/use-toast";
import {
  isAuthPath,
  clearStashedInviteToken,
  readStashedInviteToken,
  readStashedReturnTo,
  stashReturnTo,
} from "@/lib/auth-return";

// Clerk verifies WHO the visitor is; this bridge asks the application WHETHER
// that identity maps to an account. /api/auth/user answers 200 (account),
// 204 (no application identity yet) or 403 (linked but denied). On 204 with a
// live Clerk session we call /api/auth/link exactly once per Clerk user; a
// refusal is terminal for this identity — we show why and offer sign-out, we
// never bounce back to /sign-in (that would loop, because Clerk considers the
// visitor signed in).
//
// An ALREADY-LINKED person who arrives with an invitation link (for example a
// BrandAdmin assignment, or a re-invitation) still has to accept it: the
// stashed token is submitted to /api/auth/link exactly once as well, the
// invitation is consumed server-side and the person is sent to the workspace
// the invitation opens.

type LinkState = { status: "idle" | "linking" | "linked" } | { status: "failed"; error: unknown };

type AuthUser = { id: string; role: string };
const LinkContext = createContext<LinkState>({ status: "idle" });
export function useAuthBridgeLinkState() {
  return useContext(LinkContext);
}

// These routes can render without a verified workspace. In particular the
// sign-in page must stash an invitation before the first account check ends.
export function isPublicEntry(location: string) {
  return (
    isAuthPath(location) ||
    location === "/website" ||
    location.startsWith("/website/") ||
    /^\/r\/[^/]+$/.test(location)
  );
}

export function AuthBridge({ children }: { children: ReactNode }) {
  const { isLoaded, userId, isSignedIn } = useAuth();
  const client = useQueryClient();
  const [location] = useLocation();
  const current = isSignedIn ? userId : null;
  const [identity, setIdentity] = useState(current);
  const switching = isLoaded && identity !== current;
  // Unmount the previous observers BEFORE clearing their cache. A late GET
  // or link response from a different identity cannot populate the new view.
  useLayoutEffect(() => {
    if (!switching) return;
    client.clear();
    if (identity) clearStashedInviteToken();
    setIdentity(current);
  }, [switching, client, current, identity]);
  const publicPage = isPublicEntry(location);
  if (switching) return <LinkingIndicator />;
  if (!isLoaded && !identity) return publicPage || location === "/" ? <>{children}</> : <LinkingIndicator />;
  return (
    <AccountBridge signedIn={!!identity} publicPage={publicPage} ready={isLoaded}>
      {children}
    </AccountBridge>
  );
}

function AccountBridge({
  children,
  signedIn,
  publicPage,
  ready,
}: {
  children: ReactNode;
  signedIn: boolean;
  publicPage: boolean;
  ready: boolean;
}) {
  const queryClient = useQueryClient();
  const [location, setLocation] = useLocation();
  const [link, setLink] = useState<LinkState>({ status: "idle" });
  const submitted = useRef<string | null>(null);
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const auth = useQuery<AuthUser | null>({
    queryKey: ["/api/auth/user"],
    retry: false,
    networkMode: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const { data: user, error, refetch, isFetching, isPaused, errorUpdateCount } = auth;
  const linkError = link.status === "failed" ? link.error : null;
  const denial =
    error instanceof AccountCheckError && error.denied
      ? error
      : linkError instanceof AccountCheckError && linkError.denied
        ? linkError
        : null;
  const verified = useRef(false);
  useLayoutEffect(() => {
    if (user && !error) verified.current = true;
  }, [user, error]);
  const missingAfterLink = (verified.current || link.status === "linked") && user === null;
  const [recovering, setRecovering] = useState(false);
  const needsCheck = !!error || isPaused || (!user && (!!linkError || missingAfterLink));
  const showRecovery = signedIn && !denial && (needsCheck || (recovering && isFetching));
  const attempts = useRef(0);

  // React Query retains stale data on a failed poll. Hide the private tree
  // immediately; schedule only reads and stop after two automatic attempts.
  useEffect(() => {
    if (!signedIn || !ready || denial) return;
    if (!needsCheck) {
      if (!isFetching) {
        attempts.current = 0;
        setRecovering(false);
      }
      return;
    }
    setRecovering(true);
    if (isFetching || isPaused) return;
    const retry = () => {
      if (active.current && navigator.onLine !== false && !document.hidden) {
        void refetch({ cancelRefetch: false });
      }
    };
    const timer =
      attempts.current < 2
        ? window.setTimeout(
            () => {
              attempts.current++;
              retry();
            },
            attempts.current === 0 ? 1200 : 4000,
          )
        : undefined;
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [
    needsCheck,
    signedIn,
    ready,
    denial,
    isFetching,
    isPaused,
    errorUpdateCount,
    auth.dataUpdatedAt,
    refetch,
  ]);

  async function refresh() {
    const result = await refetch({ cancelRefetch: false });
    if (!active.current || !result.isSuccess || result.data !== null) return;
    // Only an explicit user retry after a fresh 204 may retry an uncertain
    // link. Never replay a submitted invite on focus or during a poll.
    if (link.status === "failed" || link.status === "linked") {
      submitted.current = null;
      setLink({ status: "idle" });
    }
  }

  useEffect(() => {
    if (isAuthPath(location) || !ready || !signedIn || error || user === undefined || isPaused || denial)
      return;
    const inviteToken = readStashedInviteToken();
    const firstLink = user === null;
    if (firstLink && (verified.current || link.status !== "idle" || isFetching)) return;
    if (!firstLink && !inviteToken) return;
    const key = inviteToken || "no-invite";
    if (submitted.current === key || link.status === "linking") return;
    submitted.current = key;
    if (firstLink) setLink({ status: "linking" });
    const returnTo = firstLink ? readStashedReturnTo() : null;
    void (async () => {
      try {
        const res = await fetch("/api/auth/link", {
          method: "POST",
          credentials: "include",
          signal: AbortSignal.timeout?.(30000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...(inviteToken ? { inviteToken } : {}), ...(returnTo ? { returnTo } : {}) }),
        });
        const body = await readAccountResponse(res);
        if (!active.current) return;
        if (body.linked !== true) throw new Error("Incomplete link response");
        if (inviteToken && readStashedInviteToken() === inviteToken) clearStashedInviteToken();
        if (body.inviteError) {
          toast({
            title: "Invitation not applied",
            description: body.inviteError.message,
            variant: "destructive",
          });
        } else if (!firstLink && body.inviteAccepted) {
          toast({
            title: "Invitation accepted",
            description:
              body.inviteRole === "brandadmin"
                ? "Your brand workspace is ready."
                : "The invitation has been added to your account.",
          });
        }
        if (firstLink) {
          if (typeof body.returnTo === "string") stashReturnTo(body.returnTo);
          await queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] });
          if (!active.current) return;
          setLink({ status: "linked" });
        } else {
          await queryClient.invalidateQueries();
          if (active.current && typeof body.returnTo === "string" && body.returnTo !== location) {
            setLocation(body.returnTo, { replace: true });
          }
        }
      } catch (cause) {
        if (!active.current) return;
        if (firstLink) {
          setLink({ status: "failed", error: cause });
        } else {
          const refused = cause instanceof AccountCheckError && cause.denied;
          if (refused && readStashedInviteToken() === inviteToken) clearStashedInviteToken();
          toast({
            title: "Invitation not applied",
            description: refused
              ? cause.message
              : "We could not confirm your invitation. Reload the page to retry.",
            variant: "destructive",
          });
        }
      }
    })();
  }, [
    ready,
    signedIn,
    error,
    user,
    isPaused,
    isFetching,
    denial,
    link.status,
    queryClient,
    location,
    setLocation,
  ]);

  if (!publicPage && signedIn) {
    if (denial)
      return (
        <AccessDenied code={denial.code} message={denial.message} onGoHome={() => setLocation("/website")} />
      );
    if (showRecovery) return <AccountRecovery busy={isFetching} refresh={refresh} />;
    if (!ready || !user) return <LinkingIndicator />;
  }
  return <LinkContext.Provider value={link}>{children}</LinkContext.Provider>;
}

function AccountRecovery({ busy, refresh }: { busy: boolean; refresh: () => void }) {
  const { t } = useLanguage();
  const signOut = useAppSignOut();
  const confirm = useLogoutConfirm(() => signOut());
  return (
    <main className="min-h-[100dvh] grid place-items-center bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-blue-950 dark:to-indigo-950 p-4">
      <Card className="w-full max-w-md min-w-0 text-center" data-testid="auth-recovery">
        <CardHeader className="space-y-3" role="status">
          <RefreshCw className={`mx-auto h-8 w-8 text-primary ${busy ? "animate-spin" : ""}`} aria-hidden />
          <CardTitle className="text-xl leading-tight">
            <ConnectingHeadline />
          </CardTitle>
          <p className="text-sm text-muted-foreground">{t("auth.recover.help")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <Button className="w-full" disabled={busy} onClick={refresh} data-testid="button-auth-retry">
            {t("common.refresh")}
          </Button>
          <Button
            variant="outline"
            className="w-full whitespace-normal h-auto"
            onClick={confirm.request}
            data-testid="button-auth-signout"
          >
            {t("auth.denied.signOut")}
          </Button>
          {confirm.dialog}
        </CardContent>
      </Card>
    </main>
  );
}

function AccessDenied({ code, message, onGoHome }: { code: string; message: string; onGoHome: () => void }) {
  const { t } = useLanguage();
  const signOut = useAppSignOut();
  const logoutConfirm = useLogoutConfirm(() => signOut());
  const { user } = useClerk();
  const email = user?.primaryEmailAddress?.emailAddress;
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-blue-950 dark:to-indigo-950 px-4">
      <Card className="w-full max-w-md" data-testid="auth-access-denied">
        <CardHeader className="space-y-2 text-center">
          <ShieldAlert className="mx-auto h-10 w-10 text-destructive" />
          <CardTitle className="text-xl">{t("auth.denied.title")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("auth.denied.help")}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <Alert variant="destructive">
            <AlertTitle className="capitalize">{code.replace(/_/g, " ")}</AlertTitle>
            <AlertDescription>
              {message}
              {email ? <span className="block mt-1 text-xs opacity-80">Signed in as {email}</span> : null}
            </AlertDescription>
          </Alert>
          <Button
            variant="outline"
            className="w-full"
            onClick={logoutConfirm.request}
            data-testid="button-auth-signout"
          >
            {t("auth.denied.signOut")}
          </Button>
          {logoutConfirm.dialog}
          <div className="text-center text-sm text-muted-foreground">
            {t("login.noInvitePrompt")} <RequestAccessDialog />
          </div>
          <button
            type="button"
            className="w-full text-center text-xs text-muted-foreground underline-offset-4 hover:underline"
            onClick={onGoHome}
          >
            Back to the home page
          </button>
        </CardContent>
      </Card>
    </div>
  );
}

/** Spinner shown while the bridge establishes the local binding. */
export function LinkingIndicator() {
  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center gap-3 text-muted-foreground"
      data-testid="auth-linking"
    >
      <Loader2 className="h-8 w-8 animate-spin" />
      <p className="text-sm text-center px-4">
        <ConnectingHeadline />
      </p>
    </div>
  );
}
