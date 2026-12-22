# Releases

What changed in each release of Dot, newest first. The rules for publishing are in the [operations guide](operations.md).

## December 22, 2026

Git tag: `dot-live-20261222`

### New

- **DOTM rewards.** Every purchase earns 10.33% of its price in DOTM tokens on Ethereum mainnet, at 1 DOTM per US$1. This covers the website eSIM, GLOBAL PAYG and the ChatGPT eSIM.
- **A wallet for every account.** Dot creates it automatically and keeps its key encrypted. Customers can see their key after entering their password, or use a different wallet.
- **My wallet** on the account home page, with the address and a link to the balance. The rewards list is under Billing.
- **ChatGPT eSIM tools** at `/mcp/esim`, with customer sign-in.
- **Private eSIM links** sent by email. Each works once and expires after 24 hours.

### Changed

- One sign-in for every Dot page, using email only.
- The old Gorse app is no longer in `main`.

### Database

`dot_wallets`, `dot_wallet_keys` and `dot_rewards` were added from `checkout.sql`. All three are already in production.

### Checked

- A live GLOBAL PAYG purchase minted 2.066 DOTM on Ethereum mainnet.
- Website purchases minted correctly on the Sepolia test network.
- Checkout tests, types, production build and privacy check passed.
- The live site refuses signed-out requests for wallets, orders and the staff pages that were tried.

### Not checked

- A ChatGPT purchase through to a mint.
- What happens at the carrier when a GLOBAL PAYG plan reaches 30 days.

### Known issues

- `GET /api/v1/me/usage/:id/remaining` returned an error for a live subscription, so remaining usage may not show. The handler discards the reason, so the cause is not known yet.
- `GET /api/system-branding` always fails in production. It tries to create its table, which the app's database role is not allowed to do.
- The rewards job logs one `Pass failed` when a new version starts, then works on a later pass. The cause is not known yet.
- Several packages have published security fixes that are not installed yet.
