import type { ReactNode } from "react";
import { RoleRoute } from "./RoleRoute";

// Staff guard (/agent/*, /admin/agent-console, /admin/support-ops, /wnoc) —
// accepts effective role agent/admin/owner.
// Subscribers land on /me; everyone else falls back to /.
export function AgentRoute({ children }: { children: ReactNode }) {
  return (
    <RoleRoute
      isAllowed={(u) =>
        u.role === "agent" || u.role === "admin" || u.role === "owner"
      }
      redirectFor={(u) => (u.role === "user" || u.role === "tester" ? "/me" : "/")}
    >
      {children}
    </RoleRoute>
  );
}
