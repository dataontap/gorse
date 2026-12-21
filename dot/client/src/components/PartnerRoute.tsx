import type { ReactNode } from "react";
import { RoleRoute } from "./RoleRoute";

// Wholesale-customer Partner portal guard.
// Allowed roles: owner, admin, partner.
// - admin/owner can browse the partner portal too (so they can support
//   wholesale customers without role-switching).
// - partner is forced to /partner pages and cannot reach /admin (the
//   AdminRoute guard redirects them back to /partner).
// - any other role (agent, user) is bounced to / so they don't see the
//   wholesale UI at all.
export function PartnerRoute({ children }: { children: ReactNode }) {
  return (
    <RoleRoute
      isAllowed={(u) =>
        u.role === "admin" || u.role === "owner" || u.role === "partner"
      }
    >
      {children}
    </RoleRoute>
  );
}
