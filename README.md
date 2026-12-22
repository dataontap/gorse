# Dot web application

Run `cd dot && npm ci --ignore-scripts && npm run dev` with Node 20, PostgreSQL 16 tools and the managed Clerk development environment. The app listens on port 5000. Run `npm run check` and `npm run build` from dot; run `python scripts/pii_audit.py` from the repository root. Preview uses a local, socket-only PostgreSQL cluster, never the Flask database. Do not run standalone imported maintenance or seed scripts against live systems.

## Migration review — not a production release

- The local archive tags `archive/gorse-origin-20261221` and `archive/gorse-local-20261221` preserve the two prior tips. Inspect `git diff --stat archive/gorse-local-20261221 HEAD` after committing. Before merging, verify both tags in protected remote storage, review intervening history and CI, and use a normal PR into main. Never force-push. Android, contracts and pre-migration docs are historical only.
- Keep Gorse databases, Firebase, storage and notification registrations separate. Confirm backup retention, restricted access and a successful isolated restore with aggregate checks before cutover. No migration or email-based claims. Any later use of archived data requires a separate approved process.
- Create a separate empty `dot_production` database with its own role. Review schema against `dot/shared/schema.ts` and `dot/preview-session.sql`, generate and apply a reviewed baseline offline, verify identity and notification tables are empty. Do not replay imported data scripts. Provide separate Dot session, encryption and service configuration via secrets. Only the existing production carrier configuration is shared.
- Verify production Clerk tenant, domain/TLS, Clerk email-only provider settings, email verification, new signup, logout, recovery, role boundaries and invited account flows. Confirm sandbox pricing without provisioning a line, check payment callbacks and single test notification delivery. Verify optional IMEI, signed-in views, APK compatibility, old links and worker cache upgrades. Review all privacy warnings. Keep outbound jobs paused until one sender and one webhook destination are verified.
- Require separate approval for merge and traffic. Prefer gorse.dotmobile.app. Record the previous release, DNS and webhook configuration. Monitor authentication, billing, order duplication and delivery failures. On failure stop writes, jobs and callbacks, route to maintenance, preserve new orders and reconcile before resuming. Revert the merge via PR if necessary. Only restore the old service if separately cleared for security; never reconnect compromised credentials or overwrite either database.

## Dot checkout

Preview uses Replit Stripe sandbox only. Run `bash test-checkout.sh` from `dot/` for isolated order and duplicate fulfillment tests. Test payments must not call any carrier. The checkout issues a single eSIM, not a recurring plan. The operator approved sharing the Data On Tap live Stripe account with Gorse; never connect it to another managed StripeSync app or import archived customer data. The live app cannot run StripeSync migrations: when `stripe-replit-sync` is upgraded, apply its new migrations as the database owner before publishing.

Before live checkout, provision `dot/checkout.sql` and the StripeSync migrations on the separate Dot database with a migration role. Verify schema permissions, live Stripe product `esim_beta` and its original US$1 one-time price, pinned in `dot/server/checkout/stripe.ts` (the live Stripe account is shared with Gorse; leave other products and subscriptions alone), HTTPS callbacks and Dot merchant branding. Production uses the dedicated `DOT_CARRIER_KEY`, `DOT_CARRIER_AUTH_TOKEN` and `DOT_CARRIER_BRAND_ID` secrets; the carrier endpoint is pinned to production. The `OXIO_*` secrets belong to Gorse, are for carrier staging, and are never used by Dot. Confirm Canadian line allocation and the merchant with the operator. `DOT_LIVE_CHECKOUT=enabled` is a separate explicit production opt-in. Do not use carrier staging or enable real charges in preview. Reconcile `review` orders against carrier records before any manual action; never blindly retry activation.

## ChatGPT checkout

`dot/server/checkout/acp.ts` restores Gorse's `/acp` API, `/stripe/webhook-acp/chatgpt_esim_a1b2c3d4e5f6` and `/static/openapi_acp.json`. It sells only the US$1 eSIM. Access keys are kept as SHA-256 hashes in `dot_acp_keys`. After payment it creates an account that the buyer can claim by verifying the same email in Clerk, orders one line and emails the QR code through Resend. Production uses `STRIPE_ACP_WEBHOOK_SECRET`, `RESEND_API_KEY` and `FROM_EMAIL`; general app email stays off.

## GLOBAL PAYG checkout

`/checkout?plan=global-payg` (`dot/server/checkout/payg.ts`) sells 10 GB for 30 days through the pinned US$20 price of the live Stripe product `global_data_10gb`. It needs an active line. Payment creates one subscription, order and payment record; the carrier plan is then added once, and an uncertain carrier result goes to `review` in `dot_payg_orders`. Apply `dot/checkout.sql` and `dot/payg-plan.sql` as the database owner. The plan row stays `inactive` so the older free activation paths cannot use it.

## ChatGPT eSIM tools

`https://gorse.dotmobile.app/mcp/esim` lets signed-in customers buy the US$1 eSIM, check an order and resend its email. See `dot/docs/esim-mcp.md` for connection settings and schemas. Issued eSIMs are delivered by a private single-use link (`dot/server/checkout/access.ts`). Apply `dot/checkout.sql` as the database owner before publishing.

## Single Owner

Before opening a new Dot database to signups, run `owner-lock.sql` once as the migration operator via psql with `owner_email` supplied privately. Use only the operator-approved address. The non-expiring reservation is consumed by verified Clerk signup. Never copy a preview identity to production. The application role must not own the tables or have DDL/TRUNCATE rights. Ownership is intentionally not transferable in the app. Recovery requires separate operator authorization. Run `bash test-owner-lock.sh` against a running preview to exercise the lock using only its schema in a disposable database.
