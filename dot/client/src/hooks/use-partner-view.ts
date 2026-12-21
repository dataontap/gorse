import { useQuery } from "@tanstack/react-query";

interface PartnerViewUser {
  role?: string | null;
}

/**
 * Returns true when the *effective* role for the current session is "partner".
 *
 * This is true both for a real wholesale Partner and for an Admin/Owner who is
 * previewing the platform as a Partner (the server reports the effective role
 * via `/api/auth/user.role`, clamping it to the previewed role). It is false
 * for an Admin/Owner browsing the /partner/* pages directly to support a
 * customer — they keep full controls.
 *
 * Use it to curate what a Partner actually sees on the shared admin pages that
 * are mounted under /partner/*: hide create/edit/delete and Dot-side
 * infrastructure controls, leaving partners a view-and-self-serve experience.
 */
export function useIsPartnerView(): boolean {
  const { data: user } = useQuery<PartnerViewUser>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });
  return user?.role === "partner";
}
