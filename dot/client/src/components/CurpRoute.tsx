import type { ReactNode } from "react";
import { RoleRoute } from "./RoleRoute";

// Guard for /curp — requires that the EFFECTIVE role is "curp" (Task #413).
// A real `curp` self-service account passes through. An admin/owner who has
// explicitly chosen "Preview as CURP Self-Service" via the role-view banner is
// also let in (the API reports the effective role on /api/auth/user). Real
// admin/owner without that override get bounced to /admin; everyone else to /.
export function CurpRoute({ children }: { children: ReactNode }) {
  return (
    <RoleRoute
      isAllowed={(u) => u.role === "curp"}
      redirectFor={(u) =>
        u.role === "admin" || u.role === "owner" ? "/admin" : "/"
      }
    >
      {children}
    </RoleRoute>
  );
}
