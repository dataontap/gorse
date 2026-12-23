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
- `get_order_status {order_id?:string}` and `resend_access_email {order_id:string,confirm:true}`: `[{"type":"oauth2","scopes":["openid","email","profile"]}]`. Anonymous valid calls get a tool error with a Bearer challenge, not order data. A missing or foreign order gets the same normal answer: `{"order_found":false,"message":"..."}` with no error flag. A found order has `order_found:true` plus the order fields. An error means bad input or a temporary failure. A resend for an unknown order returns `sent:false`. Omit order_id for the latest linked purchase. Never request a code or access link in chat.
- New guest result: `{"order_id":"acp_cs_<24 hex>","checkout_url":"<Stripe-hosted URL>","amount":100,"currency":"usd","status":"pending_payment"}`. Signed-in checkout with a matching or omitted email keeps the extended response. A different confirmed address uses the guest result and belongs only to that recipient, not the signed-in buyer. Neither sign-in email changes.

- Signed-in checkout also honours `attempt_id`: a late retry of a finished purchase returns that order and never opens a second payment page.
- Website eSIM purchases are separate orders (`dot_esim_orders`). These tools do not list them, so a customer who only bought on the website gets `order_found:false`. They see that eSIM on the Plans page. Nothing is migrated.

## Support-only configuration (off by default)

`DOT_ESIM_SUPPORT_MCP=enabled` adds a second address, `/mcp/esim-support`, on the same server with the same OAuth client. It offers only `get_order_status` and `resend_access_email`, always requires sign-in, and has no catalog, checkout, prices, rewards or payment links. Status returns only `order_found`, `order_id`, `status`, `message`, `access_email_sent_at` and `access_link_expires_at`. `/mcp/esim` does not change.

- Keep them apart: the private ChatGPT app stays on `/mcp/esim`. Only the public submission uses `/mcp/esim-support`. Never point one app at the other address, and compare the tool list with this section before each submission.
- The setup values are at `/mcp/esim-support/setup` when it is on. Access tokens from the shared client work at both addresses.
- The replacement email itself is the normal order email. It still shows the US$1.00 receipt and the DOTM reward.
- Turn it off by removing the setting and publishing. There is no database change.

## Instructions for ChatGPT and guest agents

Guide one step at a time and wait for the customer. Skip completed steps. If unclear, ask before using any tools: “Do you need a new Dot eSIM, help installing it, data on an existing line, or just phone settings?” Grok and other guest connectors do not connect a Dot account. Never ask for sign-in codes in chat.

> Customer: My Dot line is registered and needs data.\
> Grok: [Add data on Dot](https://gorse.dotmobile.app/checkout?plan=global-payg) opens GLOBAL PAYG, 10 GB of data only for US$20. Sign in on Dot with your line’s email (including any + alias) if prompted. Choose that same eligible line. Buying again may replace remaining data. Review the warning before you confirm the separate payment. Opening the link costs nothing.

For data, share only that website link. Never call get_products or create_checkout, send an eSIM payment link or attempt a purchase in chat. If the line is missing or not eligible, check installation or contact support, not another checkout. If data is already purchased, wait for activation or help with settings; do not offer payment.

Call get_products for each new eSIM profile purchase. Keep its random attempt_id private and pass it unchanged to create_checkout, including retries. Do not accept a buyer-supplied attempt_id. An integration may instead supply a fresh private UUIDv4 via Idempotency-Key. Without either key, each stateless call starts a distinct attempt; never retry an unkeyed call automatically. Never identify an attempt by email, IP or a predictable JSON-RPC ID. Ask before changing delivery details or starting a different order.

> Customer: I want to buy an eSIM.\
> ChatGPT: The Dot eSIM profile costs US$1.00 once, with no data or subscription. After installation and network registration, GLOBAL PAYG costs US$20 separately for 10 GB of data only. What email should receive it, or would you rather enter it on Stripe?\
> Customer: new+travel@example.com\
> ChatGPT: Please confirm one US$1.00 payment for a Dot eSIM profile, no data plan, delivered to new+travel@example.com.\
> Customer: Confirm.\
> ChatGPT: [Call create_checkout with the confirmed email and attempt_id.] Pay on this Stripe page. Keep your order reference. Dot will email the eSIM after payment is confirmed. Guest checkout needs no connector sign-in.

> Customer: Dot confirmed payment. What now?\
> ChatGPT: On Wi-Fi, open your private Dot delivery email. Follow its instructions to install the eSIM and enable the Dot line. Keep codes, private links and QR images out of chat. Let me know when the line registers.\
> Customer: I see signal bars.\
> ChatGPT: Registration alone doesn’t mean mobile internet works. Do you already have data on this line?

If not, use the GLOBAL PAYG example above. Otherwise skip both payments.

> Customer: I just need phone settings.\
> ChatGPT: Select Dot for mobile data. Are you using iPhone or Android?

Give only the relevant instructions, pausing between actions:

- iPhone: Settings → Cellular → Dot → Data Roaming on. In Cellular Data Network, set the Cellular Data APN to `internet.oxio.com`.
- Android: Settings → Network & internet → SIMs (Samsung: Connections → Mobile networks) → Dot → Roaming on. In Access Point Names, add Dot with APN `internet.oxio.com`, save it and select it.
- Once data is active, turn off Wi-Fi and open a webpage. If it fails, restart and retry, then contact support@dotmobile.app.

Grok uses guest checkout only, without authorization. For the example above, both Grok and signed-in ChatGPT pass `{"product_id":"esim_beta","email":"new+travel@example.com","attempt_id":"<UUID from get_products>"}` even if the signed-in address differs. Never replace a confirmed email with a saved or billing address. Ask to correct an invalid or blank address; do not omit it as a fallback. Only omit email if a guest explicitly confirms “delivered to the email you enter on Stripe” or a signed-in customer confirms verified primary delivery. Never ask for a password, phone, device registration or payment details. A redirect does not prove payment. If delayed, do not pay again: contact support@dotmobile.app with the reference.

The order email and `/esim/thanks` open `/login?esim=1`: one emailed code signs in, or creates the sign-in on the first visit, then the app opens on the QR code. The single-use link stays in the email only as a backup.

There is nothing to claim. The delivery email, confirmed in chat or entered on Stripe, becomes the customer's Dot account after payment. To check an order or resend its email, they sign in with that same email (including any + alias). Before resend ask “Send a replacement to the original address and invalidate the previous link?” Send `confirm:true` only after yes. Two-minute cooldown, up to ten link versions. If unavailable, contact support.

## Processing and recovery

- Guest states: `pending_payment` → `paid` → `provisioning` → `access_email_sent`. Unpaid closed checkout: `expired`; a used or expired access link does **not** cancel delivery. Also `needs_review`, `refunded` (including disputes). Legacy `awaiting_payment`, `preparing_esim`, `sending_email`, `canceled` remain. Before a guest record exists, only the verified preconfirmed address with the exact reference can query; for Stripe collection wait for payment. After that, anyone who signs in with the verified delivery address can query its guest orders.
- Existing Stripe Checkout, cards and eligible wallets, single pinned price, one item. Signed notifications and periodic StripeSync reconciliation, not browser input, determine payment. Check open paid-looking orders against session, payment intent, mode and item. Missing/mismatched Stripe evidence never authorizes fulfillment. Use the saved confirmed address regardless of Stripe payer details. Only when omitted use the completed Stripe customer details email. Unresolved recipients or excessive paid deliveries go to review. Anonymous limits are per IP plus five new attempts per confirmed address per hour; paid-address checks cover Stripe collection too.
- `guest_attempt` distinguishes guests. Legacy email and MCP subject stay empty. Customer rows are unique per mode and exact lowercased delivery address. Before any carrier POST the worker commits `activating`. After payment the worker finds or creates the Dot account with the delivery email, and gives it the order, the line and the reward (0.1033 DOTM). A new account can only be opened by someone who verifies that email with Clerk. If the account is disabled, or its email conflicts at the carrier, the eSIM is issued under a random `guest.dotmobile.app` contact instead, so the customer still receives it. The wallet worker checks the payment again and mints only once.
- Pre-submission failures retry after 1, 2, 4, 8 and 16 minutes. Uncertain submissions or stale activations after 15 minutes need manual carrier reconciliation. Check the saved end-user and line IDs with the carrier, never submit a second line on uncertainty. For missing or multiple candidates escalate to support. Never ask for a second payment. Email retries use the same provider key and hash-backed 24-hour link; 14 unsuccessful attempts require review. A GET never redeems; only the deliberate button POST can. Resend invalidates immediately. Live charge checks before activation, delivery, status, resend, redemption and mint protect against refunds and disputes. Already installed profiles or minted tokens cannot be recalled by revoking the link.

## Release checklist — owner approval required

1. Review [operations](operations.md) and evidence below. The database update was applied to the live site on 2026-12-22 (Toronto). For any other database: keep guest sales off. Back up the **Dot** database only. As schema owner apply the appended `-- Guest MCP` section of `dot/checkout.sql` transactionally before code; it is additive and repeatable. Ensure the app role has SELECT/INSERT/UPDATE on `dot_guest_customers`, existing order and reward tables and normal Clerk binding permissions. No backfill. No archival data or account imports.
2. Environment names only: `DOT_GUEST_CHECKOUT` (new, opt-in, same enable convention as live checkout), `DOT_LIVE_CHECKOUT`, `DOT_DATABASE_URL`, `DOT_SESSION_SECRET`, `DOT_CREDENTIAL_ENCRYPTION_KEY`, `DOT_WNOC_API_KEY`, `DOT_WNOC_API_SECRET`, `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PROXY_URL`, `DOT_CARRIER_KEY`, `DOT_CARRIER_AUTH_TOKEN`, `DOT_CARRIER_BRAND_ID`, `STRIPE_ACP_WEBHOOK_SECRET`, `RESEND_API_KEY`, `FROM_EMAIL`, `DOT_TOKEN_MINTING`, `ADMIN_PRIVATE_KEY`, `INFURA_API_KEY`, `INFURA_API_KEY_SECRET`. Stripe credentials remain managed by the existing connection. Never rotate link/wallet keys as part of this release.
3. Verify Clerk allows email-code first factor, verified email-only signup without a required password, identifier handling for new addresses, and existing password login. Confirm carrier acceptance of isolated contact addresses, ownership of the reserved subdomain and line-detail reads. Verify the existing Stripe endpoints receive completed, expired and async succeeded events, plus async failed on the ACP endpoint; polling is fallback for delayed success. Ensure provider click tracking/analytics are off for access links. Check one sender, retry worker availability on idle instances and alerting for review orders.
4. After approval only, release guest-aware workers and web code everywhere before enabling new guest attempts. Refresh the private connector, check mixed discovery, OAuth challenge and callback, then enable guest checkout only after acceptance. Monitor open vs Stripe-paid sessions, stuck activation, exhausted emails, revocations and unassigned rewards without logging email, links or codes.
5. **Rollback:** unset only the guest flag and restart guest-aware code. Stop offering guest checkout. Existing payment pages may still be paid; expire only confirmed unused guest sessions on Stripe if authorized. Keep webhooks, sync, guest-aware fulfillment, links and rewards running. Reconcile all in-flight sessions including asynchronous and review cases. Do not restore a database snapshot over new payments, drop the migration, clear submission fences, reissue uncertain lines or run pre-guest workers against guest rows. If code must revert, retain the guest-aware handlers and guards in a compatibility patch until all obligations are resolved.

## Isolated evidence and release limits

`bash dot/test-checkout.sh`: passed, disposable socket-only PostgreSQL, actual StripeSync schema and MCP transport, local Stripe SDK signature rejection, fixture sessions, Clerk profiles, carrier, email and chain. No provider purchase, line, real mail or mint.

| Scenario | Result |
|---|---|
| Migration twice; website, ACP, signed-in MCP and PAYG regression | Pass |
| Empty result, newest order, website-only customer, resend confirmation, 24-hour link expiry, late signed-in retry | Pass; expiry tested by moving the stored time |
| Support-only address: off by default, sign-in required, two tools, no sales text in any tested response, private tools unchanged | Pass |
| Anonymous initialize/list/browse/create, mixed descriptors, malformed credentials, protected OAuth challenges, missing resend confirmation | Pass |
| New + alias, returning unsigned, Stripe-collected email, signed-in primary and alternate recipients, invalid email | Pass |
| Parallel retry vs separate same-address attempt, unpaid/decline fixture, abandonment, delayed success, duplicate reconciliation | Pass |
| Invalid Stripe signature, wrong mode/amount/currency/order/price, unresolved delivery, different payer | Pass; no unauthorized issuance |
| One profile, pre-submit failure recovery, ambiguous carrier response | Pass; ambiguous submission held |
| Branded receipt, email retry, scanner script visit, expiry, concurrent redemption/replay, resend invalidation, refund | Pass |
| Automatic new account and wallet, existing member, second eSIM on the same account, carrier conflict, other addresses refused, one reward per order | Pass |

**Live check, 2026-12-22 (Toronto):** one real US$1.00 guest order to a new `+` alias, bought by the owner through ChatGPT, was paid, issued, emailed and rewarded once. Paid to emailed took 5 seconds. Inbox arrival, link opening, installation, later sign-in and resend were not checked. The rest of this section describes the isolated tests only.

No real ChatGPT connector, Clerk OTP exchange, external Stripe checkout or successful provider webhook, carrier, email inbox or blockchain integration was exercised. Those are release gates, not passing end-to-end results. Confirm private mixed-auth client behavior, retry key propagation, consent and digital-goods policy before broader distribution. An unkeyed retry cannot safely recover a prior guest checkout by address. Support must investigate unresolved delivery/address conflicts without disclosing account membership.

Local `npm run check` and `npm run build` in `dot` passed. `python scripts/pii_audit.py` passed with 0 errors and 154 non-blocking warnings (including the simulated mail provider test address). This is a build result, not a production release.
