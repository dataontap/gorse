import type { Response } from "express";
import { getPartnerOrgScope } from "./auth";

/**
 * Partner scope helpers (Task #193, extracted in Task #204).
 *
 * Centralizes the two checks every Partner-guarded route in `server/routes.ts`
 * runs:
 *   - `denyIfBlocked`: turns the `__BLOCKED__` sentinel from
 *     `getPartnerOrgScope` into a 403 response and narrows the type so the
 *     caller can keep using the scope as `null | string` without re-checking.
 *   - `makeEnsurePartnerCanAccessBrand`: factory returning a brand-scope
 *     guard. Takes the brand fetcher as a dependency so it stays trivially
 *     testable without a database.
 *
 * Both helpers were originally inline closures inside `registerRoutes`;
 * pulling them into this file lets `tests/partner-org-scope.test.ts` exercise
 * them directly with mocked req/res, without spinning up the full route table.
 */

export type PartnerScope = ReturnType<typeof getPartnerOrgScope>;

/**
 * Reject the request when the caller is a non-allowed role or a partner with
 * no organization. Returns a type predicate so `scope` is narrowed to
 * `null | string` (admin/owner | scoped partner) on the success branch.
 */
export function denyIfBlocked(
  scope: PartnerScope,
  res: Response,
): scope is null | string {
  if (scope === "__BLOCKED__") {
    res.status(403).json({ error: "Partner is not assigned to an organization" });
    return false;
  }
  return true;
}

export type GetBrandFn = (id: string) => Promise<{ id: string; organizationId?: string | null } | undefined>;

/**
 * Build a `(scope, brandId, res) => Promise<boolean>` guard that:
 *   - returns true immediately for admin/owner (`scope === null`)
 *   - 404s when the brand does not exist
 *   - 403s when the brand belongs to a different organization
 *   - returns true when the partner is allowed to touch the brand
 *
 * Pass the real `getBrand` from `server/storage` in production; pass a mock
 * in tests.
 */
export function makeEnsurePartnerCanAccessBrand(getBrand: GetBrandFn) {
  return async function ensurePartnerCanAccessBrand(
    scope: string | null,
    brandId: string,
    res: Response,
  ): Promise<boolean> {
    if (scope === null) return true;
    const brand = await getBrand(brandId);
    if (!brand) {
      res.status(404).json({ error: "Brand not found" });
      return false;
    }
    if (brand.organizationId !== scope) {
      res.status(403).json({ error: "Brand is outside your organization scope" });
      return false;
    }
    return true;
  };
}
