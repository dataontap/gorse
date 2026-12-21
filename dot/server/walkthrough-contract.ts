import { z } from "zod";
import {
  isApprovedWalkthroughRoute,
  roleCanAccessPath,
} from "./walkthrough-route-map";
const screens: Record<string, string> = {
  "/": '[data-testid="button-admin"]',
  "/admin": '[data-testid="section-network-overview"]',
  "/activity-dashboard": 'h1:has-text("Activity Dashboard")',
  "/admin/users": '[data-testid="button-invite-user"]',
  "/admin/line-management": '[data-testid="card-brand-id"]',
  "/admin/service-templates": 'h1:has-text("Service templates")',
  "/admin/business-planning": 'a[href="/admin/business-planning/new"]',
  "/admin/brand-management": 'h1:has-text("Brand Management")',
  "/me/plans": '[data-testid="heading-me-plans"]',
  "/admin/walkthroughs": '[data-testid="button-new-scenario"]',
};
export function screenSelector(path: string, role: string) {
  if (
    !isApprovedWalkthroughRoute(path) ||
    !screens[path] ||
    !roleCanAccessPath(role, path)
  )
    throw new Error("No reviewed screen for this route and role");
  if (path === "/" && ["user", "tester"].includes(role))
    return { path: "/me", selector: '[data-testid="heading-me-home"]' };
  return { path, selector: screens[path] };
}
const spec = z
  .object({
    slug: z.string().regex(/^[a-z0-9-]{1,80}$/),
    role: z.enum(["owner", "admin", "user", "tester"]),
    steps: z
      .array(
        z
          .object({
            label: z.string().min(1).max(120),
            caption: z.string().min(1).max(500),
            path: z.string().max(100),
            dwellMs: z.number().int().min(500).max(30000).optional(),
            scroll: z.number().int().min(-4000).max(8000).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();
export function checkedScenario(raw: unknown) {
  const data = spec.parse(raw);
  for (const step of data.steps) screenSelector(step.path, data.role);
  return data;
}
export function snapshot(s: { slug: string; role: string; steps: any[] }) {
  return checkedScenario({
    slug: s.slug,
    role: s.role,
    steps: s.steps.map(({ label, path, caption, dwellMs, scroll }) => ({
      label,
      path,
      caption,
      dwellMs,
      scroll,
    })),
  });
}
