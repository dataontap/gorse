import { useCallback } from "react";
import { useClerk } from "@clerk/react";
import { queryClient } from "@/lib/queryClient";
import { basePath } from "@/lib/clerk";
import { clearStashedInviteToken } from "@/lib/auth-return";
import { broadcastPortalSession, clearPortalStorage } from "@/hooks/use-portal";

/**
 * Sign the person out everywhere that matters, in the right order:
 *  1. drop server-side app context (role preview, brand workspace) — this is
 *     the ONLY thing the Express endpoint still does;
 *  2. clear every cached private response in this tab;
 *  3. end the Clerk session through the Clerk client SDK, which owns the
 *     browser session cookie and broadcasts the sign-out to other tabs.
 * The redirect target is the public landing page, never the sign-in screen.
 */
export function useAppSignOut() {
  const { signOut } = useClerk();
  return useCallback(
    async (opts?: { beforeSignOut?: () => Promise<unknown> | unknown }) => {
      try {
        await opts?.beforeSignOut?.();
      } catch {
        // best effort (e.g. agent presence heartbeat)
      }
      try {
        await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
      } catch {
        // The Clerk sign-out below still ends the browser session; the app
        // context is dropped server-side on the next request anyway because
        // it is bound to the (now revoked) Clerk session.
      }
      clearStashedInviteToken();
      clearPortalStorage();
      broadcastPortalSession("logout");
      void queryClient.cancelQueries();
      queryClient.clear();
      await signOut({ redirectUrl: basePath || "/" });
    },
    [signOut],
  );
}
