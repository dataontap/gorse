# Global PAYG — app validity and separate carrier verification

The app offers 10 GB of data with 10 years of validity from activation, or until exhausted. The owner handles the OXIO catalog change separately. The app duration is **315,360,000 seconds**, exactly 3,650 elapsed days. It is neither ten calendar years nor a documented carrier maximum.

## 10 GB Global PAYG only — Dot API

Only authenticated, unrestricted Owners and Admins may use this route. Use the existing signed-in session and same-origin JSON requests.

1. `GET /api/admin/global-payg/validity` returns `current`, `binding`, `editable`, `draft`, verified `maximum` and `source` (or null), `reason`, and `saved` (verified proposal only).
2. If `editable`, `PATCH /api/admin/global-payg/validity` with `{"binding":"<binding from GET>","duration":"Custom","customDuration":315360000}` saves the local validity draft only. A changed product fingerprint, additional fields or a different duration are rejected. Read it back with GET. This is the same edit as **Save validity draft** in Step 2. No other plan is selectable.
3. `POST` to that URL requires reviewed evidence and a matching `binding`, `source`, `selection` (`custom` or `maximum`) and `seconds`. It stages a verified proposal only. Neither method publishes or applies an entitlement.

The editor returns `carrierRequest` for a matching product: `{"plan":{"parentPlanId":"07e0b1a8-9958-4417-9571-b7d1c1bfa2c8","duration":315360000}}`. The server derives the parent from the fixed plan ID and does not accept a caller-supplied replacement. This is the proposed user-plan body, not an instruction to submit it. Existing orders retain their original fixed selector.

The [carrier user-plan API](https://docs.oxio.com/reference/post_v3-lines-lineid-user-plans-1) documents duration in seconds **only** for a customizable `parentPlanId`. The current fixed `planId` is not proof it can be used as a parent. The public [plan list](https://docs.oxio.com/reference/get_v2-internal-plans) is not an edit operation. No applicable maximum or write contract for the fixed product has been verified.

## Isolated results

- Before modifying the wizard, copied the seeded default via the legacy 1 GB correction in disposable PostgreSQL. Exercised the existing Custom input conversion, validation fields and summary expression outside the browser. The persisted copy read `Custom` and `315360000` after a database restart. The summary showed `315360000 seconds`. No rejection, rounding or shorter fallback occurred in this path.
- `bash test-payg-validity.sh` runs from `dot/` against a new socket-only PostgreSQL cluster. The 10 GB fixture checks PATCH and GET across restart for a local draft. Synthetic evidence separately exercises custom and maximum proposals, restart and reopen, rendered details and summary, permission checks, and stale or mismatched evidence. Only proposals are inserted. No catalog, history or billing row is changed by staging.
- Simulation: activation at `2026-01-01T00:00:00.000Z` plus the saved seconds gives `2035-12-30T00:00:00.000Z`. Active at `2035-12-29T23:59:59.999Z`, expired at the boundary. This is arithmetic, not a carrier observation or an application entitlement change.
- `bash test-checkout.sh` simulates fulfillment of a legacy 30-day session and a new 3,650-day session. Both retain 30-day billing windows without auto-renewal. The app records the duration from the server-created checkout session on each new subscription, order and payment. The existing fixed carrier attachment remains unchanged.

## Operational boundary

The fixed template `83100000-0000-4000-8000-000000000010` references `07e0b1a8-9958-4417-9571-b7d1c1bfa2c8` (`PLAN-PAYG-GLOBAL-001`). The inactive checkout-only plan and its 10 GB template use Custom duration. `payg-plan.sql` updates only catalog terms for validity, not customer purchases. `payg-validity.sql` provides the separate proposal table. Preview loads both; existing environments require both scripts before using the editor.

The app setting does not verify or update the network. Match the carrier terms separately before offering them to buyers. The carrier maximum and queue support remain unverified. No automatic reload or historical purchase is migrated. A second purchase may replace unused data.
