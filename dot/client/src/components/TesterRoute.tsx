import type { ReactNode } from "react";
import { RoleRoute } from "./RoleRoute";

export function TesterRoute({ children }: { children: ReactNode }) {
  return (
    <RoleRoute
      isAllowed={(user) => (user.viewAsRole ?? user.role) === "tester"}
      redirectFor={() => "/me"}
    >
      {children}
    </RoleRoute>
  );
}