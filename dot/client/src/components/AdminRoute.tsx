import type { ReactNode } from "react";
import { RoleRoute } from "./RoleRoute";

// Admin/owner guard for /admin/*. Partners are bounced back to the
// wholesale portal; everyone else lands on home. The persistent
// role-view banner offers an exit when an admin is in "View as ..."
// preview mode.
export function AdminRoute({ children }: { children: ReactNode }) {
  return (
    <RoleRoute
      isAllowed={(u) => u.role === "admin" || u.role === "owner"}
      redirectFor={(u) => (u.role === "partner" ? "/partner" : u.role === "agent" && u.viewAsRole === "agent" ? "/me" : "/")}
    >
      {children}
    </RoleRoute>
  );
}
