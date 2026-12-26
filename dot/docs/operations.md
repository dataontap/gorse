# Operating Dot

Rules for publishing, data, payments and the carrier. Setup is in the main [README](../../README.md). Past changes and known issues are in [Releases](releases.md).

## Production settings

`launch.mjs` passes only approved settings to the app. Production needs:

| Setting | Used for |
|---|---|
| `DOT_DATABASE_URL` | The separate `dot_production` database, over TLS |
| `DOT_SESSION_SECRET`, `DOT_CREDENTIAL_ENCRYPTION_KEY` | Sessions and encryption. Must be different and at least 32 characters. |
| `DOT_WNOC_API_KEY`, `DOT_WNOC_API_SECRET` | Service access |
| `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY` | Live Clerk keys |
| `DOT_CARRIER_KEY`, `DOT_CARRIER_AUTH_TOKEN`, `DOT_CARRIER_BRAND_ID` | The production carrier. The address is fixed in code. |
| `RESEND_API_KEY`, `FROM_EMAIL` | Invitation and eSIM emails. Support needs separate opt-in below. Other app email stays off. |
| `STRIPE_ACP_WEBHOOK_SECRET` | The ChatGPT checkout webhook |
| `DOT_TOKEN_MINTING=enabled` | Sends DOTM rewards on Ethereum mainnet. Without it, rewards are recorded but not sent. |
| `ADMIN_PRIVATE_KEY`, `INFURA_API_KEY`, `INFURA_API_KEY_SECRET` | The wallet that owns the DOTM contract, and access to Ethereum |
| `AI_INTEGRATIONS_GEMINI_API_KEY`, `AI_INTEGRATIONS_GEMINI_BASE_URL` | The built-in AI agents. Set by Replit's managed Gemini access and billed to Replit credits. Without them the agents are off. |
| `ElevenLabs_Key` | Assistant voices, voice cloning and speech-to-text on Advanced Core Settings. Needs the voices, text-to-speech and speech-to-text permissions. Each clone uses one voice slot on the ElevenLabs plan. No phone calls are made. |
| `DOT_LIVE_CHECKOUT=enabled` | Turns on real payments. Set for production only. |

Stripe keys come from the Replit connection. The `OXIO_*` secrets belong to Gorse and are for carrier staging. Dot never uses them.

## Before you publish

1. Run the checks in the README.
2. Apply database changes first, as the database owner. The app's own role cannot change tables. For checkout, that is `checkout.sql`, `payg-plan.sql` and `payg-validity.sql`. For the built-in AI agents, it is `agents.sql`. For call rules, it is `migrations/0033_communications_policy.sql`.
3. When `stripe-replit-sync` is upgraded, apply its new migrations as the database owner. The live app cannot run them.
4. Run the security scans: packages, code and personal data. Check each serious result in the code before you dismiss it.
5. After publishing, check sign-up, login, logout and one order. Watch for sign-in, payment, duplicate order, email and `[rewards]` failures.
6. Add the release to [Releases](releases.md) and tag the published commit `dot-live-YYYYMMDD`. Then push `main` and the tag to GitHub.

If something goes wrong, stop new orders and background jobs first. Keep new orders and compare them with Stripe and carrier records before you resume. Undo code with a new pull request, never a force-push.

## Data

- Never copy Gorse accounts, Firebase data, storage or notification sign-ups into Dot, and never match old accounts by email. Any use of archived data needs separate approval.
- Do not run scripts from `scripts/` against live systems unless you have reviewed them for that purpose.
- Do not replay the whole `migrations/` folder on a live database. Review each change against `shared/schema.ts`.
- Keep outbound jobs paused unless one sender and one webhook destination are confirmed.

## Payments

- The live Stripe account is shared with Gorse. Leave its other products, webhooks and subscriptions alone, and never connect the account to another managed StripeSync app.
- The US$1 eSIM is the `esim_beta` product. Its price is pinned in `server/checkout/stripe.ts`.
- Support discounts on the 10 GB plan use Stripe coupons named `dot-payg-10-off`, `dot-payg-25-off` and `dot-payg-50-off`. Dot creates each one the first time it is needed. `dot_payg_offers` records who gave each discount. The choices are in `shared/payg-offer.ts`.
- GLOBAL PAYG is the `global_data_10gb` product at a pinned US$20 price (`server/checkout/payg.ts`). It needs an active line. Its plan row stays `inactive` so that older free activation paths cannot use it.
- Test payments must never reach the carrier.
- Compare orders in `review` with carrier records before you act. Never simply retry them.

## DOTM rewards

Every paid order earns 10.33% of its US dollar price in DOTM, at a fixed 1 DOTM per US$1 (`shared/rewards.ts`, `server/checkout/rewards.ts`).

- Every account gets its own Ethereum wallet automatically (`server/checkout/wallets.ts`), shown at `/me` and `/me/billing`. Customers can use a different wallet instead.
- Dot holds the keys of the wallets it creates, encrypted in `dot_wallet_keys`. Customers can see their own key after entering their password again.
- **Never change or lose `DOT_CREDENTIAL_ENCRYPTION_KEY`, and never delete rows from `dot_wallet_keys`.** Without both, the tokens in those wallets are gone for good. To change the secret, re-encrypt every key first.
- The preview's wallets use a temporary secret and stop opening after a restart. They only hold test tokens.
- A reward is sent after the purchase is delivered. A payment refunded before then earns nothing. Tokens already sent cannot be taken back.
- `dot_rewards` has one row per order. The signed transaction is saved before it is sent, so a retry repeats it and cannot mint twice.
- A reward in `review` needs a person: look up its `tx_hash` on Etherscan before you change it. Do not use the contract-owner wallet for anything else while rewards are running.
- The owner wallet pays network fees in ETH. Keep it topped up. Rewards wait when fees go above 5 gwei.
- Use the contract's `mint`, not `rewardDataPurchase`, which mints almost nothing.
- The preview records rewards but does not mint. Start it with `DOT_TEST_MINT=1` to mint on the Sepolia test network.

## ChatGPT

- [ChatGPT eSIM tools](esim-mcp.md) at `/mcp/esim` allow guests to buy; order management requires sign-in. `DOT_GUEST_CHECKOUT` gates new live guest checkout. See the linked guide before rollback.
- The older `/acp` checkout (`server/checkout/acp.ts`) uses access keys, stored only as SHA-256 hashes in `dot_acp_keys`. Its description is at `/static/openapi_acp.json`.
- Both sell only the US$1 eSIM. The delivery email becomes the buyer's Dot account automatically. They can sign in later by verifying that email.

## The single Owner

Dot has one Owner, which cannot be transferred in the app. Before a new database accepts sign-ups, run `owner-lock.sql` once with `psql` as the database owner, passing `owner_email` privately. Use only the approved address. The app's role must not own tables or be able to change or truncate them. Recovery needs separate approval.

## Shared inbox (Support Operations → Shared inbox)

**Readiness evidence, 2026-12-23:** Public MX for dotmobile.app points to Google, not Resend. A TXT record exists at resend._domainkey.dotmobile.app. The existing launcher supports sending invitations and eSIM mail with Resend. Neither record nor the presence of a key proves authorization to send as rbm@dotmobile.app. No confirmed mailbox-specific forwarding, Resend receiving status, signed event delivery or round trip was available in this checkout. No mail or routing was changed.

1. Before enabling the code, as the Dot database owner, apply the inbox schema to **dot_production** after the base support schema (`psql` with `-v ON_ERROR_STOP=1 -f dot/inbox.sql -f dot/inbox-claims.psql`). It is safe to repeat. Ensure the runtime role has SELECT, INSERT and UPDATE on dot_inbox_mail, dot_inbox_rules, dot_inbox_attempts and dot_inbox_actions, plus SELECT, INSERT, UPDATE and DELETE on dot_inbox_claims and existing Support, identity and notification permissions. Do not grant schema ownership. Preview applies the same files to its private local database. `cd dot && bash test-inbox.sh` creates an isolated fixture cluster and never sends.
2. Confirm Resend sending-domain verification and permissions for the exact From address. Confirm the key can retrieve received messages. Keep Google MX and unrelated addresses intact. If necessary, have the mailbox administrator forward **only** rbm@dotmobile.app to a dedicated verified Resend inbound alias; set `DOT_SUPPORT_FORWARD_TO` to that exact alias if Resend reports it as the recipient. Never point it at a shared catch-all. Keep a local copy until the test succeeds.
3. Configure a Resend webhook to POST `/api/webhooks/support` on Dot's production origin for `email.received`, `email.sent`, `email.delivered`, `email.bounced`, `email.failed`, `email.suppressed` and `email.complained`. Store its signing secret as `DOT_SUPPORT_WEBHOOK_SECRET` in production. Only after approval, set `DOT_SUPPORT_MAIL=enabled` in production. This passes the existing Resend key only to the dedicated support path in addition to the existing invitation/eSIM paths. No general mailer or preview mail is enabled. Remove the switch to stop support mail; in-app replies still work. Resend must retry failed inbound retrievals (503); replay missed events from Resend after recovery.
4. **Controlled verification:** With automatic rules off, send a unique harmless subject from a controlled external address to rbm@dotmobile.app. Check Google delivery, Resend receiving, signed webhook 204, last received timestamp and one email-only thread; replay once and confirm no duplicate. Reply from the inbox. Verify receipt, From and Reply-To, References and In-Reply-To and delivery status. Reply again from the same mailbox retaining references and verify needs-reply returns in the same staff-only thread. Never use email as proof of account ownership. A reply to an account copy stays staff-only, even from the same address.
5. From a test customer open an alert, message Dot, reply in-app as staff with an email copy, and confirm one unread reply, a copy only at the current verified primary address and no visibility to a second customer. Archive and refresh. Test a topic acknowledgment with a harmless template, confirm a follow-up does not acknowledge again, then disable it. Email rules suppress automatic mail, missing message IDs, replies and repeats to the same sender within an hour. Review failed or stalled sends in the conversation; retries reuse one key for up to eight attempts within 23 hours. After that, confirm provider status before any new reply. Accepted means submitted, not delivered.
