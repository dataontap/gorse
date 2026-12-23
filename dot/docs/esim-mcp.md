# Dot eSIM tools for ChatGPT

Sells one eSIM profile for US$1.00 with no data plan. Payment happens on Stripe, never in chat.

## Connection

| Setting | Value |
|---|---|
| MCP server URL | `https://gorse.dotmobile.app/mcp/esim` |
| Transport | Streamable HTTP (POST, stateless) |
| Authentication | Mixed (noauth + OAuth 2.1); protected tools use OAuth 2.1, authorization code with PKCE (S256) |
| Client ID | Shown as `client_id` at `https://gorse.dotmobile.app/mcp/esim/setup` once published |
| Client secret | None. Token endpoint authentication method is `none`. |
| Scopes | `openid email profile` |
| Redirect address | `https://chatgpt.com/connector_platform_oauth_redirect` |
| Resource metadata | `https://gorse.dotmobile.app/.well-known/oauth-protected-resource/mcp/esim` |
| Authorization server | `https://gorse.dotmobile.app/api/__clerk` |

Keep the existing private ChatGPT app, endpoint and **Dot eSIM for ChatGPT** predefined public client. No new server, API key, OAuth secret, dynamic registration, checkout product, price or webhook. Keep the existing Clerk consent page and callback. Leave Authorization absent for anonymous requests; invalid credentials fail closed. In the connector select Mixed authentication, enter the existing client ID from `/mcp/esim/setup`, use the settings above, refresh the tool definitions and update the instructions below. Do not mark the whole endpoint OAuth-only or public-only. No change to the legacy ACP OpenAPI action. If the client cannot use mixed auth or fails to prompt after `mcp/www_authenticate`, hold release rather than opening protected tools.

## Tool contract

[Exact tools/list JSON including input/output schemas, annotations and both securitySchemes locations](esim-tools.json). This snapshot is checked by the isolated suite. Regenerate intentionally with `WRITE_TOOL_SCHEMA=1 bash test-checkout.sh` from `dot`.

- `get_products {}` and `create_checkout {product_id:"esim_beta",email?:string,attempt_id?:UUIDv4}`: `[{"type":"noauth"},{"type":"oauth2","scopes":["openid","email","profile"]}]`.
- `get_order_status {order_id?:string}` and `resend_access_email {order_id:string,confirm:true}`: `[{"type":"oauth2","scopes":["openid","email","profile"]}]`. Anonymous valid calls get a tool error with a Bearer challenge, not order data. A missing or foreign order gets the same response. Omit order_id for the latest linked purchase. Never request a code or access link in chat.
- New guest result: `{"order_id":"acp_cs_<24 hex>","checkout_url":"<Stripe-hosted URL>","amount":100,"currency":"usd","status":"pending_payment"}`. Signed-in customers retain the extended response and verified primary delivery address. No redirection by email input.

## Instructions for ChatGPT

Call get_products for each new purchase. Keep its random attempt_id private and pass it unchanged to create_checkout, including retries. Do not accept a buyer-supplied attempt_id. An integration may instead supply a fresh private UUIDv4 via Idempotency-Key. Without either key, each stateless call starts a distinct attempt; never retry an unkeyed call automatically. Never identify an attempt by email, IP or a predictable JSON-RPC ID. Ask before changing delivery details or starting a different order.

> Customer: I want to buy an eSIM.\
> ChatGPT: Dot offers one eSIM profile for US$1.00, with no data plan or subscription. What email should receive it, or would you rather enter it on Stripe?\
> Customer: new+travel@example.com\
> ChatGPT: Please confirm one US$1.00 payment for a Dot eSIM profile, no data plan, delivered to new+travel@example.com.\
> Customer: Confirm.\
> ChatGPT: [Call create_checkout with the confirmed email and attempt_id.] Pay on this Stripe page. Keep your order reference. Dot will email the eSIM after payment is confirmed. No account is required.

For Stripe collection, confirm “delivered to the email you enter on Stripe” and omit email. For signed-in checkout confirm delivery to the verified primary address. Never ask for a password, phone, device registration or payment details. A redirect does not prove payment. If delayed, do not pay again: contact support@dotmobile.app with the reference.

To manage a guest order, open the claim invitation or `https://gorse.dotmobile.app/signup?claim=ORDER_ID`, verify the exact delivery address with Clerk (including + alias), then click **Claim this order**. Sign in via OAuth to check the order. Before resend ask “Send a replacement to the original address and invalidate the previous link?” Send `confirm:true` only after yes. Two-minute cooldown, up to ten link versions. If unavailable, contact support.

## Processing and recovery

- Guest states: `pending_payment` → `paid` → `provisioning` → `access_email_sent`. Unpaid closed checkout: `expired`; a used or expired access link does **not** cancel delivery. Also `needs_review`, `refunded` (including disputes). Legacy `awaiting_payment`, `preparing_esim`, `sending_email`, `canceled` remain. Before a guest record exists, only the verified preconfirmed address with the exact reference can query; for Stripe collection wait for payment and claim. Claim is per order, never an email-wide import.
- Existing Stripe Checkout, cards and eligible wallets, single pinned price, one item. Signed notifications and periodic StripeSync reconciliation, not browser input, determine payment. Check open paid-looking orders against session, payment intent, mode, item and final address. Missing/mismatched Stripe evidence never authorizes fulfillment. Final-address mismatch or excessive paid deliveries go to review. Anonymous limits are per IP plus five new attempts per confirmed address per hour; paid-address checks cover Stripe collection too.
- `guest_attempt` distinguishes guests. Legacy email and MCP subject stay empty. Customer rows are unique per mode and exact lowercased delivery address. Before any carrier POST the worker commits `activating`. A separate random carrier contact under `guest.dotmobile.app` prevents matching a member's lines; the existing embedded CA profile API is used without a plan. Only identifiers persist; access reads that specific line. This is an order claim, **not** a transfer of the carrier identity to a member's Plans list. No account is created by payment. A waiting reward is reserved at payment and assigned atomically on claim (0.1033 DOTM); the existing wallet worker checks payment again and mints only once under normal eligibility rules.
- Pre-submission failures retry after 1, 2, 4, 8 and 16 minutes. Uncertain submissions or stale activations after 15 minutes need manual carrier reconciliation. Check the saved end-user and line IDs with the carrier, never submit a second line on uncertainty. For missing or multiple candidates escalate to support. Never ask for a second payment. Email retries use the same provider key and hash-backed 24-hour link; 14 unsuccessful attempts require review. A GET never redeems; only the deliberate button POST can. Resend invalidates immediately. Live charge checks before activation, delivery, claim, status, resend, redemption and mint protect against refunds and disputes. Already installed profiles or minted tokens cannot be recalled by revoking the link.

## Release checklist — owner approval required; not applied

1. Review [operations](operations.md) and evidence below. Keep guest sales off. Back up the **Dot** database only. As schema owner apply the appended `-- Guest MCP` section of `dot/checkout.sql` transactionally before code; it is additive and repeatable. Ensure the app role has SELECT/INSERT/UPDATE on `dot_guest_customers`, existing order and reward tables and normal Clerk binding permissions. No backfill. No archival data or account imports.
2. Environment names only: `DOT_GUEST_CHECKOUT` (new, opt-in, same enable convention as live checkout), `DOT_LIVE_CHECKOUT`, `DOT_DATABASE_URL`, `DOT_SESSION_SECRET`, `DOT_CREDENTIAL_ENCRYPTION_KEY`, `DOT_WNOC_API_KEY`, `DOT_WNOC_API_SECRET`, `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PROXY_URL`, `DOT_CARRIER_KEY`, `DOT_CARRIER_AUTH_TOKEN`, `DOT_CARRIER_BRAND_ID`, `STRIPE_ACP_WEBHOOK_SECRET`, `RESEND_API_KEY`, `FROM_EMAIL`, `DOT_TOKEN_MINTING`, `ADMIN_PRIVATE_KEY`, `INFURA_API_KEY`, `INFURA_API_KEY_SECRET`. Stripe credentials remain managed by the existing connection. Never rotate link/wallet keys as part of this release.
3. Verify Clerk allows email-code first factor, verified email-only signup without a required password, identifier handling for new addresses, and existing password login. Confirm carrier acceptance of isolated contact addresses, ownership of the reserved subdomain and line-detail reads. Verify the existing Stripe endpoints receive completed, expired and async succeeded events, plus async failed on the ACP endpoint; polling is fallback for delayed success. Ensure provider click tracking/analytics are off for access links. Check one sender, retry worker availability on idle instances and alerting for review orders.
4. After approval only, release guest-aware workers and web code everywhere before enabling new guest attempts. Refresh the private connector, check mixed discovery, OAuth challenge and callback, then enable guest checkout only after acceptance. Monitor open vs Stripe-paid sessions, stuck activation, exhausted emails, revocations and unclaimed vs assigned rewards without logging email, links or codes.
5. **Rollback:** unset only the guest flag and restart guest-aware code. Stop offering guest checkout. Existing payment pages may still be paid; expire only confirmed unused guest sessions on Stripe if authorized. Keep webhooks, sync, guest-aware fulfillment, links, claims and rewards running. Reconcile all in-flight sessions including asynchronous and review cases. Do not restore a database snapshot over new payments, drop the migration, clear submission fences, reissue uncertain lines or run pre-guest workers against guest rows. If code must revert, retain the guest-aware handlers and guards in a compatibility patch until all obligations including later claims are resolved.

## Isolated evidence and release limits

`bash dot/test-checkout.sh`: passed, disposable socket-only PostgreSQL, actual StripeSync schema and MCP transport, local Stripe SDK signature rejection, fixture sessions, Clerk profiles, carrier, email and chain. No provider purchase, line, real mail or mint.

| Scenario | Result |
|---|---|
| Migration twice; website, ACP, signed-in MCP and PAYG regression | Pass |
| Anonymous initialize/list/browse/create, mixed descriptors, malformed credentials, protected OAuth challenges, missing resend confirmation | Pass |
| New + alias, returning unsigned, Stripe-collected email, signed-in primary restriction, invalid email | Pass |
| Parallel retry vs separate same-address attempt, unpaid/decline fixture, abandonment, delayed success, duplicate reconciliation | Pass |
| Invalid Stripe signature, wrong mode/amount/currency/order/price, mismatched delivery | Pass; no unauthorized issuance |
| One profile, pre-submit failure recovery, ambiguous carrier response | Pass; ambiguous submission held |
| Branded receipt, email retry, scanner script visit, expiry, concurrent redemption/replay, resend invalidation, refund | Pass |
| Foreign/unverified claims, repeated concurrent verified claim, existing member, no cross-order credit, one reward reservation and simulated mint deduplication | Pass |
| Mobile signed-out claim page | Rendered in preview; signed-in UI not exercised |

No real ChatGPT connector, Clerk OTP exchange, external Stripe checkout or successful provider webhook, carrier, email inbox or blockchain integration was exercised. Those are release gates, not passing end-to-end results. Confirm private mixed-auth client behavior, retry key propagation, consent and digital-goods policy before broader distribution. An unkeyed retry cannot safely recover a prior guest checkout by address. Access and reward history require a successful claim; support must investigate unresolved delivery/address conflicts without disclosing account membership.

Local `npm run check` and `npm run build` in `dot` passed. `python scripts/pii_audit.py` passed with 0 errors and 154 non-blocking warnings (including the simulated mail provider test address). This is a build result, not a production release.
