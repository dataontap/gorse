import { useEffect, useMemo, type ReactNode } from "react";
import { SignIn, SignUp, useAuth } from "@clerk/react";
import { useQuery } from "@tanstack/react-query";
import { Redirect } from "wouter";
import { AlertCircle, MailCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useLanguage } from "@/components/LanguageProvider";
import { RequestAccessDialog } from "@/components/RequestAccessDialog";
import { SIGN_IN_PATH, SIGN_UP_PATH, basePath } from "@/lib/clerk";
import { sanitizeReturnTo, stashInviteToken, stashReturnTo } from "@/lib/auth-return";

// Clerk verifies the email address; the application decides admission (AuthBridge →
// /api/auth/link). The surrounding card keeps the portal's language/theme
// controls, the subscriber guidance and the "Request access" path.

const AUTH_ERRORS: Record<string, { title: string; description: string }> = {
  no_invite: {
    title: "Invite required",
    description: "You don't have an invite to Dot yet. Ask a Dot admin to send you one, then sign in again.",
  },
  not_eligible: {
    title: "Invite required",
    description: "This sign-in is not connected to a Dot account. Ask a Dot admin for an invitation or to enable your account.",
  },
  expired_invite: {
    title: "Invite expired",
    description: "Your invite is no longer valid. Ask a Dot admin to send a fresh invite and try again.",
  },
  unverified_email: {
    title: "Email not verified",
    description: "Your sign-in provider reports that your email address is not verified. Verify it, then try again.",
  },
  account_disabled: {
    title: "Account disabled",
    description: "Your account has been disabled. Contact a Dot admin for assistance.",
  },
  ambiguous_identity: {
    title: "Account needs review",
    description: "More than one account matches this email. Ask a Dot admin to resolve it before signing in.",
  },
  identity_conflict: {
    title: "Sign-in already connected",
    description: "This account is connected to a different sign-in identity. Ask a Dot admin to review it.",
  },
  sso_migrated: {
    title: "Sign-in has moved",
    description: "Your organization's single sign-on now runs through the new sign-in. Continue with your work email below; if your organization's connection is not available yet, contact your administrator.",
  },
  legacy_login_retired: {
    title: "Passwords are retired",
    description: "Password sign-in has been replaced. Continue with your email address to receive a sign-in code.",
  },
  session_error: {
    title: "Session error",
    description: "We couldn't start your session. Please try signing in again.",
  },
  auth_failed: {
    title: "Sign-in failed",
    description: "We couldn't sign you in. Please try again or contact a Dot admin.",
  },
};

function readQuery(): URLSearchParams {
  return new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
}

function useAuthPageQuery() {
  // Capture ?error=, ?invite= and ?returnTo= from the URL once: the invite
  // token and destination survive the Clerk round-trip via sessionStorage.
  return useMemo(() => {
    const params = readQuery();
    const error = params.get("error")?.toLowerCase() || null;
    const invite = params.get("invite");
    const returnTo = sanitizeReturnTo(params.get("returnTo"));
    return { error, invite, returnTo };
  }, []);
}

function AuthShell({ children, invite, error }: { children: ReactNode; invite: string | null; error: string | null }) {
  const { t } = useLanguage();
  const errorInfo = error
    ? AUTH_ERRORS[error] || { title: "Sign-in failed", description: `We couldn't sign you in (${error}). Please try again.` }
    : null;

  const inviteQuery = useQuery<{ emailMasked?: string; role?: string; brandName?: string; status?: string }>({
    queryKey: [`/api/invites/validate/${invite}`],
    enabled: !!invite,
    retry: false,
  });

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-blue-950 dark:to-indigo-950 relative px-4 py-10">
      <div className="absolute top-4 right-4 flex items-center gap-2">
        <LanguageSelector />
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md space-y-4">
        {errorInfo && (
          <Alert variant="destructive" data-testid="login-error">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>{errorInfo.title}</AlertTitle>
            <AlertDescription>{errorInfo.description}</AlertDescription>
          </Alert>
        )}
        {invite && (
          <Alert data-testid="invite-notice">
            <MailCheck className="h-4 w-4" />
            <AlertTitle>{t("auth.invite.title")}</AlertTitle>
            <AlertDescription>
              {inviteQuery.isError
                ? "This invitation link is not valid any more. Ask a Dot admin for a new one."
                : t("auth.invite.desc", { email: inviteQuery.data?.emailMasked ?? "…" })}
              {inviteQuery.data?.brandName ? <span className="block mt-1">Brand workspace: {inviteQuery.data.brandName}</span> : null}
            </AlertDescription>
          </Alert>
        )}

        {children}
        <a className="block text-center text-sm underline" href={`${basePath}${window.location.pathname.startsWith(`${basePath}/sign-up`) ? "/signup" : "/login"}${window.location.search}`}>Continue with email on Dot</a>

        <div className="rounded-lg border border-primary/30 bg-card/70 p-4 text-center text-sm" data-testid="subscriber-portal-guidance">
          <p className="font-semibold text-foreground">Subscribers: continue to gorse.dotmobile.app/me</p>
          <p className="mt-1 text-muted-foreground">
            Your eSIM profile, activation status and device install details are in the subscriber portal after you sign in.
          </p>
          <a
            href={`${basePath}/me`}
            className="mt-2 inline-block font-semibold text-primary underline underline-offset-2 hover:opacity-80"
            onClick={() => stashReturnTo("/me")}
            data-testid="link-subscriber-portal"
          >
            Open gorse.dotmobile.app/me
          </a>
        </div>

        <div className="text-center text-sm text-muted-foreground">
          {t("login.noInvitePrompt")} <RequestAccessDialog />
        </div>
      </div>
    </div>
  );
}

function useStashFromQuery(query: { invite: string | null; returnTo: string | null }) {
  useEffect(() => {
    if (query.returnTo) stashReturnTo(query.returnTo);
    else if (query.invite) stashReturnTo("/me");
    if (query.invite) stashInviteToken(query.invite);
  }, [query.invite, query.returnTo]);
}

export function SignInPage() {
  const query = useAuthPageQuery();
  const { isLoaded, isSignedIn } = useAuth();
  useStashFromQuery(query);
  // Already signed in with Clerk: the bridge decides between portal and denial.
  if (isLoaded && isSignedIn) return <Redirect to="/" replace />;
  return (
    <AuthShell invite={query.invite} error={query.error}>
      <div className="flex justify-center" data-testid="clerk-sign-in">
        {/* path must be the full browser path — Clerk reads window.location.pathname directly */}
        <SignIn
          routing="path"
          path={SIGN_IN_PATH}
          signUpUrl={SIGN_UP_PATH}
          fallbackRedirectUrl={`${basePath}/`}
          signUpFallbackRedirectUrl={`${basePath}/`}
        />
      </div>
    </AuthShell>
  );
}

export function SignUpPage() {
  const query = useAuthPageQuery();
  const { isLoaded, isSignedIn } = useAuth();
  useStashFromQuery(query);
  if (isLoaded && isSignedIn) return <Redirect to="/" replace />;
  return (
    <AuthShell invite={query.invite} error={query.error}>
      <div className="flex justify-center" data-testid="clerk-sign-up">
        <SignUp
          routing="path"
          path={SIGN_UP_PATH}
          signInUrl={SIGN_IN_PATH}
          fallbackRedirectUrl={`${basePath}/`}
          signInFallbackRedirectUrl={`${basePath}/`}
        />
      </div>
    </AuthShell>
  );
}

/**
 * Legacy /login alias. Every historical deep link (`/login?invite=…`,
 * `/login?returnTo=…`, `/login?error=…`) keeps working by forwarding to the
 * Clerk sign-in screen with the same query string.
 */
export function LegacyLoginRedirect() {
  const search = typeof window === "undefined" ? "" : window.location.search;
  return <Redirect to={`/sign-in${search}`} replace />;
}
