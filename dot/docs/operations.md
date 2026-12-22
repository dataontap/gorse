# Operating Dot

Rules for publishing, data, payments and the carrier. Setup is in the main [README](../../README.md).

## Production settings

`launch.mjs` passes only approved settings to the app. Production needs:

| Setting | Used for |
|---|---|
| `DOT_DATABASE_URL` | The separate `dot_production` database, over TLS |
| `DOT_SESSION_SECRET`, `DOT_CREDENTIAL_ENCRYPTION_KEY` | Sessions and encryption. Must be different and at least 32 characters. |
| `DOT_WNOC_API_KEY`, `DOT_WNOC_API_SECRET` | Service access |
| `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY` | Live Clerk keys |
| `DOT_CARRIER_KEY`, `DOT_CARRIER_AUTH_TOKEN`, `DOT_CARRIER_BRAND_ID` | The production carrier. The address is fixed in code. |
| `RESEND_API_KEY`, `FROM_EMAIL` | Invitation and eSIM emails only. Other app email stays off. |
| `STRIPE_ACP_WEBHOOK_SECRET` | The ChatGPT checkout webhook |
| `DOT_TOKEN_MINTING=enabled` | Sends DOTM rewards on Ethereum mainnet. Without it, rewards are recorded but not sent. |
| `ADMIN_PRIVATE_KEY`, `INFURA_API_KEY`, `INFURA_API_KEY_SECRET` | The wallet that owns the DOTM contract, and access to Ethereum |
| `DOT_LIVE_CHECKOUT=enabled` | Turns on real payments. Set for production only. |

Stripe keys come from the Replit connection. The `OXIO_*` secrets belong to Gorse and are for carrier staging. Dot never uses them.

## Before you publish

1. Run the checks in the README.
2. Apply database changes first, as the database owner. The app's own role cannot change tables. For checkout, that is `checkout.sql` and `payg-plan.sql`.
3. When `stripe-replit-sync` is upgraded, apply its new migrations as the database owner. The live app cannot run them.
4. After publishing, check sign-up, login, logout and one order. Watch for sign-in, payment, duplicate order and email failures.

If something goes wrong, stop new orders and background jobs first. Keep new orders and compare them with Stripe and carrier records before you resume. Undo code with a new pull request, never a force-push.

## Data

- Never copy Gorse accounts, Firebase data, storage or notification sign-ups into Dot, and never match old accounts by email. Any use of archived data needs separate approval.
- Do not run scripts from `scripts/` against live systems unless you have reviewed them for that purpose.
- Do not replay the whole `migrations/` folder on a live database. Review each change against `shared/schema.ts`.
- Keep outbound jobs paused unless one sender and one webhook destination are confirmed.

## Payments

- The live Stripe account is shared with Gorse. Leave its other products, webhooks and subscriptions alone, and never connect the account to another managed StripeSync app.
- The US$1 eSIM is the `esim_beta` product. Its price is pinned in `server/checkout/stripe.ts`.
- GLOBAL PAYG is the `global_data_10gb` product at a pinned US$20 price (`server/checkout/payg.ts`). It needs an active line. Its plan row stays `inactive` so that older free activation paths cannot use it.
- Test payments must never reach the carrier.
- Compare orders in `review` with carrier records before you act. Never simply retry them.

## DOTM rewards

Every paid order earns 10.33% of its US dollar price in DOTM, at a fixed 1 DOTM per US$1 (`shared/rewards.ts`, `server/checkout/rewards.ts`).

- Customers add their own wallet at `/me/billing`. Rewards wait until they do. Dot never creates wallets or holds customers' keys.
- A reward is sent after the purchase is delivered. A payment refunded before then earns nothing. Tokens already sent cannot be taken back.
- `dot_rewards` has one row per order. The signed transaction is saved before it is sent, so a retry repeats it and cannot mint twice.
- A reward in `review` needs a person: look up its `tx_hash` on Etherscan before you change it. Do not use the contract-owner wallet for anything else while rewards are running.
- The owner wallet pays network fees in ETH. Keep it topped up. Rewards wait when fees go above 5 gwei.
- Use the contract's `mint`, not `rewardDataPurchase`, which mints almost nothing.
- The preview records rewards but does not mint. Start it with `DOT_TEST_MINT=1` to mint on the Sepolia test network.

## ChatGPT

- [ChatGPT eSIM tools](esim-mcp.md) at `/mcp/esim` use customer sign-in.
- The older `/acp` checkout (`server/checkout/acp.ts`) uses access keys, stored only as SHA-256 hashes in `dot_acp_keys`. Its description is at `/static/openapi_acp.json`.
- Both sell only the US$1 eSIM. A buyer without an account can claim one later by verifying the same email.

## The single Owner

Dot has one Owner, which cannot be transferred in the app. Before a new database accepts sign-ups, run `owner-lock.sql` once with `psql` as the database owner, passing `owner_email` privately. Use only the approved address. The app's role must not own tables or be able to change or truncate them. Recovery needs separate approval.
