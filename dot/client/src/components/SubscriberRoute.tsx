import type { ReactNode } from "react";
import { RoleRoute } from "./RoleRoute";

// Guard for /me/* — lets subscribers and staff/partners explicitly manage their
// own wireless subscription. CURP-only accounts remain excluded.
export function SubscriberRoute({ children }: { children: ReactNode }) {
  return (
    <RoleRoute
      isAllowed={(u) =>
        u.role === "user" ||
        u.role === "tester" ||
        u.role === "owner" ||
        u.role === "admin" ||
        u.role === "agent" ||
        u.role === "partner"
      }
      redirectFor={() => "/"}
    >
      {children}
    </RoleRoute>
  );
}
